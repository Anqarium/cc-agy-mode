// The state this mod shares through `$.state` (any plugin reads a value, only its owner writes it).
//
// `agy-mode.active` is true while agy-mode answers prompts itself (`/agy on`, or `/agy auto` after Claude gave no
// answer), so a plugin that routes Claude requests, such as auto-model-effort, can stay quiet meanwhile.
export type AgyModeActive = boolean

// `agy-mode.label` is agy-mode's mode label (`💎 Carbon · high`), or null when agy-mode is not answering. On the desktop
// token-weather draws it inside its own band row (the band is an opaque node to other plugins), in place of
// auto-model-effort's label.
export type AgyModeLabel = { text: string; color?: string; bold?: boolean }

declare module 'claude-code' {
  interface PluginState {
    'agy-mode': { active: AgyModeActive; label: AgyModeLabel | null }
    // token-weather's own value, declared only so this mod can tell whether it runs.
    'token-weather': { readings: { tokens: number; window: number; percent: number }[] }
  }
}
