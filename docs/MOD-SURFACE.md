# Mod surface (compact map for the weekly release check)

Purpose: the weekly local task "agy-mode sürüm takibi" reads THIS file instead of `lib/`, `bridge/` and `hooks/register.ts` (about 2k lines) to judge Claude Code, Claude Desktop and Antigravity CLI (`agy`) release notes. Keep it short and current: update it in the same commit whenever a hook, a `$.` call, an `agy` flag, an ACP method or an internal the mod relies on is added or removed. This file only lists what could break or what a release could improve.

## What the mod does

`agy-mode` answers a typed prompt with Gemini through Google's Antigravity CLI instead of Claude: always (`/agy on`), or in `auto` (the default) only when Claude yields no answer (usage limit), until Claude's rate-limit window resets. Helium rates the prompt and picks Helium / Neon / Carbon and an effort; `+helium`/`+neon`/`+carbon` force one. Each agy turn runs through an ACP bridge (`bridge/acp.mjs` drives `agy acp`); the older stream-json path is the fallback. agy's permission asks go through Claude Code's rules, mode and dialogs; Claude's MCP tools are offered to agy over a local HTTP MCP server. Slash command: `/agy` (`on`, `off`, `auto`, `log`, `usage`, `undo`). It runs in the CLI and in Claude Desktop's Code tab.

## Claude Code side

### Hooks

`turn.start` (keeps the typed prompt), `turn.step` (main loop: answers without `next()` by yielding `text`, `thinking` (own block index, shown and not recorded) and `stop` chunks and returning a `TurnStepResult`; never a `tool` chunk, which would make the engine run agy's tool again; in `auto` calls `next(e)` first and takes over when no content chunk arrives), `session.start`, `command.run` (`agy`), `classic.UserPromptSubmit` (reads `e.permission_mode`), `skill.prompt`, `prompt.edit` (paints `+neon` etc.), `ui.render` for `Spinner`, `AssistantMessage` (rewrites drawn text into Claude-style rows, stored text unchanged), `SessionMode`, `AbovePrompt` (desktop label; agy's plan/usage band while it answers, `maxRows`, `hasSurvey`).

### `$` API calls used

