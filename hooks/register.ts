// agy-mode: answers prompts with Gemini through Google's Antigravity CLI (`agy`) instead of Claude, so work goes on when
// the Claude limit runs out. /agy on: every prompt; /agy auto: Claude first, Gemini when a Claude request gives no
// answer. The logic and the texts live in lib/ (pure, tested with Node); this file is the thin mod code.
import type { EngineInterface, Register, RenderElement, Timer, TurnStepChunk, TurnStepInput, TurnStepResult } from 'claude-code'
import { TRIAGE_MODEL, agyArgv, agyEvent, agyInput, agyModel, agyPrompt, claudeDownUntil, historyText, imageBlocks, imageExt, imageNote, invokedSkill, isActive, parseTriage, routeFor, rulesText, skillPrompt, splitLines, streamText, triageInput } from '../lib/agy.mjs'
import { agyCommand, label, labelDetail, labelStyle, logSummary, modeNotice, takeoverNotice, usageSummary } from '../lib/text.mjs'

type Mode = 'off' | 'on' | 'auto'
const LOG_KEY = 'decisions'
const LOG_MAX = 500
const NOTICE_MS = 5000
const RATING_MS = 90_000
// Shared with other plugins through $.state (contract in types/index.d.ts): true while agy answers, so a routing
// plugin such as auto-model-effort can stay quiet.
const activeState = { plugin: 'agy-mode', key: 'active' } as const
const labelState = { plugin: 'agy-mode', key: 'label' } as const
const weatherReadings = { plugin: 'token-weather', key: 'readings' } as const

// The label right of the prompt and a notice shown in its place for a few seconds, drawn like auto-model-effort's: the
// label in the answering model's color (a notice is dim, except a decision's detail line). Module level: $ may only be
// passed to functions declared at the top level of this file (validator rule).
let lasting: string | undefined
let lastingColor: string | undefined
let lastingBold = false
let notice: string | undefined
let noticeColored = false
let noticeTimer: Timer | undefined
let downTimer: Timer | undefined
// Whether agy-mode answers prompts itself right now (the `active` state): only then is the label shared.
let activeNow = false

// Whether the label is drawn in the model's color: not while a plain notice replaces it.
function colored() {
  return !!lastingColor && (!notice || noticeColored)
}

// The last decision as the lasting label; with `detail` its full line is shown for NOTICE_MS first.
// The label for token-weather, which draws it in its band row on the desktop: null unless agy-mode is answering.
function publishLabel($: EngineInterface) {
  const text = notice ?? lasting
  const value = activeNow && text ? { text, ...(colored() ? { color: lastingColor, bold: lastingBold } : {}) } : null
  $.state.set(labelState, value).catch(err => $.ui.log(`agy-mode: the label state was not written: ${String(err)}`))
}

function show($: EngineInterface, mode: Mode, last: State['last'], detail = false) {
  lasting = label(mode, last)
  const style = labelStyle(mode, last)
  lastingColor = style.color
  lastingBold = !!style.bold
  const full = detail ? labelDetail(mode, last) : undefined
  if (full && full !== lasting) return notify($, full, NOTICE_MS, true)
  publishLabel($)
  $.ui.invalidate('ui.render')
}

function notify($: EngineInterface, text: string, ms: number = NOTICE_MS, keepColor = false) {
  noticeTimer?.cancel()
  notice = text
  noticeColored = keepColor
  noticeTimer = $.clock.after(ms, () => {
    notice = undefined
    noticeColored = false
    publishLabel($)
    $.ui.invalidate('ui.render')
  })
  publishLabel($)
  $.ui.invalidate('ui.render')
}

// The JSX factory `h` is typed as returning a RenderNode, but a `ui.render` hook must return a RenderElement. Every
// element built here is one, so this narrows the type.
function el(...args: Parameters<typeof h>): RenderElement {
  return h(...args) as RenderElement
}

