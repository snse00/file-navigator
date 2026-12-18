// Shared by the background worker, the content scripts and the options page.

// Text formats Chrome downloads instead of showing (it goes by the system's
// file type for each extension). They open in the extension's text viewer.
const VIEWER_EXTS = ['csv', 'tsv', 'yaml', 'yml', 'toml', 'sql', 'srt', 'php', 'pl', 'rb', 'fish', 'tsx', 'mts', 'cts'];
// Markdown and Jupyter notebooks also open in the viewer, which renders them.
const MARKDOWN_EXTS = ['md', 'markdown', 'mdown', 'mkd'];
const NOTEBOOK_EXTS = ['ipynb'];
// Python, GenAI, structured configs, and common text formats routed to the formatted viewer.
const CODE_LANGUAGES = {
  py: 'python', pyw: 'python', pyi: 'python', pyx: 'python',
  json: 'json', jsonl: 'json',
  xml: 'xml',
  yaml: 'yaml', yml: 'yaml',
  toml: 'ini', ini: 'ini', cfg: 'ini', conf: 'ini', env: 'ini',
  sh: 'bash', bash: 'bash', zsh: 'bash',
  sql: 'sql',
  diff: 'diff', patch: 'diff',
  txt: 'plaintext', log: 'plaintext', prompt: 'plaintext', rst: 'plaintext', tex: 'plaintext',
};
// Videos Chrome downloads although it can usually play them (QuickTime .mov is
// mostly H.264). The viewer shows them in a video player.
const VIEWER_VIDEO_EXTS = ['mov'];

const CATEGORIES = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'svg', 'ico', 'jxl'],
  video: ['mp4', 'webm', 'm4v', 'ogv', 'mkv', ...VIEWER_VIDEO_EXTS],
  audio: ['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus'],
  pdf: ['pdf'],
  text: [
    'txt', ...MARKDOWN_EXTS, ...NOTEBOOK_EXTS, 'log', 'json', 'jsonl', 'xml', 'ini', 'conf', 'cfg', 'env', 'lock',
    'properties', 'diff', 'patch', 'prompt', 'rst', 'tex', 'bib', 'vtt', 'org', 'adoc',
    'c', 'h', 'cpp', 'hpp', 'css', 'scss', 'less', 'go', 'java', 'kt', 'swift', 'js', 'mjs', 'jsx', 'ts', 'lua',
    'nix', 'py', 'pyw', 'pyi', 'pyx', 'rs', 'sh', 'bash', 'zsh', 'gradle', 'svelte', 'vue',
    ...VIEWER_EXTS,
  ],
  html: ['html', 'htm'],
};
// Left out on purpose: tiff. Chrome downloads it and can't show it.

function extOf(name) {
  return name.includes('.') ? name.split('.').pop().toLowerCase() : '';
}

// Unknown types form their own group per extension.
function categoryOf(name) {
  const ext = extOf(name);
  for (const [cat, exts] of Object.entries(CATEGORIES)) {
    if (exts.includes(ext)) return cat;
  }
  return 'ext:' + ext;
}

// What a file looks like in the UI: its category, or 'other' for unknown types.
function kindOf(name) {
  const cat = categoryOf(name);
  return cat.startsWith('ext:') ? 'other' : cat;
}

const VIEWER_PAGE = 'viewer.html';
const PLAYER_PAGE = 'player.html';

const NON_PREVIEWABLE_EXTS = new Set([
  'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'cab', 'lz', 'lz4',
  'exe', 'msi', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'apk', 'ipa', 'bat', 'cmd', 'com',
  'iso', 'img', 'bin', 'cue', 'vmdk', 'vdi', 'qcow2',
  'dll', 'so', 'dylib', 'o', 'a', 'lib', 'class', 'pyc', 'pyo', 'wasm',
  'odt', 'ods', 'odp', 'rtf', 'pages', 'numbers', 'key',
  'psd', 'ai', 'eps', 'sketch', 'fig', 'xd', 'blend', 'fbx', 'obj', 'stl', 'glb', 'gltf',
  'ttf', 'otf', 'woff', 'woff2', 'eot',
  'db', 'sqlite', 'sqlite3', 'mdb', 'accdb', 'parquet', 'arrow', 'feather', 'pkl', 'pickle', 'pt', 'pth', 'safetensors', 'onnx', 'gguf',
]);

