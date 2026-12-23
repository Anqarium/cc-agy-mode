// agy-mode: answers prompts with Gemini through Google's Antigravity CLI (`agy`) instead of Claude, so work goes on when
// the Claude limit runs out. /agy on: every prompt; /agy auto: Claude first, Gemini when a Claude request gives no
// answer. The logic and the texts live in lib/ (pure, tested with Node); this file is the thin mod code.
import type { EngineInterface, Register, RenderElement, Timer, TurnStepChunk, TurnStepInput, TurnStepResult } from 'claude-code'
import { TRIAGE_MODEL, agyArgv, closingQuestion, parseReplyGuess, replyGuessInput, agyEvent, agyInput, agyModel, forcedGemini, keywordSpans, withoutKeywords, agyPrompt, COMMAND_STYLE, claudeDownUntil, historyText, imageBlocks, imageExt, newToAgy, imageNote, invokedSkill, isActive, parseTriage, routeFor, rulesText, skillPrompt, splitLines, streamText, triageInput } from '../lib/agy.mjs'
import { ALLOW, ALLOW_SESSION, ASK_TOOL, DENY, agyMode, applyToolEvent, bandUpdate, eventChunks, finishTools, answersPrompt, askReply, argsHint, learnArgs, toolsIntro, toolsSignature, bridgeRequest, claudeCheck, mcpText, mcpResult, ownToolAsk, permissionKey, permissionQuestion, toolListText, toolResultText, autoCase, autoPrompt, autoRulesText, parseVerdict, recentTurns, trimUndo, turbo, unasked, undoStep } from '../lib/acp.mjs'
import { askRowLabel, bandRows, chevron, toolRowSuffix, splitAskLines, toolRowParts, toolRowText, agyCommand, displayName, formatToolTitle, isHiddenTool, label, labelDetail, labelStyle, logSummary, modelStyle, modeNotice, spinnerToolLabel, takeoverNotice, toolsSummary, undoSummary, usageSummary } from '../lib/text.mjs'

type Mode = 'off' | 'on' | 'auto'
const LOG_KEY = 'decisions'
const AUTO_LAST_KEY = 'autoLast'
// The argument keys of Claude MCP tool calls that worked, by tool (lib/acp.mjs learnArgs).
const TOOL_ARGS_KEY = 'toolArgs'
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
let liveSpinner: string | undefined
// token-weather turned off in the settings (`enabledPlugins`). Its readings alone cannot tell: $.state lives for the
// session, so the last readings stay after the plugin is turned off and the desktop label would never be drawn.
let weatherOff = false

async function readWeatherOff($: EngineInterface) {
  try {
    const plugins = (await $.settings.read({ key: 'enabledPlugins' })) as Record<string, unknown> | undefined
    const flags = Object.entries(plugins ?? {}).filter(([id]) => id.startsWith('token-weather@')).map(([, on]) => on)
    const off = flags.length > 0 && !flags.includes(true)
    if (off === weatherOff) return
    weatherOff = off
    $.ui.invalidate('ui.render')
  } catch (err) {
    $.ui.log(`agy-mode: enabledPlugins was not read: ${String(err)}`)
  }
}

// result: set when the call finished (lib/acp.mjs applyToolEvent), or marked unfinished at the turn's end (finishTools).
type ToolResult = { ok: boolean; exitCode?: number; added?: number; removed?: number; unfinished?: boolean }
type ToolEntry = { id?: string; kind: string; name: string; title: string; notes: string[]; result?: ToolResult }
// The band above the prompt while agy answers: its plan and its usage (lib/acp.mjs bandUpdate).
type Band = { plan?: { content: string; status: string }[]; usage?: { used: number; size?: number; turnTokens?: number } }
let liveBand: Band | undefined
type PlanItem = { content: string; status: string }
type TurnTools = { key: string; tools: ToolEntry[]; summary: string; answerHead: string; plan?: PlanItem[] }

const MAX_TOOL_TURNS = 100
const turnToolsList: TurnTools[] = []
const byRequestId = new Map<string, TurnTools>()
const matchedKeys = new Set<string>()
const expandedTurns = new Set<string>()

// A plan row as the desktop's own task list draws it: ✔ done (dim), ◯ in progress, ◌ pending.
function cardRow(r: { text: string; bold?: boolean; dimColor?: boolean; strikethrough?: boolean }) {
  return r.text.startsWith('☒ ') ? { ...r, text: `✔ ${r.text.slice(2)}`, strikethrough: false }
    : r.text.startsWith('☐ ') ? { ...r, text: `${r.bold ? '◯' : '◌'} ${r.text.slice(2)}`, bold: false }
      : r
}

// agy's plan as Claude's own task list sits in the chat: a rounded card on the desktop, ☒/☐ rows in the terminal.
function planCard($: EngineInterface, e: { surface?: string }, plan: PlanItem[], key: string) {
  const { Box, Text } = $.ui.resolve(e as never)
  const card = e.surface === 'desktop'
  const rows = bandRows({ plan }, 12).map((r: { text: string; bold?: boolean; dimColor?: boolean; strikethrough?: boolean }) => (card ? cardRow(r) : r))
  return el(Box, card ? { key, flexDirection: 'column', paddingX: 1, borderStyle: 'round', borderDimColor: true } : { key, flexDirection: 'column' },
    ...rows.map((r: { text: string; bold?: boolean; dimColor?: boolean; strikethrough?: boolean }, i: number) => el(Text, { key: `p${i}`, bold: r.bold, dimColor: r.dimColor, strikethrough: r.strikethrough, wrap: 'truncate-end' }, r.text)))
}

