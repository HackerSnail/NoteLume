// The Harmony build supplies its UIAbility lifecycle and single-vault hooks
// through Vite. Desktop and ordinary web previews keep the regular Tauri flow.
export const platform = null
export const writeClipboardText = text => navigator.clipboard.writeText(text)
