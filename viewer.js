// The extension's viewer, opened as viewer.html?file=<file URL>[&view=rendered|source]:
// - text formats Chrome downloads instead of showing (see VIEWER_EXTS),
// - Markdown, rendered, and CSV/TSV, as a table, each with a switch to the
//   source text,
// - videos Chrome downloads but can play (see VIEWER_VIDEO_EXTS).

const params = new URLSearchParams(location.search);
// The file without its #fragment, which Markdown uses to jump to a heading.
const requested = new URL(params.get('file'));
const fragment = decodeURIComponent(requested.hash.slice(1));
requested.hash = '';

const fileName = decodeURIComponent(requested.pathname.split('/').pop());
const isVideo = categoryOf(fileName) === 'video';
const isUnsupported = params.get('unsupported') === '1';

window.FN_FILE_URL = requested.href;
window.FN_CONTENT_TYPE = isVideo ? 'video/mp4' : isUnsupported ? 'application/x-fn-unsupported' : 'text/plain';
document.title = fileName;

let parentDarkReader = params.get('dark') === '1';
let parentPalette = null;
let latestSettings = DEFAULT_SETTINGS;
if (parentDarkReader) document.documentElement.classList.add('fn-doc-dark');

function applyViewerSettings(s = latestSettings) {
  latestSettings = s;
  applyUiSettings(s);
  const dark = isDocDarkEnabled(s, parentDarkReader) && !hasDarkReader();
  const root = document.documentElement;
  root.classList.toggle('fn-doc-dark', dark);
  if (dark && s.theme !== 'minimal' && parentDarkReader && parentPalette) {
    root.style.setProperty('--md-bg', parentPalette.bg);
    root.style.setProperty('--md-text', parentPalette.fg);
  } else {
    root.style.removeProperty('--md-bg');
    root.style.removeProperty('--md-text');
  }
}

window.FN_BAR_STATE = chrome.runtime.sendMessage({ type: 'bar-state', url: requested.href }).catch(() => null);
Promise.all([getSettings(), window.FN_BAR_STATE]).then(([s, state]) => {
  parentDarkReader = !!state?.parentDarkReader;
  parentPalette = state?.parentPalette || null;
  applyViewerSettings(s);
});

watchDarkReader(() => applyViewerSettings());

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type !== 'parent-dark-reader') return;
  parentDarkReader = !!msg.active;
  parentPalette = msg.palette || null;
  applyViewerSettings();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', async () => applyViewerSettings(await getSettings()));
chrome.storage.onChanged.addListener(async (_changes, area) => {
  if (area === 'sync') applyViewerSettings(await getSettings());
});

// Formats with a second view next to the source text.
const VIEWS = {
  markdown: { matches: isMarkdown, label: 'Rendered', setting: 'markdownView', render: renderMarkdown },
  notebook: { matches: isNotebook, label: 'Notebook', defaultView: 'rendered', render: renderNotebook },
  csv: { matches: (name) => ['csv', 'tsv'].includes(extOf(name)), label: 'Table', setting: 'csvView', render: renderCsv },
  code: { matches: (name) => !!codeLanguageOf(name), label: 'Formatted', defaultView: 'rendered', render: renderCode },
};
const format = Object.entries(VIEWS).find(([, v]) => v.matches(fileName))?.[0];

// Extension pages with file access can read file:// URLs with XHR (not fetch).
// This script runs in <head>, so the file can arrive before the page exists.
const loaded =
  !isVideo &&
  !isUnsupported &&
  new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', FN_FILE_URL);
    xhr.onload = () => resolve(xhr.responseText);
    xhr.onerror = () => resolve(`Could not read ${FN_FILE_URL}.\nIs "Allow access to file URLs" on for File Navigator?`);
    xhr.send();
  });

document.addEventListener('DOMContentLoaded', async () => {
  if (isVideo) return showVideo();
  if (isUnsupported) return showUnsupported();
  const text = await loaded;
  document.getElementById('fn-text').textContent = text;
  if (!format) return;
  const view = VIEWS[format];
  document.documentElement.classList.add(`fn-${format}`);
  const container = document.getElementById('fn-rendered');
  container.className = format;
  view.render(text, container);
  setUpSwitch(view.label);
  const settings = await getSettings();
  setView(params.get('view') || (view.setting ? settings[view.setting] : view.defaultView));
  if (fragment) document.getElementById(fragment)?.scrollIntoView();
});

