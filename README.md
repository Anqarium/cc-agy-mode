# cc-agy-mode

A Claude Code plugin (mod: `agy-mode`) that answers your prompts with Gemini through Google's Antigravity CLI (`agy`) instead of Claude, so you can keep working when your Claude usage limit runs out. It works on its own; if the `auto-model-effort` plugin is also installed, that one stays quiet while agy-mode answers.

## Requirements

- Claude Code 2.1.296 or newer (the mod API is in early access and may change between versions).
- The Antigravity CLI (`agy`, tested with 1.5.21) installed, on your `PATH` and signed in. The plugin only calls the agy harness as a whole, the use Google announced as allowed on 2 December 2026 (calling the agy harness from other harnesses); it does not connect Gemini to Claude Code as a raw model. Check Antigravity's current terms yourself before relying on it. A side Google account is a sensible choice.

## Install

```
claude plugin marketplace add Anqarium/cc-auto-model-and-effort
claude plugin install agy-mode@anqarium
```

Or load it for one session only: `claude --plugin-dir <path to this repo>`. Updates are detected by the `version` in `.claude-plugin/plugin.json`.

## Usage

`/agy` has three modes, per session; every new session starts in `auto` (no label is shown until agy takes over), so Gemini answers by itself when Claude cannot.

| Command | What happens |
|---|---|
| `/agy on` | Every typed prompt is answered by Gemini through agy. No Claude request is made. |
| `/agy auto` | Claude answers as usual. When a Claude request gives no answer (for example the usage limit), that prompt is answered by Gemini, and the next prompts too until the full limit window (5-hour or weekly) resets, as Claude Code reports it, plus a minute; without that reading, for 15 minutes. The notice names the window and the time Claude is tried again. |
| `/agy off` | Claude answers again and sees agy's answers in the conversation. |
| `/agy` | Toggles between on and off. |
| `/agy undo` | Takes back the file changes of agy's last turn (each file only if it still holds what agy wrote; a file agy created is removed). Run it again to go one turn further back, up to 10 turns. Commands agy ran are listed, not undone. |
| `/agy usage` | Your Antigravity quota (`agy usage`): the Gemini weekly and 5-hour limits left, and when they reset. |
| `/agy log` | The last agy answers: model, rating, why agy answered, status, seconds. |

**Which Gemini model:** Hydrogen rates the prompt (0-100, one small agy call with the same rubric auto-model-effort gives Haiku), and the rating picks the model, following Google's [model guide](https://aistudio.google.com/docs/choosing-a-model): trivial → Hydrogen medium, simple → Hydrogen high, moderate → Neon medium, complex → Neon high, expert → Carbon high (Hydrogen is the fast, cheap one for everyday coding; Neon the middle one for multi-file work and debugging; Carbon the deepest and slowest, for the hardest problems). If the rating fails, Neon medium is used. To pick the model yourself, put `+hydrogen`, `+neon` or `+carbon` in the prompt (e.g. `+carbon why does this test hang?`): that model answers with its default effort (Hydrogen and Neon medium, Carbon high), the rating is skipped, and the keyword itself is not sent to agy; with several names the most capable one wins. It works only while agy answers (`/agy on`, or `/agy auto` after it took over); when Claude answers, the keyword is plain text. While it works, the keyword is painted in the prompt box in its model's color.

**What you see:** the answer is agy's text, drawn as Claude draws its own. Above it, agy's tool calls are one folded row in Claude's words (`Read 2 files, edited 1 file, 1 failed ›`, or a single call's own row such as `Read  notes.txt ✓ ›`); unfolded, each call shows its result: `✓`, `✓ +1 −1` (lines added and removed by an edit), `✗ failed`, `✗ exit 3`, or `✗ unfinished` for a call that never finished (the turn was stopped, for one). While agy works, its thinking streams as Claude's own thinking does (the spinner says `thinking`; it is shown, never saved in the conversation, so later Claude requests do not see it), and a band above the prompt shows agy's plan as a todo list (`☒` done, `☐` open, the step in progress in bold) and how much of its context window is in use; the band goes when the turn ends, and the context reading stays as the answer's last line (`∷ agy context 19.2k / 1.0M tokens · 38.2k this turn`, kept in the conversation; none when agy sent no reading), since Claude Code shows Gemini's context nowhere else. Nothing agy runs is handed to Claude Code to run again. Every model has its own icon and color, as in auto-model-effort: 💧 Hydrogen (blue), 🔆 Neon (orange, bold), 💎 Carbon (pink, bold); none shares a color with auto-model-effort's models. The terminal shows a short label (`💎 Carbon · High`) right of the prompt; the desktop app shows it right-aligned on a row above the prompt. After each decision the full line (`… · expert 80 · agy auto`) is shown for a few seconds first. Esc stops agy.