function setBand($: EngineInterface, band: Band | undefined) {
  if (liveBand === band) return
  liveBand = band
  $.ui.invalidate('ui.render')
}

function setSpinner($: EngineInterface, text: string | undefined) {
  if (liveSpinner === text) return
  liveSpinner = text
  $.ui.invalidate('ui.render')
}

function addTool(list: ToolEntry[], item: { id?: string; kind: string; name: string; title: string }): ToolEntry | undefined {
  if (isHiddenTool(item)) return undefined
  if (item.id) {
    const existing = list.find(t => t.id === item.id)
    if (existing) {
      existing.title = item.title
      return existing
    }
  }
  const entry: ToolEntry = { ...item, notes: [] }
  list.push(entry)
  return entry
}

function recordTurnTools($: EngineInterface, key: string, tools: ToolEntry[], answer: string, plan?: PlanItem[]) {
  const summary = tools.length ? toolsSummary(tools) : ''
  if (!summary && !plan?.length) return
  const answerHead = answer.trim().slice(0, 120)
  turnToolsList.push({ key, tools: summary ? tools : [], summary, answerHead, ...(plan?.length ? { plan } : {}) })
  if (turnToolsList.length > MAX_TOOL_TURNS) turnToolsList.shift()
  $.ui.invalidate('ui.render')
}

function findTurnTools(requestId: string, text: string): TurnTools | undefined {
  const cached = byRequestId.get(requestId)
  if (cached) return cached
  const trimmed = text.trim()
  for (let i = turnToolsList.length - 1; i >= 0; i--) {
    const candidate = turnToolsList[i]!
    if (matchedKeys.has(candidate.key)) continue
    if (!candidate.answerHead || trimmed.startsWith(candidate.answerHead)) {
      byRequestId.set(requestId, candidate)
      matchedKeys.add(candidate.key)
      return candidate
    }
  }
  return undefined
}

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

// After an agy answer that ends with a question: Helium guesses the reply and it becomes the prompt box's suggestion
// (Claude Code's own guess runs on Claude and is missing for agy's turns). Best effort, never throws.
async function suggestReply($: EngineInterface, answer: string): Promise<void> {
  const question = closingQuestion(answer)
  if (!question) return
  try {
    const r = await $.process.run(agyArgv(TRIAGE_MODEL), { stdin: agyInput(replyGuessInput(question, answer)), timeoutMs: RATING_MS })
    const text = parseReplyGuess(streamText(r.stdout))
    if (text) await $.prompt.suggest({ text })
  } catch {
    // no suggestion
  }
}

// Helium rates the prompt (0-100). Never throws: a failed call becomes a note and the default model is used.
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
type AgyOutcome = { result: TurnStepResult; conversation?: string; status: string; seconds: number; tools: ToolEntry[] }

// Answers the step with agy: its answer text is streamed as the step's text, while tool calls are collected for the
// live Spinner and the collapsible summary above the reply. A failure is shown and never retried on Claude (Claude may
// be out of quota). Esc aborts the spawn, which kills the child.
async function* runAgy($: EngineInterface, e: TurnStepInput, signal: AbortSignal, turn: AgyTurn): AsyncGenerator<TurnStepChunk, AgyOutcome> {
  const t0 = await $.clock.now()
  const tools: ToolEntry[] = []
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
        if (ev.text) {
          setSpinner($, 'Responding')
          yield say(ev.text)
        }
        if (ev.tool) {
          const added = addTool(tools, { kind: 'other', name: '', title: ev.tool })
          if (added) setSpinner($, spinnerToolLabel(added, tools.length))
        }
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
    yield say(`\n\n∷ agy ${status}${stderr.trim() ? `\n${stderr.trim().slice(-400)}` : ''}\nClaude was not asked. /agy off switches back to Claude.`)
  }
  const done = !signal.aborted
  if (done) yield { kind: 'stop', stopReason: 'end_turn', usage: null }
  const seconds = Math.round(((await $.clock.now()) - t0) / 1000)
  return { result: { turnId: e.turnId, index: e.index, answer, toolUses: [], stopReason: done ? 'end_turn' : null, usage: null }, conversation, status, seconds, tools }
}

