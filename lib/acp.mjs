// The ACP path (`agy acp`, JSON-RPC over stdio), pure parts shared by the bridge (bridge/acp.mjs, run by Node) and the
// mod (hooks/register.ts). No Node modules here: the mod's environment has none.
//
// The bridge speaks to the mod in NDJSON lines on its stdout, one object each, `t` naming the kind:
//   { t: "ready", port, token }        its HTTP server for answers (127.0.0.1 only, token on every request)
//   { t: "session", id }               the conversation (the same id `agy --conversation` takes)
//   { t: "sent" }                      session/prompt went out: from here on nothing may be run again
//   { t: "text", text }                answer text
//   { t: "tool", title }               a tool agy started
//   { t: "permission", id, kind, title, command?, path? }   agy asks; the mod answers POST /answer { id, allow }
//   { t: "done", stopReason }
//   { t: "error", message }

// The request the mod writes to the bridge's stdin (one line).
export const bridgeRequest = ({ conversation, model, prompt, images, mode, turbo }) =>
  `${JSON.stringify({ conversation, model, prompt, images: images ?? [], mode: mode ?? "default", turbo: turbo === true })}\n`;

// Claude Code's permission mode (Shift+Tab, --permission-mode) as agy's ACP session mode. bypassPermissions is not an
// ACP mode: it starts `agy acp --dangerously-skip-permissions` (agy's turbo, see `turbo`), which approves every request
// inside agy, so neither the mod nor Claude Code's deny rules see them.
export function agyMode(claudeMode) {
  return { acceptEdits: "accept-edits", auto: "auto", bypassPermissions: "auto", plan: "plan" }[claudeMode] ?? "default";
}

// What an ask that Claude Code's rules leave open gets without a question, by Claude Code's mode: allowed when
// permissions are bypassed, denied in dontAsk ("deny if not pre-approved") and plan (no execution); otherwise
// undefined, and the user is asked. A deny rule wins in every mode.
export const turbo = claudeMode => claudeMode === "bypassPermissions";

export function unasked(claudeMode) {
  if (claudeMode === "bypassPermissions") return true;
  if (claudeMode === "dontAsk" || claudeMode === "plan") return false;
  return undefined;
}

// A session/update notification as a bridge line, or undefined for what the mod does not show (thoughts, usage,
// progress of a tool already announced).
export function updateLine(update) {
  const u = update ?? {};
  if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text" && u.content.text) return { t: "text", text: u.content.text };
  if (u.sessionUpdate === "tool_call") return { t: "tool", title: toolTitle(u) };
  return undefined;
}

export function toolTitle(call) {
  const title = String(call?.title ?? call?.name ?? "tool").replace(/\s+/g, " ").trim();
  return title.length > 120 ? `${title.slice(0, 119)}…` : title;
}

// session/request_permission as a bridge line: what is asked, in the terms the mod checks against Claude's rules.
export function permissionLine(id, params) {
  const call = params?.toolCall ?? {};
  const input = call.rawInput ?? call.args ?? {};
  const command = input.CommandLine ?? input.command;
  const path = input.TargetFile ?? input.AbsolutePath ?? input.file_path ?? input.path ?? call.locations?.[0]?.path;
  return {
    t: "permission",
    id,
    kind: String(call.kind ?? "other"),
    title: toolTitle(call),
    ...(typeof command === "string" ? { command } : {}),
    ...(typeof path === "string" ? { path } : {}),
  };
}

// The answer to session/request_permission: the option of the wanted kind (allow_once / reject_once), else cancelled.
// The bridge never chooses allow by itself: `allow` comes from the mod, which asked the user or Claude's rules.
export function permissionOutcome(options, allow) {
  const want = allow ? /^allow_once$/ : /^reject_once$/;
  const option = (options ?? []).find(o => want.test(o?.kind)) ?? (allow ? undefined : (options ?? []).find(o => /^reject/.test(o?.kind)));
  return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
}

// The prompt as ACP content blocks: the text, then each screenshot as an image block when agy takes images.
export function promptBlocks(text, images, imagesOk) {
  const blocks = [{ type: "text", text }];
  if (imagesOk) for (const image of images ?? []) blocks.push({ type: "image", mimeType: image.mediaType, data: image.data });
  return blocks;
}

// A permission request as the Claude tool input `$.tool.check` judges by Claude Code's rules, or undefined when there
// is no Claude counterpart (the user is asked).
export function claudeCheck(line) {
  if (line?.kind === "execute" && line.command) return { tool: "Bash", input: { command: line.command } };
  if (line?.kind === "edit" && line.path) return { tool: "Edit", input: { file_path: line.path, old_string: "", new_string: "" } };
  if (line?.kind === "delete" && line.path) return { tool: "Bash", input: { command: `rm ${line.path}` } };
  return undefined;
}

// The question the user is asked, and the key an "allow for this session" answer is kept under.
export const permissionQuestion = line =>
  line.command ? `agy wants to run: ${line.command.slice(0, 300)}. Allow?` : `agy wants to use ${line.title}${line.path ? ` on ${line.path}` : ""}. Allow?`;
export const permissionKey = line => `${line.kind}\u0000${line.command ?? line.path ?? line.title}`;
export const ALLOW = "Allow";
export const ALLOW_SESSION = "Allow for this session";
export const DENY = "Deny";