function labelText($: EngineInterface, e: Parameters<EngineInterface['ui']['resolve']>[0], text: string): RenderElement {
  const { Text } = $.ui.resolve(e)
  return colored() ? el(Text, { color: lastingColor, bold: lastingBold }, text) : el(Text, { dimColor: true }, text)
}

function publishActive($: EngineInterface, active: boolean) {
  activeNow = active
  publishLabel($)
  $.state.set(activeState, active).catch(err => $.ui.log(`agy-mode: the active state was not written: ${String(err)}`))
}

async function record($: EngineInterface, entry: Record<string, unknown>) {
  const old = ((await $.store.get(LOG_KEY)) as unknown[] | undefined) ?? []
  const t = new Date(await $.clock.now()).toISOString()
  await $.store.set(LOG_KEY, [...old, { t, ...entry }].slice(-LOG_MAX))
}

// Hydrogen rates the prompt (0-100). Never throws: a failed call becomes a note and the default model is used.
async function rate($: EngineInterface, text: string): Promise<{ score?: number; note?: string }> {
  try {
    const r = await $.process.run(agyArgv(TRIAGE_MODEL), { stdin: agyInput(triageInput(text)), timeoutMs: RATING_MS })
    const reply = streamText(r.stdout)
    const score = parseTriage(reply)
    if (score !== undefined) return { score }
    return { note: r.exitCode ? `rating exit ${r.exitCode}` : `unparseable: ${reply.slice(0, 40)}` }
  } catch (error) {
    return { note: `rating failed: ${String(error).slice(0, 60)}` }
  }
}

type AgyTurn = { prompt: string; model: string; effort: string; id: string; conversation?: string; images: number; imagesPassed: boolean }
type AgyOutcome = { result: TurnStepResult; conversation?: string; status: string; seconds: number }

// Answers the step with agy: its answer text, plus a short line per tool it starts, is streamed as the step's text.
// A failure is shown and never retried on Claude (Claude may be out of quota). Esc aborts the spawn, which kills the
// child.
async function* runAgy($: EngineInterface, e: TurnStepInput, signal: AbortSignal, turn: AgyTurn): AsyncGenerator<TurnStepChunk, AgyOutcome> {
  const t0 = await $.clock.now()
  let answer = ''
  const say = (text: string): TurnStepChunk => {
    answer += text
    return { kind: 'text', index: 0, text }
  }
  if (turn.images) {
    const plural = turn.images > 1 ? 's' : ''
    yield say(turn.imagesPassed ? `(${turn.images} screenshot${plural} passed to agy as file${plural})\n\n` : `(${turn.images} screenshot${plural} could not be passed to agy)\n\n`)
  }
  let conversation = turn.conversation
  let status = 'no result'
  let stderr = ''
  let buffer = ''
  try {
    const child = $.process.spawn({ argv: agyArgv(turn.id, conversation), input: agyInput(turn.prompt) })
    for await (const piece of child) {
      if (piece.stream === 'stderr') {
        stderr = (stderr + piece.text).slice(-2000)
        continue
      }
      const { lines, rest } = splitLines(buffer + piece.text)
      buffer = rest
      for (const line of lines) {
        const ev = agyEvent(line)
        if (!ev) continue
        if (ev.conversation) conversation = ev.conversation
        if (ev.text) yield say(ev.text)
        if (ev.tool) yield say(`\n› ${ev.tool}\n`)
        if (ev.result) {
          status = ev.result.ok ? 'ok' : `error: ${ev.result.error ?? 'unknown'}`
          conversation = ev.result.conversation || conversation
        }
      }
    }
    const end = await child.result
    if (status === 'no result' && end?.code) status = `exit ${end.code}`
  } catch (error) {
    status = `could not run: ${String(error).slice(0, 160)}`
  }
  if (signal.aborted) status = 'aborted'
  if (status !== 'ok' && status !== 'aborted') {
    yield say(`\n\n⚠ agy ${status}${stderr.trim() ? `\n${stderr.trim().slice(-400)}` : ''}\nClaude was not asked. /agy off switches back to Claude.`)
  }
  const done = !signal.aborted
  if (done) yield { kind: 'stop', stopReason: 'end_turn', usage: null }
  const seconds = Math.round(((await $.clock.now()) - t0) / 1000)
  return { result: { turnId: e.turnId, index: e.index, answer, toolUses: [], stopReason: done ? 'end_turn' : null, usage: null }, conversation, status, seconds }
}

