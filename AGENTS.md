---
description: Workspace rules for File Navigator (+) feature additions and settings behavior.
---

# Project Instructions

## `+ feature` Rule (Settings / Gear Icon Integration)

When the user starts a prompt with `+ feature` (or requests a new `+` feature for this extension fork):

1. **Always make it configurable**: Implement every `+ feature` as an option, toggle, or selector (not an irreversible, always-on replacement of existing behavior), preserving the original/classic behavior as an available choice.
2. **Expose it via the main files view gear icon**: Make the setting accessible from the settings gear icon (`button.fn-settings` in `listing.js`), which opens the extension's settings (`options.html` / `options.js` backed by `DEFAULT_SETTINGS` in `shared.js`).
   - Example: If adding a minimal theme, provide a theme selector (e.g., **Classic** vs **Minimal**) in those settings rather than replacing the classic theme unconditionally.
3. **React live where applicable**: Ensure settings updates propagate cleanly via `chrome.storage` (`getSettings()` / `chrome.storage.onChanged`) so open views reflect changes consistently.
