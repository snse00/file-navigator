# File Navigator

A Chromium extension (`file:///*`) that turns Chrome's plain local directory listings into a fast, keyboard-friendly file explorer with split-view document preview, browser Back/Forward history, Markdown/Notebook/CSV/code rendering, and a built-in music player.

## Features

- **Folder Explorer (`file:///`)**
  - Replaces Chrome's built-in directory listing with a sortable **List** or **Grid** (with lazy-loaded image/video thumbnails) view, type-ahead jump, live search filter (`/`), clickable breadcrumbs, and a folder tab favicon (`icons/icons8-folder-48.svg`).
  - Remembers per-folder List/Grid layout and supports single-click or double-click open modes, plus hidden-file toggling and custom sorting (`Name`, `Date modified`, `Size`).

- **Files Sidebar (Split View) & Hover-Peek Drawer**
  - Opens documents side-by-side with the folder browser (or switchable to full-tab mode in settings) with a resizable splitter.
  - **Collapsible sidebar & hover-peek:** Collapse the sidebar (`<<`) for full-width document reading; hover over `>>` (with a 600ms arming cue and 1500ms open) to slide out a non-reflowing overlay drawer to pick another file, or click `||` to dock it back to the side.

- **Seamless Browser Back/Forward History**
  - Tracks per-tab navigation across folder browsing, opening/switching documents, closing document view, and full-page file views (`Chrome Back/Forward`, mouse side buttons, `Alt+←` / `Alt+→`), while keeping UI layout preferences (like sidebar collapse state) decoupled from history steps.
  - Persists tab history stacks compactly in `chrome.storage.local` across reloads and browser restarts.

- **Built-in Document, Code, & Media Viewers**
  - **Markdown & Jupyter Notebooks (`.md`, `.ipynb`):** Rendered with syntax-highlighted code blocks, clickable relative links, and a Rendered / Source toggle.
  - **CSV / TSV & Code/Config files:** Formatted tables for `.csv`/`.tsv`, syntax highlighting for Python, JSON, YAML, TOML, SQL, shell scripts, diffs, and more.
  - **Images & Videos:** Zoom (`+`, `-`, `0`, `1`), pinch-to-zoom in sidebar mode, fullscreen (`F`), and configurable slideshows / play-all-videos (`Space` or `S`).
  - **Music Player:** Plays all audio tracks in a folder continuously with album cover detection, shuffle, repeat (`off` / `all` / `one`), volume persistence, and Media Session controls.

- **Themes & Document Dark Mode**
  - **Default** and customizable **Colors** theme with optional UI borders.
  - Smart **Document Dark Mode** (`Auto`, `Always dark`, `Off`) that adapts text, HTML, PDF embeds, and embedded external viewers (including Dark Reader synchronization).

- **Keyboard Shortcuts & Quick Actions**
  - Arrow keys / `Enter` / `Backspace` for browsing, `Alt+Shift+E` to open the folder view, `Alt+Shift+Left` / `Alt+Shift+Right` to step through sibling files, and `Ctrl+C` (with no text selected) to copy a file's local path (or image + path).

## Installation (Unpacked)

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select this directory.
3. Open **Details** for **File Navigator** and enable **Allow access to file URLs** (required for `file:///` browsing).