// agy reads image files, not images over its input: the screenshots are written to a temporary folder (the base64 is
// decoded by a small command fed over stdin, since $.fs.write is text only) and removed when the turn ends.
async function saveImages($: EngineInterface, turnId: string, images: { mediaType: string; data: string }[]): Promise<{ dir: string; paths: string[] } | undefined> {
  const windows = (await $.env.get('OS')) === 'Windows_NT'
  const base = windows ? ((await $.env.get('TEMP')) ?? 'C:\\Windows\\Temp') : ((await $.env.get('TMPDIR')) ?? '/tmp')
  const sep = windows ? '\\' : '/'
  const dir = `${base.replace(/[\\/]+$/, '')}${sep}agy-mode-${turnId}`
  const paths: string[] = []
  try {
    for (const [i, image] of images.entries()) {
      const path = `${dir}${sep}image-${i + 1}.${imageExt(image.mediaType)}`
      const argv = windows
        ? ['powershell', '-NoProfile', '-Command', '$in = [Console]::In.ReadToEnd() -split "`n", 2; $p = $in[0].Trim(); [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($p)) | Out-Null; [IO.File]::WriteAllBytes($p, [Convert]::FromBase64String($in[1].Trim()))']
        : ['sh', '-c', 'read -r p; mkdir -p "$(dirname "$p")"; base64 -d > "$p"']
      const r = await $.process.run(argv, { stdin: `${path}\n${image.data}`, timeoutMs: 30_000 })
      if (r.exitCode) return undefined
      paths.push(path)
    }
    return { dir, paths }
  } catch {
    return undefined
  }
}

async function removeDir($: EngineInterface, dir: string): Promise<void> {
  const windows = (await $.env.get('OS')) === 'Windows_NT'
  try {
    await $.process.run(windows ? ['powershell', '-NoProfile', '-Command', `Remove-Item -LiteralPath '${dir}' -Recurse -Force`] : ['rm', '-rf', dir], { timeoutMs: 15_000 })
  } catch {
    // a temporary folder left behind is harmless
  }
}

// The user's CLAUDE.md files, as Claude Code loads them: the user's own (~/.claude, or CLAUDE_CONFIG_DIR) and the
// project's. A missing file is skipped.
async function readRules($: EngineInterface): Promise<{ path: string; text: string }[]> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  const configDir = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? (home ? `${home}/.claude` : undefined)
  const paths = [...(configDir ? [`${configDir}/CLAUDE.md`] : []), 'CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md']
  const files: { path: string; text: string }[] = []
  for (const path of paths) {
    try {
      files.push({ path, text: await $.fs.read(path) })
    } catch {
      // not there
    }
  }
  return files
}

// The session's state, one object so top-level functions (which may take $) can read and change it.
type State = {
  mode: Mode
  // /agy auto: until when prompts go straight to agy because Claude gave no answer (ms timestamp).
  downUntil: number
  // agy's own conversation for this session, and how many of the session's messages it has seen, so each agy turn is
  // given only what it missed.
  conversation?: string
  seen: number
  // The typed prompt of the running turn: `before` is how many messages precede it. Used by one agy answer.
  turn?: { text: string; images: { mediaType: string; data: string }[]; before: number; used: boolean }
  last?: { model: string; effort: string; level?: string; score?: number }
}

