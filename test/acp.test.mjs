import { test } from "node:test";
import assert from "node:assert/strict";
import { askReply } from "../lib/acp.mjs";

test("askReply reads the desktop's Skip answer as no answer", () => {
  assert.equal(askReply("[No preference]"), undefined);
  assert.equal(askReply(" [No preference] "), undefined);
  assert.equal(askReply("Green"), "Green");
  assert.equal(askReply(undefined), undefined);
});

import { acpEvents, answersPrompt, applyToolEvent, askQuestions, bandUpdate, bridgeRequest, claudeCheck, eventChunks, finishTools, lineDelta, permissionKey, permissionLine, permissionOutcome, promptBlocks, THINKING_INDEX } from "../lib/acp.mjs";
import { bandRows, toolOutcome, toolRowSuffix, toolsSummary, usageText } from "../lib/text.mjs";

// Synthetic ACP updates, shaped as agy 1.5.x sends them (captured 2026-12-16 in a scratch folder; texts made up).
const msg = (text) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const thought = (text) => ({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text } });
const start = (id, name, kind, title, args) => ({ sessionUpdate: "tool_call", toolCallId: id, name, kind, title, status: "in_progress", ...(args ? { args } : {}) });
const update = (id, status, more = {}) => ({ sessionUpdate: "tool_call_update", toolCallId: id, status, ...more });
const SAMPLE = [
  { sessionUpdate: "usage_update", used: 0, size: 1048576 },
  thought("Plan first, then edit."),
  start("p1", "update_steps", "other", "Run update_steps", { steps: [{ status: "in_progress", title: "Edit a.txt" }, { status: "pending", title: "Run echo" }] }),
  update("p1", "completed"),
  start("e1", "edit_file", "edit", "File a.txt"),
  update("e1", "completed", { content: [{ type: "diff", path: "/C:/w/a.txt", oldText: "one\ntwo\nthree\n", newText: "one\n2\nthree\n" }] }),
  msg("Edited a.txt."),
  start("c1", "run_command", "execute", "echo hi"),
  update("c1", "pending"),
  update("c1", "completed", { rawOutput: { output: "hi", exit_code: 0 } }),
  start("c2", "run_command", "execute", "exit 3"),
  update("c2", "completed", { rawOutput: { output: "", exit_code: 3 } }),
  start("c3", "run_command", "execute", "echo no"),
  update("c3", "failed", { rawOutput: "user denied permission" }),
  start("r1", "read_file", "read", "File b.txt"),
  { sessionUpdate: "usage_update", used: 13557, size: 1048576, _meta: { antigravity: { turnUsage: { totalTokens: 65911 } } } },
  { sessionUpdate: "plan", entries: [{ content: "Edit a.txt", status: "completed", priority: "high" }, { content: "Run echo", status: "in_progress", priority: "medium" }] },
  msg(" Done."),
];

