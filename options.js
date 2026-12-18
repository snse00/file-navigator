const form = document.getElementById('form');
const saved = document.getElementById('saved');
const colorRow = document.getElementById('minimal-color-row');
const colorPicker = document.getElementById('color-picker');
const colorHex = document.getElementById('minimal-color-hex');
const popoverHex = document.getElementById('popover-color-hex');
const colorInput = document.getElementById('minimalColor');
const swatchBtn = document.getElementById('color-swatch-btn');
const swatch = document.getElementById('color-swatch');
const popover = document.getElementById('color-popover');
const svPad = document.getElementById('sv-pad');
const svThumb = document.getElementById('sv-thumb');
const hueSlider = document.getElementById('hue-slider');
const presetsBox = document.getElementById('color-presets');

const COLOR_PRESETS = [
  '#18181a', '#0f1115', '#1b263b', '#18241e', '#261c2c',
  '#f6f6f4', '#ebe6dc', '#dde5dd', '#dce6f2', '#e8e0eb',
];

let savedTimer;
let colorSaveTimer;
let hsv = { h: 240, s: 0.08, v: 0.1 };

function hexToHsv(hex) {
  const clean = normalizeHexColor(hex);
  const r = parseInt(clean.slice(1, 3), 16) / 255;
  const g = parseInt(clean.slice(3, 5), 16) / 255;
  const b = parseInt(clean.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const s = max === 0 ? 0 : d / max;
  const v = max;
  let h = hsv.h;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return { h, s, v };
}

function hsvToHex(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (n) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function showSaved() {
  saved.classList.add('visible');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => saved.classList.remove('visible'), 1200);
}

function renderPickerControls(hex) {
  swatch.style.background = hex;
  svPad.style.backgroundColor = `hsl(${Math.round(hsv.h)} 100% 50%)`;
  svThumb.style.left = `${hsv.s * 100}%`;
  svThumb.style.top = `${(1 - hsv.v) * 100}%`;
  hueSlider.value = Math.round(hsv.h);
  for (const btn of presetsBox.children) {
    btn.classList.toggle('active', btn.dataset.color === hex);
  }
}

function syncAppearanceUi(settings, { updateHexInput = true, activeHexInput = null, syncHsv = true } = {}) {
  const hex = normalizeHexColor(settings.minimalColor);
  colorInput.value = hex;
  if (updateHexInput) {
    if (activeHexInput !== colorHex) colorHex.value = hex;
    if (activeHexInput !== popoverHex) popoverHex.value = hex;
  }
  if (syncHsv) hsv = hexToHsv(hex);
  renderPickerControls(hex);
  colorRow.classList.toggle('is-muted', settings.theme !== 'minimal');
  applyUiSettings({ ...settings, minimalColor: hex });
}

function formAppearanceSettings() {
  return {
    theme: form.elements.theme.value,
    minimalColor: colorInput.value,
    showBorders: form.elements.showBorders.checked,
  };
}

function scheduleColorSave(hex) {
  clearTimeout(colorSaveTimer);
  colorSaveTimer = setTimeout(async () => {
    colorSaveTimer = null;
    await chrome.storage.sync.set({ minimalColor: hex });
    showSaved();
  }, 120);
}

async function commitColor(hex, immediate = false) {
  const clean = normalizeHexColor(hex);
  colorInput.value = clean;
  syncAppearanceUi({ ...formAppearanceSettings(), minimalColor: clean });
  if (immediate) {
    clearTimeout(colorSaveTimer);
    colorSaveTimer = null;
    await chrome.storage.sync.set({ minimalColor: clean });
    showSaved();
  } else {
    scheduleColorSave(clean);
  }
}

async function load(fromStorage = false) {
  const settings = await getSettings();
  for (const el of form.elements) {
    if (!(el.name in settings)) continue;
    if (fromStorage && (document.activeElement === el || (el.name === 'minimalColor' && (colorSaveTimer || !popover.hidden || document.activeElement === colorHex || document.activeElement === popoverHex)))) continue;
    if (el.type === 'checkbox') el.checked = settings[el.name];
    else el.value = settings[el.name];
  }
  syncAppearanceUi(fromStorage ? { ...settings, ...formAppearanceSettings() } : settings);
}

// Color picker interactions (custom in-page popover, never relies on OS dialog).
presetsBox.replaceChildren(
  ...COLOR_PRESETS.map((c) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-preset';
    btn.dataset.color = c;
    btn.title = c;
    btn.setAttribute('aria-label', `Select ${c}`);
    btn.style.background = c;
    btn.addEventListener('click', () => commitColor(c, true));
    return btn;
  })
);

function setPopoverOpen(open) {
  popover.hidden = !open;
  swatchBtn.setAttribute('aria-expanded', String(open));
  if (open) renderPickerControls(normalizeHexColor(colorInput.value));
}

swatchBtn.addEventListener('click', () => setPopoverOpen(popover.hidden));