**Memory:** each session keeps one agy conversation, so Gemini remembers its own earlier turns, and it is given the part of your Claude conversation it has not seen (up to the last 30,000 characters). A turn that fails does not count as seen.

**Know the limits:**

- **Permissions:** agy follows Claude Code's permission mode (Shift+Tab or `--permission-mode`, read at each prompt): default → agy's `default` (it asks before commands and before edits its own settings do not allow), accept edits → `accept-edits`, auto → agy's `auto` (agy's own classifier approves edits and most commands itself, in a test even `git clean -fdx` that the prompt mentioned, and asks only before some; so the classifier described below sees only what agy asks, in practice every call of a Claude MCP tool), plan → `plan`, bypass permissions → agy's turbo (`agy acp --dangerously-skip-permissions`: agy approves every command and edit itself and asks nothing, so your Claude Code `deny` rules do not apply to agy's own commands and edits in this mode; calls of Claude's MCP tools still go through them, and are otherwise allowed without a question). In the other modes each question agy asks is answered by Claude Code's permission rules first (your `allow`/`deny` lists, checked without a model call; a deny rule wins), then by the mode (don't-ask and plan deny; in auto, a classifier model judges the action by Claude Code's own auto mode rules (read once a session with `claude auto-mode config`, so your own `autoMode` settings count; a plugin cannot call Claude's own classifier) against your typed request and the last few messages before it (so "yes, send it" after an offer counts): Claude's small fast model while Claude answers, else Gemini Hydrogen through agy; it allows what the request asks for and blocks what goes beyond it, such as sending, deleting or publishing you did not ask for, shown as `✓ auto mode (Haiku)` or `✗ blocked by auto mode (Hydrogen)`, and agy is told a blocked call was blocked; if neither model gives a verdict you are asked), and otherwise you are asked: Allow, Allow for this session, or Deny. For a command, "Allow for this session" covers that exact command line; for a Claude MCP tool, every later call of that tool (the question shows the arguments of this one). In a `-p` run, where no one can be asked, it is denied. Esc on the question denies it and stops the turn, as on Claude Code's own permission dialog. A denied command shows `✗ denied` on its row. agy's changes are not in Claude Code's `/rewind`; `/agy undo` takes back its file edits (not what its commands did).
- Screenshots go to agy as images with the prompt. If the bridge cannot be used (see below), they are written to a temporary folder instead (`agy-mode-<turn>` in your temp directory), the paths are named in the prompt, and the folder is deleted when the turn ends. How well Gemini reads a screenshot depends on the model (Hydrogen is small).
- Your `CLAUDE.md` files (your own in `~/.claude` and the project's `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`) are given to agy on its first turn of each session (up to 30,000 characters), since agy itself reads only `AGENTS.md` and `GEMINI.md`.
- A typed skill (`/name args`) reaches agy as the skill's expanded text, so agy follows it with its own tools. Claude Code's subagents and hooks are not available to agy (agy has its own subagents).
- **Claude's MCP tools:** agy can use the MCP tools of your Claude Code session (claude.ai connectors such as Gmail, Calendar, Drive, Notion, and your configured MCP servers) through two tools of a `claude` MCP server the bridge gives it: `claude_tools` finds tools by name or description, `claude_tool_call` calls one by name. Each call goes through the same permission path (Claude's rules, the mode, then you), shows as a `claude: <tool>` row, and runs in Claude Code with its own connection, without a Claude model request. Claude Code tells plugins a tool's description but not its input schema, so agy works out the arguments from the description and from the error a wrong call returns. On the first agy turn of a session agy gets the list of these tools (names by server, a few thousand characters), and again only when the list changes (a server connecting later, for one). The argument names of calls that worked (names only, never values) are remembered across sessions and shown with the tool, in the list and in `claude_tools`, and with the error of a failed call.
- If agy fails (not installed, quota, network), the error is shown and Claude is not asked. `/agy off` switches back.
- With `/agy auto`, the switch happens when a Claude request returns no answer at all; whether the real usage limit looks exactly like that was only checked with a rejected request (an invalid model id), not with an exhausted limit.

## What the plugin runs and sends

The plugin is one hooks module (`hooks/register.ts` with the pure logic in `lib/`) plus a small Node script (`bridge/acp.mjs`), and has no dependencies. Its only network traffic is to the bridge on `127.0.0.1`.

- **Bridge (each agy turn):** `node bridge/acp.mjs` in the session's folder (Node must be on `PATH`), which runs `agy acp` (agy's Agent Client Protocol over standard input/output) and continues this session's agy conversation. The mod writes the request (prompt, model, screenshots) to its standard input and reads its output lines. agy's permission questions are answered back over HTTP to the bridge, which listens on `127.0.0.1` on a random port and accepts only requests carrying a random token it hands to the mod; it never allows anything by itself. The same port serves agy the `claude` MCP server, under a second token that only reaches the MCP route (so agy cannot answer its own questions); a call there goes to the mod, which runs the Claude tool and returns its result. Esc stops the bridge, and agy exits with it.
- **Fallback:** if the bridge cannot start or agy refuses the session before the prompt is sent (no `node`, for example), the turn runs `agy --model <gemini model> --input-format stream-json --output-format stream-json [--conversation <id>]` instead, as before 0.8.0: there agy asks no permission questions, and screenshots go as temporary files (a short PowerShell or `sh`/`base64`/`rm` command writes and removes them). Once the prompt was sent, a failure is shown and nothing runs again. `/agy log` names the fallback and its reason.
- **Subprocess:** the rating call is `agy --model gemini-4-hydrogen-low` with the stream-json flags and the rating prompt (the first 8,000 characters of your prompt). agy sends prompts to Google under your own Antigravity sign-in and acts in the folder with its own tools. Nothing runs while `/agy` is off.
- **Hooks:** `turn.start` (reads the typed prompt), `turn.step` (answers it with agy; in `auto`, passes Claude's answer through), `command.run` (`/agy`), `session.start` (registers the command), `ui.render` on `SessionMode` (the label in the terminal), on `AbovePrompt` (the label on the desktop, and agy's plan and context band on both while it answers), on `AssistantMessage` (the tool and question rows above agy's answer) and on `Spinner` (what agy is doing).
- **Shared state:** it publishes `agy-mode.active` through `$.state`, true while agy-mode answers prompts itself, so a routing plugin can stay quiet, and `agy-mode.label` (its label, null otherwise), which token-weather (0.1.4 or newer) draws inside its band row on the desktop; without token-weather the plugin draws the label on a row above the prompt itself. It reads `token-weather.readings` only to tell whether that plugin runs, and the settings' `enabledPlugins` to see whether token-weather is turned off (its last readings then stay in the session state).
- **Local data:** the last 500 agy answers (rating, model, status, seconds, not your prompt text) in the plugin's own store, for `/agy log`, and for `/agy undo` the files agy edited in its last 10 turns, with the folder each turn ran in and the text before and after (a file over 300,000 characters, and older turns once all of it passes 2,000,000 characters, are kept without their text and cannot be undone; the store holds 4 MiB in all). `/agy undo` only takes back turns made in the folder it runs in. `/agy undo` writes files with `$.fs` and removes a file agy created with a short PowerShell or `rm` command (the path on its standard input).

## License

MIT, see [LICENSE](LICENSE).

## Development

```
node --test test/*.test.mjs
claude plugin validate .
```
