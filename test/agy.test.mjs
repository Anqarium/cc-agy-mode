import test from "node:test";
import assert from "node:assert/strict";
import { closingQuestion, parseReplyGuess, replyGuessInput } from "../lib/agy.mjs";

test("closingQuestion finds the answer's last-line question, parseReplyGuess keeps one short line", () => {
  assert.equal(closingQuestion("Done.\n\n**Sorun 1'i düzelteyim mi?**\n"), "Sorun 1'i düzelteyim mi?");
  assert.equal(closingQuestion("What is it?\nIt is done."), undefined);
  assert.equal(closingQuestion(""), undefined);
  assert.equal(parseReplyGuess("\"Evet, düzelt\"\n"), "Evet, düzelt");
  assert.equal(parseReplyGuess(""), undefined);
  assert.equal(parseReplyGuess("x".repeat(61)), undefined);
  assert.match(replyGuessInput("Q?", "A"), /<question>Q\?<\/question>/);
});

import { AGY_DEFAULT, RESET_MARGIN_MS, RETRY_CLAUDE_MS, claudeDownUntil, imageBlocks, imageExt, imageNote, invokedSkill, newToAgy, rulesText, skillPrompt, agyArgv, agyEvent, agyInput, agyModel, agyPrompt, historyText, isActive, levelFor, parseTriage, routeFor, splitLines, streamText, triageInput, TRIAGE_CHARS } from "../lib/agy.mjs";

test("agyModel: the rating's level picks the Gemini model; no rating the default", () => {
  assert.equal(agyModel(3).id, "gemini-helium-medium");
  assert.equal(agyModel(15).id, "gemini-helium-high");
  assert.equal(agyModel(30).id, "gemini-4-neon-medium");
  assert.equal(agyModel(50).id, "gemini-4-neon-high");
  assert.equal(agyModel(88).id, "gemini-4-carbon-high");
  assert.equal(agyModel(88).level, "expert");
  assert.equal(agyModel(undefined).id, `${AGY_DEFAULT[0]}-${AGY_DEFAULT[1]}`);
  assert.equal(agyModel(undefined).level, undefined);
  assert.equal(levelFor(5), "trivial");
  assert.equal(levelFor(6), "simple");
  assert.equal(levelFor(100), "expert");
});

test("the rating: a bare integer only; the prompt goes inside task tags, cut when huge", () => {
  assert.equal(parseTriage("42\n"), 42);
  assert.equal(parseTriage(" 7. "), 7);
  assert.equal(parseTriage("101"), undefined);
  assert.equal(parseTriage("The task is hard"), undefined);
  assert.equal(parseTriage(""), undefined);
  const input = triageInput("mimari nedir?");
  assert.match(input, /<task>\nmimari nedir\?\n<\/task>/);
  assert.match(input, /Reply with the integer only\.$/);
  assert.ok(triageInput("a".repeat(TRIAGE_CHARS * 3)).length < TRIAGE_CHARS + 2500);
});

test("agyArgv / agyInput: stream-json both ways, the conversation only when known, the prompt over stdin", () => {
  assert.deepEqual(agyArgv("gemini-4-neon-medium"), ["agy", "--model", "gemini-4-neon-medium", "--input-format", "stream-json", "--output-format", "stream-json"]);
  assert.deepEqual(agyArgv("x", "c1").slice(-2), ["--conversation", "c1"]);
  const line = agyInput('şeftali "tırnak"\nikinci satır');
  assert.equal(line.trim().split("\n").length, 1);
  assert.deepEqual(JSON.parse(line), { event: "user", message: { content: 'şeftali "tırnak"\nikinci satır' } });
});

