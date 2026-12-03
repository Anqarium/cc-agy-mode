// The state this mod shares through `$.state` (any plugin reads a value, only its owner writes it).
//
// `agy-mode.active` is true while agy-mode answers prompts itself (`/agy on`, or `/agy auto` after Claude gave no
// answer), so a plugin that routes Claude requests, such as auto-model-effort, can stay quiet meanwhile.
export type AgyModeActive = boolean

declare module 'claude-code' {
  interface PluginState {
    'agy-mode': { active: AgyModeActive }
  }
}