function setUpSwitch(label) {
  const toggle = document.getElementById('fn-view-switch');
  toggle.querySelector('[data-view="rendered"]').textContent = label;
  toggle.hidden = false;
  toggle.addEventListener('click', (e) => {
    const view = e.target.closest('button')?.dataset.view;
    if (!view) return;
    setView(view);
    // Remembered for this page, so reloading keeps it.
    const url = new URL(location.href);
    url.searchParams.set('view', view);
    history.replaceState(history.state, '', url);
  });
}

function setView(view) {
  const rendered = view !== 'source';
  document.documentElement.classList.toggle('fn-rendered', rendered);
  document.getElementById('fn-text').hidden = rendered;
  document.getElementById('fn-rendered').hidden = !rendered;
  for (const button of document.querySelectorAll('#fn-view-switch button')) {
    button.setAttribute('aria-pressed', button.dataset.view === (rendered ? 'rendered' : 'source'));
  }
}

// Markdown --------------------------------------------------------------------

// GitHub-style heading ids, so links like #installation work.
function slug(text) {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-');
}

function renderMarkdown(text, article) {
  // Markdown can contain raw HTML, so the result is sanitised before use.
  article.innerHTML = DOMPurify.sanitize(marked.parse(text, { gfm: true }));

  const seen = new Map();
  for (const h of article.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const base = slug(h.textContent);
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    h.id = n ? `${base}-${n}` : base;
  }

  // Relative links and images are relative to the file, not to this page.
  for (const img of article.querySelectorAll('img[src]')) {
    img.src = new URL(img.getAttribute('src'), FN_FILE_URL).href;
  }
  for (const a of article.querySelectorAll('a[href]')) {
    if (!a.getAttribute('href').startsWith('#')) a.href = new URL(a.getAttribute('href'), FN_FILE_URL).href;
  }

  // Links to local files and folders go through the background, so Markdown
  // opens rendered again and folders open in the folder view. Web links and
  // #headings work as usual.
  const follow = (e, newTab) => {
    const a = e.target.closest('a[href]');
    if (!a) return;
    const rawHref = a.getAttribute('href') || '';
    if (rawHref.startsWith('#') && !newTab) {
      const target = document.getElementById(decodeURIComponent(rawHref.slice(1)));
      if (target) {
        e.preventDefault();
        target.scrollIntoView();
        history.replaceState(history.state, '', rawHref);
      }
      return;
    }
    if (!a.href.startsWith('file://')) return;
    e.preventDefault();
    chrome.runtime.sendMessage(newTab ? { type: 'open', url: a.href, newTab } : { type: 'go', url: a.href });
  };
  article.addEventListener('click', (e) => follow(e, e.ctrlKey || e.metaKey));
  article.addEventListener('auxclick', (e) => e.button === 1 && follow(e, true));

  highlightCode(article);
}