// Rating, spawn, log, and what the next turn needs to know.
async function* answerWithAgy($: EngineInterface, e: TurnStepInput, signal: AbortSignal, s: State, via: 'on' | 'auto'): AsyncGenerator<TurnStepChunk, TurnStepResult> {
  const t = s.turn!
  t.used = true
  notify($, '🔷 Hydrogen is rating the prompt…', RATING_MS)
  const rated = await rate($, t.text)
  const pick = agyModel(rated.score)
  show($, s.mode, { model: pick.model, effort: pick.effort, level: pick.level, score: rated.score }, true)
  const all = await $.session.messages()
  const history = historyText(all.slice(Math.min(s.seen, t.before), t.before))
  const saved = t.images.length ? await saveImages($, e.turnId, t.images) : undefined
  const out = yield* runAgy($, e, signal, {
    prompt: agyPrompt(t.text, history, saved ? imageNote(saved.paths) : undefined, s.conversation ? undefined : rulesText(await readRules($))),
    model: pick.model,
    effort: pick.effort,
    id: pick.id,
    conversation: s.conversation,
    images: t.images.length,
    imagesPassed: saved !== undefined,
  })
  if (saved) await removeDir($, saved.dir)
  s.conversation = out.conversation ?? s.conversation
  if (out.status === 'ok') s.seen = t.before + 2 // the prompt and the answer agy just gave
  s.last = { model: pick.model, effort: pick.effort, level: pick.level, score: rated.score }
  show($, s.mode, s.last)
  await record($, {
    id: pick.id,
    level: pick.level,
    score: rated.score ?? null,
    via: via === 'auto' ? 'auto (Claude gave no answer)' : 'on',
    status: out.status,
    seconds: out.seconds,
    ...(rated.note ? { note: rated.note } : {}),
    ...(t.images.length ? { images: t.images.length } : {}),
  })
  return out.result
}

