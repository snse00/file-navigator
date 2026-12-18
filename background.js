// Works out the previous/next file for a file:// URL and navigates the tab.

importScripts('shared.js');

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a, b) => collator.compare(a.name, b.name);
const COMPARE = {
  name: byName,
  mtime: (a, b) => a.mtime - b.mtime || byName(a, b),
  size: (a, b) => a.size - b.size || byName(a, b),
};

// Tabs we just navigated, so their next page shows the position overlay.
const justNavigated = new Set();

function splitUrl(fileUrl) {
  const url = new URL(fileUrl);
  url.hash = '';
  url.search = '';
  const slash = url.href.lastIndexOf('/');
  return {
    dirUrl: url.href.slice(0, slash + 1),
    name: decodeURIComponent(url.href.slice(slash + 1)),
  };
}

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['DOM_PARSER', 'BLOBS'],
      justification: 'Read local folder listings and files (file:// URLs), which the service worker cannot load, and convert images to PNG for copying',
    });
  } catch (err) {
    // A concurrent call may have created it already.
    if (!(await chrome.offscreen.hasDocument())) throw err;
  }
}

async function offscreen(message) {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', ...message });
  if (!res || res.error) throw new Error(res ? res.error : 'No response from offscreen document');
  return res;
}

const DIR_CACHE_TTL = 2500;
const dirCache = new Map();
const dirInflight = new Map();

async function listDir(dirUrl, force = false) {
  const now = Date.now();
  if (!force) {
    const cached = dirCache.get(dirUrl);
    if (cached && now - cached.ts < DIR_CACHE_TTL) return cached.entries;
  }
  if (dirInflight.has(dirUrl)) return dirInflight.get(dirUrl);
  const req = offscreen({ type: 'list-dir', dirUrl })
    .then((res) => {
      dirCache.set(dirUrl, { entries: res.entries, ts: Date.now() });
      if (dirCache.size > 40) dirCache.delete(dirCache.keys().next().value);
      return res.entries;
    })
    .finally(() => dirInflight.delete(dirUrl));
  dirInflight.set(dirUrl, req);
  return req;
}

// Returns the sorted sibling files in the current file's group and its index.
// `overrides` replace settings, e.g. to always group by kind.
async function siblings(fileUrl, overrides = {}) {
  const settings = { ...(await getSettings()), ...overrides };
  const { dirUrl, name } = splitUrl(fileUrl);
  const cat = categoryOf(name);
  const inGroup = {
    kind: (n) => categoryOf(n) === cat,
    extension: (n) => extOf(n) === extOf(name),
    all: (n) => !categoryOf(n).startsWith('ext:') || categoryOf(n) === cat,
  }[settings.grouping];
  const dir = settings.sortDir === 'desc' ? -1 : 1;
  const compare = COMPARE[settings.sortBy];
  const files = (await listDir(dirUrl))
    // Keep the current file even if it is hidden, so it has a position.
    .filter((e) => !e.isDir && inGroup(e.name) && (settings.showHidden || !e.name.startsWith('.') || e.name === name))
    .sort((a, b) => dir * compare(a, b))
    .map((e) => ({ name: e.name, url: dirUrl + e.href }));
  return { files, index: files.findIndex((f) => f.name === name), wrap: settings.wrap };
}

// Opens fileUrl in the tab, going through the viewer or music player where needed.
async function show(tabId, fileUrl) {
  return chrome.tabs.update(tabId, { url: openUrl(fileUrl, await getSettings()) });
}

// Per tab, active Files Sidebar document state so document-viewer iframes know
// they live inside the sidebar and navigation swaps the right pane instead of
// replacing the parent tab.
const sidebarKey = (tabId) => `sidebar:${tabId}`;
const darkReaderKey = (tabId) => `dr:${tabId}`;

async function getSidebarState(tabId) {
  return (await chrome.storage.session.get(sidebarKey(tabId)))[sidebarKey(tabId)] || null;
}