const isMarkdown = (name) => MARKDOWN_EXTS.includes(extOf(name));
const isNotebook = (name) => NOTEBOOK_EXTS.includes(extOf(name));
const codeLanguageOf = (name) => CODE_LANGUAGES[extOf(name)] || null;
const isNonPreviewable = (name) => NON_PREVIEWABLE_EXTS.has(extOf(name));

// The URL to show a file at: the file itself, the viewer for Markdown, notebooks,
// Python/GenAI text formats and formats Chrome would download, or the music player.
function openUrl(fileUrl, settings = DEFAULT_SETTINGS) {
  const name = decodeURIComponent(new URL(fileUrl).pathname.split('/').pop());
  const ext = extOf(name);
  const page =
    settings.musicPlayer && categoryOf(name) === 'audio' ? PLAYER_PAGE
    : VIEWER_EXTS.includes(ext) || VIEWER_VIDEO_EXTS.includes(ext) || isMarkdown(name) || isNotebook(name) || ext in CODE_LANGUAGES ? VIEWER_PAGE
    : null;
  return page ? `${chrome.runtime.getURL(page)}?file=${encodeURIComponent(fileUrl)}` : fileUrl;
}

// In split-view (sidebar mode), keep Chrome-playable videos (.mp4, .webm, etc.)
// on their native file:// URL so third-party extensions (e.g. Video Speed
// Controller) can inject into them, while routing non-previewable files to an
// inline fallback card.
function openSidebarUrl(fileUrl, settings = DEFAULT_SETTINGS) {
  const name = decodeURIComponent(new URL(fileUrl).pathname.split('/').pop());
  if (isNonPreviewable(name)) {
    return `${chrome.runtime.getURL(VIEWER_PAGE)}?file=${encodeURIComponent(fileUrl)}&unsupported=1`;
  }
  return openUrl(fileUrl, settings);
}

// The file a tab shows, also when that's the viewer or the music player.
function fileUrlOf(tabUrl) {
  try {
    const page = [VIEWER_PAGE, PLAYER_PAGE].find((p) => tabUrl?.startsWith(chrome.runtime.getURL(p)));
    return page ? new URL(tabUrl).searchParams.get('file') : tabUrl;
  } catch {
    return tabUrl;
  }
}

// A file URL as a path to paste elsewhere: /home/me/a.txt, or C:\Users\a.txt
// on Windows. Folders lose their trailing slash.
function filePath(fileUrl) {
  try {
    let path = decodeURIComponent(new URL(fileUrl).pathname);
    if (path.length > 1) path = path.replace(/\/$/, '');
    return /^\/[a-z]:\//i.test(path) ? path.slice(1).replace(/\//g, '\\') : path;
  } catch {
    return fileUrl || '';
  }
}

// Copies an image as PNG together with its path as text, so apps that take
// images paste the image and text fields the path. The background converts
// the file (the clipboard only takes PNG); handing the clipboard a promise
// keeps the key press's permission meanwhile.
function copyImageAndPath(fileUrl) {
  const png = chrome.runtime.sendMessage({ type: 'image-png', url: fileUrl }).then(async (res) => {
    if (!res?.png) throw new Error(res?.error || 'No image');
    return (await fetch(res.png)).blob();
  });
  const path = new Blob([filePath(fileUrl)], { type: 'text/plain' });
  return navigator.clipboard.write([new ClipboardItem({ 'image/png': png, 'text/plain': path })]);
}

// Images in a music folder used as its cover.
const COVER_NAMES = /^(cover|folder|front|album|albumart)\.(jpe?g|png|webp)$/i;

