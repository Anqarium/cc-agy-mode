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

`/agy` has three modes, per session; every new session starts with it off.

| Command | What happens |
|---|---|
| `/agy on` | Every typed prompt is answered by Gemini through agy. No Claude request is made. |
| `/agy auto` | Claude answers as usual. When a Claude request gives no answer (for example the usage limit), that prompt is answered by Gemini, and the next prompts too until the full limit window (5-hour or weekly) resets, as Claude Code reports it, plus a minute; without that reading, for 15 minutes. The notice names the window and the time Claude is tried again. |
| `/agy off` | Claude answers again and sees agy's answers in the conversation. |
| `/agy` | Toggles between on and off. |
| `/agy usage` | Your Antigravity quota (`agy usage`): the Gemini weekly and 5-hour limits left, and when they reset. |
| `/agy log` | The last agy answers: model, rating, why agy answered, status, seconds. |

**Which Gemini model:** Hydrogen rates the prompt (0-100, one small agy call with the same rubric auto-model-effort gives Haiku), and the rating picks the model, following Google's [model guide](https://aistudio.google.com/docs/choosing-a-model): trivial → Hydrogen medium, simple → Hydrogen high, moderate → Neon medium, complex → Neon high, expert → Carbon high (Hydrogen is the fast, cheap one for everyday coding; Neon the middle one for multi-file work and debugging; Carbon the deepest and slowest, for the hardest problems). If the rating fails, Neon medium is used.

**What you see:** the answer is agy's text, with a `› tool: …` line for every tool agy starts. Every model has its own icon and color, as in auto-model-effort: 💧 Hydrogen (blue), 🔆 Neon (orange, bold), 💎 Carbon (pink, bold); none shares a color with auto-model-effort's models. The terminal shows a short label (`💎 Carbon · high`) right of the prompt; the desktop app shows it right-aligned on a row above the prompt. After each decision the full line (`… · expert 80 · agy auto`) is shown for a few seconds first. Esc stops agy.

**Memory:** each session keeps one agy conversation, so Gemini remembers its own earlier turns, and it is given the part of your Claude conversation it has not seen (up to the last 30,000 characters). A turn that fails does not count as seen.

**Know the limits:**

- agy edits files and runs commands with its own tools, outside Claude Code's permission prompts and `/rewind`.
- Screenshots reach agy as files: the plugin writes them to a temporary folder (`agy-mode-<turn>` in your temp directory), names the paths in the prompt so agy looks at them with its file tool, and deletes the folder when the turn ends. How well Gemini reads a screenshot depends on the model (Hydrogen is small); the answer says when they could not be passed.
- Your `CLAUDE.md` files (your own in `~/.claude` and the project's `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`) are given to agy on its first turn of each session (up to 30,000 characters), since agy itself reads only `AGENTS.md` and `GEMINI.md`.
- A typed skill (`/name args`) reaches agy as the skill's expanded text, so agy follows it with its own tools. Claude Code's MCP servers, subagents and hooks are not available to agy (agy has its own subagents and MCP servers).
- If agy fails (not installed, quota, network), the error is shown and Claude is not asked. `/agy off` switches back.
- With `/agy auto`, the switch happens when a Claude request returns no answer at all; whether the real usage limit looks exactly like that was only checked with a rejected request (an invalid model id), not with an exhausted limit.

## What the plugin runs and sends

The plugin is one hooks module (`hooks/register.ts` with the pure logic in `lib/`) and has no dependencies. It makes no network requests itself. A turn with screenshots also runs a short PowerShell (Windows) or `sh`/`base64`/`rm` (elsewhere) command to write and remove the temporary image files.

- **Subprocess:** `agy --model <gemini model> --input-format stream-json --output-format stream-json [--conversation <id>]` in the session's folder, with the prompt (and the part of the conversation agy has not seen) on its standard input, and the rating call the same way with the rating prompt (the first 8,000 characters of your prompt). agy sends them to Google under your own Antigravity sign-in and acts in the folder with its own tools. Nothing runs while `/agy` is off.
- **Hooks:** `turn.start` (reads the typed prompt), `turn.step` (answers it with agy; in `auto`, passes Claude's answer through), `command.run` (`/agy`), `session.start` (registers the command), `ui.render` on `SessionMode` (the label in the terminal) and on `AbovePrompt` (the label on the desktop).
- **Shared state:** it publishes `agy-mode.active` through `$.state`, true while agy-mode answers prompts itself, so a routing plugin can stay quiet, and `agy-mode.label` (its label, null otherwise), which token-weather (0.1.4 or newer) draws inside its band row on the desktop; without token-weather the plugin draws the label on a row above the prompt itself. It reads `token-weather.readings` only to tell whether that plugin runs.
- **Local data:** the last 500 agy answers (rating, model, status, seconds, not your prompt text) in the plugin's own store, for `/agy log`.

## License

MIT, see [LICENSE](LICENSE).

## Development

```
node --test test/*.test.mjs
claude plugin validate .
```