async function getTabDarkReader(tabId) {
  const val = (await chrome.storage.session.get(darkReaderKey(tabId)))[darkReaderKey(tabId)];
  if (typeof val === 'boolean') return { active: val, palette: null };
  return val || { active: false, palette: null };
}

async function setSidebarState(tabId, state) {
  if (!state?.active) {
    await chrome.storage.session.remove(sidebarKey(tabId));
    return null;
  }
  const next = { active: true, url: withoutHash(state.url), frameId: state.frameId };
  await chrome.storage.session.set({ [sidebarKey(tabId)]: next });
  return next;
}

// The music player's playlist: the folder's audio files, and its cover image.
async function playlist(fileUrl) {
  const { files, index } = await siblings(fileUrl, { grouping: 'kind' });
  const { dirUrl } = splitUrl(fileUrl);
  const cover = (await listDir(dirUrl)).find((e) => !e.isDir && COVER_NAMES.test(e.name));
  return { files, index, cover: cover && dirUrl + cover.href };
}

// move is { step: 1 | -1 } or { to: 'first' | 'last' }. Returns { edge } when
// there's no file in that direction.
async function navigate(tabId, fileUrl, move, frameId = 0) {
  if (!fileUrl?.startsWith('file://') || fileUrl.endsWith('/')) return;
  const { files, index, wrap } = await siblings(fileUrl);
  if (index === -1) return;
  let next = move.to === 'first' ? 0 : move.to === 'last' ? files.length - 1 : index + move.step;
  if (wrap && move.step) next = (next + files.length) % files.length;
  if (next === index) return;
  const target = files[next];
  if (!target) return { edge: move.step };
  justNavigated.add(tabId);
  if (await fromExplorer(tabId, fileUrl)) await markFromExplorer(tabId, target.url);
  const sidebar = await getSidebarState(tabId);
  if (sidebar?.active && (frameId > 0 || frameId === sidebar.frameId || sidebar.url === withoutHash(fileUrl))) {
    await setSidebarState(tabId, { ...sidebar, url: target.url, frameId: undefined });
    chrome.tabs.sendMessage(tabId, { type: 'sidebar-open', url: target.url }, { frameId: 0 }).catch(() => {});
    return;
  }
  await show(tabId, target.url);
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  tab = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  const step = command === 'next-file' ? 1 : -1;
  const sidebar = await getSidebarState(tab.id);
  const settings = await getSettings();
  if (sidebar?.active) {
    const name = decodeURIComponent(new URL(sidebar.url).pathname.split('/').pop());
    if (settings.musicPlayer && categoryOf(name) === 'audio') {
      chrome.tabs.sendMessage(tab.id, { type: 'player-step', step }, sidebar.frameId ? { frameId: sidebar.frameId } : undefined).catch(() => {});
      return;
    }
    const res = await navigate(tab.id, sidebar.url, { step }, sidebar.frameId || 1).catch(console.error);
    if (res?.edge && sidebar.frameId) {
      chrome.tabs.sendMessage(tab.id, { type: 'edge', step }, { frameId: sidebar.frameId }).catch(() => {});
    }
    return;
  }
  // The music player switches tracks itself, without reloading.
  if (tab.url?.startsWith(chrome.runtime.getURL(PLAYER_PAGE))) {
    chrome.tabs.sendMessage(tab.id, { type: 'player-step', step }).catch(() => {});
    return;
  }
  const res = await navigate(tab.id, fileUrlOf(tab.url), { step }).catch(console.error);
  if (res?.edge) chrome.tabs.sendMessage(tab.id, { type: 'edge', step }).catch(() => {});
});

// Per tab, the files opened from the folder view or stepped to from one, for
// the header bar's "only when opened from the folder view" mode. Kept in
// session storage so it survives the service worker restarting.
const explorerKey = (tabId) => `explorer:${tabId}`;
const withoutHash = (url) => url.split('#')[0];

