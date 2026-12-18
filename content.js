// Runs on file:// pages, from the start of loading, and on the extension's
// own viewer (viewer.html). Plain arrow keys navigate only on Chrome's
// built-in image and text viewers, where they aren't otherwise used. Elsewhere
// (video, PDF, HTML files) use the Alt+Shift+Left/Right commands instead.
// Images also get F (fullscreen), Space or S (slideshow) and zoom keys; videos
// get F and S (play all videos, one after the other).

(() => {
  // In the text viewer these describe the file it shows (see viewer.js).
  const fileUrl = window.FN_FILE_URL || location.href;
  const type = window.FN_CONTENT_TYPE || document.contentType || '';
  const isSubframe = window.top !== window;
  if (new URL(fileUrl).pathname.endsWith('/')) return;

  // Markdown opened straight from disk (address bar, bookmark, file manager)
  // moves to the viewer, which renders it, and audio to the music player if
  // it's on. Replacing keeps Back working.
  const directName = decodeURIComponent(location.pathname.split('/').pop());
  if (!isSubframe && !window.FN_FILE_URL && (isMarkdown(directName) || isNotebook(directName))) {
    location.replace(openUrl(location.href));
    return;
  }
  if (!isSubframe && !window.FN_FILE_URL && categoryOf(directName) === 'audio') {
    getSettings().then((s) => s.musicPlayer && location.replace(openUrl(location.href, s)));
  }

  const XHTML = 'http://www.w3.org/1999/xhtml';
  const BAR_HEIGHT = 44;
  const parts = new URL(fileUrl).pathname.split('/');
  const fileName = decodeURIComponent(parts.at(-1));

  // Keep the page hidden until it's known whether the header bar shows, so the
  // bar doesn't appear after the page has rendered and push it down. That only
  // takes a few milliseconds; after 400 ms the page shows whatever happens.
  const cloak = (el) => el?.style.setProperty('visibility', 'hidden', 'important');
  const uncloak = () => document.documentElement?.style.removeProperty('visibility');
  cloak(document.documentElement);
  const cloakTimer = setTimeout(uncloak, 400);

  // Started now, used once the page has been parsed. Reuses viewer.js barState if present.
  const settingsLoaded = getSettings();
  const barState = window.FN_BAR_STATE || chrome.runtime.sendMessage({ type: 'bar-state', url: fileUrl });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  async function boot() {
    if (isSubframe) {
      const state = await barState.catch(() => null);
      if (!state?.inSidebar) {
        clearTimeout(cloakTimer);
        uncloak();
        return;
      }
    }
    start();
  }

  function start() {
    // Chrome shows an SVG file as a bare SVG document, which has nowhere to put
    // HTML. Show it like other images instead: centred on a dark background.
    if (type === 'image/svg+xml' && document.documentElement.namespaceURI === 'http://www.w3.org/2000/svg') {
      const make = (tag) => document.createElementNS(XHTML, tag);
      const [html, head, title, body, img] = ['html', 'head', 'title', 'body', 'img'].map(make);
      title.textContent = fileName;
      // "safe" keeps a zoomed-in image scrollable instead of overflowing to the left.
      body.style.cssText = 'margin: 0; height: 100%; display: flex; align-items: safe center; justify-content: safe center; background: #0e0e0e';
      html.style.height = '100%';
      cloak(html);
      img.style.cssText = 'max-width: 100%; max-height: 100%';
      img.src = fileUrl;
      head.append(title);
      body.append(img);
      html.append(head, body);
      document.replaceChild(html, document.documentElement);
    }

    if (!isSubframe && !window.FN_FILE_URL) applyFolderFavicon();

    const isImage = type.startsWith('image/');
    // Chrome renders any text file (txt, md, json, ...) with a top-level <pre>.
    const isMedia = isImage || /^(video|audio)\//.test(type);
    const isVideo = type.startsWith('video/');
    const isPdf = type === 'application/pdf';
    const isHtml = /html/.test(type) && !window.FN_FILE_URL;
    const hasEmbed = isPdf || (!isHtml && !isImage && !isMedia && !!document.querySelector('embed, object'));
    const isTextViewer =
      !/html/.test(type) &&
      !hasEmbed &&
      !isImage &&
      !isMedia &&
      (!!document.querySelector('body > pre') || !!document.getElementById('webkit-xml-viewer-source-xml'));

    // Navigation goes through the background, which also handles the text viewer.
    const go = (move) =>
      chrome.runtime.sendMessage({ type: 'navigate', move, url: fileUrl }).then((res) => {
        if (res?.edge) flash(res.edge > 0 ? 'Last file' : 'First file');
      });

    // Browsers can't put files on the clipboard; the path pastes into a
    // terminal, a file dialog or a file manager's address bar.
    function copyPath() {
      const path = filePath(fileUrl);
      navigator.clipboard.writeText(path).then(() => flash(`Copied ${path}`), () => flash("Couldn't copy the path"));
    }

    function copyImage() {
      copyImageAndPath(fileUrl).then(() => flash('Copied the image and its path'), () => flash("Couldn't copy the image"));
    }

    // Back to the folder, with this file selected in the folder view (or close sidebar).
    function goToFolder() {
      if (inSidebar) {
        chrome.runtime.sendMessage({ type: 'sidebar-close' });
        return;
      }
      const url = new URL('./', fileUrl).href + '#' + encodeURIComponent(fileName);
      chrome.runtime.sendMessage({ type: 'go', url });
    }

    function isEditable(el) {
      return el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    }

    // The action for a key press here, if any. Arrows and Backspace only on
    // Chrome's image and text viewers; Home/End, Space and zooming only on
    // images (in text files they scroll, in videos Space plays and pauses);
    // F and S also on videos.
    function keyAction(e) {
      const { key } = e;
      const plain = !e.shiftKey;
      if ((isImage || isTextViewer) && plain) {
        if (key === 'ArrowRight') return () => go({ step: 1 });
        if (key === 'ArrowLeft') return () => go({ step: -1 });
        if (key === 'Backspace') return goToFolder;
      }
      if (isImage) {
        if (plain && key === 'Home') return () => go({ to: 'first' });
        if (plain && key === 'End') return () => go({ to: 'last' });
        if (plain && key === ' ') return () => setSlideshow(!slideshow, true);
        // + needs Shift on some keyboards, so Shift is fine for the zoom keys.
        if (key === '+' || key === '=') return () => zoomBy(1.25);
        if (key === '-') return () => zoomBy(1 / 1.25);
        if (key === '0') return () => setZoom(null);
        if (key === '1') return () => setZoom(1);
      }
      if ((isImage || isVideo) && (key === 'f' || key === 'F')) return toggleFullscreen;
      if ((isImage || isVideo) && (key === 's' || key === 'S')) return () => setSlideshow(!slideshow, true);
      if (key === 'Escape' && (slideshow || fullscreen)) {
        return () => {
          if (slideshow) setSlideshow(false, true);
          if (fullscreen) toggleFullscreen();
        };
      }
    }

    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || isEditable(document.activeElement)) return;
      // Ctrl+C with nothing selected copies the image (and its path), or the
      // file's path.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c' && !String(getSelection())) {
        e.preventDefault();
        return isImage ? copyImage() : copyPath();
      }
      // Ctrl+0 resets independent document zoom when zoomed in Sidebar mode.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === '0' && inSidebar) {
        e.preventDefault();
        return isImage ? setZoom(null) : setDocZoom(1);
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const action = keyAction(e);
      if (!action) return;
      e.preventDefault();
      action();
    });

    const mask = (svg) => `url("data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'>${svg}</svg>`
    )}")`;

    // On-screen UI, isolated from the page's own styles. Parsed as HTML and moved
    // in, because SVG pages are XML documents where innerHTML expects XML.
    const host = document.createElementNS(XHTML, 'div');
    host.setAttribute('data-fn-ignore', '1');
    const root = host.attachShadow({ mode: 'closed' });
    const markup = `
      <style>
        .label {
          position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); z-index: 2147483647;
          padding: 6px 12px; border-radius: 8px; background: rgba(28, 28, 31, .92); color: #ececea;
          font: 13px system-ui, sans-serif; pointer-events: none; opacity: 0; transition: opacity .3s;
          max-width: 90vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        }
        .label.visible { opacity: 1; }

        /* Colours match the folder view (listing.css). */
        .bar {
          --bg: #fbfbfa; --text: #1d1d1b; --muted: #6b6b66; --border: #e4e4e0; --hover: #efefec;
          --dir: #e0a526; --image: #2e9d6a; --video: #d9534f; --audio: #8e5cd9;
          --pdf: #e0663a; --text-file: #5b7fa6; --html: #2f8fd8; --other: #8a8f98;
          position: fixed; top: 0; left: 0; right: 0; z-index: 2147483647;
          height: ${BAR_HEIGHT}px; box-sizing: border-box; padding: 0 8px 0 14px;
          display: flex; align-items: center; gap: 4px;
          font: 13px/1.2 system-ui, sans-serif; color: var(--text);
          background: var(--bg); border-bottom: 1px solid var(--border);
        }
        .bar.dark {
          --bg: #1c1c1f; --text: #ececea; --muted: #9a9a96; --border: #2e2e33; --hover: #2c2c31;
          --dir: #e8b84a; --image: #4cc08a; --video: #ec6f6a; --audio: #a982ec;
          --pdf: #f08358; --text-file: #86a6cb; --html: #5aa9ea; --other: #9da2ab;
        }
        .bar.fn-theme-minimal {
          --bg: var(--fn-minimal-bg); --text: var(--fn-minimal-text); --muted: var(--fn-minimal-muted);
          --border: var(--fn-minimal-border); --hover: var(--fn-minimal-hover);
        }
        .bar.fn-theme-minimal.fn-theme-light {
          --dir: #e0a526; --image: #2e9d6a; --video: #d9534f; --audio: #8e5cd9;
          --pdf: #e0663a; --text-file: #5b7fa6; --html: #2f8fd8; --other: #8a8f98;
        }
        .bar.fn-theme-minimal.fn-theme-dark {
          --dir: #e8b84a; --image: #4cc08a; --video: #ec6f6a; --audio: #a982ec;
          --pdf: #f08358; --text-file: #86a6cb; --html: #5aa9ea; --other: #9da2ab;
        }
        .bar.fn-no-borders { border-bottom-color: transparent; }
        .bar.fn-no-borders .divider { background: transparent; }
        .bar[hidden] { display: none; }

        button {
          display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 8px;
          border: 0; border-radius: 7px; background: none; color: inherit; font: inherit; cursor: pointer;
          transition: background .14s ease, color .14s ease;
        }
        button:hover:not(:disabled) { background: var(--hover); }
        button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
        button:disabled { opacity: .3; cursor: default; }
        .i { flex: none; width: 16px; height: 16px; background: currentColor; -webkit-mask: center / contain no-repeat; }
        .i-prev { -webkit-mask-image: ${mask("<path d='M15 18l-6-6 6-6'/>")}; }
        .i-next { -webkit-mask-image: ${mask("<path d='M9 18l6-6-6-6'/>")}; }
        .i-play { -webkit-mask-image: ${mask("<path d='M8 5.5v13l10.5-6.5z'/>")}; }
        .i-moon { -webkit-mask-image: ${mask("<path d='M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z'/>")}; }
        .slide.on .i-play { -webkit-mask-image: ${mask("<path d='M9 6v12M15 6v12'/>")}; }
        .slide[hidden],
        .doc-dark[hidden] { display: none; }
        .doc-dark.on { color: var(--text); }

        .file { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; }
        .kind { flex: none; width: 18px; height: 18px; background: var(--other); -webkit-mask: center / contain no-repeat; }
        .kind.dir { background: var(--dir); }
        .kind.image { background: var(--image); }
        .kind.video { background: var(--video); }
        .kind.audio { background: var(--audio); }
        .kind.pdf { background: var(--pdf); }
        .kind.text { background: var(--text-file); }
        .kind.html { background: var(--html); }
        .title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
        .meta { flex: none; color: var(--muted); font-variant-numeric: tabular-nums; }
        .close-doc {
          flex: none; height: 28px; padding: 0 9px; gap: 5px; justify-content: center;
          color: var(--text); background: color-mix(in srgb, var(--text) 10%, transparent); white-space: nowrap;
          transition: background .14s ease, color .14s ease;
        }
        .close-doc[hidden] { display: none; }
        .close-doc:hover:not(:disabled) { background: #dc2626; color: #fff; }
        .close-doc .i { width: 14px; height: 14px; }
        .i-close { -webkit-mask-image: ${mask("<path d='M18 6 6 18M6 6l12 12'/>")}; }
        .copy {
          flex: none; height: 28px; padding: 0 9px; gap: 5px; justify-content: center;
          color: var(--muted); white-space: nowrap;
        }
        .copy:hover { color: var(--text); }
        .copy .i { width: 14px; height: 14px; }
        .close-label, .copy-label { line-height: 1; transform: translateY(2px); }
        .i-copy { -webkit-mask-image: ${mask("<rect x='9' y='9' width='12' height='12' rx='2'/><path d='M5 15V5a2 2 0 0 1 2-2h8'/>")}; }

        .nav { flex: none; display: flex; align-items: center; gap: 2px; }
        .step { width: 30px; justify-content: center; padding: 0; }
        .count { min-width: 3.5em; text-align: center; color: var(--muted); font-variant-numeric: tabular-nums; }

        @media (max-width: 520px) {
          .meta { display: none; }
        }
        @media (max-width: 380px) {
          .copy-label, .close-label { display: none; }
          .copy, .close-doc { width: 28px; padding: 0; gap: 0; }
        }
        @media (prefers-reduced-motion: reduce) {
          *, *::before, *::after { transition: none !important; animation: none !important; }
        }
      </style>
      <div class="bar" hidden>
        <span class="file"><span class="kind"></span><span class="title"></span><span class="meta"></span><button class="close-doc" hidden title="Close document view" aria-label="Close document view"><span class="i i-close"></span><span class="close-label">Close</span></button><button class="copy" title="Copy path (Ctrl+C)" aria-label="Copy link"><span class="i i-copy"></span><span class="copy-label">Copy link</span></button></span>
        <span class="nav">
          <button class="step doc-dark" hidden title="Toggle document dark mode" aria-label="Toggle document dark mode"><span class="i i-moon"></span></button>
          <button class="step slide" hidden><span class="i i-play"></span></button>
          <button class="step prev" title="Previous file" aria-label="Previous file" disabled><span class="i i-prev"></span></button>
          <span class="count"></span>
          <button class="step next" title="Next file" aria-label="Next file" disabled><span class="i i-next"></span></button>
        </span>
      </div>
      <div class="label"></div>`;
    const parsed = new DOMParser().parseFromString(markup, 'text/html');
    // The parser puts the leading <style> in <head>.
    root.append(...parsed.head.childNodes, ...parsed.body.childNodes);
    const $ = (sel) => root.querySelector(sel);
    let settings = DEFAULT_SETTINGS;
    const bar = $('.bar');
    const label = $('.label');
    // Dark over Chrome's dark image, video and PDF viewers; else follow the system.
    const darkScheme = matchMedia('(prefers-color-scheme: dark)');
    const setTheme = () => {
      const minimal = settings.theme === 'minimal';
      bar.classList.toggle('dark', !minimal && (isMedia || hasEmbed || darkScheme.matches || isDocDarkEnabled(settings, parentDarkReader)));
      applyUiSettings(settings, bar);
    };
    darkScheme.addEventListener('change', () => {
      setTheme();
      applyDocTheme();
    });
    setTheme();
    $('.close-doc').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'sidebar-close' }));
    $('.copy').addEventListener('click', copyPath);
    const docDarkButton = $('.doc-dark');
    docDarkButton.hidden = isImage || isVideo;
    docDarkButton.addEventListener('click', () => {
      const next = isDocDarkEnabled(settings, parentDarkReader) ? 'off' : 'dark';
      chrome.storage.sync.set({ docTheme: next });
    });
    $('.prev').addEventListener('click', () => go({ step: -1 }));
    $('.next').addEventListener('click', () => go({ step: 1 }));
    const slideButton = $('.slide');
    slideButton.hidden = !(isImage || isVideo);
    slideButton.addEventListener('click', () => setSlideshow(!slideshow, true));
    const kind = kindOf(fileName);
    $('.kind').classList.add(kind);
    $('.kind').style.webkitMaskImage = KIND_ICONS[kind];
    // HTML pages have their own title; for everything else the file name reads best.
    $('.title').textContent = (/html/.test(type) && document.title) || fileName;
    document.documentElement.appendChild(host);

    // Page-level rules that make room for the bar, switched on by a class so
    // Chrome's own inline styles are left alone. Text pages are pushed down on
    // <html>, keeping the body's own spacing.
    const pageStyle = document.createElementNS(XHTML, 'style');
    pageStyle.textContent = `
      html.fn-bar-push { padding-top: ${BAR_HEIGHT}px !important; }
      /* Chrome's JSON view has a fixed "pretty-print" checkbox strip at the top. */
      html.fn-bar-push .json-formatter-container { top: ${BAR_HEIGHT}px !important; }
      body.fn-bar-fit { position: fixed !important; inset: ${BAR_HEIGHT}px 0 0 0 !important; height: auto !important; margin: 0 !important; overflow: auto; }
      /* Chrome fits images to the window; fit them to the space below the bar
         instead, unless zoomed in (Chrome then shows a zoom-out cursor). */
      body.fn-bar-fit > img:not([style*="zoom-out"]) { position: absolute; inset: 0; margin: auto; width: auto; height: auto; max-width: 100%; max-height: 100%; }
      /* Chrome's video page only ever shrinks a video; in fullscreen it fills the
         screen, like the player's own fullscreen. */
      html.fn-fullscreen video { position: fixed !important; inset: 0 !important; width: 100% !important; height: 100% !important; max-width: none !important; max-height: none !important; margin: 0 !important; object-fit: contain; }
      /* Zoomed with + / - / 1: a fixed width, scrolled in the page. Auto margins
         in a flex body centre it while it's smaller than the window, and,
         unlike centring, still let it scroll from its edge when it's larger. */
      body:has(> img.fn-zoomed),
      body:has(> video.fn-video-zoomed) { display: flex !important; }
      img.fn-zoomed { flex: none; width: var(--fn-zoom-width) !important; height: auto !important; max-width: none !important; max-height: none !important; position: static !important; margin: auto !important; }
      video.fn-video-zoomed { flex: none; width: var(--fn-video-zoom) !important; height: auto !important; max-width: none !important; max-height: none !important; position: static !important; margin: auto !important; }
      html.fn-doc-zoomed { overflow: auto !important; overscroll-behavior-x: contain !important; }
      html.fn-ctrl-held embed,
      html.fn-ctrl-held object { pointer-events: none !important; }
      html.fn-embed-dark, html.fn-embed-dark body { background: #181a1b !important; color-scheme: dark !important; }
      html.fn-embed-dark embed,
      html.fn-embed-dark object { filter: invert(0.88) hue-rotate(180deg) contrast(0.96) brightness(1.04); }
      html.fn-text-dark, html.fn-text-dark body { background: var(--fn-text-bg, #181a1b) !important; color: var(--fn-text-fg, #e8e6e3) !important; color-scheme: dark !important; }
      html.fn-text-dark pre { color: var(--fn-text-fg, #e8e6e3) !important; }
      html.fn-text-dark .json-formatter-container { background: var(--fn-text-bg, #181a1b) !important; filter: invert(0.88) hue-rotate(180deg); }
      html.fn-text-dark #webkit-xml-viewer-source-xml,
      html.fn-text-dark .pretty-print { background: var(--fn-text-bg, #181a1b) !important; color: var(--fn-text-fg, #e8e6e3) !important; }`;
    (document.head || document.documentElement).appendChild(pageStyle);

    // Image size next to the name, once it's known.
    const img = isImage && document.querySelector('img');
    if (img) {
      const showSize = () => img.naturalWidth && ($('.meta').textContent = `${img.naturalWidth} × ${img.naturalHeight}`);
      if (img.complete) showSize();
      else img.addEventListener('load', showSize);
    }

    let fromExplorer = false;
    let inSidebar = false;
    let parentDarkReader = false;
    let parentPalette = null;
    let position = null;
    let flashTimer;
    // The window's fullscreen and the slideshow are kept by the background, so
    // they carry on from file to file.
    let fullscreen = false;
    let slideshow = false;
    let slideTimer;
    // In fullscreen the bar only shows while the mouse is near the top.
    let peek = false;
    // null: fitted to the window as Chrome does; otherwise a scale (1 = 100 %).
    let zoom = null;
    let docZoom = 1;

    const barShown = () => !bar.hidden;

    // The label's resting state: the position when set to "always" and the bar
    // (which shows it already) is hidden; otherwise hidden.
    function restLabel() {
      const show = settings.label === 'always' && position && !barShown();
      if (show) label.textContent = `${position.index + 1} / ${position.total} · ${position.name}`;
      label.classList.toggle('visible', !!show);
    }

    function flash(text) {
      label.textContent = text;
      label.classList.add('visible');
      clearTimeout(flashTimer);
      flashTimer = setTimeout(restLabel, 1500);
    }

    let drWatcher = null;
    let loadRefreshBound = false;
    function applyDocTheme() {
      const rootEl = document.documentElement;
      const docDark = isDocDarkEnabled(settings, parentDarkReader);
      docDarkButton.classList.toggle('on', docDark);
      docDarkButton.setAttribute('aria-pressed', String(docDark));
      docDarkButton.title = docDark
        ? settings.docTheme === 'auto' && parentDarkReader
          ? 'Document dark mode: On (synced with Dark Reader)'
          : 'Document dark mode: On'
        : 'Document dark mode: Off';
      const wantDark = docDark && !window.FN_FILE_URL && !isImage && !isVideo;
      if (wantDark && !drWatcher) {
        drWatcher = watchDarkReader(() => applyDocTheme(), { delayMs: 25 });
      } else if (!wantDark && drWatcher) {
        drWatcher.disconnect();
        drWatcher = null;
      }
      const drActive = hasDarkReader();

      if (!wantDark) {
        rootEl.classList.remove('fn-embed-dark', 'fn-text-dark');
        rootEl.style.removeProperty('--fn-text-bg');
        rootEl.style.removeProperty('--fn-text-fg');
        window.FnDynamicTheme?.disable();
        return;
      }

      if (hasEmbed) {
        rootEl.classList.remove('fn-embed-dark');
        const embedEl = document.querySelector('embed, object');
        const drFilteredEmbed = drActive && embedEl && getComputedStyle(embedEl).filter !== 'none';
        rootEl.classList.toggle('fn-embed-dark', !drFilteredEmbed);
      } else {
        rootEl.classList.remove('fn-embed-dark');
      }

      if (drActive) {
        rootEl.classList.remove('fn-text-dark');
        rootEl.style.removeProperty('--fn-text-bg');
        rootEl.style.removeProperty('--fn-text-fg');
        window.FnDynamicTheme?.disable();
        return;
      }

      const plainTextDark = !hasEmbed && isTextViewer;
      rootEl.classList.toggle('fn-text-dark', plainTextDark);
      if (plainTextDark && settings.theme === 'minimal') {
        const p = minimalPalette(settings.minimalColor);
        if (p.dark) {
          rootEl.style.setProperty('--fn-text-bg', p.bg);
          rootEl.style.setProperty('--fn-text-fg', p.text);
        }
      } else if (plainTextDark && parentDarkReader && parentPalette) {
        rootEl.style.setProperty('--fn-text-bg', parentPalette.bg);
        rootEl.style.setProperty('--fn-text-fg', parentPalette.fg);
      } else {
        rootEl.style.removeProperty('--fn-text-bg');
        rootEl.style.removeProperty('--fn-text-fg');
      }
      if (isHtml) {
        window.FnDynamicTheme?.enable(parentDarkReader ? parentPalette : null);
        if (!loadRefreshBound) {
          loadRefreshBound = true;
          window.addEventListener('load', () => {
            if (isDocDarkEnabled(settings, parentDarkReader) && !hasDarkReader()) window.FnDynamicTheme?.refresh();
          }, { once: true });
        }
      } else {
        window.FnDynamicTheme?.disable();
      }
    }

    // Whether the bar shows depends only on settings and how the file was opened,
    // so it's decided before the page is revealed. The position needs the folder
    // listing and fills in a moment later without moving anything.
    function updateBar() {
      setTheme();
      applyDocTheme();
      $('.close-doc').hidden = !inSidebar;
      const wanted = settings.fileBar === 'always' || (settings.fileBar === 'explorer' && fromExplorer);
      // In fullscreen it lies over the page instead of taking room.
      const inLayout = wanted && !fullscreen;
      bar.hidden = !(inLayout || (wanted && peek));
      if (isMedia || hasEmbed) document.body?.classList.toggle('fn-bar-fit', inLayout);
      else document.documentElement.classList.toggle('fn-bar-push', inLayout);
      document.documentElement.classList.toggle('fn-fullscreen', fullscreen);
      restLabel();
    }

    document.addEventListener('mousemove', (e) => {
      const near = fullscreen && e.clientY < BAR_HEIGHT * 1.5;
      if (near === peek) return;
      peek = near;
      updateBar();
    });

    // Fullscreen is the browser window's, which, unlike page fullscreen, lasts
    // when moving to the next file. The background switches it and reports back.
    const toggleFullscreen = () => chrome.runtime.sendMessage({ type: 'fullscreen', on: !fullscreen });

    function setSlideshow(on, announce) {
      slideshow = on;
      chrome.runtime.sendMessage({ type: 'slideshow', on });
      if (announce && !on) flash('Slideshow off');
      else if (announce) flash(isVideo ? 'Playing all videos · the next one starts when this ends' : `Slideshow · every ${Number(settings.slideshowSeconds)} s`);
      scheduleSlide();
      // Started on a paused video: play it, it's what "play all" means.
      const video = isVideo && document.querySelector('video');
      if (on && announce && video?.paused && !video.ended) video.play().catch(() => {});
    }

    // Images move on after the set time once loaded, videos when they end.
    function scheduleSlide() {
      clearTimeout(slideTimer);
      slideButton.classList.toggle('on', slideshow);
      const label = slideshow ? 'Stop slideshow (S)' : isVideo ? 'Play all videos (S)' : 'Slideshow (Space or S)';
      slideButton.title = label;
      slideButton.setAttribute('aria-label', label);
      const video = isVideo && document.querySelector('video');
      if (video) {
        video.onended = slideshow ? nextSlide : null;
        if (slideshow && video.ended) nextSlide();
      }
      if (!slideshow || !img) return;
      if (!img.complete) return img.addEventListener('load', scheduleSlide, { once: true });
      slideTimer = setTimeout(nextSlide, Number(settings.slideshowSeconds) * 1000);
    }

    async function nextSlide() {
      const res = await chrome.runtime.sendMessage({ type: 'navigate', move: { step: 1 }, url: fileUrl });
      if (!res?.edge) return;
      setSlideshow(false);
      flash('Slideshow finished');
    }

    // The point under (ox, oy) stays put while zooming images.
    function setZoom(scale, ox = innerWidth / 2, oy = innerHeight / 2) {
      if (!img?.naturalWidth) return;
      const before = img.getBoundingClientRect();
      const fx = (ox - before.left) / before.width;
      const fy = (oy - before.top) / before.height;
      zoom = scale === null ? null : Math.min(16, Math.max(0.05, scale));
      img.classList.toggle('fn-zoomed', zoom !== null);
      if (zoom !== null) img.style.setProperty('--fn-zoom-width', `${img.naturalWidth * zoom}px`);
      const after = img.getBoundingClientRect();
      const scroller = document.body.classList.contains('fn-bar-fit') || type === 'image/svg+xml' ? document.body : document.scrollingElement;
      scroller.scrollBy({ left: after.left + fx * after.width - ox, top: after.top + fy * after.height - oy, behavior: 'instant' });
      flash(zoom === null ? 'Fit to window' : `${Math.round(zoom * 100)} %`);
    }

    const zoomBy = (factor, ox, oy) => img && setZoom((zoom ?? img.getBoundingClientRect().width / img.naturalWidth) * factor, ox, oy);

    function setDocZoom(scale, ox = innerWidth / 2, oy = innerHeight / 2) {
      const prevZoom = docZoom;
      docZoom = Math.min(5, Math.max(1, scale));
      if (Math.abs(docZoom - 1) < 0.01) docZoom = 1;
      if (docZoom === prevZoom) {
        if (scale === 1) flash('100 %');
        return;
      }
      const syncDocZoomVar = () => {
        document.documentElement.classList.toggle('fn-doc-zoomed', docZoom !== 1);
        if (docZoom === 1) document.documentElement.style.removeProperty('--fn-doc-zoom');
        else document.documentElement.style.setProperty('--fn-doc-zoom', String(docZoom));
      };
      const ratio = docZoom / prevZoom;
      if (isVideo) {
        const video = document.querySelector('video');
        if (!video) return;
        const before = video.getBoundingClientRect();
        const fx = before.width ? (ox - before.left) / before.width : 0.5;
        const fy = before.height ? (oy - before.top) / before.height : 0.5;
        video.classList.toggle('fn-video-zoomed', docZoom !== 1);
        if (docZoom !== 1) video.style.setProperty('--fn-video-zoom', `${Math.round(docZoom * 100)}%`);
        else video.style.removeProperty('--fn-video-zoom');
        const after = video.getBoundingClientRect();
        const scroller = document.body.classList.contains('fn-bar-fit') ? document.body : document.scrollingElement;
        scroller.scrollBy({ left: after.left + fx * after.width - ox, top: after.top + fy * after.height - oy, behavior: 'instant' });
      } else if (hasEmbed || document.body) {
        const target = hasEmbed ? document.querySelector('embed, object') : document.body;
        if (!target) return;
        const scroller = hasEmbed && document.body.classList.contains('fn-bar-fit') ? document.body : document.scrollingElement;
        const before = target.getBoundingClientRect();
        const dx = (ox - before.left) * (ratio - 1);
        const dy = (oy - before.top) * (ratio - 1);
        syncDocZoomVar();
        if (docZoom === 1) {
          target.style.removeProperty('transform');
          target.style.removeProperty('transform-origin');
          target.style.removeProperty('will-change');
        } else {
          target.style.transformOrigin = '0 0';
          target.style.transform = `scale(${docZoom})`;
          target.style.willChange = 'transform';
        }
        scroller.scrollBy({ left: dx, top: dy, behavior: 'instant' });
        if (docZoom === 1) scroller.scrollLeft = 0;
      }
      flash(`${Math.round(docZoom * 100)} %`);
    }

    let pendingPinchFactor = 1;
    let pendingPinchX = 0;
    let pendingPinchY = 0;
    let pinchRaf = 0;
    function flushPinchZoom() {
      pinchRaf = 0;
      const factor = pendingPinchFactor;
      pendingPinchFactor = 1;
      if (!inSidebar || factor === 1) return;
      if (isImage) zoomBy(factor, pendingPinchX, pendingPinchY);
      else setDocZoom(docZoom * factor, pendingPinchX, pendingPinchY);
    }

    function applyPinchFactor(factor, ox, oy) {
      if (!inSidebar) return;
      pendingPinchFactor *= factor;
      pendingPinchX = ox;
      pendingPinchY = oy;
      if (!pinchRaf) pinchRaf = requestAnimationFrame(flushPinchZoom);
    }

    if (inSidebar && hasEmbed) {
      const setCtrlHeld = (held) => document.documentElement.classList.toggle('fn-ctrl-held', held);
      window.addEventListener('keydown', (e) => { if (e.key === 'Control') setCtrlHeld(true); }, true);
      window.addEventListener('keyup', (e) => { if (e.key === 'Control') setCtrlHeld(false); }, true);
      window.addEventListener('blur', () => setCtrlHeld(false));
      document.addEventListener('visibilitychange', () => { if (document.hidden) setCtrlHeld(false); });
      window.addEventListener('message', (e) => {
        const data = e.data;
        if (!data || typeof data !== 'object') return;
        if (data.type === 'fn-embed-zoom-reset') {
          setDocZoom(1);
          return;
        }
        if (data.type !== 'fn-embed-pinch' || typeof data.factor !== 'number' || !Number.isFinite(data.factor)) return;
        const embedEl = document.querySelector('embed, object');
        const rect = embedEl ? embedEl.getBoundingClientRect() : null;
        const ox = rect && typeof data.clientX === 'number' ? rect.left + data.clientX * docZoom : innerWidth / 2;
        const oy = rect && typeof data.clientY === 'number' ? rect.top + data.clientY * docZoom : innerHeight / 2;
        applyPinchFactor(data.factor, ox, oy);
      });
    }

    window.addEventListener(
      'wheel',
      (e) => {
        if (!inSidebar || !e.ctrlKey) return;
        e.preventDefault();
        applyPinchFactor(Math.exp(-e.deltaY * 0.006), e.clientX, e.clientY);
      },
      { passive: false, capture: true }
    );

    let pinchDist = null;
    window.addEventListener(
      'touchstart',
      (e) => {
        if (!inSidebar || e.touches.length !== 2) {
          pinchDist = null;
          return;
        }
        const [a, b] = e.touches;
        pinchDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      },
      { passive: true, capture: true }
    );
    window.addEventListener(
      'touchmove',
      (e) => {
        if (!inSidebar || e.touches.length !== 2 || !pinchDist) return;
        const [a, b] = e.touches;
        const nextDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        if (!nextDist) return;
        e.preventDefault();
        applyPinchFactor(nextDist / pinchDist, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
        pinchDist = nextDist;
      },
      { passive: false, capture: true }
    );
    const clearPinch = (e) => { if (e.touches.length < 2) pinchDist = null; };
    window.addEventListener('touchend', clearPinch);
    window.addEventListener('touchcancel', clearPinch);

    function updatePosition() {
      $('.count').textContent = position ? `${position.index + 1} / ${position.total}` : '';
      $('.prev').disabled = !position?.hasPrev;
      $('.next').disabled = !position?.hasNext;
      restLabel();
    }

    async function loadPosition(firstLoad) {
      const res = await chrome.runtime.sendMessage({ type: 'position', url: fileUrl });
      position = res && !res.error && res.index !== -1 ? res : null;
      updatePosition();
      if (!firstLoad || !position) return;
      if (res.justMoved && settings.label === 'brief' && !barShown()) {
        flash(`${res.index + 1} / ${res.total} · ${res.name}`);
      }
      // Warm the cache so the next/previous image shows up instantly.
      if (isImage) res.neighbors.forEach((url) => (new Image().src = url));
    }

    Promise.all([settingsLoaded, barState.catch(() => null)])
      .then(([loaded, state]) => {
        settings = loaded;
        fromExplorer = !!state?.fromExplorer;
        inSidebar = !!state?.inSidebar;
        parentDarkReader = !!state?.parentDarkReader;
        parentPalette = state?.parentPalette || null;
        fullscreen = !!state?.fullscreen;
        slideshow = !!state?.slideshow;
        updateBar();
        scheduleSlide();
      })
      .finally(() => {
        clearTimeout(cloakTimer);
        uncloak();
      });
    loadPosition(true);
    if (!isSubframe) {
      syncPageHistory(fileUrl);
      window.addEventListener('pageshow', (e) => {
        if (e.persisted) syncPageHistory(fileUrl);
      });
    }

    chrome.runtime.onMessage.addListener((msg) => {
      if (msg.type === 'edge') flash(msg.step > 0 ? 'Last file' : 'First file');
      if (msg.type === 'parent-dark-reader') {
        parentDarkReader = !!msg.active;
        parentPalette = msg.palette || null;
        updateBar();
      }
      if (msg.type === 'fullscreen' && msg.on !== fullscreen) {
        fullscreen = msg.on;
        peek = false;
        updateBar();
      }
    });
    chrome.storage.onChanged.addListener(async (_changes, area) => {
      if (area !== 'sync') return;
      settings = await getSettings();
      updateBar();
      loadPosition(false);
    });
  }
})();