test("splitLines / agyEvent / streamText: init, text, tool start, result; pieces cut mid-line", () => {
  assert.deepEqual(splitLines('{"a":1}\n{"b":'), { lines: ['{"a":1}'], rest: '{"b":' });
  assert.deepEqual(agyEvent('{"event":"init","conversation_id":"c1"}'), { conversation: "c1" });
  assert.deepEqual(agyEvent('{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"merhaba"}}'), { text: "merhaba" });
  assert.deepEqual(
    agyEvent('{"event":"step_update","step_update":{"step_type":"tool","state":"ACTIVE","tool_name":"run_command","tool_info":{"parameters":{"CommandLine":"Get-ChildItem   lib"}}}}'),
    { tool: "run_command: Get-ChildItem lib" },
  );
  assert.equal(agyEvent('{"event":"step_update","step_update":{"step_type":"tool","state":"DONE","tool_name":"run_command"}}'), null);
  assert.deepEqual(agyEvent('{"event":"result","result":{"status":"SUCCESS","conversation_id":"c1"}}'), { result: { ok: true, error: undefined, conversation: "c1" } });
  assert.equal(agyEvent('{"event":"result","result":{"status":"ERROR","error":"quota"}}').result.ok, false);
  assert.equal(agyEvent("not json"), null);
  const out = ['{"event":"init","conversation_id":"c"}', '{"event":"step_update","step_update":{"text_delta":"1"}}', '{"event":"step_update","step_update":{"text_delta":"5"}}', '{"event":"result","result":{"status":"SUCCESS"}}'].join("\n");
  assert.equal(parseTriage(streamText(out)), 15);
});

test("historyText / agyPrompt: what agy missed goes before the prompt, newest kept when long", () => {
  const msgs = [
    { role: "user", text: "dosyayı düzelt", toolUses: [] },
    { role: "assistant", text: "Düzelttim.", toolUses: [{ name: "Edit" }] },
    { role: "user", text: "", toolUses: [] },
  ];
  assert.equal(historyText(msgs), "User: dosyayı düzelt\n\nAssistant: Düzelttim. [tool Edit]");
  assert.equal(historyText([]), "");
  assert.equal(historyText([{ role: "user", text: "a".repeat(50) }], 20).length, 21);
  assert.equal(agyPrompt("soru", ""), "soru");
  assert.match(agyPrompt("soru", "User: x"), /<history>\nUser: x\n<\/history>[\s\S]*soru$/);
});

test("routeFor / isActive: on always agy, off always Claude, auto Claude until it gave no answer, then agy for a while", () => {
  assert.equal(routeFor("on", 0), "agy");
  assert.equal(routeFor("off", 0, 10 ** 12), "claude");
  assert.equal(routeFor("auto", 100), "claude");
  assert.equal(routeFor("auto", 100, 200), "agy");
  assert.equal(routeFor("auto", 200, 200), "claude");
  assert.ok(RETRY_CLAUDE_MS > 0);
  assert.equal(isActive("on", 0), true);
  assert.equal(isActive("auto", 100), false);
  assert.equal(isActive("auto", 100, 200), true);
});

test("claudeDownUntil: a full window's reset (plus margin) governs; otherwise the fixed wait", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  const at = (h) => new Date(now + h * 3600_000).toISOString();
  const five = claudeDownUntil([{ kind: "five_hour", percentUsed: 100, resetsAt: at(2) }, { kind: "seven_day", percentUsed: 40, resetsAt: at(90) }], now);
  assert.deepEqual(five, { until: now + 2 * 3600_000 + RESET_MARGIN_MS, kind: "five_hour", exact: true });
  const both = claudeDownUntil([{ kind: "five_hour", percentUsed: 100, resetsAt: at(2) }, { kind: "seven_day", percentUsed: 99, resetsAt: at(50) }], now);
  assert.equal(both.kind, "seven_day");
  const fixed = { until: now + RETRY_CLAUDE_MS, kind: undefined, exact: false };
  assert.deepEqual(claudeDownUntil([{ kind: "five_hour", percentUsed: 60, resetsAt: at(2) }], now), fixed);
  assert.deepEqual(claudeDownUntil([{ kind: "five_hour", percentUsed: 100 }], now), fixed);
  assert.deepEqual(claudeDownUntil([{ kind: "five_hour", percentUsed: 100, resetsAt: at(-1) }], now), fixed);
  assert.deepEqual(claudeDownUntil(undefined, now), fixed);
});