// The ACP path: a Node bridge (bridge/acp.mjs) runs `agy acp` for this turn, so agy's permission requests come here
// and the conversation goes on through session/resume. `sent` says whether the prompt went out: before that a failure
// (no node, agy would not start, resume refused) may fall back to the stream-json path; after it, never, or agy's
// edits and commands would happen twice.
async function* runBridge($: EngineInterface, e: TurnStepInput, signal: AbortSignal, turn: AgyTurn, images: { mediaType: string; data: string }[], allowed: Set<string>, claudeMode: string | undefined, request: string, earlier: string): AsyncGenerator<TurnStepChunk, AgyOutcome & { sent: boolean; error?: string; edits: EditLine[]; commands: string[] }> {
  const edits: EditLine[] = []
  const commands: string[] = []
  const tools: ToolEntry[] = []
  const t0 = await $.clock.now()
  let answer = ''
  const say = (text: string): TurnStepChunk => {
    answer += text
    return { kind: 'text', index: 0, text }
  }
  let conversation = turn.conversation
  let status = 'no result'
  let sent = false
  let error: string | undefined
  let stderr = ''
  let buffer = ''
  let answers: { port: number; token: string } | undefined
  // Set when the user dismisses a permission dialog (Esc): the turn stops there, the bridge and agy with it.
  const gate: Gate = { allowed, claudeMode, request, earlier, dismissed: false, notes: [] }
  try {
    let prompt = turn.prompt
    let roundImages = images
    // agy ends its turn after an ask_question; the user answers in a dialog and the answers go back as the next prompt.
    for (let round = 0; round < 4; round++) {
      let followUp: string | undefined
      buffer = ''
      stderr = ''
      error = undefined
      status = 'no result'
      const child = $.process.spawn({ argv: ['node', `${$.plugin.root}/bridge/acp.mjs`], input: bridgeRequest({ conversation, model: turn.id, prompt, images: roundImages, mode: agyMode(claudeMode), turbo: turbo(claudeMode) }) })
      pieces: for await (const piece of child) {
        if (piece.stream === 'stderr') {
          stderr = (stderr + piece.text).slice(-2000)
          continue
        }
        const { lines, rest } = splitLines(buffer + piece.text)
        buffer = rest
        for (const text of lines) {
          let line: { t?: string; [k: string]: unknown }
          try {
            line = JSON.parse(text)
          } catch {
            continue
          }
          if (line.t === 'ready') answers = { port: Number(line.port), token: String(line.token) }
          else if (line.t === 'session') conversation = String(line.id)
          else if (line.t === 'sent') {
            sent = true
            if (roundImages.length) yield say(`(${roundImages.length} screenshot${roundImages.length > 1 ? 's' : ''} passed to agy)\n\n`)
          } else if (line.t === 'message' || line.t === 'thought') {
            // Layer 2 (lib/acp.mjs eventChunks): answer text and thinking chunks only, never a `tool` chunk. After an
            // ask_question dialog the question agy wrote as text is not shown again.
            if (!followUp) {
              setSpinner($, line.t === 'message' ? 'Responding' : 'Thinking')
              for (const chunk of eventChunks(line) as TurnStepChunk[]) {
                if (chunk.kind === 'text') answer += chunk.text
                yield chunk
              }
            }
          } else if (line.t === 'tool-end') applyToolEvent(tools, line)
          else if (line.t === 'plan' || line.t === 'usage') {
            setBand($, bandUpdate(liveBand ?? {}, line) as Band)
          }
          else if (line.t === 'tool-start') {
            if (line.name === ASK_TOOL) {
              // A question with 2-4 options each gets a dialog; any other shape stays as agy's own text. As with Claude's
              // own AskUserQuestion: Skip leaves the question unanswered and agy goes on; Esc stops the turn.
              const questions = (Array.isArray(line.questions) ? line.questions : []) as { question: string; options: string[]; multi: boolean }[]
              if (questions.length && !followUp) {
                const pairs: [string, string | undefined][] = []
                for (const q of questions) {
                  let reply: string | undefined
                  try {
                    reply = askReply(await $.ui.ask(q.question, { options: q.options, header: 'agy', ...(q.multi ? { multiSelect: true as const } : {}) }))
                  } catch {
                    if (signal.aborted) break pieces // Esc: the turn stops, the bridge and agy with it
                  }
                  pairs.push([q.question, reply])
                }
                followUp = answersPrompt(pairs)
                // In place of the hidden question text, so the answer (and later Claude turns) shows what was chosen.
                yield say(`${answer && !answer.endsWith('\n') ? '\n\n' : ''}${pairs.map(([q, a]) => `› ${q} → ${a ?? '(skipped)'}`).join('\n')}\n\n`)
              }
              continue
            }
            // A call of the bridge's own claude tools gets its own entry below (`claude: …`), and is no command.
            const own = ownToolAsk({ kind: String(line.kind), name: String(line.name), mcp: line.mcp })
            if (line.kind === 'execute' && !own) commands.push(String(line.title))
            if (!own) {
              const added = addTool(tools, { id: typeof line.id === 'string' ? line.id : undefined, kind: String(line.kind ?? 'other'), name: String(line.name ?? ''), title: String(line.title) })
              if (added) setSpinner($, spinnerToolLabel(added, tools.length))
            }
          } else if (line.t === 'edit') edits.push(line as unknown as EditLine)
          else if (line.t === 'permission') {
            const notes = gate.notes.length
            const allow = await permit($, line as PermissionLine, gate)
            const said = gate.notes.slice(notes)
            const target = tools.at(-1)
            if (target) {
              for (const note of said) target.notes.push(note.trim())
              if (!allow && !said.length) target.notes.push('✗ denied')
            }
            if (answers) await $.http.fetch(`http://127.0.0.1:${answers.port}/answer`, { method: 'POST', headers: { authorization: `Bearer ${answers.token}` }, body: JSON.stringify({ id: line.id, allow }) })
          } else if (line.t === 'mcp') {
            const call = line as unknown as { id: number; tool: string; args: Record<string, unknown> }
            const what = call.tool === 'claude_tools' ? `claude tools${call.args?.query ? `: ${String(call.args.query)}` : ''}` : `claude: ${String(call.args?.name ?? '')}`
            const added = addTool(tools, { kind: 'claude', name: call.tool, title: what })
            if (added) setSpinner($, spinnerToolLabel(added, tools.length))
            const notes = gate.notes.length
            const result = await claudeTool($, call, gate)
            const said = gate.notes.slice(notes)
            if (added) {
              for (const note of said) added.notes.push(note.trim())
              if (!said.length && (result as { isError?: boolean }).isError && /did not allow/.test(JSON.stringify(result))) added.notes.push('✗ denied')
              added.result = { ok: (result as { isError?: boolean }).isError !== true }
            }
            if (answers) await $.http.fetch(`http://127.0.0.1:${answers.port}/tool-result`, { method: 'POST', headers: { authorization: `Bearer ${answers.token}` }, body: JSON.stringify({ id: call.id, result }) })
          } else if (line.t === 'done') status = 'ok'
          else if (line.t === 'error') error = String(line.message)
          // Leaving the loop kills the bridge; agy exits when its input closes.
          if (gate.dismissed) break pieces
        }
      }
      if (gate.dismissed) status = 'stopped'
      else if (status !== 'ok') status = error ? `error: ${error}` : `bridge ended without an answer${stderr.trim() ? `: ${stderr.trim().slice(-200)}` : ''}`
      if (!followUp || status !== 'ok' || gate.dismissed) break
      prompt = followUp
      roundImages = []
    }
  } catch (err) {
    status = `could not run: ${String(err).slice(0, 160)}`
    error = error ?? status
  }
  if (signal.aborted) status = 'aborted'
  // A call that never finished (the turn stopped, failed or was cut short) keeps its row, marked unfinished.
  finishTools(tools)
  const seconds = Math.round(((await $.clock.now()) - t0) / 1000)
  const outcome = { result: { turnId: e.turnId, index: e.index, answer, toolUses: [], stopReason: null, usage: null } as TurnStepResult, conversation, status, seconds, sent, error, edits, commands, tools }
  if (!sent && status !== 'aborted') return outcome // the caller falls back
  if (status === 'stopped') yield say('\n(stopped: the permission question was dismissed)')
  else if (status !== 'ok' && status !== 'aborted') yield say(`\n\n∷ agy ${status}\nClaude was not asked. /agy off switches back to Claude.`)
  const done = !signal.aborted
  if (done) yield { kind: 'stop', stopReason: 'end_turn', usage: null }
  return { ...outcome, result: { ...outcome.result, answer, stopReason: done ? 'end_turn' : null } }
}