async function explorerFiles(tabId) {
  const key = explorerKey(tabId);
  return (await chrome.storage.session.get(key))[key] || [];
}

async function markFromExplorer(tabId, fileUrl) {
  const files = await explorerFiles(tabId);
  const url = withoutHash(fileUrl);
  if (!files.includes(url)) await chrome.storage.session.set({ [explorerKey(tabId)]: [...files, url] });
}

async function fromExplorer(tabId, fileUrl) {
  return (await explorerFiles(tabId)).includes(withoutHash(fileUrl));
}

// A file or folder opened from the folder view. It's marked before the page
// starts loading, since the page asks right away whether to show the bar. New
// tabs open in the background next to the folder, like Ctrl+click on a link;
// they start blank so they have an id to mark (Chrome replaces that entry).
async function openFromExplorer(fromTab, url, newTab) {
  const tabId = newTab
    ? (await chrome.tabs.create({ url: 'about:blank', index: fromTab.index + 1, openerTabId: fromTab.id, active: false })).id
    : fromTab.id;
  if (!url.endsWith('/')) await markFromExplorer(tabId, url);
  await show(tabId, url);
}

// Slideshows run per tab, across the files they step through.
const slideshowKey = (tabId) => `slideshow:${tabId}`;

// F switches the browser window to fullscreen (page fullscreen would end at the
// next file) and back to how it was before, e.g. maximized.
async function setFullscreen(windowId, on, tabId, { viewerFullscreen = false } = {}) {
  const key = `window-state:${windowId}`;
  const win = await chrome.windows.get(windowId);
  if (on && win.state !== 'fullscreen') {
    await chrome.storage.session.set({ [key]: win.state });
    await chrome.windows.update(windowId, { state: 'fullscreen' });
  } else if (!on && win.state === 'fullscreen') {
    const before = (await chrome.storage.session.get(key))[key];
    await chrome.windows.update(windowId, { state: before && before !== 'fullscreen' ? before : 'normal' });
  }
  const { state } = await chrome.windows.get(windowId);
  const active = state === 'fullscreen';
  chrome.tabs.sendMessage(tabId, { type: 'fullscreen', on: active, viewerFullscreen: active && viewerFullscreen }).catch(() => {});
}

// Lets the window's active tab know, also when F11 changed it.
async function tellFullscreen(windowId) {
  const win = await chrome.windows.get(windowId, { populate: true });
  const tab = win.tabs.find((t) => t.active);
  if (!tab) return;
  const active = win.state === 'fullscreen';
  chrome.tabs.sendMessage(tab.id, { type: 'fullscreen', on: active, ...(active ? {} : { viewerFullscreen: false }) }).catch(() => {});
}

chrome.windows.onBoundsChanged.addListener((win) => tellFullscreen(win.id).catch(() => {}));

// Per-tab persistent navigation history (stored compactly in local storage so
// reloads, reopened tabs, and browser restarts preserve back/forward stacks).
const NAV_HISTORY_KEY = 'navHistory';
const MAX_HISTORY_STACKS = 40;
const MAX_HISTORY_ENTRIES = 100;
let navHistoryCache = null;
let historyQueue = Promise.resolve();

function compactHistoryEntry(raw = {}) {
  const entry = {
    k: raw.k === 'file' ? 'file' : 'dir',
    s: raw.s ? 1 : 0,
  };
  if (raw.d) entry.d = String(raw.d);
  if (raw.f) entry.f = String(raw.f);
  if (raw.sel) entry.sel = String(raw.sel);
  return entry;
}

function sameHistoryEntry(a, b) {
  if (!a || !b) return false;
  return (
    a.k === b.k &&
    (a.d || '') === (b.d || '') &&
    (a.f || '') === (b.f || '') &&
    !!a.s === !!b.s
  );
}

function historyResponse(stackId, stack) {
  const entry = stack.entries[stack.index] || null;
  return {
    stackId,
    entryId: entry ? entry.id : null,
    entry,
    collapsed: !!stack.collapsed,
  };
}