test("screenshots: image blocks are read, the note names the files, the prompt carries it", () => {
  const content = [{ type: "text", text: "hi" }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } }, { type: "image", source: { type: "url", url: "x" } }];
  assert.deepEqual(imageBlocks(content), [{ mediaType: "image/jpeg", data: "QUJD" }]);
  assert.deepEqual(imageBlocks("plain text"), []);
  assert.equal(imageExt("image/jpeg"), "jpg");
  assert.equal(imageExt("image/unknown"), "png");
  assert.match(imageNote(["C:/t/a.png"]), /an image\. Look at it with your file tool: C:\/t\/a\.png/);
  assert.match(imageNote(["a", "b"]), /2 images\. Look at them/);
  assert.equal(agyPrompt("p", "", "NOTE"), "p\n\nNOTE");
  const withHistory = agyPrompt("p", "H", "NOTE");
  assert.ok(withHistory.includes("<history>\nH\n</history>") && withHistory.endsWith("p\n\nNOTE"));
});

test("skills and rules: a typed skill is recognized, its text wrapped; CLAUDE.md files go in front, cut to fit", () => {
  assert.equal(invokedSkill("<command-message>hello</command-message><command-name>/hello</command-name>"), "hello");
  assert.equal(invokedSkill("<command-name>/plugin:review</command-name>"), "plugin:review");
  assert.equal(invokedSkill("plain prompt"), undefined);
  assert.match(skillPrompt("hello", " Say hi. "), /skill \/hello[\s\S]*<skill name="hello">\nSay hi\.\n<\/skill>$/);
  assert.equal(rulesText([]), "");
  assert.equal(rulesText([{ path: "a", text: "  " }]), "");
  const two = rulesText([{ path: "g/CLAUDE.md", text: "global" }, { path: "CLAUDE.md", text: "project" }]);
  assert.ok(two.includes('<rules path="g/CLAUDE.md">\nglobal\n</rules>') && two.includes('<rules path="CLAUDE.md">\nproject\n</rules>'));
  const cut = rulesText([{ path: "x", text: "a".repeat(50) }, { path: "y", text: "b" }], 20);
  assert.ok(cut.includes("…(cut)") && !cut.includes('path="y"'));
  assert.ok(agyPrompt("p", "", undefined, "RULES").startsWith("RULES\n\np"));
  assert.ok(agyPrompt("p", "H", undefined, "RULES").startsWith("RULES\n\nEarlier"));
  assert.equal(agyPrompt("p", "", undefined, ""), "p");
});

test("newToAgy: a file agy already loads as its own rules is not sent again", () => {
  const files = [{ path: "g/CLAUDE.md", text: "a\r\nb\n" }, { path: "CLAUDE.local.md", text: "local" }];
  assert.deepEqual(newToAgy(files, ["a\nb"]).map((f) => f.path), ["CLAUDE.local.md"]);
  assert.equal(newToAgy(files, ["a\nc"]).length, 2);
  assert.equal(newToAgy(files, []).length, 2);
  // agy would cut its copy, so the file still goes.
  const long = "ş".repeat(12001);
  assert.equal(newToAgy([{ path: "g/CLAUDE.md", text: long }], [long]).length, 1);
});

test("forcedGemini: +helium/+neon/+carbon pick the model, the most capable wins", async () => {
  const { forcedGemini, withoutKeywords } = await import("../lib/agy.mjs");
  assert.deepEqual(forcedGemini("+carbon bu hatayı bul"), { model: "gemini-4-carbon", effort: "high", id: "gemini-4-carbon-high", level: "forced" });
  assert.equal(forcedGemini("şunu yap +Neon").id, "gemini-4-neon-medium");
  assert.equal(forcedGemini("+helium ve +carbon").model, "gemini-4-carbon");
  assert.equal(forcedGemini("(+helium)").model, "gemini-helium");
  for (const t of ["carbon fiber", "a+carbon", "x-+neon", "+neonlight", "+carbon.md dosyası", "+opus", "", undefined]) assert.equal(forcedGemini(t), undefined, String(t));
  assert.equal(withoutKeywords("+carbon  bu hatayı  bul +neon"), "bu hatayı bul");
  assert.equal(withoutKeywords("+carbon.md dosyası"), "+carbon.md dosyası");
});

test("keywordSpans: where the keywords stand, for painting them", async () => {
  const { keywordSpans } = await import("../lib/agy.mjs");
  assert.deepEqual(keywordSpans("+neon merhaba +Carbon"), [{ start: 0, end: 5, name: "neon" }, { start: 14, end: 21, name: "carbon" }]);
  assert.deepEqual(keywordSpans("a+carbon +carbon.md +opus"), []);
});