// Syntax highlighting for code blocks that name a language (```js, ```python, etc.).
// The library is only loaded once when there is something to highlight.
async function highlightCode(article) {
  const blocks = [...article.querySelectorAll('pre > code[class*="language-"]')];
  if (!blocks.length) return;
  if (!window.hljs) {
    await new Promise((resolve, reject) => {
      const script = Object.assign(document.createElement('script'), { src: 'vendor/highlight.min.js' });
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }
  for (const code of blocks) {
    const language = code.className.match(/language-(\S+)/)[1];
    // Unknown languages stay plain rather than being guessed.
    if (hljs.getLanguage(language)) hljs.highlightElement(code);
  }
}

// Notebook (.ipynb) & Formatted Code / XML / JSON / Text ----------------------

function cellText(val) {
  return Array.isArray(val) ? val.join('') : typeof val === 'string' ? val : '';
}

function stripAnsi(str) {
  return str.replace(/\x1b\[[0-9;]*[mGKHF]/g, '');
}

function createCodeBox(text, language, { showLineNumbers = true } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'fn-code-box';
  if (showLineNumbers) {
    const gutter = document.createElement('pre');
    gutter.className = 'fn-gutter';
    gutter.setAttribute('aria-hidden', 'true');
    const lineCount = text.split('\n').length;
    const nums = [];
    for (let i = 1; i <= lineCount; i++) nums.push(i);
    gutter.textContent = nums.join('\n');
    wrap.append(gutter);
  }
  const pre = document.createElement('pre');
  pre.className = 'fn-code-pre';
  const code = document.createElement('code');
  if (language && language !== 'plaintext') code.className = `language-${language}`;
  code.textContent = text;
  pre.append(code);
  wrap.append(pre);
  return wrap;
}

function renderNotebook(text, container) {
  let nb;
  try {
    nb = JSON.parse(text);
  } catch (err) {
    const warn = document.createElement('p');
    warn.className = 'fn-parse-error';
    warn.textContent = `Could not parse notebook JSON: ${err.message}`;
    container.append(warn, createCodeBox(text, 'json'));
    highlightCode(container);
    return;
  }

  const cells = Array.isArray(nb.cells) ? nb.cells : [];
  const meta = document.createElement('div');
  meta.className = 'fn-doc-meta';
  const kernel = nb.metadata?.kernelspec?.display_name || nb.metadata?.language_info?.name || 'Python';
  const pyVer = nb.metadata?.language_info?.version ? ` · ${nb.metadata.language_info.version}` : '';
  meta.textContent = `${kernel}${pyVer} · ${cells.length} ${cells.length === 1 ? 'cell' : 'cells'}`;
  container.append(meta);

  const defaultLang = nb.metadata?.kernelspec?.language || nb.metadata?.language_info?.name || 'python';

  for (const cell of cells) {
    const cellEl = document.createElement('section');
    cellEl.className = `fn-nb-cell fn-nb-${cell.cell_type || 'raw'}`;
    const src = cellText(cell.source);

    if (cell.cell_type === 'markdown') {
      const md = document.createElement('div');
      md.className = 'markdown fn-nb-md';
      renderMarkdown(src, md);
      cellEl.append(md);
    } else if (cell.cell_type === 'code') {
      const row = document.createElement('div');
      row.className = 'fn-nb-row';
      const prompt = document.createElement('div');
      prompt.className = 'fn-nb-prompt';
      prompt.textContent = `In [${cell.execution_count ?? ' '}]:`;
      row.append(prompt, createCodeBox(src, defaultLang, { showLineNumbers: false }));
      cellEl.append(row);

      if (Array.isArray(cell.outputs) && cell.outputs.length) {
        const outs = document.createElement('div');
        outs.className = 'fn-nb-outputs';
        for (const out of cell.outputs) {
          const outNode = renderNotebookOutput(out);
          if (outNode) outs.append(outNode);
        }
        if (outs.childNodes.length) cellEl.append(outs);
      }
    } else {
      cellEl.append(createCodeBox(src, 'plaintext', { showLineNumbers: false }));
    }
    container.append(cellEl);
  }
  highlightCode(container);
}

function renderNotebookOutput(out) {
  const box = document.createElement('div');
  box.className = 'fn-nb-out';

  if (out.output_type === 'stream') {
    const pre = document.createElement('pre');
    pre.className = out.name === 'stderr' ? 'fn-nb-stream fn-nb-stderr' : 'fn-nb-stream';
    pre.textContent = stripAnsi(cellText(out.text));
    box.append(pre);
    return box;
  }

  if (out.output_type === 'error') {
    const pre = document.createElement('pre');
    pre.className = 'fn-nb-stream fn-nb-stderr';
    const tb = Array.isArray(out.traceback) ? out.traceback.map(stripAnsi).join('\n') : `${out.ename || 'Error'}: ${out.evalue || ''}`;
    pre.textContent = tb;
    box.append(pre);
    return box;
  }

  const data = out.data || {};
  const imgMime = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].find((m) => data[m]);
  if (imgMime) {
    const img = document.createElement('img');
    img.className = 'fn-nb-img';
    img.src = `data:${imgMime};base64,${cellText(data[imgMime]).replace(/\s+/g, '')}`;
    box.append(img);
    return box;
  }
  if (data['image/svg+xml']) {
    const div = document.createElement('div');
    div.className = 'fn-nb-svg';
    div.innerHTML = DOMPurify.sanitize(cellText(data['image/svg+xml']), { USE_PROFILES: { svg: true } });
    box.append(div);
    return box;
  }
  if (data['text/html']) {
    const div = document.createElement('div');
    div.className = 'fn-nb-html';
    div.innerHTML = DOMPurify.sanitize(cellText(data['text/html']));
    box.append(div);
    return box;
  }
  if (data['text/markdown']) {
    const div = document.createElement('div');
    div.className = 'markdown fn-nb-md';
    renderMarkdown(cellText(data['text/markdown']), div);
    box.append(div);
    return box;
  }
  if (data['text/plain']) {
    const pre = document.createElement('pre');
    pre.className = 'fn-nb-stream';
    pre.textContent = stripAnsi(cellText(data['text/plain']));
    box.append(pre);
    return box;
  }
  return null;
}

function formatXml(xml) {
  const clean = xml.trim();
  if (!clean || clean.includes('\n')) return xml;
  const tokens = clean.replace(/>\s*</g, '>\n<').split('\n');
  let indent = 0;
  const out = [];
  for (const tok of tokens) {
    const t = tok.trim();
    if (!t) continue;
    if (/^<\/[^>]+>/.test(t)) indent = Math.max(0, indent - 1);
    out.push('  '.repeat(indent) + t);
    if (/^<[^!?/][^>]*[^/]>$/.test(t) && !t.includes('</')) indent++;
  }
  return out.join('\n');
}

function formatStructuredText(text, ext, lang) {
  if (ext === 'json') {
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  }
  if (ext === 'jsonl') {
    const lines = text.split(/\r?\n/);
    if (lines.length <= 2000) {
      return lines
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return '';
          try {
            return JSON.stringify(JSON.parse(trimmed), null, 2);
          } catch {
            return line;
          }
        })
        .join('\n');
    }
  }
  if (lang === 'xml') return formatXml(text);
  return text;
}