function resolveTabStack(data, tabId, requestedId) {
  const key = String(tabId);
  const stackId = requestedId && data.stacks[requestedId] ? requestedId : data.tabStacks[key];
  const stack = stackId && data.stacks[stackId];
  if (!stack) return { stackId: null, stack: null, dirty: false };
  const dirty = data.tabStacks[key] !== stackId;
  if (dirty) data.tabStacks[key] = stackId;
  return { stackId, stack, dirty };
}

async function getNavHistory() {
  if (navHistoryCache) return navHistoryCache;
  const stored = (await chrome.storage.local.get(NAV_HISTORY_KEY))[NAV_HISTORY_KEY];
  if (stored && typeof stored === 'object' && stored.stacks && typeof stored.stacks === 'object') {
    navHistoryCache = {
      nextStackSeq: Number(stored.nextStackSeq) || 0,
      stacks: stored.stacks,
      tabStacks: stored.tabStacks && typeof stored.tabStacks === 'object' ? stored.tabStacks : {},
    };
  } else {
    navHistoryCache = { nextStackSeq: 0, stacks: {}, tabStacks: {} };
  }
  return navHistoryCache;
}

async function pruneNavHistory(data) {
  const stackIds = Object.keys(data.stacks);
  if (stackIds.length <= MAX_HISTORY_STACKS) return;
  const openTabs = await chrome.tabs.query({}).catch(() => []);
  const openTabIds = new Set(openTabs.map((t) => String(t.id)));
  for (const tid of Object.keys(data.tabStacks)) {
    if (!openTabIds.has(tid) || !data.stacks[data.tabStacks[tid]]) delete data.tabStacks[tid];
  }
  const pinned = new Set(Object.values(data.tabStacks));
  const removable = Object.keys(data.stacks)
    .filter((id) => !pinned.has(id))
    .sort((a, b) => (data.stacks[a].updatedAt || 0) - (data.stacks[b].updatedAt || 0));
  let excess = Object.keys(data.stacks).length - MAX_HISTORY_STACKS;
  for (const id of removable) {
    if (excess <= 0) break;
    delete data.stacks[id];
    excess--;
  }
}

function withNavHistory(mutator) {
  const run = historyQueue.then(async () => {
    const data = await getNavHistory();
    const { result, dirty } = await mutator(data);
    if (dirty) {
      await pruneNavHistory(data);
      await chrome.storage.local.set({ [NAV_HISTORY_KEY]: data }).catch(() => {});
    }
    return result;
  });
  historyQueue = run.catch(() => {});
  return run;
}

function createStack(data, tabId, rawEntry) {
  data.nextStackSeq = (data.nextStackSeq || 0) + 1;
  const stackId = `s${Date.now().toString(36)}_${data.nextStackSeq}`;
  const entry = { id: 1, ...compactHistoryEntry(rawEntry) };
  const stack = { index: 0, nextEntrySeq: 1, updatedAt: Date.now(), entries: [entry] };
  data.stacks[stackId] = stack;
  if (tabId != null) data.tabStacks[String(tabId)] = stackId;
  return { stackId, stack };
}

function appendEntryToStack(stack, rawEntry) {
  const next = compactHistoryEntry(rawEntry);
  const current = stack.entries[stack.index];
  if (sameHistoryEntry(current, next)) {
    if (next.sel && current.sel !== next.sel) {
      current.sel = next.sel;
      stack.updatedAt = Date.now();
      return true;
    }
    return false;
  }
  const truncated = stack.entries.slice(0, stack.index + 1);
  stack.nextEntrySeq = (stack.nextEntrySeq || truncated.length) + 1;
  truncated.push({ id: stack.nextEntrySeq, ...next });
  if (truncated.length > MAX_HISTORY_ENTRIES) {
    truncated.splice(0, truncated.length - MAX_HISTORY_ENTRIES);
  }
  stack.entries = truncated;
  stack.index = truncated.length - 1;
  stack.updatedAt = Date.now();
  return true;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove([explorerKey(tabId), slideshowKey(tabId), sidebarKey(tabId), darkReaderKey(tabId)]);
  withNavHistory((data) => {
    const key = String(tabId);
    if (!(key in data.tabStacks)) return { result: null, dirty: false };
    delete data.tabStacks[key];
    return { result: null, dirty: true };
  }).catch(() => {});
});