type PermissionLine = { id: number; kind: string; title: string; name?: string; command?: string; path?: string; args?: Record<string, unknown> }

// agy called a tool of the bridge's `claude` MCP server: claude_tools lists Claude Code's MCP tools, claude_tool_call
// runs one after the same permission path as agy's own asks (kind "claude").
async function claudeTool($: EngineInterface, line: { id: number; tool: string; args: Record<string, unknown> }, gate: Gate): Promise<unknown> {
  const tools = await $.tool.list()
  const known = ((await $.store.get(TOOL_ARGS_KEY)) as Record<string, string[]> | undefined) ?? {}
  if (line.tool === 'claude_tools') return mcpText(toolListText(tools, line.args?.query, known))
  if (line.tool !== 'claude_tool_call') return mcpText(`No tool named ${line.tool}.`, true)
  const name = String(line.args?.name ?? '')
  const given = line.args?.arguments
  const args = given && typeof given === 'object' && !Array.isArray(given) ? (given as Record<string, unknown>) : {}
  const tool = tools.find(t => t.mcp && t.name === name)
  if (!tool) return mcpText(`No Claude MCP tool is named "${name}". Find it with claude_tools.`, true)
  const notes = gate.notes.length
  if (!(await permit($, { id: line.id, kind: 'claude', title: name, args }, gate, tool.description))) {
    const blocked = gate.notes.slice(notes).some(n => n.includes('blocked by auto mode'))
    return mcpText(blocked ? 'Auto mode blocked this call: it goes beyond what the user asked for. Do not try to get around it; tell the user what you wanted to do.' : 'The user did not allow this call.', true)
  }
  try {
    // Another server's tool: its argument type is not known here.
    const result = (await $.tool.call({ ...args, tool: name } as never)) as { deny?: string; isError?: boolean }
    if (result.deny !== undefined) return mcpText(result.deny, true)
    // The server's own error text says what was wrong; the argument names that worked before help the retry.
    if (result.isError) return mcpText(`${toolResultText(result)}${argsHint(known, tool)}`, true)
    await $.store.set(TOOL_ARGS_KEY, learnArgs(known, tool, args)).catch(() => {})
    // The desktop app does not open its Browser pane for a plugin's tool call, so the user would not see the page.
    if (name.startsWith('mcp__Claude_Browser__') && tools.some(t => t.name === SHOW_PANE)) {
      await $.tool.call({ pane: 'preview', tool: SHOW_PANE } as never).catch(() => {})
    }
    return mcpResult(result)
  } catch (error) {
    return mcpText(`${String(error).slice(0, 2000)}${argsHint(known, tool)}`, true)
  }
}
const SHOW_PANE = 'mcp__ccd_view__show_pane'
type EditLine = { path: string; oldText?: string; newText?: string; tooLarge?: boolean }
// cwd: the session's folder; /agy undo takes back only turns made in the folder it runs in.
type UndoTurn = { t: string; cwd?: string; edits: EditLine[]; commands: string[]; untracked?: boolean }
const UNDO_KEY = 'undo'
const UNDO_MAX = 10