function renderPlainTextHighlight(text, pre) {
  const lines = text.split(/\r?\n/);
  const cap = Math.min(lines.length, 15000);
  const frag = document.createDocumentFragment();
  const tokenRe = /(https?:\/\/[^\s<>"')]+)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\b(ERROR|FATAL|CRITICAL|EXCEPTION|TRACEBACK|WARN|WARNING|INFO|DEBUG|TODO|FIXME|NOTE)\b|((?:^|\s)(?:#|\/\/).*$)/gi;

  for (let i = 0; i < cap; i++) {
    const line = lines[i];
    if (/^\s*(?:#|\/\/|;)/.test(line)) {
      const span = document.createElement('span');
      span.className = 'fn-pt-comment';
      span.textContent = line;
      frag.append(span);
    } else {
      let last = 0;
      tokenRe.lastIndex = 0;
      let m;
      while ((m = tokenRe.exec(line))) {
        if (m.index > last) frag.append(line.slice(last, m.index));
        const [full, url, quoted, kw, comment] = m;
        if (url) {
          const a = document.createElement('a');
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = url;
          frag.append(a);
        } else if (quoted) {
          const span = document.createElement('span');
          span.className = 'fn-pt-string';
          span.textContent = quoted;
          frag.append(span);
        } else if (kw) {
          const upper = kw.toUpperCase();
          const span = document.createElement('span');
          span.className = /ERROR|FATAL|CRITICAL|EXCEPTION|TRACEBACK/.test(upper)
            ? 'fn-pt-error'
            : /WARN|TODO|FIXME/.test(upper)
              ? 'fn-pt-warn'
              : 'fn-pt-info';
          span.textContent = kw;
          frag.append(span);
        } else if (comment) {
          const span = document.createElement('span');
          span.className = 'fn-pt-comment';
          span.textContent = comment;
          frag.append(span);
        } else {
          frag.append(full);
        }
        last = m.index + full.length;
      }
      if (last < line.length) frag.append(line.slice(last));
    }
    if (i < cap - 1) frag.append('\n');
  }
  if (lines.length > cap) frag.append(`\n... (${lines.length - cap} more lines; switch to Source to view all)`);
  pre.replaceChildren(frag);
}

function renderCode(text, container) {
  const ext = extOf(fileName);
  const lang = codeLanguageOf(fileName) || 'plaintext';
  const formatted = formatStructuredText(text, ext, lang);
  const lineCount = formatted.split('\n').length;

  const meta = document.createElement('div');
  meta.className = 'fn-doc-meta';
  const label = lang === 'plaintext' ? ext.toUpperCase() || 'TEXT' : lang === 'ini' ? ext.toUpperCase() : lang.toUpperCase();
  meta.textContent = `${label} · ${lineCount.toLocaleString()} ${lineCount === 1 ? 'line' : 'lines'}`;
  container.append(meta);

  if (lang === 'plaintext') {
    const box = createCodeBox(formatted, 'plaintext');
    renderPlainTextHighlight(formatted, box.querySelector('code'));
    container.append(box);
    return;
  }

  container.append(createCodeBox(formatted, lang));
  highlightCode(container);
}

// CSV / TSV -------------------------------------------------------------------

const MAX_ROWS = 5000;

// Picks the delimiter used most in the first line (outside quotes). CSV files
// from German or French Excel use semicolons, for instance.
function sniffDelimiter(text) {
  const firstLine = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
  const counts = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length - 1]);
  const [best, count] = counts.sort((a, b) => b[1] - a[1])[0];
  return count ? best : ',';
}

// RFC 4180: quoted fields may contain delimiters, line breaks and "" for a quote.
function parseCsv(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') (field += '"'), i++;
      else quoted = false;
    } else if (c === '"' && field === '') {
      quoted = true;
    } else if (c === delimiter) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field || row.length) rows.push([...row, field]);
  return rows;
}