// The folder the toolbar icon (and Alt+Shift+E) opens: the one in the
// settings, else the last folder browsed, else the home folder if it can be
// guessed, else the root. Extensions can't ask for the home folder, so it's
// the only folder in /home (/Users, C:\Users) that isn't a shared one.
async function startFolder() {
  const { startFolder: setting } = await getSettings();
  if (setting?.trim()) return folderUrl(setting.trim());
  const { lastFolder } = await chrome.storage.local.get('lastFolder');
  return lastFolder || (await guessHome()) || (await rootFolder());
}

async function rootFolder() {
  return (await chrome.runtime.getPlatformInfo()).os === 'win' ? 'file:///C:/' : 'file:///';
}

async function guessHome() {
  const { os } = await chrome.runtime.getPlatformInfo();
  const base = { mac: 'file:///Users/', win: 'file:///C:/Users/' }[os] || 'file:///home/';
  const shared = /^(shared|public|default|default user|all users|guest|lost\+found)$/i;
  try {
    const homes = (await listDir(base)).filter((e) => e.isDir && !e.name.startsWith('.') && !shared.test(e.name));
    return homes.length === 1 ? `${base}${homes[0].href}/` : null;
  } catch {
    return null;
  }
}

// A folder URL from what's typed in the settings: a path (/home/me, ~/Music,
// C:\Users\me) or a file:// URL.
async function folderUrl(input) {
  let url = input;
  if (input === '~' || input.startsWith('~/')) {
    const home = (await guessHome()) || (await rootFolder());
    url = home + input.slice(2);
  } else if (!input.startsWith('file://')) {
    const path = input.replace(/\\/g, '/');
    const encoded = path.split('/').map((part) => (/^[a-z]:$/i.test(part) ? part : encodeURIComponent(part))).join('/');
    url = 'file://' + (encoded.startsWith('/') ? '' : '/') + encoded;
  }
  return url.endsWith('/') ? url : url + '/';
}

// Clicking the toolbar icon, or its shortcut, opens the folder view in a new
// tab. Without file access it can't show anything, so the settings page
// (which explains that) opens instead. Settings are also in the icon's
// right-click menu and behind the folder view's ⚙ button.
async function openExplorer(tab) {
  if (!(await chrome.extension.isAllowedFileSchemeAccess())) return chrome.runtime.openOptionsPage();
  await chrome.tabs.create({ url: await startFolder(), index: tab ? tab.index + 1 : undefined, openerTabId: tab?.id });
}