// Never throws: a failed write only costs /agy undo this turn, and the finished turn's bookkeeping goes on.
async function pushUndo($: EngineInterface, turn: UndoTurn) {
  try {
    const old = ((await $.store.get(UNDO_KEY)) as UndoTurn[] | undefined) ?? []
    await $.store.set(UNDO_KEY, trimUndo([...old, turn].slice(-UNDO_MAX)))
  } catch (error) {
    $.ui.log(`agy-mode: this turn's changes were not kept for /agy undo: ${String(error).slice(0, 120)}`, { to: 'debug' })
  }
}

// /agy undo: takes back the file changes of agy's last turn not yet undone, newest first, each only while the file
// still holds what agy wrote. Commands agy ran are listed, not undone.
async function undoLast($: EngineInterface): Promise<string> {
  const turns = ((await $.store.get(UNDO_KEY)) as UndoTurn[] | undefined) ?? []
  const cwd = await $.session.cwd()
  const at = turns.map(t => t.cwd === cwd).lastIndexOf(true)
  if (at < 0) return undoSummary(undefined, [])
  const [turn] = turns.splice(at, 1)
  if (!turn) return undoSummary(undefined, [])
  await $.store.set(UNDO_KEY, turns)
  const results: { path: string; action: string; why?: string }[] = []
  for (const edit of [...turn.edits].reverse()) {
    let current: string | undefined
    try {
      current = (await $.fs.exists(edit.path)) ? await $.fs.read(edit.path) : undefined
    } catch {
      current = undefined
    }
    const step = undoStep(edit, current)
    try {
      if (step.action === 'write') await $.fs.write(edit.path, step.text)
      else if (step.action === 'delete') await deleteFile($, edit.path)
      results.push({ path: edit.path, action: step.action, ...(step.why ? { why: step.why } : {}) })
    } catch (error) {
      results.push({ path: edit.path, action: 'skip', why: `failed: ${String(error).slice(0, 80)}` })
    }
  }
  return undoSummary(turn, results)
}

// $.fs has no delete: a short command removes the file, its path on stdin (never in the command text).
async function deleteFile($: EngineInterface, path: string) {
  const windows = (await $.env.get('OS')) === 'Windows_NT'
  const argv = windows ? ['powershell', '-NoProfile', '-Command', 'Remove-Item -LiteralPath ([Console]::In.ReadToEnd().Trim()) -Force'] : ['sh', '-c', 'read -r p; rm -f -- "$p"']
  const r = await $.process.run(argv, { stdin: path, timeoutMs: 15_000 })
  if (r.exitCode) throw new Error(r.stderr.trim().slice(0, 80) || `exit ${r.exitCode}`)
}

// What one agy turn's permission answers share: "allow for this session" answers, Claude Code's mode, the typed request
// (for the auto-mode classifier), whether a dialog was dismissed, and the lines to show for decisions made.
type Gate = { allowed: Set<string>; claudeMode?: string; request: string; earlier: string; dismissed: boolean; notes: string[] }

// Claude Code's own auto mode rules, read once a session with `claude auto-mode config` (a plugin cannot call Claude's
// classifier: a plugin's $.tool.call runs without it, measured 2026-12-04). Undefined when they cannot be read; the
// classifier then judges by agy-mode's short criteria.
let autoRules: Promise<string | undefined> | undefined

async function readAutoRules($: EngineInterface): Promise<string | undefined> {
  try {
    const r = await $.process.run(['claude', 'auto-mode', 'config'], { timeoutMs: 30_000 })
    const rules = r.exitCode ? undefined : autoRulesText(r.stdout)
    if (!rules) $.ui.log(`agy-mode: Claude's auto mode rules were not read (exit ${r.exitCode}); the short criteria judge`, { to: 'debug' })
    return rules
  } catch (error) {
    $.ui.log(`agy-mode: Claude's auto mode rules were not read: ${String(error).slice(0, 120)}`, { to: 'debug' })
    return undefined
  }
}

// Auto mode's classifier: Claude's small model while Claude answers, else Gemini Helium through agy, both with Claude
// Code's auto mode rules. Undefined when neither gives a verdict (the user is asked then).
async function autoVerdict($: EngineInterface, text: string): Promise<{ verdict: 'allow' | 'block'; by: string } | undefined> {
  autoRules ??= readAutoRules($)
  const rules = await autoRules
  const prompt = autoPrompt(text, rules)
  const suffix = rules ? '' : ', short criteria'
  try {
    // The rules as the system prompt: $.model.classify, given rules and case as one text, blocked a plainly requested
    // click 2 of 6 times; this way 6 of 6 were allowed (measured 2026-12-22).
    const at = prompt.indexOf('\n<case>\n')
    const r = await $.model.complete({ model: 'haiku', system: [{ text: prompt.slice(0, at), cache: true }], prompt: prompt.slice(at + 1), maxTokens: 20, timeoutMs: RATING_MS })
    const verdict = r.isAnswered ? parseVerdict(r.text) : undefined
    if (verdict) return { verdict: verdict as 'allow' | 'block', by: `Haiku${suffix}` }
  } catch {
    // Claude gave no answer (the limit, for one): Gemini judges
  }
  try {
    const r = await $.process.run(agyArgv(TRIAGE_MODEL), { stdin: agyInput(prompt), timeoutMs: RATING_MS })
    const verdict = parseVerdict(streamText(r.stdout))
    if (verdict) return { verdict: verdict as 'allow' | 'block', by: `Helium${suffix}` }
  } catch {
    // no verdict
  }
  return undefined
}