- `$.process.spawn` (the bridge `node <plugin root>/bridge/acp.mjs`, the stream-json fallback) and `$.process.run` (Helium rating, reply guess, auto-mode verdict fallback, `agy usage --json`, `claude auto-mode config`). Documented as CLI only, works on the Desktop too.
- `$.tool.check` (rules only; returns `ask` in auto mode), `$.tool.list` (names/descriptions, no input schemas), `$.tool.call({ ...args, tool })` (resolves `{ deny }` / `{ isError }` on failure; NOT judged by Claude's auto-mode classifier).
- `$.model.complete({ model: 'haiku', system, prompt })`, the system block prompt-cached, reply ALLOW or BLOCK (Haiku; the auto-mode verdict for agy's asks).
- `$.ui.ask` (permission dialog, agy's `ask_question`; rejects in `-p`), `$.prompt.suggest` (reply suggestion after agy's closing question).
- `$.session.messages()` / `({ as: 'api' })` (history handoff, images, recent turns), `$.session.usage().rateLimits` (`resetsAt`, used %), `$.session.cwd`.
- `$.http.fetch` (only to the bridge on 127.0.0.1), `$.fs.read/write/exists` (`/agy undo`, `read` also reads `CLAUDE.md` rules, and `~/.gemini/GEMINI.md`, `AGENTS.md`, `GEMINI.md` to skip what agy already loads), `$.store` (log, `autoLast`, undo, learned tool argument keys; 4 MiB), `$.state` (publishes `agy-mode.active` for auto-model-effort and `agy-mode.label` for token-weather; reads `token-weather.readings`), `$.settings.read({ key: 'enabledPlugins' })` (token-weather turned off: its stale readings must not hide the desktop label), `$.command.register`, `$.ui.invalidate/resolve/log`, `$.clock.now/after`, `$.env.get`, `$.plugin.root`.

### Claude Code internals the mod depends on

- A `turn.step` hook may answer without `next()`; the yielded text is stored in the transcript and accepted by later Claude requests.
- "No answer" detection: no content chunk (opaque `engine` chunks do not count), `usage` and `stopReason` null, no Esc.
- `claude auto-mode config` output shape (allow / soft_deny / hard_deny / environment lists).
- Permission modes `default`, `acceptEdits`, `auto`, `plan`, `bypassPermissions` in `UserPromptSubmit`.
- Desktop: `SessionMode` is not drawn; the permission dialog arrives as `AskUserQuestion`; reply buttons; Esc ends the turn from the engine side.
- Look rule: agy's output must look like Claude's own UI (folded tool group words "Read 1 file, ran 2 commands", the AskUserQuestion row "Asked … Answered"). A change in Claude's own wording or row style is a visual regression for the mod.
- Plugin marketplace `anqarium` (git URL source, update detected by `version` in `plugin.json`).

## Antigravity CLI (`agy`) side

- Commands and flags: `agy acp` (with `--dangerously-skip-permissions` for bypassPermissions), `agy --model <id> --input-format stream-json --output-format stream-json [--conversation <id>]`, `agy usage --json`.
- ACP client calls: `initialize` (protocolVersion 1; `fs` and `terminal` off; reads `agentCapabilities.promptCapabilities.image`), `session/new`, `session/resume` (continues the conversation from a new process; a refusal before the prompt is sent falls back to stream-json, whatever the error code), `session/set_mode` (`default`, `accept-edits`, `auto`, `plan`), `session/set_model` (checked against `models.availableModels`), `session/prompt` (`stopReason`).
- ACP messages read (layer 1, `acpEvents` in `lib/acp.mjs`, turns them into agy-mode's own events): `session/update` with `agent_message_chunk`, `agent_thought_chunk`, `tool_call` (`toolCallId`, `name`, `kind`, `args`/`rawInput`; `name === 'ask_question'` with `questions[{question, options, is_multi_select}]`; `name === 'update_steps'` with `args.steps[{status: pending|in_progress|done, title}]`, agy's plan), `tool_call_update` (`status` completed/failed, `rawOutput.exit_code`, completed diffs: whole file in `newText`, `oldText` absent for a new file; used for undo and the `+n −m` mark), `plan` (ACP's own, not seen from agy yet), `usage_update` (`used`, `size`, `_meta.antigravity.turnUsage.totalTokens`); `session/request_permission` (`toolCall`, options of kind `allow_once` / `reject_once`). fs/terminal requests are refused.
- MCP: agy calls an HTTP MCP server named `claude` (bearer header); it asks before every MCP tool, as `mcp_claude_<tool>` or (agy 1.5.x) through `call_mcp_tool` with kind `execute` and `args.ServerName`/`ToolName`; only `claude` + `claude_tools`/`claude_tool_call` skip the ask. A tool result's `image` blocks (`source.base64`) are passed back as MCP image blocks; agy 1.6.2 saves each as `media_N.jpg` in its brain folder and views the file. After a successful `mcp__Claude_Browser__*` call the mod calls `mcp__ccd_view__show_pane` (pane `preview`) when it is in `$.tool.list`: the Desktop does not open the pane for a plugin's call.
- Stream-json events (fallback): stdin `{"event":"user","message":{"content":…}}`; `init` (conversation id), `step_update` (`text_delta`, tool state ACTIVE), `result` (status, error).
- Model ids `gemini-helium` (agy 1.6.1, no `4-`, replaces Hydrogen) and `gemini-4-neon|carbon` with effort suffixes `-low|-medium|-high` (no xhigh); Argon deprecated.
- `agy usage --json` output shape (quota shown by `/agy usage`).
- ACP session id equals the CLI `conversation_id`.

## Not used today (ideas a release could unlock)

ACP `session/fork` (agy 1.5.23; branching a conversation, for example a side question without touching the main one); an official way to call Claude's auto-mode classifier from a plugin; input schemas for Claude's MCP tools in `$.tool.list`; a mod surface for the Desktop's model chip (not wanted: the user hid it on purpose).
