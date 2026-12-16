// Everything agy-mode shows: the command's messages, the label, the answer header and the log summary. Pure module.

// "gemini-4-neon" -> "Neon".
export const displayName = (model) => {
  const g = /^gemini-\d+-([a-z]+)$/.exec(model ?? "");
  return g ? `${g[1][0].toUpperCase()}${g[1].slice(1)}` : (model ?? "?");
};

const ICON = "🔷";

// Every Gemini model gets an icon and a theme color tied to its name, like auto-model-effort does for the Claude models:
// Hydrogen the lightest element (a drop, blue `ide`), Neon a glowing sign (orange `claude`, bold), Carbon the diamond
// (pink `bashBorder`, bold); the two strong ones are bold as Opus and Fable are. None of the colors is one auto-model-effort uses (green, blue-violet, amber, purple). Colors are theme keys, so they follow the light/dark theme.
const STYLES = {
  hydrogen: { icon: "💧", color: "ide" },
  neon: { icon: "🔆", color: "claude", bold: true },
  carbon: { icon: "💎", color: "bashBorder", bold: true },
};
export const modelStyle = (model) => STYLES[/hydrogen|neon|carbon/.exec(String(model ?? ""))?.[0]] ?? {};

// The style of the label: the last answering model's; none while off or before the first answer.
export const labelStyle = (mode, last) => (mode === "off" || !last ? {} : modelStyle(last.model));

// "high" -> "High". Shown only: requests and the log keep the lowercase effort.
const effortName = (effort) => (effort ? effort[0].toUpperCase() + effort.slice(1) : effort);

// The lasting label right of the prompt, only the model and effort like auto-model-effort's: nothing while off; before
// the first answer the mode.
export function label(mode, last) {
  if (mode === "off") return undefined;
  if (!last) return `${ICON} agy ${mode === "auto" ? "auto" : "on"}`;
  return `${modelStyle(last.model).icon ?? ICON} ${displayName(last.model)} · ${effortName(last.effort)}`;
}

// The full line (level, rating, mode), shown for a few seconds after each decision and then replaced by label().
export function labelDetail(mode, last) {
  if (mode === "off" || !last) return label(mode, last);
  const rating = last.level ? `${last.level}${last.score == null ? "" : ` ${last.score}`}` : undefined;
  return [label(mode, last), rating, mode === "auto" ? "agy auto" : "agy on"].filter(Boolean).join(" · ");
}

export const modeNotice = (mode) =>
  mode === "on"
    ? `${ICON} agy on · Gemini answers · /agy off to stop`
    : mode === "auto"
      ? `${ICON} agy auto · Claude answers, Gemini takes over when Claude gives no answer`
      : "agy off · Claude answers";

const windowName = (kind) => (kind === "five_hour" ? "5-hour" : kind === "seven_day" ? "weekly" : (kind ?? "usage"));

// A moment as local clock time, with the date when it is not today: "20:10" or "12-09 19:00".
export function untilText(ms, now) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date(now).toDateString() ? time : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}

// Shown when Claude gave no answer in /agy auto: down = claudeDownUntil(...). The exact form names the window and
// when Claude is tried again.
export const takeoverNotice = (down, now) =>
  down.exact
    ? `${ICON} Claude's ${windowName(down.kind)} limit is full · Gemini until ${untilText(down.until, now)} · Esc to cancel · /agy off`
    : `${ICON} Claude gave no answer · Gemini for a while · Esc to cancel · /agy off`;

// The /agy command: no argument toggles on/off, "on", "off", "auto", "log". Returns { mode, message, log? }.
// The message does not start with the plugin name: Claude Code prefixes command output with it.
export function agyCommand(args, mode) {
  const a = String(args ?? "").trim().toLowerCase();
  if (a === "log") return { mode, log: true };
  if (a === "usage") return { mode, usage: true };
  if (a === "undo") return { mode, undo: true };
  const next = a === "" ? (mode === "off" ? "on" : "off") : a === "on" || a === "off" || a === "auto" ? a : null;
  if (next === null) return { mode, message: `Unknown argument: "${a}". Usage: /agy [on|off|auto|undo|log|usage]` };
  const caveats =
    "agy follows Claude Code's permission mode: before a command (and an edit its own settings do not allow) it asks, and Claude Code's permission rules answer, else you are asked. Edits in the project folder usually go through without a question; they are outside /rewind, and /agy undo takes back its last turn's.";
  const message =
    next === "on"
      ? `On for this session: every prompt is answered by Gemini through the Antigravity CLI (agy); Hydrogen rates the prompt and the rating picks the Gemini model. No Claude request is made. ${caveats} Turn off with /agy off.`
      : next === "auto"
        ? `Auto for this session: Claude answers as usual; when a Claude request gives no answer (for example the usage limit), the prompt is answered by Gemini through agy, and the next prompts too until the full limit window (5-hour or weekly) resets, or for 15 minutes when that is unknown, before Claude is tried again. ${caveats} /agy off stops it.`
        : "Off: Claude answers again and sees agy's answers in the conversation. Turn back on with /agy on or /agy auto.";
  return { mode: next, message };
}