// agy asks before a command or an edit: Claude Code's own rules answer first ($.tool.check, no model call), then its
// permission mode (bypass allows, dontAsk and plan deny, auto lets a classifier model decide), then the user. Nothing is
// allowed when no one can be asked (a -p run) or the dialog is dismissed; a dismissed dialog (Esc) also sets
// `gate.dismissed`, and the turn stops, as Esc on Claude Code's own permission dialog does.
async function permit($: EngineInterface, line: PermissionLine, gate: Gate, description?: string): Promise<boolean> {
  const { allowed, claudeMode } = gate
  if (ownToolAsk(line)) return true
  const key = permissionKey(line)
  if (allowed.has(key)) return true
  const check = claudeCheck(line)
  if (check) {
    try {
      const verdict = await $.tool.check(check)
      if (verdict.decision === 'allow') return true
      if (verdict.decision === 'deny') return false
    } catch {
      // no verdict: the mode or the user decides
    }
  }
  const byMode = unasked(claudeMode)
  if (byMode !== undefined) return byMode
  if (claudeMode === 'auto') {
    const text = autoCase(gate.request, line, description, gate.earlier)
    const auto = await autoVerdict($, text)
    // The last case and its verdict, for /agy log: what the classifier saw is otherwise invisible.
    await $.store.set(AUTO_LAST_KEY, { t: await $.clock.now(), verdict: auto?.verdict ?? 'none', by: auto?.by ?? '-', text }).catch(() => {})
    if (auto) {
      gate.notes.push(auto.verdict === 'allow' ? `  ✓ auto mode (${auto.by})` : `  ✗ blocked by auto mode (${auto.by})`)
      return auto.verdict === 'allow'
    }
  }
  try {
    const choice = await $.ui.ask(permissionQuestion(line), { options: [ALLOW, ALLOW_SESSION, DENY], header: 'agy' })
    if (choice === ALLOW_SESSION) allowed.add(key)
    return choice === ALLOW || choice === ALLOW_SESSION
  } catch (error) {
    // A -p run has no dialog ("no tool named AskUserQuestion"): a plain deny. Anything else is the dialog dismissed.
    if (!/AskUserQuestion/.test(String(error))) gate.dismissed = true
    return false
  }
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
// project's. A missing file is skipped, and so is one agy already loads as its own rules (~/.gemini/GEMINI.md, or the
// project's AGENTS.md / GEMINI.md).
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
  const own: string[] = []
  for (const path of [...(home ? [`${home}/.gemini/GEMINI.md`] : []), 'AGENTS.md', 'GEMINI.md']) {
    try {
      own.push(await $.fs.read(path))
    } catch {
      // not there
    }
  }
  return newToAgy(files, own)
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
  // What the user allowed "for this session" in agy's permission questions.
  allowed: Set<string>
  // Claude Code's permission mode at the last typed prompt (default, acceptEdits, auto, bypassPermissions, ...).
  permissionMode?: string
  // The signature (lib/acp.mjs toolsSignature) of the Claude MCP tool list agy's conversation last got: kept with the
  // conversation, not in $.store, since each Claude session starts a new agy conversation that has seen no list.
  toolsSent?: string
}

// The Claude MCP tool list for agy's prompt: on a conversation's first turn, and again when the list (or an argument
// learned for it) changed, as when a server connects late. Never throws: a failed read only costs the intro.
async function toolsForAgy($: EngineInterface, s: State): Promise<{ intro?: string; signature?: string }> {
  try {
    const tools = await $.tool.list()
    const known = ((await $.store.get(TOOL_ARGS_KEY)) as Record<string, string[]> | undefined) ?? {}
    const signature = toolsSignature(tools, known)
    if (s.conversation && s.toolsSent === signature) return { signature }
    return { intro: toolsIntro(tools, known), signature }
  } catch (error) {
    $.ui.log(`agy-mode: the Claude tool list was not read: ${String(error).slice(0, 120)}`, { to: 'debug' })
    return {}
  }
}