document.addEventListener('pointerdown', (e) => {
  if (!popover.hidden && !colorPicker.contains(e.target)) setPopoverOpen(false);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !popover.hidden) {
    setPopoverOpen(false);
    swatchBtn.focus();
  }
});

function pickSvFromPointer(e, immediate = false) {
  const rect = svPad.getBoundingClientRect();
  hsv.s = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  hsv.v = Math.min(1, Math.max(0, 1 - (e.clientY - rect.top) / rect.height));
  const hex = hsvToHex(hsv.h, hsv.s, hsv.v);
  colorInput.value = hex;
  syncAppearanceUi({ ...formAppearanceSettings(), minimalColor: hex }, { syncHsv: false });
  if (immediate) commitColor(hex, true);
  else scheduleColorSave(hex);
}

let draggingSv = false;
svPad.addEventListener('pointerdown', (e) => {
  draggingSv = true;
  svPad.setPointerCapture(e.pointerId);
  pickSvFromPointer(e, false);
});
svPad.addEventListener('pointermove', (e) => draggingSv && pickSvFromPointer(e, false));
svPad.addEventListener('pointerup', (e) => {
  if (!draggingSv) return;
  draggingSv = false;
  pickSvFromPointer(e, true);
});
svPad.addEventListener('pointercancel', () => (draggingSv = false));

hueSlider.addEventListener('input', () => {
  hsv.h = Number(hueSlider.value);
  const hex = hsvToHex(hsv.h, hsv.s, hsv.v);
  colorInput.value = hex;
  syncAppearanceUi({ ...formAppearanceSettings(), minimalColor: hex }, { syncHsv: false });
  scheduleColorSave(hex);
});
hueSlider.addEventListener('change', () => commitColor(hsvToHex(hsv.h, hsv.s, hsv.v), true));

for (const hexField of [colorHex, popoverHex]) {
  hexField.addEventListener('input', () => {
    const raw = hexField.value.trim();
    const normalized = raw.startsWith('#') ? raw : `#${raw}`;
    if (!/^#[0-9a-f]{6}$/i.test(normalized)) return;
    const clean = normalized.toLowerCase();
    colorInput.value = clean;
    syncAppearanceUi({ ...formAppearanceSettings(), minimalColor: clean }, { activeHexInput: hexField });
    scheduleColorSave(clean);
  });
  hexField.addEventListener('change', () => {
    const raw = hexField.value.trim();
    const normalized = raw.startsWith('#') ? raw : `#${raw}`;
    if (/^#[0-9a-f]{6}$/i.test(normalized)) commitColor(normalized, true);
    else hexField.value = normalizeHexColor(colorInput.value);
  });
}

// Every change on form controls saves straight away.
form.addEventListener('change', async (e) => {
  const el = e.target;
  if (!el.name || el.name === 'minimalColor') return;
  const value = el.type === 'checkbox' ? el.checked : el.value;
  if (el.name === 'theme' || el.name === 'showBorders') {
    syncAppearanceUi(formAppearanceSettings());
  }
  try {
    await chrome.storage.sync.set({ [el.name]: value });
    showSaved();
  } catch {
    // Ignore transient storage errors without crashing options controls.
  }
});

chrome.storage.onChanged.addListener((_changes, area) => area === 'sync' && load(true));

async function showStartFolder() {
  try {
    const url = await chrome.runtime.sendMessage({ type: 'start-folder' });
    document.getElementById('start-folder-now').textContent = url ? decodeURIComponent(url.replace(/^file:\/\//, '')) : '?';
  } catch {
    document.getElementById('start-folder-now').textContent = '?';
  }
}
form.addEventListener('change', (e) => e.target.name === 'startFolder' && setTimeout(showStartFolder, 100));

async function showStatus() {
  const allowed = await chrome.extension.isAllowedFileSchemeAccess();
  document.getElementById('status').hidden = allowed;
}

async function showCommands() {
  // Chrome's own name for the toolbar icon's shortcut has no description.
  const commands = (await chrome.commands.getAll()).map((cmd) =>
    cmd.name === '_execute_action' ? { ...cmd, description: 'Open the folder view (like clicking the toolbar icon)' } : cmd
  );
  const rows = commands.map((cmd) => {
    const tr = document.createElement('tr');
    const keys = document.createElement('td');
    if (cmd.shortcut) {
      keys.append(...cmd.shortcut.split('+').flatMap((k, i) => {
        const kbd = document.createElement('kbd');
        kbd.textContent = k;
        return i ? [' ', kbd] : [kbd];
      }));
    } else {
      keys.innerHTML = '<span class="unset">Not set</span>';
    }
    const desc = document.createElement('td');
    desc.textContent = cmd.description;
    tr.append(keys, desc);
    return tr;
  });
  document.getElementById('commands').replaceChildren(...rows);
}

document.getElementById('open-details').addEventListener('click', () => {
  chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
});
document.getElementById('open-shortcuts').addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

// Pick up changes made on the details or shortcuts page when coming back.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    showStatus();
    showCommands();
    showStartFolder();
  }
});

load();
showStatus();
showCommands();
showStartFolder();