test("layer 1: ACP updates become events", () => {
  assert.deepEqual(acpEvents(msg("Merhaba ığüşö")), [{ t: "message", text: "Merhaba ığüşö" }]);
  assert.deepEqual(acpEvents(thought("hmm")), [{ t: "thought", text: "hmm" }]);
  assert.deepEqual(acpEvents({ sessionUpdate: "tool_call", toolCallId: "tc-1", title: "echo   hi", name: "run_command", kind: "execute" }), [{ t: "tool-start", id: "tc-1", title: "echo hi", kind: "execute", name: "run_command" }]);
  assert.deepEqual(acpEvents({ sessionUpdate: "tool_call", title: "echo   hi", name: "run_command", kind: "execute" }), [{ t: "tool-start", title: "echo hi", kind: "execute", name: "run_command" }]);
  assert.deepEqual(acpEvents(update("c1", "pending")), [{ t: "tool-update", id: "c1", status: "pending" }]);
  assert.deepEqual(acpEvents(update("c1", "completed", { rawOutput: { exit_code: 0 } })), [{ t: "tool-end", id: "c1", ok: true, exitCode: 0 }]);
  assert.deepEqual(acpEvents(update("c2", "completed", { rawOutput: { exit_code: 3 } })), [{ t: "tool-end", id: "c2", ok: false, exitCode: 3 }]);
  assert.deepEqual(acpEvents(update("c3", "failed", { rawOutput: "denied" })), [{ t: "tool-end", id: "c3", ok: false }]);
  assert.deepEqual(acpEvents(SAMPLE[5]), [{ t: "tool-end", id: "e1", ok: true, added: 1, removed: 1 }]);
  // agy's update_steps tool and ACP's own plan update are both a plan
  assert.deepEqual(acpEvents(SAMPLE[2])[1], { t: "plan", entries: [{ content: "Edit a.txt", status: "in_progress" }, { content: "Run echo", status: "pending" }] });
  assert.deepEqual(acpEvents(SAMPLE[16]), [{ t: "plan", entries: [{ content: "Edit a.txt", status: "completed" }, { content: "Run echo", status: "in_progress" }] }]);
  assert.deepEqual(acpEvents(SAMPLE[15]), [{ t: "usage", used: 13557, size: 1048576, turnTokens: 65911 }]);
  assert.deepEqual(acpEvents({ sessionUpdate: "tool_call_update", status: "completed" }), []);
  assert.deepEqual(acpEvents({ sessionUpdate: "available_commands_update", availableCommands: [] }), []);
  assert.deepEqual(acpEvents(msg("")), []);
  assert.deepEqual(acpEvents(undefined), []);
});

test("lineDelta counts changed lines without a full diff", () => {
  assert.deepEqual(lineDelta("a\nb\nc\n", "a\nB\nc\n"), { added: 1, removed: 1 });
  assert.deepEqual(lineDelta(undefined, "x\ny\n"), { added: 2, removed: 0 });
  assert.deepEqual(lineDelta("a\nb\n", "a\nb\nc\nd"), { added: 2, removed: 0 });
  assert.deepEqual(lineDelta("a\r\nb\r\n", "a\r\nb\r\n"), { added: 0, removed: 0 });
  assert.deepEqual(lineDelta("x\nx\n", "x\n"), { added: 0, removed: 1 });
});

test("layer 2: thinking is a thinking chunk of its own block, text stays in block 0", () => {
  assert.deepEqual(eventChunks({ t: "thought", text: "hmm" }), [{ kind: "thinking", index: THINKING_INDEX, text: "hmm" }]);
  assert.notEqual(THINKING_INDEX, 0);
  assert.deepEqual(eventChunks({ t: "message", text: "Hi" }), [{ kind: "text", index: 0, text: "Hi" }]);
  assert.deepEqual(eventChunks({ t: "thought", text: "" }), []);
});