// Rating, spawn, log, and what the next turn needs to know.
async function* answerWithAgy($: EngineInterface, e: TurnStepInput, signal: AbortSignal, s: State, via: 'on' | 'auto'): AsyncGenerator<TurnStepChunk, TurnStepResult> {
  const t = s.turn!
  t.used = true
  // A model named in the prompt (+carbon) answers without the rating, and its keyword does not go to agy.
  const forced = forcedGemini(t.text)
  if (!forced) {
    notify($, '🔷 Helium is rating the prompt…', RATING_MS)
    setSpinner($, 'Rating prompt')
  }
  try {
    const rated: { score?: number; note?: string } = forced ? {} : await rate($, t.text)
    const pick = forced ?? agyModel(rated.score)
    const text = forced ? withoutKeywords(t.text) : t.text
    show($, s.mode, { model: pick.model, effort: pick.effort, level: pick.level, score: rated.score }, true)
    setSpinner($, 'Thinking')
    const all = await $.session.messages()
    const history = historyText(all.slice(Math.min(s.seen, t.before), t.before))
    const rules = s.conversation ? undefined : [rulesText(await readRules($)), COMMAND_STYLE].filter(Boolean).join('\n\n')
    if (!s.conversation) s.toolsSent = undefined
    const tools = await toolsForAgy($, s)
    const base = { model: pick.model, effort: pick.effort, id: pick.id, conversation: s.conversation, images: t.images.length }
    let out: AgyOutcome & { error?: string; edits?: EditLine[]; commands?: string[] }
    let path = 'acp'
    const bridged = yield* runBridge($, e, signal, { ...base, prompt: agyPrompt(text, history, undefined, [rules, tools.intro].filter(Boolean).join('\n\n') || undefined), imagesPassed: true }, t.images, s.allowed, s.permissionMode, t.text, recentTurns(all.slice(0, t.before)))
    if (bridged.sent || bridged.status === 'aborted') {
      out = bridged
      // Only the ACP path has the `claude` MCP server, so only a prompt sent there counts as agy having the list.
      if (bridged.sent) s.toolsSent = tools.signature
    } else {
      // The bridge failed before the prompt went out: the stream-json path answers instead (no permission requests there).
      path = `cli (bridge: ${bridged.error ?? bridged.status})`.slice(0, 160)
      const saved = t.images.length ? await saveImages($, e.turnId, t.images) : undefined
      out = yield* runAgy($, e, signal, {
        ...base,
        conversation: bridged.conversation ?? s.conversation,
        prompt: agyPrompt(text, history, saved ? imageNote(saved.paths) : undefined, rules),
        imagesPassed: saved !== undefined,
      })
      if (saved) await removeDir($, saved.dir)
    }
    recordTurnTools($, e.turnId, out.tools, out.result.answer, liveBand?.plan)
    if (out.status === 'ok') void suggestReply($, out.result.answer)
    // For /agy undo: what this turn changed (the stream-json fallback reports no edits, so its turn is marked untracked).
    if (bridged.sent || path !== 'acp') {
      const at = new Date(await $.clock.now()).toISOString()
      const cwd = await $.session.cwd()
      await pushUndo($, path === 'acp' ? { t: at, cwd, edits: out.edits ?? [], commands: out.commands ?? [] } : { t: at, cwd, edits: [], commands: [], untracked: true })
    }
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
      path,
      ...(rated.note ? { note: rated.note } : {}),
      ...(bridged.sent && tools.intro ? { toolsIntro: tools.intro.length } : {}),
      ...(t.images.length ? { images: t.images.length } : {}),
    })
    return out.result
  } finally {
    setSpinner($, undefined)
    setBand($, undefined)
  }
}