// File-type icons, used as CSS masks by the folder view and the header bar.
const KIND_ICONS = {
  other: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cmask id='m'%3E%3Crect width='24' height='24' fill='white'/%3E%3Cpath d='M13.5 2v5a1.5 1.5 0 0 0 1.5 1.5h5' fill='none' stroke='black' stroke-width='1.6'/%3E%3C/mask%3E%3Cpath d='M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z' mask='url%28%23m%29'/%3E%3C/svg%3E")`,
  text: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cmask id='m'%3E%3Crect width='24' height='24' fill='white'/%3E%3Cpath d='M13.5 2v5a1.5 1.5 0 0 0 1.5 1.5h5' fill='none' stroke='black' stroke-width='1.6'/%3E%3Cpath d='M8 13h8M8 16.5h5.5' fill='none' stroke='black' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/mask%3E%3Cpath d='M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z' mask='url%28%23m%29'/%3E%3C/svg%3E")`,
  pdf: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cmask id='m'%3E%3Crect width='24' height='24' fill='white'/%3E%3Cpath d='M13.5 2v5a1.5 1.5 0 0 0 1.5 1.5h5' fill='none' stroke='black' stroke-width='1.6'/%3E%3Crect x='7' y='12' width='10' height='6' rx='1.2' fill='black'/%3E%3C/mask%3E%3Cpath d='M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z' mask='url%28%23m%29'/%3E%3C/svg%3E")`,
  html: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cmask id='m'%3E%3Crect width='24' height='24' fill='white'/%3E%3Cpath d='M13.5 2v5a1.5 1.5 0 0 0 1.5 1.5h5' fill='none' stroke='black' stroke-width='1.6'/%3E%3Cpath d='M10 12.5 7.6 15l2.4 2.5M14 12.5l2.4 2.5-2.4 2.5' fill='none' stroke='black' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/mask%3E%3Cpath d='M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z' mask='url%28%23m%29'/%3E%3C/svg%3E")`,
  image: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cmask id='m'%3E%3Crect width='24' height='24' fill='white'/%3E%3Ccircle cx='8.8' cy='8.8' r='1.9' fill='black'/%3E%3Cpath d='M5.5 18.5 10 13l3 3.5 2.2-2.4 3.3 4.4z' fill='black'/%3E%3C/mask%3E%3Cpath d='M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z' mask='url%28%23m%29'/%3E%3C/svg%3E")`,
  video: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cmask id='m'%3E%3Crect width='24' height='24' fill='white'/%3E%3Cpath d='M10 9v6l5.2-3z' fill='black'/%3E%3C/mask%3E%3Cpath d='M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z' mask='url%28%23m%29'/%3E%3C/svg%3E")`,
  audio: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Ccircle cx='7.5' cy='17.5' r='3'/%3E%3Ccircle cx='17.5' cy='15.5' r='3'/%3E%3Cpath d='M8.7 17.5V6.2L20.5 3.5v12h-1.8V7.6L10.5 9.5v8z'/%3E%3C/svg%3E")`,
  dir: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M2 6a2 2 0 0 1 2-2h5l2 2.5h9a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z'/%3E%3C/svg%3E")`,
};

const DEFAULT_SETTINGS = {
  sortBy: 'name', // name | mtime | size
  sortDir: 'asc', // asc | desc
  grouping: 'kind', // kind | extension | all
  showHidden: false,
  wrap: false,
  label: 'brief', // off | brief | always
  folderView: true,
  fileOpenMode: 'sidebar', // sidebar | page
  openWith: 'double', // double (a click selects) | single
  startFolder: '', // empty: the last folder browsed
  folderLayout: 'auto', // auto | list | grid
  fileBar: 'explorer', // explorer | always | never
  markdownView: 'rendered', // rendered | source
  csvView: 'rendered', // rendered (a table) | source
  slideshowSeconds: 5,
  musicPlayer: true,
  theme: 'classic', // classic | minimal
  minimalColor: '#18181a',
  showBorders: true,
  docTheme: 'auto', // auto | dark | off
  darkenExternalViewers: true,
  // Changed in the music player itself.
  playerShuffle: false,
  playerRepeat: 'off', // off | all | one
};

function normalizeHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value.trim())
    ? value.trim().toLowerCase()
    : DEFAULT_SETTINGS.minimalColor;
}

// Derives readable foreground, border, hover and accent tokens from one chosen
// background hex colour so the minimal theme stays legible on any pick.
function minimalPalette(hex) {
  const bg = normalizeHexColor(hex);
  const r = parseInt(bg.slice(1, 3), 16);
  const g = parseInt(bg.slice(3, 5), 16);
  const b = parseInt(bg.slice(5, 7), 16);
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const dark = lum < 0.179;
  const text = dark ? '#ececea' : '#1d1d1b';
  const accent = dark ? '#6f9df0' : '#2f6fdb';
  const accentText = dark ? '#0e1420' : '#ffffff';
  // Subtle shade steps of the chosen color for borderless UI sections/controls;
  // near-white picks step gently darker instead so edges stay visible.
  const controlMix = lum >= 0.75 ? '#000000' : '#ffffff';
  const step = lum >= 0.75 ? 4 : dark ? 5 : 14;
  const surface = `color-mix(in srgb, ${bg} ${100 - step}%, ${controlMix})`;
  const control = `color-mix(in srgb, ${bg} ${100 - step * 2}%, ${controlMix})`;
  const controlActive = `color-mix(in srgb, ${bg} ${100 - step * 3}%, ${controlMix})`;
  return {
    bg,
    dark,
    colorScheme: dark ? 'dark' : 'light',
    text,
    muted: `color-mix(in srgb, ${text} 64%, ${bg})`,
    border: `color-mix(in srgb, ${text} 18%, ${bg})`,
    hover: `color-mix(in srgb, ${text} 7%, ${bg})`,
    accent,
    accentText,
    selected: `color-mix(in srgb, ${accent} 20%, ${bg})`,
    surface,
    control,
    controlActive,
  };
}

const MINIMAL_VAR_PROPS = [
  ['--fn-minimal-bg', 'bg'],
  ['--fn-minimal-text', 'text'],
  ['--fn-minimal-muted', 'muted'],
  ['--fn-minimal-border', 'border'],
  ['--fn-minimal-hover', 'hover'],
  ['--fn-minimal-accent', 'accent'],
  ['--fn-minimal-accent-text', 'accentText'],
  ['--fn-minimal-selected', 'selected'],
  ['--fn-minimal-surface', 'surface'],
  ['--fn-minimal-control', 'control'],
  ['--fn-minimal-control-active', 'controlActive'],
];

// Applies theme and border classes/variables to a root element or shadow bar.
function applyUiSettings(settings = DEFAULT_SETTINGS, target = document.documentElement) {
  if (!target) return;
  const minimal = settings.theme === 'minimal';
  const noBorders = settings.showBorders === false;
  target.classList.toggle('fn-theme-minimal', minimal);
  target.classList.toggle('fn-no-borders', noBorders);
  if (minimal) {
    const palette = minimalPalette(settings.minimalColor);
    target.classList.toggle('fn-theme-dark', palette.dark);
    target.classList.toggle('fn-theme-light', !palette.dark);
    target.style.colorScheme = palette.colorScheme;
    for (const [prop, key] of MINIMAL_VAR_PROPS) target.style.setProperty(prop, palette[key]);
  } else {
    target.classList.remove('fn-theme-dark', 'fn-theme-light');
    target.style.removeProperty('color-scheme');
    for (const [prop] of MINIMAL_VAR_PROPS) target.style.removeProperty(prop);
  }
}

// Detects when Dark Reader is actively styling the given document so we avoid
// double-darkening and can mirror its state to sidebar viewer frames.
function hasDarkReader(doc = document) {
  const root = doc?.documentElement;
  if (!root) return false;
  if ('darkreaderMode' in root.dataset || 'darkreaderScheme' in root.dataset || root.classList.contains('darkreader')) {
    return true;
  }
  if (doc.querySelector('meta[name="darkreader"]')) return true;
  for (const style of doc.querySelectorAll('style.darkreader, link.darkreader')) {
    if (style.tagName === 'LINK' || style.textContent.trim().length > 0) return true;
  }
  return false;
}