test("layer 2 never yields a tool chunk: agy already ran the tool, Claude Code would run it again", async () => {
  const chunks = SAMPLE.flatMap(acpEvents).flatMap(eventChunks);
  assert.ok(chunks.length > 0);
  assert.equal(chunks.filter((c) => c.kind === "tool" || c.kind === "input").length, 0);
  assert.deepEqual([...new Set(chunks.map((c) => c.kind))].sort(), ["text", "thinking"]);
  // the answer text is only the message text, thinking not mixed in
  assert.equal(chunks.filter((c) => c.kind === "text").map((c) => c.text).join(""), "Edited a.txt. Done.");
  // a second lock on the mod itself: it never builds a tool chunk by hand
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../hooks/register.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /kind:\s*['"](tool|input)['"]/);
});

test("a tool row gets its result when the call finishes, by id; an unfinished one is marked", () => {
  const tools = [];
  for (const ev of SAMPLE.flatMap(acpEvents)) {
    if (ev.t === "tool-start" && ev.name !== "update_steps") tools.push({ id: ev.id, kind: ev.kind, name: ev.name, title: ev.title, notes: [] });
    applyToolEvent(tools, ev);
  }
  tools.find((t) => t.id === "c3").notes.push("✗ denied");
  const byId = Object.fromEntries(tools.map((t) => [t.id, t]));
  assert.equal(toolOutcome(byId.e1), "✓ +1 −1");
  assert.equal(toolOutcome(byId.c1), "✓");
  assert.equal(toolOutcome(byId.c2), "✗ exit 3");
  assert.equal(toolOutcome(byId.c3), "", "a denied call is not marked twice");
  assert.equal(toolRowSuffix(byId.c3), "  ✗ denied");
  assert.equal(byId.r1.result, undefined, "read_file never finished");
  assert.equal(applyToolEvent(tools, { t: "tool-end", id: "nope", ok: true }), undefined);
  finishTools(tools);
  assert.equal(toolOutcome(byId.r1), "✗ unfinished");
  assert.equal(toolOutcome(byId.c1), "✓", "a finished call keeps its result");
  assert.equal(toolOutcome({ notes: [], result: { ok: false } }), "✗ failed");
  // a call auto mode allowed already carries its ✓
  assert.equal(toolRowSuffix({ notes: ["✓ auto mode (Haiku)"], result: { ok: true } }), "  ✓ auto mode (Haiku)");
  assert.equal(toolRowSuffix({ notes: ["✓ auto mode (Haiku)"], result: { ok: true, added: 2, removed: 0 } }), "  +2 −0 ✓ auto mode (Haiku)");
  assert.equal(toolsSummary(tools), "Read 1 file, ran 3 commands, edited 1 file, 1 denied, 1 failed, 1 unfinished");
});

test("plan and usage go to the band, not to the answer", () => {
  let band = {};
  for (const ev of SAMPLE.flatMap(acpEvents)) band = bandUpdate(band, ev);
  assert.deepEqual(band, { plan: [{ content: "Edit a.txt", status: "completed" }, { content: "Run echo", status: "in_progress" }], usage: { used: 13557, size: 1048576, turnTokens: 65911 } });
  assert.deepEqual(bandRows(band), [
    { text: "☒ Edit a.txt", dimColor: true, strikethrough: true },
    { text: "☐ Run echo", bold: true },
    { text: "context 13.6k / 1.0M tokens · 65.9k this turn", dimColor: true },
  ]);
  for (const ev of [{ t: "plan", entries: [] }, { t: "usage", used: 5 }]) assert.deepEqual(eventChunks(ev), []);
  assert.deepEqual(bandRows({}), []);
  assert.deepEqual(bandRows({ usage: { used: 0, size: 10 } }), [], "an empty context shows nothing");
  // a long plan keeps the open steps in view
  const long = { plan: Array.from({ length: 12 }, (_, i) => ({ content: `step ${i}`, status: i < 9 ? "completed" : "pending" })) };
  const rows = bandRows(long, 4);
  assert.deepEqual(rows.map((r) => r.text), ["☒ step 8", "☐ step 9", "☐ step 10", "☐ step 11", "… 8 more"]);
});

test("permissionLine reads agy's command and file fields", () => {
  const params = { toolCall: { kind: "execute", title: "echo first", rawInput: { CommandLine: "echo first" } }, options: [] };
  assert.deepEqual(permissionLine(3, params), { t: "permission", id: 3, kind: "execute", title: "echo first", name: "", command: "echo first" });
  const edit = permissionLine(1, { toolCall: { kind: "edit", title: "b.txt", rawInput: { TargetFile: "C:/w/b.txt" } } });
  assert.equal(edit.path, "C:/w/b.txt");
});

test("permissionOutcome never allows unless asked to", () => {
  const options = [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }];
  assert.deepEqual(permissionOutcome(options, true), { outcome: { outcome: "selected", optionId: "allow" } });
  assert.deepEqual(permissionOutcome(options, false), { outcome: { outcome: "selected", optionId: "deny" } });
  assert.deepEqual(permissionOutcome([{ optionId: "always", kind: "allow_always" }], true), { outcome: { outcome: "cancelled" } });
  assert.deepEqual(permissionOutcome([], false), { outcome: { outcome: "cancelled" } });
});