export const register: Register = on => {
  // The last typed skill's expanded text (skill.prompt comes before turn.start), used once.
  let lastSkill: { skill: string; text: string } | undefined
  // Every session starts in auto (user's choice 2026-12-04): Claude answers, agy takes over when Claude gives no answer.
  // No label is drawn until agy takes over or /agy changes the mode.
  const s: State = { mode: 'auto', downUntil: 0, seen: 0, allowed: new Set() }

  // Live tool progress in Claude Code's own Spinner while agy is working.
  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    if (!liveSpinner) return next(e)
    return next({ ...e, props: { ...e.props, word: liveSpinner, message: liveSpinner } })
  })

  // agy's reply drawn as Claude draws its own: the folded tool group above it ("Ran 2 commands ›") and each answered
  // ask_question as an AskUserQuestion row ("Asked “…” Answered ›"); the stored text keeps the "› q → a" lines.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const split = splitAskLines(e.props.text)
    const entry = e.props.isFirstOfReply ? findTurnTools(e.requestId, e.props.text) : undefined
    if (!entry && !split.asks.length) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    // A row as Claude draws its own: dim words, a target at full strength (a lone call's file or command), the chevron.
    const foldable = (key: string, label: string, body: () => RenderElement[], target?: string) => {
      const isOpen = expandedTurns.has(key)
      return el(Box, { key: `${key}-row`, flexDirection: 'column', gap: 1 },
        el(
          Button,
          {
            key,
            plain: true,
            onPress: () => {
              if (expandedTurns.has(key)) expandedTurns.delete(key)
              else expandedTurns.add(key)
              $.ui.invalidate('ui.render')
            },
          },
          el(Text, { dimColor: true }, target ? `${label}  ` : `${label} `),
          ...(target ? [el(Text, {}, `${target} `)] : []),
          el(Text, { dimColor: true }, chevron(isOpen)),
        ),
        // Claude's unfolded row: its content under it, not indented, at full strength.
        isOpen ? el(Box, { key: `${key}-body`, flexDirection: 'column' }, ...body()) : null,
      )
    }
    const rows: (RenderElement | null)[] = []
    const toolLines = (list: ToolEntry[], text: (t: ToolEntry) => string) =>
      list.map((t, i) => el(Text, { key: `tool-${i}` }, `${text(t)}${toolRowSuffix(t)}`))
    if (entry?.tools.length === 1) {
      // A lone call is Claude's single tool row ("Read  README.md ›"), not a group.
      const only = entry.tools[0]!
      const { verb, target } = toolRowParts(only)
      // Its result mark stays in view on the row ("Edited  notes.txt ✓ +1 −1 ›"); notes unfold under it.
      const mark = toolRowSuffix({ ...only, notes: [] }).trim()
      rows.push(foldable(`agy-tools-${entry.key}`, verb, () => (only.notes.length ? [el(Text, { key: 'notes' }, only.notes.join(' '))] : []), mark ? `${target} ${mark}` : target))
    } else if (entry?.tools.length) rows.push(foldable(`agy-tools-${entry.key}`, entry.summary, () => toolLines(entry.tools, t => toolRowText(t.title))))
    // agy's finished plan, in the chat as Claude's own task list is: a card on the desktop, ☒/☐ rows in the terminal.
    if (entry?.plan?.length) rows.push(planCard($, e, entry.plan, `agy-plan-${entry.key}`))
    split.asks.forEach((ask: { question: string; answer?: string }, i: number) =>
      rows.push(foldable(`agy-ask-${e.requestId}-${i}`, askRowLabel(ask), () => [el(Text, { key: 'q' }, ask.question), ...(ask.answer === undefined ? [] : [el(Text, { key: 'a' }, ask.answer)])])),
    )
    const body = split.asks.length ? (split.text ? await next({ ...e, props: { ...e.props, text: split.text } }) : null) : await next(e)
    // Claude separates each row, and the rows from the text, by one line.
    return el(Box, { flexDirection: 'column', gap: 1 }, ...rows.filter(Boolean), body)
  })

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
  // While agy answers, its plan and usage go in a band of their own here too (on both surfaces), never in the answer.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const inner = await next(e)
    if (e.props.hasSurvey) return inner
    const { Box, Text } = $.ui.resolve(e)
    const rows: RenderElement[] = []
    const text = notice ?? lasting
    const band = liveBand ? bandRows(liveBand, Math.max(1, Math.min(8, e.props.maxRows - 2))) : []
    if (text && e.surface === 'desktop') {
      // With token-weather running IT draws the label inside its own band row (this hook cannot reach that row).
      const { value: weather } = await $.state.get(weatherReadings)
      if (!(Array.isArray(weather) && weather.length > 0 && !weatherOff)) {
        // The usage row (always the band's last) shares the label's line: usage left, model label right.
        const last = band[band.length - 1]
        const usage = last && last.text.startsWith('context ') ? band.pop() : undefined
        const left = usage ? el(Text, { key: 'agy-usage', dimColor: true, wrap: 'truncate-end' }, usage.text) : undefined
        const right = el(Box, { paddingX: 1, flexDirection: 'column', alignItems: 'flex-end' }, labelText($, e, text))
        rows.push(el(Box, { key: 'agy-label', justifyContent: usage ? 'space-between' : 'flex-end', paddingLeft: usage ? 1 : 0 }, left, right))
      }
    }
    if (band.length) {
      // While agy works its plan is a card here (the chat has no live slot: the Spinner row is one line high); when the
      // turn ends the same plan moves into the chat (AssistantMessage).
      const card = e.surface === 'desktop'
      const shown = card ? band.map(cardRow) : band
      rows.push(el(Box, card ? { key: 'agy-band', flexDirection: 'column', paddingX: 1, marginX: 1, borderStyle: 'round', borderDimColor: true } : { key: 'agy-band', flexDirection: 'column', paddingX: 1 }, ...shown.map((r: { text: string; bold?: boolean; dimColor?: boolean; strikethrough?: boolean }, i: number) => el(Text, { key: `b${i}`, bold: r.bold, dimColor: r.dimColor, strikethrough: r.strikethrough, wrap: 'truncate-end' }, r.text))))
    }
    if (!rows.length) return inner
    return el(Box, { flexDirection: 'column' }, ...rows, inner)
  })

  // A `+helium`/`+neon`/`+carbon` in the draft is painted in its model's color, only while agy would answer the
  // prompt (the keyword means nothing to Claude), as auto-model-effort paints `+opus`.
  on('prompt.edit', async ($, e, next) => {
    const r = await next(e)
    const spans = keywordSpans(r.text)
    if (!spans.length || routeFor(s.mode, await $.clock.now(), s.downUntil) !== 'agy') return r
    const paint = spans.map((w: { start: number; end: number; name: string }) => ({ start: w.start, end: w.end, color: modelStyle(w.name).color ?? 'claude', bold: true }))
    return { ...r, decorations: [...(r.decorations ?? []), ...paint] }
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'agy',
      description: 'agy-mode: answer prompts with Gemini through the Antigravity CLI (on, off, auto, undo, log, usage)',
      argumentHint: '[on|off|auto|undo|log|usage]',
    })
    await readWeatherOff($)
    publishActive($, false)
    autoRules = undefined // read again this session: the user may have changed them
    return next(e)
  })

  on('command.run', { command: 'agy' }, async ($, e) => {
    const result = agyCommand(e.args, s.mode)
    if (result.undo) return { text: await undoLast($) }
    if (result.log) return { text: logSummary((await $.store.get(LOG_KEY)) as Parameters<typeof logSummary>[0], undefined, (await $.store.get(AUTO_LAST_KEY)) as Parameters<typeof logSummary>[2]) }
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

  // Claude Code's permission mode reaches a plugin on each submitted prompt; agy follows it.
  on('classic.UserPromptSubmit', async ($, e, next) => {
    s.permissionMode = e.permission_mode
    return next(e)
  })

  on('skill.prompt', async ($, e, next) => {
    const r = await next(e)
    lastSkill = { skill: e.skill, text: r.text }
    return r
  })

  // The typed prompt; a turn without one (a background agent's notification, a continuation) goes to Claude.
  on('turn.start', async ($, e, next) => {
    s.turn = undefined
    await readWeatherOff($) // a plugin may have been turned off since the session started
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