const localTime = (t) => {
  const d = new Date(t ?? NaN);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

// /agy log: the records are { t, id, level, score, via, status, seconds, path?, note? } (one per agy answer); `path` is
// "acp" (the bridge) or "cli (bridge: why)" when the stream-json fallback answered. autoLast: { t, verdict, by, text },
// the last case auto mode's classifier judged.
export function logSummary(records, lastCount = 10, autoLast) {
  if (!records?.length) return "No agy answers yet.";
  const auto = autoLast?.text ? `\n\nLast auto-mode decision (${localTime(autoLast.t)}): ${autoLast.verdict} by ${autoLast.by}. The case it judged:\n${autoLast.text}` : "";
  return logLines(records, lastCount) + auto;
}

function logLines(records, lastCount) {
  const failed = records.filter((r) => r.status !== "ok").length;
  const lines = [`${records.length} agy answers · ${failed} not ok`, "", `Last ${Math.min(lastCount, records.length)}:`];
  for (const r of records.slice(-lastCount)) {
    lines.push(
      `  ${localTime(r.t)}  ${r.id}  ${r.level ?? "unrated"}${r.score == null ? "" : ` (${r.score})`} · ${r.via}${r.status !== "ok" ? ` · ${r.status}` : ""}${r.note ? ` (${r.note})` : ""}${r.seconds != null ? ` · ${r.seconds}s` : ""}${r.path && r.path !== "acp" ? ` · ${r.path}` : ""}`,
    );
  }
  return lines.join("\n");
}

// /agy usage: the output of `agy usage --json` (the account's Gemini quota) as short lines. Groups whose reset time is
// the epoch (never used) are skipped. Returns the text.
export function usageSummary(stdout, now = Date.now()) {
  let groups;
  try {
    groups = JSON.parse(stdout)?.command?.data?.groups;
  } catch {
    groups = undefined;
  }
  if (!Array.isArray(groups)) return "agy usage: the quota could not be read (is agy signed in?).";
  const lines = [];
  for (const g of groups) {
    const buckets = (g.buckets ?? []).filter((b) => Date.parse(b.reset_time ?? "") > 86_400_000);
    if (!buckets.length) continue;
    const parts = buckets.map(
      (b) => `${b.window === "5h" ? "5-hour" : (b.window ?? "?")} ${Math.round((b.remaining_fraction ?? 0) * 100)}% left, resets ${untilText(Date.parse(b.reset_time), now)}`,
    );
    lines.push(`${g.name}: ${parts.join(" · ")}`);
  }
  return lines.length ? lines.join(String.fromCharCode(10)) : "agy usage: no quota data yet.";
}

// /agy undo's reply. turn: { t, edits, commands, untracked? } or undefined (nothing left); results: one per edit, in
// the order undone, { path, action: "write" | "delete" | "skip", why? }.
export function undoSummary(turn, results) {
  if (!turn) return "Nothing to undo: no agy turn with recorded changes is left.";
  const when = localTime(turn.t);
  if (turn.untracked) return `agy's turn at ${when} ran through the stream-json fallback, whose file changes are not recorded; nothing was undone. /agy undo again goes one turn further back.`;
  const name = (p) => String(p).split(/[\/]/).pop();
  const done = results.filter((r) => r.action !== "skip");
  const skipped = results.filter((r) => r.action === "skip");
  const lines = [];
  if (!results.length) lines.push(`agy's turn at ${when} changed no files.`);
  else lines.push(`Undid ${done.length} of ${results.length} file change${results.length > 1 ? "s" : ""} from agy's turn at ${when}.`);
  for (const r of done) lines.push(`  ${r.action === "delete" ? "removed (agy created it)" : "restored"}  ${name(r.path)}`);
  for (const r of skipped) lines.push(`  kept (${r.why})  ${name(r.path)}`);
  if (turn.commands?.length) lines.push(`Commands agy ran are not undone: ${turn.commands.slice(0, 5).join("; ")}${turn.commands.length > 5 ? " …" : ""}`);
  lines.push("/agy undo again goes one turn further back.");
  return lines.join("\n");
}

// --- Tool display & grouping ---

const HIDDEN_TOOLS = new Set(["update_steps"]);

// Internal agent bookkeeping tools (like agy's update_steps) are hidden from the transcript summary.
export function isHiddenTool(tool) {
  const name = String(tool?.name ?? "").trim();
  const title = String(tool?.title ?? "").trim();
  return HIDDEN_TOOLS.has(name) || title === "Run update_steps";
}

// Shortens verbose paths (`File ../../../a/b/c.cpp` -> `File c.cpp`) and UUID MCP names for compact display.
export function formatToolTitle(title, max = 76) {
  let t = String(title ?? "").replace(/\s+/g, " ").trim();
  const file = /^(File\s+)(.+)$/i.exec(t);
  if (file) {
    const rawPath = file[2].trim();
    if (rawPath.includes("../") || rawPath.includes("..\\") || rawPath.length > 42) {
      const base = rawPath.split(/[\\/]/).filter(Boolean).pop();
      if (base) t = `${file[1]}${base}`;
    }
  }
  t = t.replace(/^(claude:\s*)?mcp__[0-9a-f-]{8,}__([a-z0-9_.-]+)$/i, (_, prefix, name) => `${prefix ?? "claude: "}${name}`);
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

// Claude Code's own wording for a folded run of tool calls (desktop: "Ran 2 commands, found no shell ›"): a past-tense
// verb per kind, in a fixed order, joined with ", ", the first letter capitalized.
const VERBS = [
  ["read", (n) => `read ${n} ${n === 1 ? "file" : "files"}`],
  ["search", (n) => `searched for ${n} ${n === 1 ? "pattern" : "patterns"}`],
  ["fetch", (n) => `fetched ${n} ${n === 1 ? "page" : "pages"}`],
  ["command", (n) => `ran ${n} ${n === 1 ? "command" : "commands"}`],
  ["edit", (n) => `edited ${n} ${n === 1 ? "file" : "files"}`],
  ["tool", (n) => `used ${n} ${n === 1 ? "tool" : "tools"}`],
];

function toolCategory(tool) {
  const kind = String(tool?.kind ?? "");
  if (kind === "execute") return "command";
  if (kind === "edit" || kind === "delete" || kind === "move") return "edit";
  if (kind === "search") return "search";
  if (kind === "fetch") return "fetch";
  if (kind === "read" || /^File\s+/i.test(String(tool?.title ?? ""))) return "read";
  return "tool";
}

const capitalize = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

// One-line summary of a turn's tools in Claude's words, e.g. "Read 6 files, ran 14 commands, 1 blocked".
export function toolsSummary(tools) {
  if (!tools?.length) return "";
  const counts = new Map();
  let blocked = 0;
  let denied = 0;
  for (const t of tools) {
    const cat = toolCategory(t);
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
    for (const n of t.notes ?? []) {
      if (n.includes("blocked by auto mode")) blocked++;
      else if (n.includes("denied")) denied++;
    }
  }
  const parts = VERBS.filter(([cat]) => counts.has(cat)).map(([cat, say]) => say(counts.get(cat)));
  if (blocked) parts.push(`${blocked} blocked`);
  if (denied) parts.push(`${denied} denied`);
  const failed = tools.filter((t) => t.result && !t.result.ok && !t.result.unfinished && !deniedByNote(t)).length;
  const unfinished = tools.filter((t) => t.result?.unfinished).length;
  if (failed) parts.push(`${failed} failed`);
  if (unfinished) parts.push(`${unfinished} unfinished`);
  return capitalize(parts.join(", "));
}

// --- a tool call's result ---
// A call's result ({ ok, exitCode?, added?, removed?, unfinished? }, lib/acp.mjs applyToolEvent) as the mark after its
// row: "✓", "✓ +1 −1" for an edit, "✗ failed", "✗ exit 3", "✗ unfinished". A call whose note already carries the mark
// (denied or blocked: ✗; allowed by auto mode: ✓) shows no second one; an edit's line counts stay.
const deniedByNote = (tool) => (tool?.notes ?? []).some((n) => n.includes("✗"));
const allowedByNote = (tool) => (tool?.notes ?? []).some((n) => n.trim().startsWith("✓"));
export function toolOutcome(tool) {
  const r = tool?.result;
  if (!r) return "";
  if (r.unfinished) return "✗ unfinished";
  if (!r.ok) return deniedByNote(tool) ? "" : r.exitCode ? `✗ exit ${r.exitCode}` : "✗ failed";
  if (r.added !== undefined) return `${allowedByNote(tool) ? "" : "✓ "}+${r.added} −${r.removed}`;
  return allowedByNote(tool) ? "" : "✓";
}

// The outcome and the notes after a row's text, two spaces apart from it ("" when there is neither).
export function toolRowSuffix(tool) {
  const parts = [toolOutcome(tool), ...(tool?.notes ?? [])].filter(Boolean);
  return parts.length ? `  ${parts.join(" ")}` : "";
}

// --- the band above the prompt while agy answers ---
// band: { plan?: [{ content, status }], usage?: { used, size?, turnTokens? } } (lib/acp.mjs bandUpdate). Rows as
// Claude's own todo list draws them: ☒ done (dim, struck through), ☐ in progress (bold), ☐ pending; then one dim usage
// row. At most `max` plan rows: the first unfinished ones are kept in view, a "… n more" row stands for the rest.
const tokens = (n) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
export function bandRows(band, max = 8) {
  const rows = [];
  const plan = band?.plan ?? [];
  if (plan.length) {
    const firstOpen = Math.max(0, plan.findIndex((e) => e.status !== "completed"));
    const start = plan.length > max ? Math.min(firstOpen, plan.length - max) : 0;
    for (const e of plan.slice(start, start + max)) {
      rows.push(
        e.status === "completed"
          ? { text: `☒ ${e.content}`, dimColor: true, strikethrough: true }
          : { text: `☐ ${e.content}`, ...(e.status === "in_progress" ? { bold: true } : {}) },
      );
    }
    const hidden = plan.length - Math.min(plan.length, max);
    if (hidden) rows.push({ text: `… ${hidden} more`, dimColor: true });
  }
  const context = usageText(band?.usage);
  if (context) rows.push({ text: context, dimColor: true });
  return rows;
}

// agy's context use ("agy context 13.6k / 1.0M tokens · 65.9k this turn"), or undefined without a reading.
export function usageText(u) {
  if (!(u?.used > 0)) return undefined;
  const context = `agy context ${tokens(u.used)}${u.size ? ` / ${tokens(u.size)}` : ""} tokens`;
  return u.turnTokens ? `${context} · ${tokens(u.turnTokens)} this turn` : context;
}

// The same reading as one lasting line at the end of agy's answer, marked as agy-mode's own lines are (∷): the band
// goes when the turn ends, and Claude Code shows Gemini's context nowhere else. "" without a reading.
export function usageLine(u) {
  const text = usageText(u);
  return text ? `\n\n∷ ${text}` : "";
}

// The chevron Claude draws after a foldable row: closed "›", open "˅" (the same size; "⌄" draws small on the desktop).
export const chevron = (open) => (open ? "˅" : "›");

// One call in an unfolded tool group, in Claude's words: agy's "File README.md" (a read) as "Read README.md".
export const toolRowText = (title) => formatToolTitle(title).replace(/^File\s+/i, "Read ");

// A lone call as Claude draws its own row ("Read  README.md ›"): a dim verb and the target at full strength.
export function toolRowParts(tool) {
  const cat = toolCategory(tool);
  const verb = { read: "Read", search: "Searched", fetch: "Fetched", command: "Ran", edit: "Edited", tool: "Used" }[cat];
  const target = formatToolTitle(tool?.title ?? "").replace(/^(File|Run)\s+/i, "");
  return { verb, target };
}

// --- agy's questions in the reply ---
// After an ask_question dialog the mod writes "› question → answer" lines into the reply (kept in the transcript so
// later turns know the answer). The display draws them as Claude's AskUserQuestion rows instead.
export const ASK_LINE = /^› (.+) → (.+)$/;
export const SKIPPED_MARK = "(skipped)";

// The reply's question lines and the text without them (blank lines they leave are collapsed).
export function splitAskLines(text) {
  const asks = [];
  const kept = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = ASK_LINE.exec(line.trim());
    if (m) asks.push({ question: m[1], answer: m[2] === SKIPPED_MARK ? undefined : m[2] });
    else kept.push(line);
  }
  return { asks, text: asks.length ? kept.join("\n").replace(/\n{3,}/g, "\n\n").trim() : String(text ?? "") };
}

// Claude's row for an asked question: Asked “<question>” Answered|Skipped. Claude names the dialog's short header
// there; agy's questions have none, so the question stands in.
export function askRowLabel(ask, max = 60) {
  const q = ask.question.length > max ? `${ask.question.slice(0, max - 1)}…` : ask.question;
  return `Asked “${q}”  ${ask.answer === undefined ? "Skipped" : "Answered"}`;
}

// Short live label for the Spinner while agy is running a tool.
export function spinnerToolLabel(tool, count, modelName) {
  const short = formatToolTitle(tool?.title ?? "", 44).replace(/^File\s+/i, "");
  const prefix = tool?.kind === "execute" ? "Running" : tool?.kind === "edit" ? "Editing" : tool?.kind === "read" ? "Reading" : "Using";
  const countPart = count > 1 ? ` (${count} tools)` : "";
  const who = modelName ? `${modelName}: ` : "";
  return short ? `${who}${prefix} ${short}${countPart}` : `${who}Working${countPart}`;
}