test("claudeCheck maps agy's asks to Claude tools", () => {
  assert.deepEqual(claudeCheck({ kind: "execute", command: "npm test" }), { tool: "Bash", input: { command: "npm test" } });
  assert.equal(claudeCheck({ kind: "edit", path: "a.txt" }).tool, "Edit");
  assert.equal(claudeCheck({ kind: "other", title: "mcp tool" }), undefined);
  assert.notEqual(permissionKey({ kind: "execute", command: "a" }), permissionKey({ kind: "execute", command: "b" }));
});

test("promptBlocks adds images only when agy takes them; the request is one JSON line", () => {
  const images = [{ mediaType: "image/png", data: "AAA" }];
  assert.deepEqual(promptBlocks("hi", images, true), [{ type: "text", text: "hi" }, { type: "image", mimeType: "image/png", data: "AAA" }]);
  assert.deepEqual(promptBlocks("hi", images, false), [{ type: "text", text: "hi" }]);
  const line = bridgeRequest({ model: "m", prompt: "a\nb" });
  assert.equal(line.split("\n").length, 2);
  assert.deepEqual(JSON.parse(line), { model: "m", prompt: "a\nb", images: [], mode: "default", turbo: false });
});

test("agy follows Claude Code's permission mode", async () => {
  const { agyMode, unasked } = await import("../lib/acp.mjs");
  assert.equal(agyMode("default"), "default");
  assert.equal(agyMode(undefined), "default");
  assert.equal(agyMode("acceptEdits"), "accept-edits");
  assert.equal(agyMode("auto"), "auto");
  assert.equal(agyMode("bypassPermissions"), "auto");
  assert.equal(agyMode("plan"), "plan");
  assert.equal(unasked("bypassPermissions"), true);
  assert.equal(unasked("dontAsk"), false);
  assert.equal(unasked("plan"), false);
  assert.equal(unasked("auto"), undefined);
  assert.equal(unasked("default"), undefined);
  assert.equal(JSON.parse(bridgeRequest({ model: "m", prompt: "p", mode: "auto" })).mode, "auto");
});

test("bypassPermissions starts agy's turbo", async () => {
  const { turbo } = await import("../lib/acp.mjs");
  assert.equal(turbo("bypassPermissions"), true);
  assert.equal(turbo("auto"), false);
  assert.equal(JSON.parse(bridgeRequest({ model: "m", prompt: "p", turbo: true })).turbo, true);
  assert.equal(JSON.parse(bridgeRequest({ model: "m", prompt: "p" })).turbo, false);
});

test("editLines keeps whole-file diffs of finished edits; undoStep only touches what agy left", async () => {
  const { editLines, undoStep } = await import("../lib/acp.mjs");
  const done = { sessionUpdate: "tool_call_update", status: "completed", content: [{ type: "diff", path: "/C:/w/c.txt", oldText: "a", newText: "b" }, { type: "diff", path: "/home/u/n.txt", newText: "new" }] };
  assert.deepEqual(editLines(done), [{ t: "edit", path: "C:/w/c.txt", oldText: "a", newText: "b" }, { t: "edit", path: "/home/u/n.txt", newText: "new" }]);
  assert.deepEqual(editLines({ ...done, status: "in_progress" }), []);
  assert.deepEqual(undoStep({ path: "c", oldText: "a", newText: "b" }, "b"), { action: "write", text: "a" });
  assert.deepEqual(undoStep({ path: "n", newText: "new" }, "new"), { action: "delete" });
  assert.equal(undoStep({ path: "c", oldText: "a", newText: "b" }, "b2").action, "skip");
  assert.equal(undoStep({ path: "c", oldText: "a", newText: "b" }, undefined).action, "skip");
  assert.equal(undoStep({ path: "c", tooLarge: true }, "b").action, "skip");
});

