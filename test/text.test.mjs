import test from "node:test";
import assert from "node:assert/strict";
import { agyCommand, displayName, label, labelDetail, labelStyle, logSummary, modelStyle, modeNotice, takeoverNotice, untilText, usageSummary } from "../lib/text.mjs";

test("agyCommand: no argument toggles on/off, on/off/auto set, log asks for the log, unknown keeps the mode", () => {
  assert.equal(agyCommand("", "off").mode, "on");
  assert.equal(agyCommand("", "auto").mode, "off");
  assert.equal(agyCommand("ON", "off").mode, "on");
  assert.equal(agyCommand("auto", "off").mode, "auto");
  assert.equal(agyCommand("off", "on").mode, "off");
  assert.equal(agyCommand("log", "on").log, true);
  const bad = agyCommand("maybe", "auto");
  assert.equal(bad.mode, "auto");
  assert.match(bad.message, /Usage: \/agy/);
  assert.match(agyCommand("on", "off").message, /permission rules/);
  assert.match(agyCommand("auto", "off").message, /15 minutes/);
  assert.doesNotMatch(agyCommand("on", "off").message, /^agy-mode/);
});

test("label, notice, header and names", () => {
  assert.equal(displayName("gemini-4-neon"), "Neon");
  assert.equal(label("off"), undefined);
  assert.equal(label("on"), "🔷 agy on");
  assert.equal(label("auto", { model: "gemini-4-carbon", effort: "high" }), "💎 Carbon · High");
  assert.equal(labelDetail("auto", { model: "gemini-4-carbon", effort: "high", level: "expert", score: 80 }), "💎 Carbon · High · expert 80 · agy auto");
  assert.equal(labelDetail("on", { model: "gemini-4-hydrogen", effort: "medium" }), "💧 Hydrogen · Medium · agy on");
  assert.deepEqual(labelStyle("on", { model: "gemini-4-neon" }), { icon: "🔆", color: "claude", bold: true });
  assert.equal(modelStyle("gemini-4-hydrogen").bold, undefined);
  assert.deepEqual(labelStyle("off", { model: "gemini-4-neon" }), {});
  assert.equal(modelStyle("gemini-4-carbon").bold, true);
  assert.match(modeNotice("auto"), /Gemini takes over/);
});

test("logSummary: counts, the failed ones, the local clock", () => {
  assert.equal(logSummary([]), "No agy answers yet.");
  const log = logSummary([
    { t: "2026-12-03T10:00:00.000Z", id: "gemini-4-neon-medium", level: "moderate", score: 30, via: "on", status: "ok", seconds: 12 },
    { t: "2026-12-03T10:05:00.000Z", id: "gemini-4-neon-medium", via: "auto (Claude gave no answer)", status: "error: quota", note: "unparseable: x" },
  ]);
  assert.match(log, /2 agy answers · 1 not ok/);
  assert.match(log, /gemini-4-neon-medium {2}moderate \(30\) · on · 12s/);
  assert.match(log, /unrated · auto \(Claude gave no answer\) · error: quota \(unparseable: x\)/);
  assert.doesNotMatch(log, /auto-mode/);
  const withAuto = logSummary([{ t: 0, id: "x", via: "on", status: "ok" }], 10, { t: 0, verdict: "block", by: "Haiku", text: "CASE" });
  assert.match(withAuto, /Last auto-mode decision \(.+\): block by Haiku\. The case it judged:\nCASE$/);
});

test("takeoverNotice: names the window and the return time when known", () => {
  const now = new Date(2026, 11, 3, 12, 0).getTime();
  const same = new Date(2026, 11, 3, 14, 1).getTime();
  const later = new Date(2026, 11, 9, 19, 0).getTime();
  assert.equal(untilText(same, now), "14:01");
  assert.equal(untilText(later, now), "12-09 19:00");
  assert.match(takeoverNotice({ exact: true, kind: "five_hour", until: same }, now), /5-hour limit is full · Gemini until 14:01/);
  assert.match(takeoverNotice({ exact: true, kind: "seven_day", until: later }, now), /weekly limit is full · Gemini until 12-09 19:00/);
  assert.match(takeoverNotice({ exact: false, until: same }, now), /Claude gave no answer · Gemini for a while/);
});

