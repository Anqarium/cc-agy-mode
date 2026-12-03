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

// The lasting label right of the prompt, only the model and effort like auto-model-effort's: nothing while off; before
// the first answer the mode.
export function label(mode, last) {
  if (mode === "off") return undefined;
  if (!last) return `${ICON} agy ${mode === "auto" ? "auto" : "on"}`;
  return `${modelStyle(last.model).icon ?? ICON} ${displayName(last.model)} · ${last.effort}`;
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

// The first line of an agy answer: the transcript keeps it, so Claude later knows the answer was Gemini's.
export const agyHeader = (model, effort, fallback = false) => `${modelStyle(model).icon ?? ICON} ${displayName(model)} · ${effort} (agy${fallback ? ", Claude gave no answer" : ""})\n\n`;

// The /agy command: no argument toggles on/off, "on", "off", "auto", "log". Returns { mode, message, log? }.
// The message does not start with the plugin name: Claude Code prefixes command output with it.
export function agyCommand(args, mode) {
  const a = String(args ?? "").trim().toLowerCase();
  if (a === "log") return { mode, log: true };
  if (a === "usage") return { mode, usage: true };
  const next = a === "" ? (mode === "off" ? "on" : "off") : a === "on" || a === "off" || a === "auto" ? a : null;
  if (next === null) return { mode, message: `Unknown argument: "${a}". Usage: /agy [on|off|auto|log|usage]` };
  const caveats =
    "agy edits files and runs commands with its own tools, outside Claude Code's permission prompts and /rewind; screenshots are passed as temporary files.";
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

// /agy log: the records are { t, id, level, score, via, status, seconds, note? } (one per agy answer).
export function logSummary(records, lastCount = 10) {
  if (!records?.length) return "No agy answers yet.";
  const failed = records.filter((r) => r.status !== "ok").length;
  const lines = [`${records.length} agy answers · ${failed} not ok`, "", `Last ${Math.min(lastCount, records.length)}:`];
  for (const r of records.slice(-lastCount)) {
    lines.push(
      `  ${localTime(r.t)}  ${r.id}  ${r.level ?? "unrated"}${r.score == null ? "" : ` (${r.score})`} · ${r.via}${r.status !== "ok" ? ` · ${r.status}` : ""}${r.note ? ` (${r.note})` : ""}${r.seconds != null ? ` · ${r.seconds}s` : ""}`,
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