// Numbers in any common notation: 1234, -1.5, 1,234.56, 1.234,56, 12 %.
const NUMBER = /^[-+]?(\d[\d.,' ]*)?\d([.,]\d+)?\s?%?$/;

function renderCsv(text, container) {
  text = text.replace(/^﻿/, '');
  const delimiter = extOf(fileName) === 'tsv' ? '\t' : sniffDelimiter(text);
  const [head = [], ...body] = parseCsv(text, delimiter);
  const width = [head, ...body].reduce((max, r) => Math.max(max, r.length), 0);
  const shown = body.slice(0, MAX_ROWS);
  // Right-align columns whose cells are all numbers.
  const numeric = [...Array(width)].map((_, j) => {
    const cells = shown.map((r) => (r[j] || '').trim()).filter(Boolean);
    return cells.length > 0 && cells.every((c) => NUMBER.test(c));
  });

  const cell = (tag, value, j) => {
    const el = document.createElement(tag);
    el.textContent = value;
    if (numeric[j]) el.className = 'num';
    if (value.length > 40) el.title = value;
    return el;
  };
  const rowNumber = (tag, n) => Object.assign(document.createElement(tag), { className: 'rownum', textContent: n });

  const table = document.createElement('table');
  const thead = table.createTHead().insertRow();
  thead.append(rowNumber('th', ''), ...[...Array(width)].map((_, j) => cell('th', head[j] || '', j)));
  const tbody = table.createTBody();
  shown.forEach((r, i) => {
    tbody.insertRow().append(rowNumber('td', i + 1), ...[...Array(width)].map((_, j) => cell('td', r[j] || '', j)));
  });
  container.append(table);

  const note = document.createElement('p');
  note.className = 'csv-note';
  const rows = `${body.length.toLocaleString()} ${body.length === 1 ? 'row' : 'rows'}`;
  note.textContent =
    body.length > MAX_ROWS ? `Showing the first ${MAX_ROWS.toLocaleString()} of ${rows}. Switch to Source to see all of it.` : rows;
  container.append(note);
}

// Video & Non-previewable Fallback --------------------------------------------

function showVideo() {
  document.documentElement.classList.add('fn-video');
  const video = Object.assign(document.createElement('video'), { controls: true, autoplay: true, src: FN_FILE_URL });
  video.addEventListener('error', () => {
    const message = document.createElement('p');
    message.className = 'video-error';
    message.textContent = `Chrome can't play ${fileName}. Its video format (codec) isn't supported, for example ProRes or HEVC.`;
    video.replaceWith(message);
  });
  document.body.replaceChildren(video);
}

function showUnsupported() {
  document.documentElement.classList.add('fn-unsupported-doc');
  const card = document.createElement('div');
  card.className = 'fn-unsupported';

  const icon = document.createElement('span');
  icon.className = 'fn-unsupported-icon';
  const kind = kindOf(fileName);
  icon.style.webkitMaskImage = KIND_ICONS[kind] || KIND_ICONS.other;

  const title = document.createElement('h1');
  title.className = 'fn-unsupported-title';
  title.textContent = fileName;

  const ext = extOf(fileName);
  const meta = document.createElement('p');
  meta.className = 'fn-unsupported-meta';
  meta.textContent = ext ? `${ext.toUpperCase()} file` : 'File';

  const note = document.createElement('p');
  note.className = 'fn-unsupported-note';
  note.textContent = "This file type can't be previewed inline.";

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'fn-unsupported-action';
  btn.textContent = 'Open / Download';
  btn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'open', url: FN_FILE_URL, newTab: true }).catch(() => {});
  });

  card.append(icon, title, meta, note, btn);
  document.body.replaceChildren(card);

  const dirUrl = new URL('./', FN_FILE_URL).href;
  chrome.runtime
    .sendMessage({ type: 'list-dir', dirUrl })
    .then((res) => {
      const entry = res?.entries?.find((e) => !e.isDir && e.name === fileName);
      if (entry?.sizeText) {
        meta.textContent = ext ? `${ext.toUpperCase()} file · ${entry.sizeText}` : entry.sizeText;
      }
    })
    .catch(() => {});
}