// Watches root/head attributes and style injections to notify when Dark Reader toggles.
function watchDarkReader(onChange, { doc = document, delayMs = 30 } = {}) {
  let last = hasDarkReader(doc);
  let timer = null;
  let headObserved = false;
  const sync = () => {
    clearTimeout(timer);
    timer = null;
    const now = hasDarkReader(doc);
    if (now === last) return false;
    last = now;
    onChange(now);
    return true;
  };
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(sync, delayMs);
  };
  const observeHead = () => {
    if (!headObserved && doc.head) {
      headObserved = true;
      observer.observe(doc.head, { childList: true, subtree: true });
    }
  };
  const observer = new MutationObserver(() => {
    observeHead();
    schedule();
  });
  if (doc.documentElement) {
    observer.observe(doc.documentElement, {
      childList: true,
      attributes: true,
      attributeFilter: ['data-darkreader-mode', 'data-darkreader-scheme', 'class'],
    });
  }
  observeHead();
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', observeHead, { once: true });
  return {
    sync,
    current: () => last,
    disconnect: () => {
      clearTimeout(timer);
      observer.disconnect();
    },
  };
}

// Smart document dark mode: follows Dark/Colors-dark UI or active Dark Reader on the
// parent tab in 'auto', forces in 'dark', disables in 'off'.
function isDocDarkEnabled(settings = DEFAULT_SETTINGS, parentDarkReader = false) {
  if (settings.docTheme === 'dark') return true;
  if (settings.docTheme === 'off') return false;
  if (parentDarkReader) return true;
  if (settings.theme === 'minimal') return minimalPalette(settings.minimalColor).dark;
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

let settingsPromise = null;
if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((_changes, area) => {
    if (area === 'sync') settingsPromise = null;
  });
}

function getSettings() {
  if (!settingsPromise) {
    settingsPromise = chrome.storage.sync
      .get(null)
      .then((stored) => {
        const clean = stored || {};
        // Before 0.7 there were ‹ › buttons at the page edges; they're in the header
        // bar now, so keep them visible for anyone who had them on.
        const hadArrows = (clean.arrows && clean.arrows !== 'off') || clean.edgeArrows;
        if (hadArrows && !('fileBar' in clean)) clean.fileBar = 'always';
        return { ...DEFAULT_SETTINGS, ...clean };
      })
      .catch(() => ({ ...DEFAULT_SETTINGS }));
  }
  return settingsPromise;
}

const FOLDER_FAVICON = 'icons/icons8-folder-48.svg';

// Sets the folder favicon on file:// pages that don't already define one.
function applyFolderFavicon() {
  if (typeof document === 'undefined' || location.protocol !== 'file:') return;
  if (document.querySelector('link[rel~="icon" i]')) return;
  const head = document.head || document.documentElement;
  if (!head) return;
  const link = document.createElementNS('http://www.w3.org/1999/xhtml', 'link');
  link.rel = 'icon';
  link.type = 'image/svg+xml';
  link.href = chrome.runtime.getURL(FOLDER_FAVICON);
  head.append(link);
}

// Registers or syncs a top-level file view in the active tab's history stack.
async function syncPageHistory(fileUrl) {
  if (window.top !== window) return;
  const saved = history.state;
  if (saved?.fnStackId && saved?.state) {
    await chrome.runtime
      .sendMessage({
        type: 'history-sync',
        stackId: saved.fnStackId,
        entryId: saved.fnEntryId,
        entry: saved.state,
      })
      .catch(() => null);
    return;
  }
  const entry = { k: 'file', f: fileUrl, s: 0 };
  const res = await chrome.runtime.sendMessage({ type: 'history-init', entry }).catch(() => null);
  if (!res || res.error) return;
  history.replaceState({ fnStackId: res.stackId, fnEntryId: res.entryId, state: res.entry || entry }, '');
}