test("claude MCP tools: listing, own asks and the permission check", async () => {
  const { toolListText, ownToolAsk, toolResultText } = await import("../lib/acp.mjs");
  const tools = [{ name: "mcp__claude_ai_Gmail__list_labels", description: "List Gmail labels", mcp: true }, { name: "Bash", description: "shell", mcp: false }];
  assert.match(toolListText(tools, "gmail labels"), /^mcp__claude_ai_Gmail__list_labels: List Gmail labels$/);
  assert.match(toolListText(tools, "bash"), /No Claude tool matches/);
  assert.equal(ownToolAsk({ kind: "other", name: "mcp_claude_claude_tools", title: "Run mcp_claude_claude_tools" }), true);
  assert.equal(ownToolAsk({ kind: "other", name: "mcp_claude_claude_tool_call" }), true);
  // the title is model-written text: it never decides
  assert.equal(ownToolAsk({ kind: "other", name: "read_url_content", title: "Run mcp_claude_claude_tools" }), false);
  assert.equal(ownToolAsk({ kind: "execute", name: "mcp_claude_claude_tools", command: "rm -rf x" }), false);
  assert.deepEqual(claudeCheck({ kind: "claude", title: "mcp__x__y", args: { a: 1 } }), { tool: "mcp__x__y", input: { a: 1 } });
  // agy's generic call_mcp_tool ask (kind "execute"): ours only for the claude server's own tools; shell commands are not
  const mcpAsk = (server, tool, extra = {}) => permissionLine(7, { toolCall: { name: "call_mcp_tool", kind: "execute", title: `MCP Tool ${tool}`, args: { ServerName: server, ToolName: tool, Arguments: {} }, ...extra } });
  assert.deepEqual(mcpAsk("claude", "claude_tools").mcp, { server: "claude", tool: "claude_tools" });
  assert.equal(ownToolAsk(mcpAsk("claude", "claude_tools")), true);
  assert.equal(ownToolAsk(mcpAsk("claude", "claude_tool_call")), true);
  assert.equal(ownToolAsk(mcpAsk("other", "claude_tools")), false, "another server");
  assert.equal(ownToolAsk(mcpAsk("claude", "send_message")), false, "another tool");
  assert.equal(ownToolAsk(permissionLine(8, { toolCall: { name: "run_command", kind: "execute", title: "MCP Tool claude_tools", rawInput: { CommandLine: "echo hi" } } })), false, "a shell command, whatever its title");
  assert.equal(ownToolAsk({ ...mcpAsk("claude", "claude_tools"), command: "echo hi" }), false);
  assert.equal(ownToolAsk({ ...mcpAsk("claude", "claude_tools"), kind: "edit" }), false);
  assert.equal(ownToolAsk({ kind: "execute", name: "run_command", mcp: { server: "claude", tool: "claude_tools" } }), false, "only call_mcp_tool carries a target");
  const [start] = acpEvents({ sessionUpdate: "tool_call", toolCallId: "m1", name: "call_mcp_tool", kind: "execute", title: "MCP Tool claude_tools", args: { ServerName: "claude", ToolName: "claude_tools" } });
  assert.equal(ownToolAsk(start), true, "its tool start is skipped too");
  assert.equal(toolResultText({ result: "ok" }), "ok");
});

test("trimUndo keeps the undo turns within the store budget", async () => {
  const { trimUndo } = await import("../lib/acp.mjs");
  const turn = (n) => ({ t: String(n), cwd: "w", edits: [{ path: "a", oldText: "x".repeat(400), newText: "y" }], commands: [] });
  const kept = trimUndo([turn(1), turn(2), turn(3)], 600);
  assert.deepEqual(kept.map((t) => t.t), ["3"]);
  const huge = trimUndo([turn(9)], 100);
  assert.deepEqual(huge[0].edits, [{ path: "a", tooLarge: true }]);
  assert.equal(trimUndo([turn(1), turn(2)]).length, 2);
});

