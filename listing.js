// Folder view: replaces Chrome's file:// directory listing with a
// file-explorer style list or thumbnail grid that can be driven from the
// keyboard. Built from the rows Chrome already put on the page, so its sizes,
// dates and column names stay in the browser's language.

(() => {
  if (window.top !== window || !location.pathname.endsWith('/')) return;

  // Hide Chrome's listing straight away: reading the settings takes a moment,
  // and on fast pages Chrome would draw its listing before. The folder view is
  // on by default; apply() shows the listing again if it's turned off.
  document.documentElement.classList.add('fn-explorer');

  // Where the toolbar icon opens the folder view next time.
  chrome.storage.local.set({ lastFolder: location.href.split('#')[0] });

  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const COMPARE = {
    name: (a, b) => collator.compare(a.name, b.name),
    size: (a, b) => a.size - b.size,
    mtime: (a, b) => a.mtime - b.mtime,
  };

  let settings = DEFAULT_SETTINGS;
  let built = false;
  let entries = []; // every row of Chrome's listing
  let visible = []; // entries after the hidden-file and text filters, in display order
  let sort; // { key, dir }
  let selected = 0;
  let typed = '';
  let typedTimer;
  let ui; // elements of the view, set by build()
  let layout = 'list'; // or 'grid'
  // The layout picked for this folder with the List/Grid switch, if any.
  // Remembered per folder in local storage.
  let chosenLayout;
  const LAYOUTS = 'folderLayouts';
  const SIDEBAR_WIDTHS_KEY = 'sidebarWidths';
  const DEFAULT_SIDEBAR_WIDTHS = { list: 280, grid: 176 };
  let sidebarWidths = { ...DEFAULT_SIDEBAR_WIDTHS };
  let currentDirUrl = location.href.split('#')[0];
  let currentHasParent = false;
  let sidebarOpen = false;
  let sidebarCollapsed = false;
  let sidebarPeek = false;
  let activeDocUrl = null;
  let activeDocRawUrl = null;
  let selectedRow = null;
  let activeDocRow = null;
  let historyStackId = null;
  let historyReady = null;
  let historyChain = Promise.resolve();
  let navSeq = 0;
  let filterRaf = 0;
  let animTimer;
  let collapseAnimTimer;
  let peekArmTimer;
  let peekOpenTimer;
  let peekCloseTimer;
  let crumbsObserver;
  let lastDarkReader = null;
  let drWatcher = null;
  let docFrameHasScript = false;
  let frameDarkTimer;
  let activePane = 'sidebar';
  let viewerFullscreen = false;

  const enabled = () => document.documentElement.classList.contains('fn-explorer');

  function whenReady(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
    else fn();
  }

  whenReady(applyFolderFavicon);

  async function apply() {
    settings = await getSettings();
    // The CSS hides Chrome's listing under this class.
    document.documentElement.classList.toggle('fn-explorer', settings.folderView);
    applyUiSettings(settings.folderView ? settings : { theme: 'classic', showBorders: true });
    if (!settings.folderView) {
      if (sidebarOpen) exitSidebar();
      return;
    }
    const stored = await chrome.storage.local.get([LAYOUTS, SIDEBAR_WIDTHS_KEY]);
    chosenLayout = stored[LAYOUTS]?.[new URL(currentDirUrl).pathname];
    if (stored[SIDEBAR_WIDTHS_KEY]) {
      sidebarWidths = { ...DEFAULT_SIDEBAR_WIDTHS, ...stored[SIDEBAR_WIDTHS_KEY] };
    }
    if (!built) return whenReady(build);
    if (sidebarOpen && settings.fileOpenMode === 'page') exitSidebar();
    sort = { key: settings.sortBy, dir: settings.sortDir };
    layout = defaultLayout();
    applySidebarWidth();
    render();
    syncDocFrameDark();
  }

  // Grid when picked for this folder, or by the setting; "auto" means a grid
  // when most (more than half) of the files are images or videos.
  function defaultLayout() {
    if (chosenLayout) return chosenLayout;
    if (settings.folderLayout !== 'auto') return settings.folderLayout;
    const files = entries.filter((e) => !e.isDir && !e.name.startsWith('.'));
    const media = files.filter((e) => e.kind === 'image' || e.kind === 'video');
    return media.length * 2 > files.length ? 'grid' : 'list';
  }

  async function chooseLayout(name) {
    chosenLayout = name;
    layout = name;
    applySidebarWidth();
    render();
    select(selected);
    const saved = (await chrome.storage.local.get(LAYOUTS))[LAYOUTS] || {};
    const pathKey = new URL(currentDirUrl).pathname;
    delete saved[pathKey];
    saved[pathKey] = name;
    // Keep the 500 most recently chosen folders.
    const keys = Object.keys(saved);
    for (const key of keys.slice(0, Math.max(0, keys.length - 500))) delete saved[key];
    await chrome.storage.local.set({ [LAYOUTS]: saved });
  }

  function applySidebarWidth() {
    if (!ui) return;
    const width = sidebarWidths[layout] || DEFAULT_SIDEBAR_WIDTHS[layout];
    ui.app.style.setProperty('--fn-sidebar-width', `${width}px`);
  }

  function readEntries() {
    return [...document.querySelectorAll('#tbody tr')].map((tr) => {
      const [nameCell, sizeCell, dateCell] = tr.cells;
      const link = nameCell.querySelector('a');
      const isDir = link.classList.contains('dir');
      // Chrome appends a slash to folder names.
      const name = isDir ? nameCell.dataset.value.replace(/\/$/, '') : nameCell.dataset.value;
      return {
        name,
        lowerName: name.toLowerCase(),
        isDir,
        href: link.href,
        kind: isDir ? 'dir' : kindOf(name),
        size: Number(sizeCell.dataset.value),
        sizeText: sizeCell.textContent,
        mtime: Number(dateCell.dataset.value),
        dateText: dateCell.textContent,
      };
    });
  }

  const text = (id, fallback) => document.getElementById(id)?.textContent.trim() || fallback;

  function el(tag, props = {}, children = []) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  function build() {
    if (built) return;
    built = true;
    chrome.runtime.sendMessage({ type: 'sidebar-state', active: false }).catch(() => {});
    entries = readEntries();
    sort = { key: settings.sortBy, dir: settings.sortDir };
    currentHasParent = document.getElementById('parentDirLinkBox')?.style.display === 'block';
    const upLabel = text('parentDirText', 'Parent folder').replace(/^\[|\]$/g, '');

    const up = el('button', { className: 'fn-up', title: `${upLabel} (← / Backspace)`, disabled: !currentHasParent });
    up.setAttribute('aria-label', upLabel);
    up.addEventListener('click', goUp);

    const layoutSwitch = el('div', { className: 'fn-layout' }, ['list', 'grid'].map((name) => {
      const label = name === 'list' ? 'List' : 'Grid';
      const button = el('button', { className: `fn-layout-${name}`, title: label });
      button.setAttribute('aria-label', label);
      button.addEventListener('click', () => chooseLayout(name));
      return button;
    }));

    const settingsButton = el('button', { className: 'fn-settings', title: 'File Navigator settings' });
    settingsButton.setAttribute('aria-label', 'Settings');
    settingsButton.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'open-options' }));

    const filter = el('input', { className: 'fn-filter', type: 'search', placeholder: 'Search', spellcheck: false });
    filter.setAttribute('aria-label', 'Search files');
    filter.addEventListener('input', () => {
      if (filterRaf) return;
      filterRaf = requestAnimationFrame(() => {
        filterRaf = 0;
        render();
        select(0);
      });
    });

    const heads = Object.fromEntries(
      [
        ['name', text('nameColumnHeader', 'Name')],
        ['size', text('sizeColumnHeader', 'Size')],
        ['mtime', text('dateColumnHeader', 'Modified')],
      ].map(([key, label]) => {
        const button = el('button', { className: `fn-col fn-col-${key}` }, [el('span', { textContent: label }), el('span', { className: 'fn-sort' })]);
        button.addEventListener('click', () => {
          sort = { key, dir: sort.key === key && sort.dir === 'asc' ? 'desc' : 'asc' };
          render();
        });
        return [key, button];
      })
    );

    const rows = el('div', { className: 'fn-rows' });
    rows.setAttribute('role', 'listbox');
    // Like a file manager, a click selects and a double-click opens, unless set
    // to open with a single click. Ctrl+click and middle-click open a new tab
    // either way. Opening goes through open(), so files opened by mouse get the
    // header bar. Shift+click (new window) is left to the browser.
    const clickedRow = (e) => {
      const row = e.target.closest('.fn-row');
      if (!row || e.shiftKey || e.altKey) return null;
      e.preventDefault();
      return Number(row.dataset.index);
    };
    rows.addEventListener('click', (e) => {
      if (e.target.closest('.fn-row-close')) {
        e.preventDefault();
        e.stopPropagation();
        exitSidebar();
        return;
      }
      const i = clickedRow(e);
      if (i === null) return;
      if (e.ctrlKey || e.metaKey) open(visible[i], true);
      else if (settings.openWith === 'single') open(visible[i]);
      else select(i, false);
    });
    rows.addEventListener('dblclick', (e) => {
      if (e.target.closest('.fn-row-close')) return;
      const i = clickedRow(e);
      if (i !== null && settings.openWith !== 'single' && !e.ctrlKey && !e.metaKey) open(visible[i]);
    });
    rows.addEventListener('auxclick', (e) => {
      if (e.target.closest('.fn-row-close')) return;
      const i = e.button === 1 ? clickedRow(e) : null;
      if (i !== null) open(visible[i], true);
    });
    rows.setAttribute('aria-label', 'Files');
    const empty = el('div', { className: 'fn-empty', textContent: 'No matching files', hidden: true });
    const count = el('span', { className: 'fn-count' });
    const keys = el('span', { className: 'fn-keys' });

    const bar = el('header', { className: 'fn-bar' }, [up, crumbs(), filter, layoutSwitch, settingsButton]);
    const list = el('div', { className: 'fn-list' }, [el('div', { className: 'fn-head' }, Object.values(heads)), rows, empty]);
    const foot = el('footer', { className: 'fn-foot' }, [count, keys]);
    const controlsPair = el('div', { className: 'fn-controls-pair' });
    const sidebarControls = el('div', { className: 'fn-sidebar-controls', hidden: true });
    const sidebar = el('div', { className: 'fn-sidebar' }, [bar, list, foot, sidebarControls]);
    const resizer = el('div', { className: 'fn-resizer', title: 'Drag to resize sidebar', hidden: true });
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', 'vertical');
    const viewerPane = el('div', { className: 'fn-viewer-pane' });
    const collapseBtn = el('button', { className: 'fn-collapse-btn', title: 'Collapse sidebar' });
    collapseBtn.setAttribute('aria-label', 'Collapse sidebar');
    collapseBtn.addEventListener('click', () => {
      clearTimeout(peekArmTimer);
      clearTimeout(peekOpenTimer);
      clearTimeout(peekCloseTimer);
      ui.app.classList.remove('fn-peek-arming');
      if (sidebarPeek) {
        setSidebarPeek(false);
        setSidebarCollapsed(false, false);
        saveSidebarCollapsed(false);
        return;
      }
      const next = !sidebarCollapsed;
      setSidebarCollapsed(next);
      saveSidebarCollapsed(next);
    });
    collapseBtn.addEventListener('pointerenter', () => {
      if (!sidebarOpen || !sidebarCollapsed || sidebarPeek) return;
      clearTimeout(peekCloseTimer);
      clearTimeout(peekArmTimer);
      clearTimeout(peekOpenTimer);
      peekArmTimer = setTimeout(() => ui.app.classList.add('fn-peek-arming'), 600);
      peekOpenTimer = setTimeout(() => {
        ui.app.classList.remove('fn-peek-arming');
        setSidebarPeek(true);
      }, 1500);
    });
    collapseBtn.addEventListener('pointerleave', () => {
      clearTimeout(peekArmTimer);
      clearTimeout(peekOpenTimer);
      ui.app.classList.remove('fn-peek-arming');
    });
    const collapseZone = el('div', { className: 'fn-collapse-zone', hidden: true }, [collapseBtn]);
    for (const zone of [collapseZone, sidebar]) {
      zone.addEventListener('pointerenter', () => {
        if (sidebarPeek) clearTimeout(peekCloseTimer);
      });
      zone.addEventListener('pointerleave', () => {
        if (sidebarPeek) schedulePeekClose();
      });
    }
    filter.addEventListener('blur', () => {
      if (sidebarPeek) schedulePeekClose();
    });

    const app = el('div', { id: 'fn-explorer' }, [sidebar, resizer, viewerPane, collapseZone]);
    ui = {
      app,
      sidebar,
      bar,
      up,
      filter,
      heads,
      rows,
      empty,
      count,
      keys,
      layoutSwitch,
      settingsButton,
      controlsPair,
      sidebarControls,
      resizer,
      viewerPane,
      docFrame: null,
      collapseZone,
      collapseBtn,
      list,
    };
    // Thumbnails load as they scroll into view, so big folders stay fast.
    ui.thumbs = new IntersectionObserver(
      (seen) => {
        for (const { isIntersecting, target } of seen) {
          if (!isIntersecting) continue;
          target.src = target.dataset.src;
          ui.thumbs.unobserve(target);
        }
      },
      { root: ui.list, rootMargin: '300px' }
    );
    document.body.append(app);
    observeCrumbs(bar.querySelector('.fn-crumbs'));
    bindResizer();

    sidebar.addEventListener('pointerdown', () => {
      activePane = 'sidebar';
    });
    viewerPane.addEventListener('pointerdown', () => {
      activePane = 'viewer';
    });
    window.addEventListener('focus', () => {
      if (document.activeElement !== ui?.docFrame) activePane = 'sidebar';
    });
    window.addEventListener('blur', () => {
      setTimeout(() => {
        if (sidebarOpen && document.activeElement === ui?.docFrame) activePane = 'viewer';
      }, 0);
    });
    window.addEventListener('message', (e) => {
      if (e.data?.type === 'fn-viewer-focus' && e.source === ui?.docFrame?.contentWindow) {
        activePane = 'viewer';
      }
    });

    layout = defaultLayout();
    applySidebarWidth();
    render();
    // Coming up from a subfolder, its name is in the hash: select it.
    const from = decodeURIComponent(location.hash.slice(1));
    const initialUrl = from ? location.pathname : location.href;
    if (from && !history.state?.fnStackId) history.replaceState(history.state, '', initialUrl);
    select(Math.max(0, visible.findIndex((e) => e.name === from)));
    historyReady = initHistory(from, initialUrl);
    document.addEventListener('keydown', onKey);
  }

  function saveSidebarCollapsed(collapsed) {
    chrome.runtime
      .sendMessage({ type: 'history-layout', stackId: historyStackId, collapsed: !!collapsed })
      .catch(() => {});
  }

  function currentSnapshot(selectNameOverride) {
    const sel = selectNameOverride !== undefined ? selectNameOverride : visible[selected]?.name || '';
    return {
      k: 'dir',
      d: currentDirUrl,
      f: sidebarOpen ? activeDocRawUrl || activeDocUrl : undefined,
      s: sidebarOpen ? 1 : 0,
      sel: sel || undefined,
    };
  }

  function syncHistoryState(saved) {
    historyStackId = saved.fnStackId;
    return chrome.runtime
      .sendMessage({
        type: 'history-sync',
        stackId: saved.fnStackId,
        entryId: saved.fnEntryId,
        entry: saved.state,
      })
      .catch(() => null);
  }

  async function initHistory(fromName, cleanUrl) {
    const saved = history.state;
    if (saved?.fnStackId && saved?.state) {
      const res = await syncHistoryState(saved);
      const wantCollapsed = !!(saved.state.s && res?.collapsed);
      if (
        saved.state.d !== currentDirUrl ||
        !!saved.state.s !== sidebarOpen ||
        wantCollapsed !== sidebarCollapsed ||
        (saved.state.s && saved.state.f !== activeDocRawUrl)
      ) {
        await applyHistorySnapshot(saved.state, ++navSeq, false, wantCollapsed);
      } else if (saved.state.sel) {
        const idx = visible.findIndex((e) => e.name === saved.state.sel);
        if (idx !== -1) select(idx);
      }
      return;
    }
    const entry = currentSnapshot(fromName || visible[selected]?.name || '');
    const res = await chrome.runtime.sendMessage({ type: 'history-init', entry }).catch(() => null);
    if (!res || res.error) return;
    historyStackId = res.stackId;
    history.replaceState({ fnStackId: res.stackId, fnEntryId: res.entryId, state: res.entry || entry }, '', cleanUrl);
  }

  function recordHistory(snapshot, prevSel) {
    const run = historyChain.then(async () => {
      await historyReady;
      const prevState = history.state;
      if (prevState?.fnStackId && prevState.state && prevSel !== undefined) {
        const nextPrev = { ...prevState.state };
        if (prevSel) nextPrev.sel = prevSel;
        else delete nextPrev.sel;
        history.replaceState({ ...prevState, state: nextPrev }, '');
      }
      const res = await chrome.runtime
        .sendMessage({
          type: 'history-push',
          stackId: historyStackId,
          entry: snapshot,
          prevSel,
        })
        .catch(() => null);
      if (!res || res.error) return;
      historyStackId = res.stackId;
      const cur = history.state;
      if (cur?.fnStackId === res.stackId && cur?.fnEntryId === res.entryId) return;
      history.pushState({ fnStackId: res.stackId, fnEntryId: res.entryId, state: res.entry || snapshot }, '');
    });
    historyChain = run.catch(() => {});
    return run;
  }

  async function applyHistorySnapshot(snapshot, seq = ++navSeq, animate = true, collapsedOverride) {
    if (!snapshot) return;
    const targetDir = snapshot.d || currentDirUrl;
    const wantSidebar = !!snapshot.s && !!snapshot.f;
    const selName = snapshot.sel || '';

    if (wantSidebar) {
      await openInSidebarUrl(snapshot.f, { record: false, selectInList: false, collapsed: collapsedOverride, animate });
      if (seq !== navSeq) return;
    } else if (sidebarOpen) {
      exitSidebar({ record: false });
    }

    if (targetDir !== currentDirUrl) {
      const ok = await browseSidebarFolder(targetDir, selName, { record: false, seq });
      if (!ok || seq !== navSeq) return;
    } else if (selName) {
      const idx = visible.findIndex((e) => e.name === selName);
      if (idx !== -1) select(idx);
    }
    syncActiveDocRow();
  }

  function onHistoryRestore(saved) {
    if (!built || !saved?.fnStackId || !saved?.state) return;
    const seq = ++navSeq;
    syncHistoryState(saved);
    applyHistorySnapshot(saved.state, seq);
  }

  window.addEventListener('popstate', (e) => onHistoryRestore(e.state));
  window.addEventListener('pageshow', (e) => e.persisted && onHistoryRestore(history.state));

  function observeCrumbs(nav) {
    if (!nav) return;
    crumbsObserver?.disconnect();
    crumbsObserver = new ResizeObserver(() => (nav.scrollLeft = nav.scrollWidth));
    crumbsObserver.observe(nav);
    nav.scrollLeft = nav.scrollWidth;
  }

  function bindResizer() {
    let resizing = false;
    let resizeRaf = 0;
    let pendingWidth = 0;
    ui.resizer.addEventListener('pointerdown', (e) => {
      if (!sidebarOpen || sidebarCollapsed) return;
      e.preventDefault();
      resizing = true;
      ui.app.classList.add('fn-resizing');
      ui.resizer.setPointerCapture(e.pointerId);
    });
    ui.resizer.addEventListener('pointermove', (e) => {
      if (!resizing) return;
      const min = 150;
      const max = Math.max(min, Math.floor(window.innerWidth * 0.55));
      pendingWidth = Math.round(Math.min(Math.max(e.clientX, min), max));
      sidebarWidths[layout] = pendingWidth;
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        ui.app.style.setProperty('--fn-sidebar-width', `${pendingWidth}px`);
      });
    });
    const finishResize = () => {
      if (!resizing) return;
      resizing = false;
      if (resizeRaf) {
        cancelAnimationFrame(resizeRaf);
        resizeRaf = 0;
        ui.app.style.setProperty('--fn-sidebar-width', `${pendingWidth}px`);
      }
      ui.app.classList.remove('fn-resizing');
      chrome.storage.local.set({ [SIDEBAR_WIDTHS_KEY]: sidebarWidths }).catch(() => {});
    };
    ui.resizer.addEventListener('pointerup', finishResize);
    ui.resizer.addEventListener('pointercancel', finishResize);
  }

  // Clickable path: / › home › len › folder
  function crumbs() {
    const nav = el('nav', { className: 'fn-crumbs' });
    nav.setAttribute('aria-label', 'Path');
    // Parts stay URL-encoded for the links and are decoded for display.
    const parts = new URL(currentDirUrl).pathname.split('/').filter(Boolean);
    let href = 'file:///';
    nav.append(el('a', { href, textContent: '/', className: 'fn-crumb' }));
    parts.forEach((part, i) => {
      href += part + '/';
      if (i) nav.append(el('span', { className: 'fn-crumb-sep', textContent: '›' }));
      const last = i === parts.length - 1;
      const label = decodeURIComponent(part);
      nav.append(el(last ? 'span' : 'a', { href, textContent: label, className: last ? 'fn-crumb fn-current' : 'fn-crumb' }));
    });
    nav.addEventListener('click', (e) => {
      const a = e.target.closest('a.fn-crumb');
      if (!a || !sidebarOpen || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      browseSidebarFolder(a.href);
    });
    nav.addEventListener('wheel', (e) => {
      if (e.ctrlKey || nav.scrollWidth <= nav.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        nav.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
    return nav;
  }

  function icon(kind) {
    const span = el('span', { className: 'fn-icon' });
    span.style.webkitMaskImage = KIND_ICONS[kind];
    return span;
  }

  // A grid tile's picture: the image itself, a frame of the video, or a big icon.
  function thumbnail(e) {
    const box = el('span', { className: 'fn-thumb' });
    const fallback = () => box.replaceChildren(icon(e.kind));
    let media;
    if (e.kind === 'image') media = el('img', { alt: '', decoding: 'async' });
    else if (e.kind === 'video') media = el('video', { muted: true, preload: 'metadata' });
    if (!media) return fallback(), box;
    // A moment in, the first frame is often black.
    media.dataset.src = e.kind === 'video' ? `${e.href}#t=0.5` : e.href;
    media.addEventListener('error', fallback);
    box.append(media);
    ui.thumbs.observe(media);
    return box;
  }

  const KEY_HINTS = {
    list: '<kbd>↑</kbd><kbd>↓</kbd> select <kbd>Enter</kbd> open <kbd>←</kbd> up ',
    grid: '<kbd>←</kbd><kbd>↑</kbd><kbd>↓</kbd><kbd>→</kbd> select <kbd>Enter</kbd> open <kbd>Backspace</kbd> up ',
  };

  function render() {
    const keep = visible[selected]?.name;
    const query = ui.filter.value.trim().toLowerCase();
    const dir = sort.dir === 'desc' ? -1 : 1;
    let hiddenCount = 0;
    const nextVisible = [];
    for (const e of entries) {
      if (!settings.showHidden && e.name.startsWith('.')) {
        hiddenCount++;
        continue;
      }
      if (!query || e.lowerName.includes(query)) nextVisible.push(e);
    }
    visible = nextVisible.sort((a, b) => b.isDir - a.isDir || dir * COMPARE[sort.key](a, b) || COMPARE.name(a, b));
    selectedRow = null;
    activeDocRow = null;

    const grid = layout === 'grid';
    ui.app.classList.toggle('fn-layout-grid', grid);
    ui.rows.classList.toggle('fn-grid', grid);
    for (const button of ui.layoutSwitch.children) button.setAttribute('aria-pressed', button.classList.contains(`fn-layout-${layout}`));
    ui.keys.innerHTML = KEY_HINTS[layout] + '<span class="fn-key-extra">type to jump <kbd>/</kbd> search <kbd>Esc</kbd> clear</span>';
    ui.thumbs.disconnect();

    ui.rows.replaceChildren(
      ...visible.map((e, i) => {
        const row = el('a', { className: `fn-row fn-${e.kind}`, id: `fn-row-${i}`, tabIndex: -1 }, [
          ...(grid ? [thumbnail(e)] : []),
          el('span', { className: 'fn-name' }, [icon(e.kind), el('span', { className: 'fn-label', textContent: e.name })]),
          el('span', { className: 'fn-size', textContent: e.isDir ? '' : e.sizeText }),
          el('span', { className: 'fn-date', textContent: e.dateText }),
        ]);
        if (!sidebarOpen) row.href = e.href;
        row.setAttribute('role', 'option');
        row.dataset.index = i;
        row.title = e.name;
        return row;
      })
    );
    ui.empty.hidden = visible.length > 0;
    for (const [key, button] of Object.entries(ui.heads)) {
      button.classList.toggle('fn-sorted', key === sort.key);
      button.querySelector('.fn-sort').textContent = key === sort.key ? (sort.dir === 'asc' ? '▲' : '▼') : '';
    }
    const n = visible.length;
    ui.countText = `${n} ${n === 1 ? 'item' : 'items'}` + (hiddenCount ? ` · ${hiddenCount} hidden` : '');
    ui.count.textContent = ui.countText;
    const keepIndex = visible.findIndex((e) => e.name === keep);
    select(keepIndex === -1 ? 0 : keepIndex, false);
    syncActiveDocRow();
  }

  function syncActiveDocRow() {
    if (!ui?.rows) return;
    if (activeDocRow) {
      activeDocRow.classList.remove('fn-active-doc');
      activeDocRow.querySelector('.fn-row-close')?.remove();
      activeDocRow = null;
    }
    if (!sidebarOpen || !activeDocUrl) return;
    const idx = visible.findIndex((e) => e.href.split('#')[0] === activeDocUrl);
    if (idx === -1) return;
    const row = ui.rows.children[idx];
    if (!row) return;
    row.classList.add('fn-active-doc');
    const closeBtn = el('button', { type: 'button', className: 'fn-row-close', title: 'Close document view' });
    closeBtn.setAttribute('aria-label', 'Close document view');
    row.append(closeBtn);
    activeDocRow = row;
  }

  function select(i, scroll = true) {
    if (selectedRow) {
      selectedRow.classList.remove('fn-selected');
      selectedRow.removeAttribute('aria-selected');
      selectedRow = null;
    }
    if (!visible.length) return;
    selected = Math.min(Math.max(i, 0), visible.length - 1);
    const row = ui.rows.children[selected];
    if (!row) return;
    row.classList.add('fn-selected');
    row.setAttribute('aria-selected', 'true');
    ui.rows.setAttribute('aria-activedescendant', row.id);
    selectedRow = row;
    if (scroll) row.scrollIntoView({ block: 'nearest' });
  }

  // Shown in the footer for a moment, in place of the item count.
  let noticeTimer;
  function notice(text) {
    ui.count.textContent = text;
    ui.count.title = text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      ui.count.textContent = ui.countText;
      ui.count.title = '';
    }, 2000);
  }

  // Browsers can't put files on the clipboard, so Ctrl+C copies the path, to
  // paste into a terminal, a file dialog or a file manager's address bar.
  // Images are copied too, along with the path.
  function copy(entry) {
    if (!entry) return;
    const path = filePath(entry.href);
    if (entry.kind === 'image') {
      copyImageAndPath(entry.href).then(() => notice(`Copied the image and ${path}`), () => notice("Couldn't copy the image"));
    } else {
      navigator.clipboard.writeText(path).then(() => notice(`Copied ${path}`), () => notice("Couldn't copy the path"));
    }
  }

  const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  function animateFlip(items, mutateLayout) {
    if (reducedMotion()) {
      const wasFilterFocused = document.activeElement === ui.filter;
      mutateLayout();
      if (wasFilterFocused) ui.filter.focus();
      return;
    }
    const before = items.map((node) => node.getBoundingClientRect());
    const wasFilterFocused = document.activeElement === ui.filter;
    mutateLayout();
    if (wasFilterFocused) ui.filter.focus();
    const after = items.map((node) => node.getBoundingClientRect());
    const moving = [];
    items.forEach((node, i) => {
      const dx = before[i].left - after[i].left;
      const dy = before[i].top - after[i].top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
      node.style.transition = 'none';
      node.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
      moving.push(node);
    });
    if (!moving.length) return;
    requestAnimationFrame(() => {
      for (const node of moving) {
        node.style.transition = 'transform .22s cubic-bezier(.22, 1, .36, 1)';
        node.style.transform = '';
        node.addEventListener(
          'transitionend',
          (e) => {
            if (e.propertyName !== 'transform') return;
            node.style.transition = '';
            node.style.transform = '';
          },
          { once: true }
        );
      }
    });
  }

  function setSidebarPeek(on) {
    if (on === sidebarPeek) return;
    if (on && (!sidebarOpen || !sidebarCollapsed)) return;
    sidebarPeek = on;
    ui.app.classList.toggle('fn-sidebar-peek', on);
    const label = on ? 'Pin sidebar' : sidebarCollapsed ? 'Open sidebar' : 'Collapse sidebar';
    ui.collapseBtn.title = label;
    ui.collapseBtn.setAttribute('aria-label', label);
  }

  function schedulePeekClose() {
    clearTimeout(peekCloseTimer);
    peekCloseTimer = setTimeout(() => {
      if (
        sidebarPeek &&
        !ui.sidebar.matches(':hover') &&
        !ui.collapseZone.matches(':hover') &&
        document.activeElement !== ui.filter
      ) {
        setSidebarPeek(false);
      }
    }, 250);
  }

  function setSidebarCollapsed(collapsed, animate = true) {
    if (collapsed === sidebarCollapsed && !animate) return;
    clearTimeout(collapseAnimTimer);
    clearTimeout(peekArmTimer);
    clearTimeout(peekOpenTimer);
    clearTimeout(peekCloseTimer);
    ui?.app.classList.remove('fn-peek-arming');
    if (!collapsed) setSidebarPeek(false);
    ui.app.classList.remove('fn-collapsing', 'fn-expanding');
    sidebarCollapsed = collapsed;
    const label = collapsed ? 'Open sidebar' : 'Collapse sidebar';
    ui.collapseBtn.title = label;
    ui.collapseBtn.setAttribute('aria-label', label);
    if (!animate || !ui.app.classList.contains('fn-sidebar-mode')) {
      ui.app.classList.toggle('fn-sidebar-collapsed', collapsed);
      return;
    }
    if (collapsed) {
      ui.app.classList.add('fn-collapsing', 'fn-sidebar-collapsed');
      const done = () => {
        ui.app.classList.remove('fn-collapsing');
      };
      collapseAnimTimer = setTimeout(done, 250);
      ui.sidebar.addEventListener(
        'transitionend',
        (e) => {
          if (e.target !== ui.sidebar || e.propertyName !== 'transform') return;
          clearTimeout(collapseAnimTimer);
          done();
        },
        { once: true }
      );
    } else {
      ui.app.classList.remove('fn-sidebar-collapsed');
      ui.app.classList.add('fn-expanding');
      ui.sidebar.getBoundingClientRect();
      requestAnimationFrame(() => ui.app.classList.add('fn-expanding-go'));
      const done = () => {
        ui.app.classList.remove('fn-expanding', 'fn-expanding-go');
      };
      collapseAnimTimer = setTimeout(done, 250);
      ui.sidebar.addEventListener(
        'transitionend',
        (e) => {
          if (e.target !== ui.sidebar || e.propertyName !== 'transform') return;
          clearTimeout(collapseAnimTimer);
          done();
        },
        { once: true }
      );
    }
  }

  function syncRowLinks() {
    if (!ui?.rows) return;
    for (const row of ui.rows.children) {
      const entry = visible[Number(row.dataset.index)];
      if (!entry) continue;
      if (sidebarOpen) row.removeAttribute('href');
      else row.setAttribute('href', entry.href);
    }
  }

  function setSidebarMode(active) {
    const changing = active !== ui.app.classList.contains('fn-sidebar-mode');
    if (!changing) return;
    clearTimeout(animTimer);
    clearTimeout(collapseAnimTimer);
    ui.app.classList.remove('fn-entering', 'fn-entering-go', 'fn-exiting', 'fn-exiting-go', 'fn-collapsing', 'fn-expanding', 'fn-expanding-go');
    const flipItems = [ui.bar.querySelector('.fn-crumbs')].filter(Boolean);
    syncRowLinks();

    if (active) {
      applySidebarWidth();
      ui.resizer.hidden = false;
      ui.collapseZone.hidden = false;
      setSidebarCollapsed(false, false);
      animateFlip(flipItems, () => {
        ui.sidebarControls.hidden = false;
        ui.controlsPair.append(ui.layoutSwitch, ui.settingsButton);
        ui.sidebarControls.append(ui.filter, ui.controlsPair);
        ui.app.classList.add('fn-sidebar-mode', 'fn-entering');
      });
      ui.viewerPane.getBoundingClientRect();
      requestAnimationFrame(() => ui.app.classList.add('fn-entering-go'));
      const finishEnter = () => ui.app.classList.remove('fn-entering', 'fn-entering-go');
      animTimer = setTimeout(finishEnter, 270);
      ui.viewerPane.addEventListener(
        'transitionend',
        (e) => {
          if (e.target !== ui.viewerPane || e.propertyName !== 'transform') return;
          clearTimeout(animTimer);
          finishEnter();
        },
        { once: true }
      );
    } else {
      setSidebarCollapsed(false, false);
      ui.resizer.hidden = true;
      ui.collapseZone.hidden = true;
      animateFlip(flipItems, () => {
        ui.bar.append(ui.filter, ui.layoutSwitch, ui.settingsButton);
        ui.sidebarControls.hidden = true;
        ui.app.classList.remove('fn-sidebar-mode');
        ui.app.classList.add('fn-exiting');
      });
      ui.viewerPane.getBoundingClientRect();
      requestAnimationFrame(() => ui.app.classList.add('fn-exiting-go'));
      const finishExit = () => {
        ui.app.classList.remove('fn-exiting', 'fn-exiting-go');
        if (!sidebarOpen && ui?.docFrame) {
          ui.docFrame.remove();
          ui.docFrame = null;
        }
      };
      animTimer = setTimeout(finishExit, 250);
      ui.viewerPane.addEventListener(
        'transitionend',
        (e) => {
          if (e.target !== ui.viewerPane || e.propertyName !== 'transform') return;
          clearTimeout(animTimer);
          finishExit();
        },
        { once: true }
      );
    }
  }

  function readDarkReaderPalette() {
    if (!hasDarkReader()) return null;
    const rootStyle = getComputedStyle(document.documentElement);
    const bgVar = rootStyle.getPropertyValue('--darkreader-neutral-background').trim();
    const fgVar = rootStyle.getPropertyValue('--darkreader-neutral-text').trim();
    const bodyStyle = document.body ? getComputedStyle(document.body) : null;
    const bg = bgVar || (bodyStyle && bodyStyle.backgroundColor !== 'rgba(0, 0, 0, 0)' ? bodyStyle.backgroundColor : '#181a1b');
    const fg = fgVar || bodyStyle?.color || '#e8e6e3';
    return { bg, fg };
  }

  function syncDocFrameDark() {
    const isDark = isDocDarkEnabled(settings, lastDarkReader === true);
    if (ui?.viewerPane) {
      ui.viewerPane.classList.toggle('fn-viewer-dark', isDark);
      const pal = isDark && lastDarkReader === true ? readDarkReaderPalette() : null;
      if (pal?.bg) ui.viewerPane.style.setProperty('--fn-dr-pane-bg', pal.bg);
      else ui.viewerPane.style.removeProperty('--fn-dr-pane-bg');
    }
    if (!ui?.docFrame) return;
    const darkWanted =
      sidebarOpen &&
      !docFrameHasScript &&
      settings.darkenExternalViewers !== false &&
      isDark;
    ui.docFrame.classList.toggle('fn-frame-dark', darkWanted);
  }

  function setDocFrameUrl(targetUrl, { focusFrame = false } = {}) {
    if (!ui) return;
    const isDark = isDocDarkEnabled(settings, lastDarkReader === true);
    let resolvedUrl = targetUrl;
    if (isDark && (targetUrl.startsWith(chrome.runtime.getURL(VIEWER_PAGE)) || targetUrl.startsWith(chrome.runtime.getURL(PLAYER_PAGE)))) {
      const u = new URL(targetUrl);
      u.searchParams.set('dark', '1');
      resolvedUrl = u.href;
    }
    if (ui.docFrame?.src === resolvedUrl) return;
    docFrameHasScript = false;
    clearTimeout(frameDarkTimer);
    ui.viewerPane?.classList.toggle('fn-viewer-dark', isDark);
    const frame = el('iframe', { className: 'fn-doc-frame fn-frame-loading', src: resolvedUrl });
    frame.setAttribute('title', 'Document Viewer');
    frame.setAttribute('allowfullscreen', '');
    const revealFrame = () => frame.classList.remove('fn-frame-loading');
    const verifyFrameDark = async () => {
      if (!sidebarOpen || ui?.docFrame !== frame) return;
      if (!docFrameHasScript) {
        const status = await chrome.runtime.sendMessage({ type: 'sidebar-frame-status' }).catch(() => null);
        if (!sidebarOpen || ui?.docFrame !== frame) return;
        if (status?.hasScript) docFrameHasScript = true;
      }
      syncDocFrameDark();
      revealFrame();
    };
    frameDarkTimer = setTimeout(verifyFrameDark, 350);
    frame.addEventListener(
      'load',
      () => {
        clearTimeout(frameDarkTimer);
        if (focusFrame && activePane === 'viewer' && ui?.docFrame === frame) {
          frame.focus({ preventScroll: true });
        }
        if (docFrameHasScript) {
          syncDocFrameDark();
          revealFrame();
        } else {
          frameDarkTimer = setTimeout(verifyFrameDark, 80);
        }
      },
      { once: true }
    );
    if (ui.docFrame) ui.docFrame.replaceWith(frame);
    else ui.viewerPane.append(frame);
    ui.docFrame = frame;
  }

  async function openInSidebarUrl(rawUrl, { record = true, selectInList = true, collapsed, animate = true, focusViewer = false } = {}) {
    syncDarkReaderState();
    const url = rawUrl.split('#')[0];
    const hash = rawUrl.includes('#') ? rawUrl.slice(rawUrl.indexOf('#')) : '';
    const prevSel = visible[selected]?.name || '';
    const alreadyActive = sidebarOpen && activeDocUrl === url && (activeDocRawUrl || activeDocUrl) === rawUrl;
    activeDocUrl = url;
    activeDocRawUrl = rawUrl;
    sidebarOpen = true;
    await chrome.runtime.sendMessage({ type: 'sidebar-state', active: true, url });
    const wasSidebarMode = ui.app.classList.contains('fn-sidebar-mode');
    setSidebarMode(true);
    if (collapsed !== undefined) setSidebarCollapsed(!!collapsed, animate && wasSidebarMode);
    if (sidebarPeek) setSidebarPeek(false);
    setDocFrameUrl(openSidebarUrl(url + hash, settings), { focusFrame: focusViewer });
    const matchIndex = visible.findIndex((e) => e.href.split('#')[0] === url);
    if (selectInList && matchIndex !== -1) select(matchIndex);
    syncActiveDocRow();
    if (record && !alreadyActive) {
      const nextSel =
        matchIndex !== -1
          ? visible[matchIndex].name
          : decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
      recordHistory({ k: 'dir', d: currentDirUrl, f: rawUrl, s: 1, sel: nextSel || undefined }, prevSel);
    }
  }

  function exitSidebar({ record = true } = {}) {
    if (!sidebarOpen) return;
    const prevSel = visible[selected]?.name || '';
    clearTimeout(frameDarkTimer);
    docFrameHasScript = false;
    sidebarOpen = false;
    activePane = 'sidebar';
    if (viewerFullscreen) {
      viewerFullscreen = false;
      chrome.runtime.sendMessage({ type: 'fullscreen', on: false }).catch(() => {});
    }
    ui?.app?.classList.remove('fn-viewer-fullscreen');
    activeDocUrl = null;
    activeDocRawUrl = null;
    syncActiveDocRow();
    chrome.runtime.sendMessage({ type: 'sidebar-state', active: false }).catch(() => {});
    setSidebarMode(false);
    if (record) {
      saveSidebarCollapsed(false);
      recordHistory({ k: 'dir', d: currentDirUrl, s: 0, sel: prevSel || undefined }, prevSel);
    }
  }

  function formatBytesFallback(size) {
    if (!Number.isFinite(size) || size < 0) return '';
    if (size < 1024) return `${size} B`;
    const units = ['kB', 'MB', 'GB', 'TB'];
    let val = size / 1024;
    let i = 0;
    while (val >= 1024 && i < units.length - 1) {
      val /= 1024;
      i++;
    }
    return `${val < 10 ? val.toFixed(1) : Math.round(val)} ${units[i]}`;
  }

  async function browseSidebarFolder(dirUrl, selectName = '', { record = true, prevSel, seq } = {}) {
    const targetDir = dirUrl.endsWith('/') ? dirUrl : dirUrl + '/';
    if (targetDir === currentDirUrl) {
      if (!record && selectName) {
        const idx = visible.findIndex((e) => e.name === selectName);
        if (idx !== -1) select(idx);
      }
      return true;
    }
    const leavingSel = prevSel !== undefined ? prevSel : visible[selected]?.name || '';
    const res = await chrome.runtime.sendMessage({ type: 'list-dir', dirUrl: targetDir });
    if (seq !== undefined && seq !== navSeq) return false;
    if (!res || res.error || !Array.isArray(res.entries)) {
      notice('Could not open folder');
      return false;
    }
    currentDirUrl = targetDir;
    chrome.storage.local.set({ lastFolder: currentDirUrl });
    const path = new URL(currentDirUrl).pathname;
    currentHasParent = path !== '/' && !/^\/[a-z]:\/$/i.test(path);
    ui.up.disabled = !currentHasParent;
    const oldNav = ui.bar.querySelector('.fn-crumbs');
    const newNav = crumbs();
    oldNav.replaceWith(newNav);
    observeCrumbs(newNav);
    entries = res.entries.map((e) => {
      const href = new URL(e.href, currentDirUrl).href;
      return {
        name: e.name,
        lowerName: e.name.toLowerCase(),
        isDir: e.isDir,
        href,
        kind: e.isDir ? 'dir' : kindOf(e.name),
        size: Number(e.size),
        sizeText: e.isDir ? '' : e.sizeText || formatBytesFallback(Number(e.size)),
        mtime: Number(e.mtime),
        dateText: e.dateText || '',
      };
    });
    const stored = await chrome.storage.local.get(LAYOUTS);
    if (seq !== undefined && seq !== navSeq) return false;
    chosenLayout = stored[LAYOUTS]?.[path];
    ui.filter.value = '';
    layout = defaultLayout();
    applySidebarWidth();
    render();
    const targetIdx = selectName ? visible.findIndex((e) => e.name === selectName) : 0;
    select(Math.max(0, targetIdx));
    if (record) {
      recordHistory(currentSnapshot(visible[selected]?.name || ''), leavingSel);
    }
    return true;
  }

  function rememberSelected(name) {
    if (history.state?.fnStackId && history.state.state) {
      history.replaceState({ ...history.state, state: { ...history.state.state, sel: name } }, '');
    }
  }

  // Files open through the background, which remembers they came from here
  // (for the header bar) and sends text formats Chrome would download to the
  // extension's text viewer.
  function open(entry, newTab) {
    if (!entry) return;
    if (entry.isDir) {
      if (newTab) chrome.runtime.sendMessage({ type: 'open', url: entry.href, newTab });
      else if (sidebarOpen) browseSidebarFolder(entry.href);
      else {
        rememberSelected(entry.name);
        location.href = entry.href;
      }
      return;
    }
    if (!newTab && settings.fileOpenMode === 'sidebar') {
      openInSidebarUrl(entry.href);
    } else {
      if (!newTab) rememberSelected(entry.name);
      chrome.runtime.sendMessage({ type: 'open', url: entry.href, newTab });
    }
  }

  function goUp() {
    if (!currentHasParent) return;
    const current = decodeURIComponent(new URL(currentDirUrl).pathname.split('/').at(-2));
    const parentUrl = new URL('../', currentDirUrl).href;
    if (sidebarOpen) browseSidebarFolder(parentUrl, current);
    else location.href = parentUrl + '#' + encodeURIComponent(current);
  }

  // Tiles per row in the grid: those level with the first one.
  function columns() {
    if (layout !== 'grid') return 1;
    const tiles = [...ui.rows.children];
    const top = tiles[0]?.offsetTop;
    const n = tiles.findIndex((t) => t.offsetTop !== top);
    return n === -1 ? tiles.length || 1 : n;
  }

  // Rows that fit in the list (or tiles in the grid), for PageUp/PageDown.
  function pageSize() {
    const row = ui.rows.firstElementChild;
    if (!row) return 10;
    const rows = Math.floor(ui.list.clientHeight / row.offsetHeight);
    return layout === 'grid' ? Math.max(1, rows) * columns() : Math.max(1, rows - 2);
  }

  // Typing letters jumps to the next name starting with them; pressing the
  // same letter again cycles through the names starting with it.
  function typeAhead(ch) {
    clearTimeout(typedTimer);
    typedTimer = setTimeout(() => (typed = ''), 800);
    typed += ch.toLowerCase();
    const repeat = [...typed].every((c) => c === typed[0]);
    const prefix = repeat ? typed[0] : typed;
    const start = repeat ? selected + 1 : selected;
    for (let k = 0; k < visible.length; k++) {
      const i = (start + k) % visible.length;
      if (visible[i].name.toLowerCase().startsWith(prefix)) return select(i);
    }
  }

  function onKey(e) {
    if (!enabled() || e.defaultPrevented || (sidebarOpen && activePane !== 'sidebar')) return;
    const inFilter = document.activeElement === ui.filter;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      return open(visible[selected], true);
    }
    // Ctrl+C, unless there's selected text (in the filter box, say) to copy.
    const selectedText = inFilter ? ui.filter.selectionStart !== ui.filter.selectionEnd : String(getSelection());
    if (e.key.toLowerCase() === 'c' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !selectedText) {
      e.preventDefault();
      return copy(visible[selected]);
    }
    // Leave browser shortcuts such as Alt+Left (Back) alone.
    if (e.altKey || e.ctrlKey || e.metaKey) return;

    switch (e.key) {
      case 'ArrowDown': select(selected + columns()); break;
      case 'ArrowUp': select(selected - columns()); break;
      case 'PageDown': select(selected + pageSize()); break;
      case 'PageUp': select(selected - pageSize()); break;
      case 'Enter': open(visible[selected]); break;
      case 'Escape':
        if (ui.filter.value) {
          ui.filter.value = '';
          render();
        }
        ui.filter.blur();
        break;
      default: {
        // Inside the filter box, these keys edit the text instead.
        if (inFilter) return;
        if (e.key === 'Home') select(0);
        else if (e.key === 'End') select(visible.length - 1);
        // In the grid, left and right move the selection.
        else if (e.key === 'ArrowRight') layout === 'grid' ? select(selected + 1) : open(visible[selected]);
        else if (e.key === 'ArrowLeft') layout === 'grid' ? select(selected - 1) : goUp();
        else if (e.key === 'Backspace') goUp();
        else if (e.key === '/') ui.filter.focus();
        else if (e.key.length === 1 && e.key !== ' ') typeAhead(e.key);
        else return;
      }
    }
    e.preventDefault();
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!built) return;
    if (msg.type === 'sidebar-open' && msg.url) openInSidebarUrl(msg.url, { focusViewer: activePane === 'viewer' });
    else if (msg.type === 'sidebar-browse' && msg.url) browseSidebarFolder(msg.url);
    else if (msg.type === 'sidebar-close') exitSidebar();
    else if (msg.type === 'fullscreen') {
      if (typeof msg.viewerFullscreen === 'boolean') {
        viewerFullscreen = msg.viewerFullscreen && sidebarOpen;
        ui.app.classList.toggle('fn-viewer-fullscreen', viewerFullscreen);
      }
    } else if (msg.type === 'sidebar-frame-script') {
      if (sidebarOpen) {
        if (msg.url) {
          const nextUrl = msg.url.split('#')[0];
          if (nextUrl !== activeDocUrl) {
            activeDocUrl = nextUrl;
            activeDocRawUrl = msg.url;
            const matchIndex = visible.findIndex((e) => e.href.split('#')[0] === nextUrl);
            if (matchIndex !== -1) select(matchIndex);
            syncActiveDocRow();
          }
        }
        docFrameHasScript = true;
        syncDocFrameDark();
      }
    }
  });

  // Mirror Dark Reader's active state on this tab so sidebar viewers that
  // Chrome isolates from Dark Reader (extension viewers, PDFs, subframes) sync.
  function syncDarkReaderState(active = hasDarkReader()) {
    const palette = active ? readDarkReaderPalette() : null;
    if (active === lastDarkReader && !active) return;
    lastDarkReader = active;
    syncDocFrameDark();
    chrome.runtime.sendMessage({ type: 'tab-dark-reader', active, palette }).catch(() => {});
  }
  drWatcher = watchDarkReader((active) => syncDarkReaderState(active), { delayMs: 40 });
  whenReady(() => {
    drWatcher.sync();
    syncDarkReaderState(drWatcher.current());
  });
  window.addEventListener('load', () => syncDarkReaderState(hasDarkReader()), { once: true });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncDocFrameDark);

  // Keep touchpad pinch-to-zoom scoped to the Document Viewer; never zoom the sidebar/tab.
  window.addEventListener('wheel', (e) => {
    if (sidebarOpen && e.ctrlKey) e.preventDefault();
  }, { passive: false, capture: true });
  window.addEventListener('touchmove', (e) => {
    if (sidebarOpen && e.touches.length === 2) e.preventDefault();
  }, { passive: false, capture: true });

  // Only settings changes; the background's own bookkeeping is in other areas.
  chrome.storage.onChanged.addListener((_changes, area) => area === 'sync' && apply());
  apply();
})();
