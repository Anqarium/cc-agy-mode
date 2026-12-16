// The ACP bridge: one Node process per agy turn, started by the mod (hooks/register.ts) because the mod cannot write
// to a child's stdin while it runs, which `agy acp` (JSON-RPC over stdio) needs. Not imported by the mod.
//
// stdin: one request line (lib/acp.mjs bridgeRequest). stdout: NDJSON lines for the mod (lib/acp.mjs). Permission
// answers come back over HTTP on 127.0.0.1 with a random token. The bridge never allows anything itself. When the
// mod kills it (Esc), agy sees its stdin close and exits.
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { MCP_TOOLS, acpEvents, editLines, mcpInitialize, permissionLine, permissionOutcome, promptBlocks } from "../lib/acp.mjs";

const out = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const fail = (message) => {
  out({ t: "error", message: String(message).slice(0, 400) });
  process.exit(1);
};

let raw = "";
for await (const piece of process.stdin) raw += piece;
let req;
try {
  req = JSON.parse(raw);
} catch {
  fail("bad request");
}

// --- HTTP on 127.0.0.1: the mod's answers, and the `claude` MCP server agy calls ---
// Two tokens: the mod's (answers to permission questions and tool results) and agy's (the MCP server only), so agy can
// never answer its own permission questions.
const token = crypto.randomBytes(24).toString("hex");
const agyToken = crypto.randomBytes(24).toString("hex");
const waiting = new Map(); // permission id -> resolve(allow)
const toolResults = new Map(); // tool call id -> resolve(MCP result)
let toolCalls = 0;
const readBody = (q, max) => new Promise((resolve, reject) => {
  let body = "";
  q.on("data", (c) => { body += c; if (body.length > max) { q.destroy(); reject(new Error("too large")); } });
  q.on("end", () => resolve(body));
  q.on("error", reject);
});
const json = (s, status, value) => s.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
const server = http.createServer(async (q, s) => {
  try {
    if (q.method !== "POST") return s.writeHead(q.url === "/mcp" ? 405 : 404).end();
    if (q.url === "/mcp") {
      if (q.headers.authorization !== `Bearer ${agyToken}`) return s.writeHead(401).end();
      const msg = JSON.parse(await readBody(q, 2_000_000));
      if (msg.id === undefined) return s.writeHead(202).end();
      const answer = (result) => json(s, 200, { jsonrpc: "2.0", id: msg.id, result });
      if (msg.method === "initialize") return answer(mcpInitialize(msg.params));
      if (msg.method === "tools/list") return answer({ tools: MCP_TOOLS });
      if (msg.method === "tools/call") {
        const id = ++toolCalls;
        const result = await new Promise((resolve) => {
          toolResults.set(id, resolve);
          out({ t: "mcp", id, tool: String(msg.params?.name ?? ""), args: msg.params?.arguments ?? {} });
        });
        return answer(result);
      }
      return json(s, 200, { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `${msg.method} is not supported` } });
    }
    if (q.headers.authorization !== `Bearer ${token}`) return s.writeHead(403).end();
    if (q.url === "/answer") {
      const { id, allow } = JSON.parse(await readBody(q, 10_000));
      const resolve = waiting.get(id);
      if (!resolve) return s.writeHead(404).end();
      waiting.delete(id);
      resolve(allow === true);
      return s.writeHead(204).end();
    }
    if (q.url === "/tool-result") {
      const { id, result } = JSON.parse(await readBody(q, 5_000_000));
      const resolve = toolResults.get(id);
      if (!resolve) return s.writeHead(404).end();
      toolResults.delete(id);
      resolve(result);
      return s.writeHead(204).end();
    }
    s.writeHead(404).end();
  } catch {
    if (!s.headersSent) s.writeHead(400).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
out({ t: "ready", port: server.address().port, token });

// --- agy acp ---
const agy = spawn("agy", ["acp", ...(req.turbo === true ? ["--dangerously-skip-permissions"] : [])], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
let stderr = "";
agy.stderr.on("data", (d) => { stderr = (stderr + d).slice(-1000); });
agy.on("error", (e) => fail(`agy could not start: ${e.message}`));
let sent = false;
let finished = false;
agy.on("exit", (code) => { if (!finished) fail(`agy exited (${code})${sent ? "" : " before the prompt"}: ${stderr.trim().slice(-300)}`); });

let nid = 0;
let buffer = "";
const pending = new Map();
const send = (o) => agy.stdin.write(`${JSON.stringify(o)}\n`);
const call = (method, params) => new Promise((resolve, reject) => {
  const id = ++nid;
  pending.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message ?? JSON.stringify(m.error)}`)) : resolve(m.result)));
  send({ jsonrpc: "2.0", id, method, params });
});
let permissions = 0;
agy.stdout.on("data", async (d) => {
  buffer += d;
  let i;
  while ((i = buffer.indexOf("\n")) >= 0) {
    const text = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    if (!text.trim()) continue;
    let m;
    try { m = JSON.parse(text); } catch { continue; }
    if (m.id !== undefined && !m.method) {
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    } else if (m.method === "session/update") {
      // Layer 1: ACP updates become agy-mode's events; the mod turns them into Claude Code's output (layer 2).
      for (const event of acpEvents(m.params?.update)) out(event);
      for (const edit of editLines(m.params?.update)) out(edit);
    } else if (m.method === "session/request_permission") {
      const id = ++permissions;
      const allow = await new Promise((resolve) => {
        waiting.set(id, resolve);
        out(permissionLine(id, m.params));
      });
      send({ jsonrpc: "2.0", id: m.id, result: permissionOutcome(m.params?.options, allow) });
    } else if (m.id !== undefined) {
      // fs/terminal requests: this client offers neither
      send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "not supported by this client" } });
    }
  }
});

try {
  const init = await call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  const imagesOk = init?.agentCapabilities?.promptCapabilities?.image === true;
  // Claude Code's MCP tools, through the mod (agy reaches them as mcp_claude_claude_tools / mcp_claude_claude_tool_call).
  const mcpServers = req.mcp === false ? [] : [{ type: "http", name: "claude", url: `http://127.0.0.1:${server.address().port}/mcp`, headers: [{ name: "Authorization", value: `Bearer ${agyToken}` }] }];
  let sessionId = req.conversation;
  let models;
  if (sessionId) {
    const resumed = await call("session/resume", { sessionId, cwd: process.cwd(), mcpServers });
    models = resumed?.models;
  } else {
    const created = await call("session/new", { cwd: process.cwd(), mcpServers });
    sessionId = created.sessionId;
    models = created.models;
  }
  out({ t: "session", id: sessionId });
  const known = models?.availableModels?.map((m) => m.modelId);
  if (known?.length && !known.includes(req.model)) throw new Error(`model ${req.model} is not offered (${known.filter((id) => id.startsWith("gemini")).join(", ")})`);
  // The mode the mod derived from Claude Code's (default asks before commands and edits as agy's settings say); each
  // ask comes to the mod.
  await call("session/set_mode", { sessionId, modeId: ["default", "accept-edits", "auto", "plan"].includes(req.mode) ? req.mode : "default" });
  await call("session/set_model", { sessionId, modelId: req.model });
  if (req.images?.length && !imagesOk) throw new Error("agy takes no images over ACP");
  out({ t: "sent" });
  sent = true;
  const result = await call("session/prompt", { sessionId, prompt: promptBlocks(req.prompt, req.images, imagesOk) });
  finished = true;
  out({ t: "done", stopReason: result?.stopReason ?? "end_turn" });
} catch (error) {
  finished = true;
  out({ t: "error", message: String(error?.message ?? error).slice(0, 400) });
}
// Let agy write its state before the next turn resumes it.
agy.stdin.end();
const exited = await Promise.race([new Promise((r) => agy.once("exit", () => r(true))), new Promise((r) => setTimeout(() => r(false), 5000))]);
if (!exited) agy.kill();
server.close();
process.exit(0);