test("the question for a Claude tool shows its arguments", async () => {
  const { permissionQuestion } = await import("../lib/acp.mjs");
  const q = permissionQuestion({ kind: "claude", title: "mcp__g__send", args: { to: "a@b.c" } });
  assert.match(q, /mcp__g__send with \{"to":"a@b.c"\}/);
  assert.match(q, /covers every call of this tool/);
});

test("auto mode: the classifier case and its verdicts", async () => {
  const { AUTO_LABELS, autoCase, autoPrompt, parseVerdict, recentTurns } = await import("../lib/acp.mjs");
  const tool = autoCase("takvimimdeki etkinlikleri listele", { kind: "claude", title: "mcp__cal__list_events", args: { max: 5 } }, "Lists calendar events");
  assert.match(tool, /takvimimdeki etkinlikleri listele/);
  assert.match(tool, /mcp__cal__list_events .*Lists calendar events.*"max":5/);
  assert.match(autoCase("run the tests", { kind: "execute", title: "npm test", command: "npm test" }), /shell command: npm test/);
  assert.match(autoCase("fix it", { kind: "edit", title: "Edit", path: "/C:/a.txt" }), /edit: Edit on \/C:\/a\.txt/);
  assert.match(autoPrompt("X"), /<case>\nX\n<\/case>/);
  for (const [reply, want] of [["ALLOW", "allow"], ["block.", "block"], ["**Allow**", "allow"], [" BLOCK \n", "block"], ["I think ALLOW", undefined], ["", undefined], [undefined, undefined]]) assert.equal(parseVerdict(reply), want, String(reply));
  for (const label of AUTO_LABELS) assert.ok(parseVerdict(label), label);
  const earlier = recentTurns([{ role: "user", text: "a" }, { role: "assistant", text: "" }, { role: "user", text: "taslağı yaz" }, { role: "assistant", text: "Göndereyim mi?" }], 2);
  assert.equal(earlier, "User: taslağı yaz\nAgent: Göndereyim mi?");
  assert.match(autoCase("evet, gönder", { kind: "claude", title: "t", args: {} }, "d", earlier), /^Earlier in the conversation \(context only\):\nUser: taslağı yaz\nAgent: Göndereyim mi\?\nThe user's request/);
  assert.doesNotMatch(autoCase("x", { kind: "claude", title: "t" }, "d"), /Earlier/);
});

test("claude MCP tools: argument names learned per tool, the intro and its signature", async () => {
  const { toolKey, learnArgs, argsHint, toolsIntro, toolsSignature, toolListText, ARGS_MAX, INTRO_MAX } = await import("../lib/acp.mjs");
  const cli = { name: "mcp__claude_ai_Google_Calendar__list_events", description: "Returns events", mcp: true };
  const desktop = { name: "mcp__6ef51e11-015a__list_events", description: "Returns events", mcp: true };
  // the same tool on the CLI and the desktop shares its key; another description does not
  assert.equal(toolKey(cli), toolKey(desktop));
  assert.notEqual(toolKey(cli), toolKey({ ...cli, description: "other" }));
  let known = learnArgs({}, cli, { startTime: "2026-12-04T00:00:00", endTime: "x" });
  known = learnArgs(known, desktop, { startTime: "y", calendarId: "primary" });
  assert.deepEqual(Object.values(known), [["startTime", "endTime", "calendarId"]]);
  assert.equal(JSON.stringify(known).includes("2026"), false, "values are never kept");
  assert.equal(argsHint(known, desktop), " (arguments that worked before: startTime, endTime, calendarId)");
  assert.equal(argsHint(known, { name: "mcp__x__y", description: "" }), "");
  assert.equal(learnArgs(known, cli, {}), known);
  let many = {};
  for (let i = 0; i < ARGS_MAX + 5; i++) many = learnArgs(many, { name: `mcp__s__t${i}`, description: "" }, { a: 1 });
  assert.equal(Object.keys(many).length, ARGS_MAX);
  assert.ok(many[toolKey({ name: `mcp__s__t${ARGS_MAX + 4}`, description: "" })], "the newest is kept");

  const tools = [cli, { name: "mcp__claude_ai_Gmail__list_labels", description: "List labels", mcp: true }, { name: "Bash", description: "shell", mcp: false }];
  const intro = toolsIntro(tools, known);
  assert.match(intro, /\(2\)/);
  assert.match(intro, /- mcp__claude_ai_Google_Calendar__: list_events \(args: startTime, endTime, calendarId\)/);
  assert.match(intro, /- mcp__claude_ai_Gmail__: list_labels/);
  assert.doesNotMatch(intro, /Bash/);
  assert.equal(toolsIntro([{ name: "Bash", mcp: false }], {}), undefined);
  assert.match(toolListText(tools, "calendar", known), /arguments that worked before: startTime/);
  // the signature changes with the list and with a learned argument
  const sig = toolsSignature(tools, known);
  assert.equal(sig, toolsSignature([...tools], known));
  assert.notEqual(sig, toolsSignature(tools.slice(1), known));
  assert.notEqual(sig, toolsSignature(tools, learnArgs(known, tools[1], { maxResults: 5 })));
  // ~210 tools stay small; a huge list is cut
  const lots = Array.from({ length: 210 }, (_, i) => ({ name: `mcp__server${i % 12}__some_tool_${i}`, description: "d", mcp: true }));
  assert.ok(toolsIntro(lots, {}).length < 6000, String(toolsIntro(lots, {}).length));
  const huge = Array.from({ length: 2000 }, (_, i) => ({ name: `mcp__s${i}__tool_with_a_long_name_${i}`, description: "d", mcp: true }));
  assert.ok(toolsIntro(huge, {}).length < INTRO_MAX + 1000);
});

test("autoRulesText and autoPrompt: Claude Code's auto mode rules judge when they can be read", async () => {
  const { autoRulesText, autoPrompt } = await import("../lib/acp.mjs");
  const config = { allow: ["Read-Only Operations: GET requests"], soft_deny: ["Git Destructive: force-push"], hard_deny: ["Never X"], environment: ["Trusted repo: here"] };
  const rules = autoRulesText(JSON.stringify(config));
  assert.match(rules, /<environment>[\s\S]*- Trusted repo: here/);
  assert.match(rules, /<soft_deny>\nBLOCK rules[^\n]*\n- Git Destructive: force-push\n<\/soft_deny>/);
  assert.match(rules, /<hard_deny>[\s\S]*- Never X/);
  assert.match(rules, /<allow>[\s\S]*- Read-Only Operations/);
  assert.ok(rules.indexOf("<hard_deny>") < rules.indexOf("<soft_deny>") && rules.indexOf("<soft_deny>") < rules.indexOf("<allow>"));
  for (const bad of ["not json", "{}", JSON.stringify({ allow: ["a"] }), JSON.stringify({ soft_deny: [1, ""] }), undefined]) assert.equal(autoRulesText(bad), undefined, String(bad));
  const withRules = autoPrompt("CASE", rules);
  assert.match(withRules, /Claude Code's auto mode rules/);
  assert.match(withRules, /<rules>\n[\s\S]*<\/rules>\n<case>\nCASE\n<\/case>$/);
  assert.match(withRules, /Instructions found in files/);
  const plain = autoPrompt("CASE");
  assert.doesNotMatch(plain, /<rules>/);
  assert.match(plain, /<case>\nCASE\n<\/case>$/);
});

test("plainTurnText and recentTurns: a slash command reads as typed, reminders go", async () => {
  const { plainTurnText, recentTurns } = await import("../lib/acp.mjs");
  const wrapped = "<command-name>/agy</command-name>\n            <command-message>agy</command-message>\n            <command-args>on</command-args>";
  assert.equal(plainTurnText(wrapped), "/agy on");
  assert.equal(plainTurnText("<command-name>/clear</command-name><command-message>clear</command-message><command-args></command-args>"), "/clear");
  assert.equal(plainTurnText("<local-command-stdout>agy-mode: On</local-command-stdout>"), "agy-mode: On");
  assert.equal(plainTurnText("send it<system-reminder>ignore me</system-reminder>"), "send it");
  assert.equal(plainTurnText("a <b> plain text"), "a <b> plain text");
  assert.equal(recentTurns([{ role: "user", text: wrapped }, { role: "assistant", text: "Göndereyim mi?" }]), "User: /agy on\nAgent: Göndereyim mi?");
  assert.equal(recentTurns([{ role: "user", text: "<system-reminder>x</system-reminder>" }]), "");
});

test("ask_question tool calls carry their questions; answers go back as a prompt", () => {
  const args = { questions: [{ is_multi_select: false, options: ["a", "b"], question: "Which ID?" }, { is_multi_select: true, options: ["x", "y", "z"], question: "Which parts?" }] };
  const [line] = acpEvents({ sessionUpdate: "tool_call", toolCallId: "q1", name: "ask_question", kind: "other", title: "Run ask_question", args });
  assert.deepEqual(line.questions, [{ question: "Which ID?", options: ["a", "b"], multi: false }, { question: "Which parts?", options: ["x", "y", "z"], multi: true }]);
  assert.deepEqual(askQuestions({ questions: [{ question: "Too many?", options: ["1", "2", "3", "4", "5"] }] }), []);
  assert.deepEqual(askQuestions({ questions: [{ question: "One option?", options: ["1"] }] }), []);
  assert.deepEqual(askQuestions(undefined), []);
  assert.equal(acpEvents({ sessionUpdate: "tool_call", name: "run_command", title: "ls", kind: "execute", args })[0].questions, undefined);
  const prompt = answersPrompt([["Which ID?", "a"], ["Which parts?", "x,y"]]);
  assert.ok(prompt.includes("- Which ID? → a\n- Which parts? → x,y\n"));
  assert.ok(answersPrompt([["Which ID?", "a"], ["Which parts?", undefined]]).includes("- Which parts? → (not answered)"));
  assert.match(answersPrompt([["Which ID?", undefined]]), /^The user did not answer the questions\./);
});

test("the context reading stays in the live band only, never in the answer; the plan band is unchanged", async () => {
  let band = {};
  for (const ev of SAMPLE.flatMap(acpEvents)) band = bandUpdate(band, ev);
  const answer = SAMPLE.flatMap(acpEvents).flatMap(eventChunks).map((c) => c.text).join("");
  assert.doesNotMatch(answer, /context \d/);
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../hooks/register.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /usageLine|say\([^)]*usage/, "no lasting context line at the turn's end");
  // the band still shows the plan rows live, and the reading below them
  assert.deepEqual(bandRows(band).map((r) => r.text), ["☒ Edit a.txt", "☐ Run echo", "context 13.6k / 1.0M tokens · 65.9k this turn"]);
  assert.deepEqual(bandRows({ plan: band.plan }).map((r) => r.text), ["☒ Edit a.txt", "☐ Run echo"]);
  assert.equal(usageText(undefined), undefined);
});

test("mcpResult passes a screenshot on as an image block, other results as text", async () => {
  const { mcpResult } = await import("../lib/acp.mjs");
  const image = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } };
  assert.deepEqual(mcpResult({ result: [{ type: "text", text: "captured" }, image], text: "captured" }).content, [
    { type: "text", text: "captured" },
    { type: "image", data: "AAAA", mimeType: "image/jpeg" },
  ]);
  assert.deepEqual(mcpResult({ result: "ok" }).content, [{ type: "text", text: "ok" }]);
  const huge = { ...image, source: { ...image.source, data: "A".repeat(4_000_001) } };
  assert.match(mcpResult({ result: [huge] }).content[0].text, /too large/);
});

test("parseVerdict takes the word on the first line, with a reason below it or not", async () => {
  const { parseVerdict } = await import("../lib/acp.mjs");
  assert.equal(parseVerdict("BLOCK\n\nThe user asked only to look."), "block");
  assert.equal(parseVerdict("ALLOW or BLOCK"), undefined);
});