chrome.action.onClicked.addListener((tab) => openExplorer(tab).catch(console.error));

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  // Without file access the extension silently does nothing, so point it out.
  if (reason === 'install' && !(await chrome.extension.isAllowedFileSchemeAccess())) {
    chrome.runtime.openOptionsPage();
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'offscreen') return;
  const tab = sender.tab;
  if (msg.type === 'navigate') {
    navigate(tab.id, msg.url, msg.move, sender.frameId)
      .catch(console.error)
      .then(sendResponse);
    return true;
  } else if (msg.type === 'list-dir') {
    listDir(msg.dirUrl, true)
      .then((entries) => sendResponse({ entries }), (err) => sendResponse({ error: err.message }));
    return true;
  } else if (msg.type === 'sidebar-state') {
    Promise.resolve()
      .then(async () => {
        if (msg.active && msg.url) await markFromExplorer(tab.id, msg.url);
        const prev = await getSidebarState(tab.id);
        const sameUrl = prev?.url && msg.url && withoutHash(prev.url) === withoutHash(msg.url);
        const frameId = sameUrl ? prev.frameId : undefined;
        await setSidebarState(tab.id, msg.active ? { active: true, url: msg.url, frameId } : null);
        sendResponse({ ok: true });
      })
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  } else if (msg.type === 'tab-dark-reader') {
    Promise.resolve()
      .then(async () => {
        if (sender.frameId !== 0) return;
        const active = !!msg.active;
        const palette = active && msg.palette ? msg.palette : null;
        await chrome.storage.session.set({ [darkReaderKey(tab.id)]: { active, palette } });
        const sidebar = await getSidebarState(tab.id);
        if (sidebar?.active && sidebar.frameId) {
          chrome.tabs.sendMessage(tab.id, { type: 'parent-dark-reader', active, palette }, { frameId: sidebar.frameId }).catch(() => {});
        }
      })
      .catch(() => {});
  } else if (msg.type === 'sidebar-close') {
    chrome.tabs.sendMessage(tab.id, { type: 'sidebar-close' }, { frameId: 0 }).catch(() => {});
  } else if (msg.type === 'sidebar-frame-status') {
    getSidebarState(tab.id).then((sidebar) =>
      sendResponse({
        active: !!sidebar?.active,
        hasScript: !!(sidebar?.active && sidebar.frameId),
        url: sidebar?.url || null,
      })
    );
    return true;
  } else if (msg.type === 'open') {
    openFromExplorer(tab, msg.url, msg.newTab).catch(console.error);
  } else if (msg.type === 'playlist') {
    playlist(msg.url).then(sendResponse, (err) => sendResponse({ error: err.message }));
    return true;
  } else if (msg.type === 'image-png') {
    offscreen({ type: 'image-png', url: msg.url }).then(sendResponse, (err) => sendResponse({ error: err.message }));
    return true;
  } else if (msg.type === 'open-options') {
    chrome.runtime.openOptionsPage();
  } else if (msg.type === 'start-folder') {
    startFolder().then((url) => sendResponse(url));
    return true;
  } else if (msg.type === 'go') {
    getSidebarState(tab.id)
      .then((sidebar) => {
        if (sender.frameId > 0 && sidebar?.active) {
          const type = withoutHash(msg.url).endsWith('/') ? 'sidebar-browse' : 'sidebar-open';
          chrome.tabs.sendMessage(tab.id, { type, url: msg.url }, { frameId: 0 }).catch(() => {});
        } else {
          show(tab.id, msg.url);
        }
      })
      .catch(console.error);
  } else if (msg.type === 'bar-state') {
    Promise.all([
      fromExplorer(tab.id, msg.url),
      chrome.windows.get(tab.windowId),
      chrome.storage.session.get(slideshowKey(tab.id)),
      getSidebarState(tab.id),
      getTabDarkReader(tab.id),
    ])
      .then(async ([opened, win, slides, sidebar, drState]) => {
        if (sender.frameId === 0 && sidebar?.active) sidebar = await setSidebarState(tab.id, null);
        const urlMatch = sidebar?.active && withoutHash(msg.url) === withoutHash(sidebar.url);
        const inSidebar =
          sender.frameId > 0 &&
          !!sidebar?.active &&
          (sidebar.frameId ? sender.frameId === sidebar.frameId : urlMatch);
        if (inSidebar && (sidebar.frameId !== sender.frameId || withoutHash(msg.url) !== withoutHash(sidebar.url))) {
          await setSidebarState(tab.id, { ...sidebar, url: msg.url, frameId: sender.frameId });
        }
        if (inSidebar) {
          chrome.tabs.sendMessage(tab.id, { type: 'sidebar-frame-script', url: msg.url }, { frameId: 0 }).catch(() => {});
        }
        sendResponse({
          fromExplorer: opened || inSidebar,
          inSidebar,
          parentDarkReader: !!drState?.active,
          parentPalette: drState?.palette || null,
          fullscreen: win.state === 'fullscreen',
          slideshow: !!slides[slideshowKey(tab.id)],
        });
      })
      .catch(() =>
        sendResponse({ fromExplorer: false, inSidebar: false, parentDarkReader: false, fullscreen: false, slideshow: false })
      );
    return true;
  } else if (msg.type === 'fullscreen') {
    setFullscreen(tab.windowId, msg.on, tab.id, { viewerFullscreen: !!msg.inSidebar }).catch(console.error);
  } else if (msg.type === 'slideshow') {
    chrome.storage.session.set({ [slideshowKey(tab.id)]: msg.on });
  } else if (msg.type === 'position') {
    const justMoved = justNavigated.delete(tab.id);
    siblings(msg.url)
      .then(({ files, index, wrap }) => {
        const at = (i) => (wrap ? files[(i + files.length) % files.length] : files[i]);
        sendResponse({
          justMoved,
          index,
          total: files.length,
          name: files[index] && files[index].name,
          hasPrev: wrap ? files.length > 1 : index > 0,
          hasNext: wrap ? files.length > 1 : index < files.length - 1,
          neighbors: [at(index - 1), at(index + 1)].filter((f) => f && f.name !== files[index].name).map((f) => f.url),
        });
      })
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  } else if (msg.type === 'history-init') {
    withNavHistory((data) => {
      const key = String(tab.id);
      const existingId = data.tabStacks[key];
      let stackId = existingId;
      let stack = existingId && data.stacks[existingId];
      let dirty = false;
      if (!stack) {
        ({ stackId, stack } = createStack(data, tab.id, msg.entry));
        dirty = true;
      } else {
        dirty = appendEntryToStack(stack, msg.entry);
      }
      return { result: historyResponse(stackId, stack), dirty };
    })
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  } else if (msg.type === 'history-push') {
    withNavHistory((data) => {
      let { stackId, stack, dirty } = resolveTabStack(data, tab.id, msg.stackId);
      if (!stack) {
        ({ stackId, stack } = createStack(data, tab.id, msg.entry));
        return { result: historyResponse(stackId, stack), dirty: true };
      }
      if (msg.prevSel !== undefined && stack.entries[stack.index]) {
        const prev = stack.entries[stack.index];
        const nextSel = msg.prevSel ? String(msg.prevSel) : undefined;
        if (prev.sel !== nextSel) {
          if (nextSel) prev.sel = nextSel;
          else delete prev.sel;
          dirty = true;
        }
      }
      if (appendEntryToStack(stack, msg.entry)) dirty = true;
      return { result: historyResponse(stackId, stack), dirty };
    })
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  } else if (msg.type === 'history-sync') {
    withNavHistory((data) => {
      let { stackId, stack, dirty } = resolveTabStack(data, tab.id, msg.stackId);
      if (!stack) {
        ({ stackId, stack } = createStack(data, tab.id, msg.entry || {}));
        return { result: historyResponse(stackId, stack), dirty: true };
      }
      const idx = stack.entries.findIndex((e) => e.id === msg.entryId);
      if (idx !== -1) {
        if (stack.index !== idx) {
          stack.index = idx;
          stack.updatedAt = Date.now();
          dirty = true;
        }
      } else if (msg.entry && appendEntryToStack(stack, msg.entry)) {
        dirty = true;
      }
      return { result: historyResponse(stackId, stack), dirty };
    })
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  } else if (msg.type === 'history-layout') {
    withNavHistory((data) => {
      let { stack, dirty } = resolveTabStack(data, tab.id, msg.stackId);
      if (!stack) return { result: { ok: false }, dirty: false };
      const next = msg.collapsed ? 1 : 0;
      if ((stack.collapsed ? 1 : 0) !== next) {
        stack.collapsed = next;
        stack.updatedAt = Date.now();
        dirty = true;
      }
      return { result: { ok: true }, dirty };
    })
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
});