test("usageSummary: reads agy usage json, skips never-used groups, survives bad input", () => {
  const out = JSON.stringify({ command: { data: { groups: [
    { name: "Gemini Models", buckets: [
      { window: "weekly", remaining_fraction: 0.918, reset_time: "2026-12-08T06:33:42Z" },
      { window: "5h", remaining_fraction: 0.99, reset_time: "2026-12-03T21:41:27Z" } ] },
    { name: "Claude and GPT models", buckets: [{ window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }] } ] } } });
  const text = usageSummary(out, Date.parse("2026-12-03T10:00:00Z"));
  assert.match(text, /^Gemini Models: weekly 92% left, resets .* · 5-hour 99% left, resets /);
  assert.doesNotMatch(text, /Claude and GPT/);
  assert.match(usageSummary("not json"), /could not be read/);
  assert.match(agyCommand("usage", "auto").usage ? "ok" : "no", /ok/);
});

test("undo: the command and its reply", async () => {
  const { undoSummary } = await import("../lib/text.mjs");
  assert.equal(agyCommand("undo", "on").undo, true);
  assert.match(undoSummary(undefined, []), /Nothing to undo/);
  const turn = { t: "2026-12-03T20:00:00Z", edits: [{}, {}], commands: ["git commit"] };
  const text = undoSummary(turn, [{ path: "C:/w/new.txt", action: "delete" }, { path: "C:/w/c.txt", action: "skip", why: "changed since" }]);
  assert.match(text, /Undid 1 of 2 file changes/);
  assert.match(text, /removed \(agy created it\)  new\.txt/);
  assert.match(text, /kept \(changed since\)  c\.txt/);
  assert.match(text, /not undone: git commit/);
  assert.match(undoSummary({ ...turn, untracked: true }, []), /not recorded/);
});

test("tool formatting, hiding, summary and spinner label", async () => {
  const { isHiddenTool, formatToolTitle, toolsSummary, spinnerToolLabel, splitAskLines, askRowLabel, chevron, toolRowText } = await import("../lib/text.mjs");
  const split = splitAskLines("› Which color do you prefer? → Green\n› Which ID? → (skipped)\n\nYeşil rengini seçtiniz.");
  assert.deepEqual(split.asks, [{ question: "Which color do you prefer?", answer: "Green" }, { question: "Which ID?", answer: undefined }]);
  assert.equal(split.text, "Yeşil rengini seçtiniz.");
  assert.equal(splitAskLines("plain › text").text, "plain › text");
  assert.equal(askRowLabel(split.asks[0]), "Asked “Which color do you prefer?”  Answered");
  assert.equal(askRowLabel(split.asks[1]), "Asked “Which ID?”  Skipped");
  assert.equal(chevron(false), "›");
  const { toolRowParts } = await import("../lib/text.mjs");
  assert.deepEqual(toolRowParts({ kind: "other", title: "File ../../a/README.md" }), { verb: "Read", target: "README.md" });
  assert.deepEqual(toolRowParts({ kind: "execute", title: "git status" }), { verb: "Ran", target: "git status" });
  assert.equal(toolRowText("File ../../a/README.md"), "Read README.md");
  assert.equal(spinnerToolLabel({ kind: "read", title: "File README.md" }, 1), "Reading README.md");
  assert.equal(isHiddenTool({ name: "update_steps", title: "Run update_steps" }), true);
  assert.equal(isHiddenTool({ name: "", title: "Run update_steps" }), true);
  assert.equal(isHiddenTool({ name: "run_command", title: "git status" }), false);

  assert.equal(formatToolTitle("File ../../../../../ProgramData/Windhawk/ModSource/local@windhawk.wh.cpp"), "File local@windhawk.wh.cpp");
  assert.equal(formatToolTitle("File windhawk.wh.cpp"), "File windhawk.wh.cpp");
  assert.equal(formatToolTitle("claude: mcp__6ef51e11-015a-4fc6-b90c-a9aaff51f72d__list_events"), "claude: list_events");

  const summary = toolsSummary([
    { kind: "execute", title: "git status", notes: [] },
    { kind: "execute", title: "git push", notes: ["✓ auto mode (Hydrogen)"] },
    { kind: "other", title: "File README.md", notes: [] },
    { kind: "claude", title: "claude: send_message", notes: ["✗ blocked by auto mode (Haiku)"] },
  ]);
  assert.equal(summary, "Read 1 file, ran 2 commands, used 1 tool, 1 blocked");
  assert.equal(toolsSummary([{ kind: "read", title: "README.md", notes: [] }]), "Read 1 file");
  assert.equal(toolsSummary([{ kind: "edit", title: "a", notes: [] }, { kind: "edit", title: "b", notes: ["✗ denied"] }]), "Edited 2 files, 1 denied");
  assert.equal(toolsSummary([]), "");

  assert.equal(spinnerToolLabel({ kind: "execute", title: "git status" }, 3, "Hydrogen"), "Hydrogen: Running git status (3 tools)");
  assert.equal(spinnerToolLabel({ kind: "edit", title: "File ../../../a/b/c.txt" }, 1, "Neon"), "Neon: Editing c.txt");
});