export const register: Register = on => {
  // The last typed skill's expanded text (skill.prompt comes before turn.start), used once.
  let lastSkill: { skill: string; text: string } | undefined
  const s: State = { mode: 'off', downUntil: 0, seen: 0 }

  // The label right of the prompt (terminal): a plain label joins the engine's dim modes; a styled one is drawn by us, in
  // the model's color, after the other modes (the same as auto-model-effort's).
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const text = notice ?? lasting
    if (!text || e.surface === 'desktop') return next(e)
    if (!colored()) return next({ ...e, props: { ...e.props, modes: [...e.props.modes, text] } })
    const mine = labelText($, e, text)
    if (!e.props.modes.length) return mine
    const { Box, Text } = $.ui.resolve(e)
    return el(Box, { flexDirection: 'row' }, await next(e), el(Text, { dimColor: true }, ' & '), mine)
  })

  // The desktop app does not draw SessionMode: there the label goes right-aligned on a row above the prompt band, in the
  // model's color.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const inner = await next(e)
    const text = notice ?? lasting
    if (!text || e.surface !== 'desktop' || e.props.hasSurvey) return inner
    // With token-weather running IT draws the label inside its own band row (this hook cannot reach that row).
    const { value: weather } = await $.state.get(weatherReadings)
    if (Array.isArray(weather) && weather.length > 0) return inner
    const { Box } = $.ui.resolve(e)
    const right = el(Box, { paddingX: 1, flexDirection: 'column', alignItems: 'flex-end' }, labelText($, e, text))
    return el(Box, { flexDirection: 'column' }, el(Box, { justifyContent: 'flex-end' }, right), inner)
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'agy',
      description: 'agy-mode: answer prompts with Gemini through the Antigravity CLI (on, off, auto, log, usage)',
      argumentHint: '[on|off|auto|log|usage]',
    })
    publishActive($, false)
    return next(e)
  })

  on('command.run', { command: 'agy' }, async ($, e) => {
    const result = agyCommand(e.args, s.mode)
    if (result.log) return { text: logSummary((await $.store.get(LOG_KEY)) as Parameters<typeof logSummary>[0]) }
    if (result.usage) {
      try {
        const r = await $.process.run(['agy', 'usage', '--json'], { timeoutMs: 20_000 })
        return { text: usageSummary(r.stdout, await $.clock.now()) }
      } catch (error) {
        return { text: `agy usage failed: ${String(error).slice(0, 80)}` }
      }
    }
    s.mode = result.mode as Mode
    s.downUntil = 0
    downTimer?.cancel()
    publishActive($, isActive(s.mode, await $.clock.now()))
    show($, s.mode, s.last)
    notify($, modeNotice(s.mode))
    return { text: result.message }
  })

  on('skill.prompt', async ($, e, next) => {
    const r = await next(e)
    lastSkill = { skill: e.skill, text: r.text }
    return r
  })

  // The typed prompt; a turn without one (a background agent's notification, a continuation) goes to Claude.
  on('turn.start', async ($, e, next) => {
    s.turn = undefined
    // Used once, and only for the same command: a skill expanded earlier never attaches to a later prompt.
    const skill = lastSkill
    lastSkill = undefined
    if (s.mode !== 'off' && e.text.trim()) {
      const messages = await $.session.messages()
      const apiMessages = (await $.session.messages({ as: 'api' })) as { role?: string; content?: unknown }[]
      const lastUser = [...apiMessages].reverse().find(m => m?.role === 'user')
      const images = imageBlocks(lastUser?.content)
      // The prompt being submitted is already the last message; agy gets it apart from what it missed.
      const tail = messages[messages.length - 1]
      const before = tail?.role === 'user' && tail.text.trim() === e.text.trim() ? messages.length - 1 : messages.length
      // A typed /skill: agy gets the skill's own text, not Claude Code's command wrapper.
      const text = skill && invokedSkill(e.text) === skill.skill ? skillPrompt(skill.skill, skill.text) : e.text
      s.turn = { text, images, before, used: false }
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined || s.mode === 'off' || !s.turn || s.turn.used) return yield* next(e)
    const now = await $.clock.now()
    if (routeFor(s.mode, now, s.downUntil) === 'agy') return yield* answerWithAgy($, e, next.signal, s, s.mode === 'on' ? 'on' : 'auto')

    // /agy auto, Claude first. An opaque 'engine' chunk is bookkeeping (a usage-limit reply streams only one, with
    // usage and stopReason null): it does not count as an answer, and is held back so a failed attempt draws nothing
    // above the Gemini answer.
    const stream = next(e)
    const held: TurnStepChunk[] = []
    let gotContent = false
    for await (const chunk of stream) {
      if (chunk.kind === 'engine' && !gotContent) {
        held.push(chunk)
        continue
      }
      if (!gotContent) {
        gotContent = true
        for (const h of held) yield h
        held.length = 0
      }
      yield chunk
    }
    const result = await stream.result
    if (gotContent || result.usage !== null || result.stopReason !== null || next.signal.aborted) {
      for (const h of held) yield h
      return result
    }
    // Claude gave no answer: Gemini takes this prompt, and the next ones for a while.
    // Until when: the full rate-limit window's reset (Claude Code knows it), else a fixed wait.
    const at = await $.clock.now()
    let windows: { kind: string; percentUsed: number; resetsAt?: string }[] = []
    try {
      windows = (await $.session.usage()).rateLimits
    } catch {
      // no reading (not a subscription): the fixed wait applies
    }
    const down = claudeDownUntil(windows, at)
    s.downUntil = down.until
    publishActive($, true)
    downTimer?.cancel()
    downTimer = $.clock.after(Math.max(1000, down.until - at), () => publishActive($, s.mode === 'on'))
    notify($, takeoverNotice(down, at), 10_000)
    return yield* answerWithAgy($, e, next.signal, s, 'auto')
  })
}
