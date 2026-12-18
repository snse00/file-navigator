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
    const isVideo = type.startsWith('video/') || (!window.FN_FILE_URL && !!document.querySelector('body > video'));
    const isMedia = isImage || isVideo || /^audio\//.test(type);
    const isUnsupported = type === 'application/x-fn-unsupported';
    const isPdf = type === 'application/pdf';
    const isHtml = /html/.test(type) && !window.FN_FILE_URL;
    const hasEmbed = isPdf || (!isHtml && !isImage && !isMedia && !isUnsupported && !!document.querySelector('embed, object'));
    const isTextViewer =
      !/html/.test(type) &&
      !hasEmbed &&
      !isImage &&
      !isMedia &&
      !isUnsupported &&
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
        if (key === '+' || key === '=') return () => (inSidebar ? zoomMediaBy(1.25) : zoomBy(1.25));
        if (key === '-') return () => (inSidebar ? zoomMediaBy(1 / 1.25) : zoomBy(1 / 1.25));
        if (key === '0') return () => (inSidebar ? setMediaZoom(1) : setZoom(null));
        if (key === '1') return () => (inSidebar ? setMediaActualSize() : setZoom(1));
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
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === '0' && inSidebar && !hasEmbed && !isUnsupported) {
        e.preventDefault();
        return isImage || isVideo ? setMediaZoom(1) : setDocZoom(1);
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
    const labelHost = document.createElementNS(XHTML, 'div');
    labelHost.setAttribute('data-fn-ignore', '1');
    const labelRoot = labelHost.attachShadow({ mode: 'closed' });
    const labelMarkup = `
      <style>
        .label {
          position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); z-index: 2147483647;
          padding: 6px 12px; border-radius: 8px; background: rgba(28, 28, 31, .92); color: #ececea;
          font: 13px system-ui, sans-serif; pointer-events: none; opacity: 0; transition: opacity .3s;
          max-width: 90vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        }
        .label.visible { opacity: 1; }
      </style>
      <div class="label"></div>`;
    const parsedLabel = new DOMParser().parseFromString(labelMarkup, 'text/html');
    labelRoot.append(...parsedLabel.head.childNodes, ...parsedLabel.body.childNodes);
    const markup = `
      <style>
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
        .bar.in-stage {
          position: static;
          width: 100%;
          flex: none;
        }
        .bar.doc-zoomed {
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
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
      </div>`;
    const parsed = new DOMParser().parseFromString(markup, 'text/html');
    // The parser puts the leading <style> in <head>.
    root.append(...parsed.head.childNodes, ...parsed.body.childNodes);
    const $ = (sel) => root.querySelector(sel);
    let settings = DEFAULT_SETTINGS;
    const bar = $('.bar');
    const label = labelRoot.querySelector('.label');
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
    document.documentElement.append(host, labelHost);

    // Page-level rules that make room for the bar, switched on by a class so
    // Chrome's own inline styles are left alone. Text pages are pushed down on
    // <html>, keeping the body's own spacing.
    const pageStyle = document.createElementNS(XHTML, 'style');
    pageStyle.textContent = `
      html.fn-bar-push { padding-top: ${BAR_HEIGHT}px !important; }
      html.fn-bar-push.fn-doc-zoomed { position: relative !important; }
      /* Chrome's JSON view has a fixed "pretty-print" checkbox strip at the top. */
      html.fn-bar-push .json-formatter-container { top: ${BAR_HEIGHT}px !important; }
      html.fn-bar-push.fn-doc-zoomed .json-formatter-container { position: absolute !important; top: ${BAR_HEIGHT}px !important; }
      body.fn-bar-fit { position: fixed !important; inset: ${BAR_HEIGHT}px 0 0 0 !important; height: auto !important; margin: 0 !important; overflow: auto; }
      /* Chrome fits images to the window; fit them to the space below the bar
         instead, unless zoomed in (Chrome then shows a zoom-out cursor). */
      body.fn-bar-fit > img:not([style*="zoom-out"]) { position: absolute; inset: 0; margin: auto; width: auto; height: auto; max-width: 100%; max-height: 100%; }
      /* Chrome's video page only ever shrinks a video; in standalone fullscreen it fills the screen. */
      html.fn-fullscreen:not(.fn-sidebar-media) video { position: fixed !important; inset: 0 !important; width: 100% !important; height: 100% !important; max-width: none !important; max-height: none !important; margin: 0 !important; object-fit: contain; }
      /* Zoomed with + / - / 1 in standalone pages: a fixed width, scrolled in the page. */
      body:has(> img.fn-zoomed) { display: flex !important; }
      img.fn-zoomed { flex: none; width: var(--fn-zoom-width) !important; height: auto !important; max-width: none !important; max-height: none !important; position: static !important; margin: auto !important; }
      /* Unified split-view media stage for images & videos */
      html.fn-sidebar-media, html.fn-sidebar-media body {
        display: block !important;
        height: 100% !important;
        margin: 0 !important;
        padding: 0 !important;
        overflow: hidden !important;
      }
      #fn-media-scroller {
        position: fixed;
        inset: 0;
        overflow: hidden;
        overscroll-behavior: contain;
      }
      #fn-media-stage {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        transform-origin: 0 0;
      }
      #fn-media-stage > [data-fn-ignore] {
        flex: none;
        width: 100%;
      }
      #fn-media-box {
        position: relative;
        flex: 1 1 0;
        min-height: 0;
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
      }
      #fn-media-box img,
      #fn-media-box video {
        max-width: 100% !important;
        max-height: 100% !important;
        width: auto !important;
        height: auto !important;
        margin: 0 !important;
        position: static !important;
        display: block;
      }
      #fn-media-box img {
        cursor: default !important;
      }
      html.fn-doc-zoomed { overflow: auto !important; overscroll-behavior: contain !important; }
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

    let mediaScroller = null;
    let mediaStage = null;
    let mediaBox = null;
    let stageZoom = 1;

    function syncMediaStageSize() {
      if (!mediaStage || !mediaScroller) return;
      if (stageZoom === 1) {
        mediaScroller.style.overflow = 'hidden';
        mediaStage.style.width = '100%';
        mediaStage.style.height = '100%';
        mediaStage.style.removeProperty('zoom');
      } else {
        mediaScroller.style.overflow = 'auto';
        mediaStage.style.width = `${innerWidth}px`;
        mediaStage.style.height = `${innerHeight}px`;
        mediaStage.style.zoom = String(stageZoom);
      }
    }

    function focusVideo() {
      if (!isVideo || isEditable(document.activeElement)) return;
      const video = document.querySelector('video');
      if (!video) return;
      video.tabIndex = -1;
      if (document.activeElement !== video) video.focus({ preventScroll: true });
    }

    function notifyViewerFocus() {
      if (inSidebar && window.parent !== window) {
        window.parent.postMessage({ type: 'fn-viewer-focus' }, '*');
      }
    }

    bar.addEventListener('pointerdown', notifyViewerFocus, true);
    bar.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      btn?.blur();
      if (btn?.classList.contains('close-doc')) return;
      focusVideo();
    });
    window.addEventListener('pointerdown', notifyViewerFocus, true);
    document.addEventListener('click', () => {
      if (isVideo && !isEditable(document.activeElement)) focusVideo();
    });
    window.addEventListener('focus', () => {
      if (isVideo) focusVideo();
    });

    function initSidebarMediaStage() {
      if (mediaStage || !inSidebar || !(isImage || isVideo)) return;
      document.documentElement.classList.add('fn-sidebar-media');
      mediaScroller = document.createElementNS(XHTML, 'div');
      mediaScroller.id = 'fn-media-scroller';
      mediaScroller.style.background = isImage ? '#0e0e0e' : '#000';
      mediaStage = document.createElementNS(XHTML, 'div');
      mediaStage.id = 'fn-media-stage';
      mediaBox = document.createElementNS(XHTML, 'div');
      mediaBox.id = 'fn-media-box';

      const video = isVideo ? document.querySelector('video') : null;
      const wasPlaying = video && !video.paused;
      const nodes = [...document.body.childNodes].filter((n) => n !== host && n !== labelHost);
      mediaStage.append(mediaBox);
      mediaScroller.append(mediaStage);
      document.body.append(mediaScroller);
      for (const node of nodes) {
        if (typeof mediaBox.moveBefore === 'function') mediaBox.moveBefore(node, null);
        else mediaBox.append(node);
      }
      if (wasPlaying && video.paused) video.play().catch(() => {});

      if (img) {
        img.addEventListener(
          'click',
          (e) => {
            if (!inSidebar) return;
            e.preventDefault();
            e.stopPropagation();
          },
          true
        );
      }
      window.addEventListener('resize', syncMediaStageSize);
      syncMediaStageSize();
      if (isVideo && document.hasFocus()) focusVideo();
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
      if (mediaStage) {
        document.body?.classList.remove('fn-bar-fit');
        const inStageBar = inLayout;
        bar.classList.toggle('in-stage', inStageBar);
        bar.classList.remove('doc-zoomed');
        const targetParent = inStageBar ? mediaStage : document.documentElement;
        if (host.parentNode !== targetParent) targetParent.prepend(host);
        host.hidden = bar.hidden;
      } else {
        bar.classList.remove('in-stage');
        bar.classList.toggle('doc-zoomed', inSidebar && docZoom !== 1 && !fullscreen);
        if (isMedia || hasEmbed || isUnsupported) document.body?.classList.toggle('fn-bar-fit', inLayout);
        else document.documentElement.classList.toggle('fn-bar-push', inLayout);
      }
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
    const toggleFullscreen = () => chrome.runtime.sendMessage({ type: 'fullscreen', on: !fullscreen, inSidebar });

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

    // Standalone full-page image zoom (left unchanged for non-sidebar tabs).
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

    // Split-view media stage zoom (images & videos): 1.0x (Fit) minimum floor.
    function maxMediaZoom() {
      if (isImage && img?.naturalWidth) {
        const curWidth = img.getBoundingClientRect().width / stageZoom;
        if (curWidth > 0) return Math.max(16, (img.naturalWidth / curWidth) * 8);
      }
      return 8;
    }

    function setMediaZoom(scale, ox = innerWidth / 2, oy = innerHeight / 2) {
      if (!mediaStage || !mediaScroller) return;
      const prevZoom = stageZoom;
      let nextZoom = Math.min(maxMediaZoom(), Math.max(1, scale));
      if (Math.abs(nextZoom - 1) < 0.01) nextZoom = 1;
      if (nextZoom === prevZoom) {
        if (scale <= 1) flash('Fit to window');
        return;
      }
      const prevLeft = mediaScroller.scrollLeft;
      const prevTop = mediaScroller.scrollTop;
      stageZoom = nextZoom;
      syncMediaStageSize();
      if (stageZoom === 1) {
        mediaScroller.scrollLeft = 0;
        mediaScroller.scrollTop = 0;
        flash('Fit to window');
      } else {
        const ratio = stageZoom / prevZoom;
        mediaScroller.scrollLeft = Math.max(0, (prevLeft + ox) * ratio - ox);
        mediaScroller.scrollTop = Math.max(0, (prevTop + oy) * ratio - oy);
        if (isImage && img?.naturalWidth) {
          const pct = Math.round((img.getBoundingClientRect().width / img.naturalWidth) * 100);
          flash(`${pct} %`);
        } else {
          flash(`${Math.round(stageZoom * 100)} %`);
        }
      }
    }

    const zoomMediaBy = (factor, ox, oy) => setMediaZoom(stageZoom * factor, ox, oy);

    function setMediaActualSize() {
      if (!img?.naturalWidth) return;
      const fitW = img.getBoundingClientRect().width / stageZoom;
      if (!fitW) return;
      setMediaZoom(Math.max(1, img.naturalWidth / fitW));
    }

    function findZoomAnchor(ox, oy) {
      if (document.caretRangeFromPoint) {
        const range = document.caretRangeFromPoint(ox, oy);
        if (range && !host.contains(range.startContainer) && !labelHost.contains(range.startContainer)) {
          const rect = range.getBoundingClientRect();
          if (rect && rect.height > 0 && rect.height < innerHeight) return { node: range, rect };
        }
      }
      const el = document.elementFromPoint(ox, oy);
      if (el && el !== document.documentElement && el !== document.body && !host.contains(el) && !labelHost.contains(el)) {
        const rect = el.getBoundingClientRect();
        if (rect && rect.height > 0) return { node: el, rect };
      }
      return null;
    }

    // Split-view document reflow zoom (CSS zoom, 100% minimum).
    function setDocZoom(scale, ox = innerWidth / 2, oy = innerHeight / 2) {
      if (hasEmbed || isUnsupported) return;
      const prevZoom = docZoom;
      let nextZoom = Math.min(5, Math.max(1, scale));
      if (Math.abs(nextZoom - 1) < 0.01) nextZoom = 1;
      if (nextZoom === prevZoom) {
        if (scale <= 1) flash('100 %');
        return;
      }
      const scroller = document.scrollingElement || document.documentElement;
      const prevLeft = scroller.scrollLeft;
      const prevTop = scroller.scrollTop;
      const anchor = findZoomAnchor(ox, oy);
      const fy = anchor && anchor.rect.height > 0 ? (oy - anchor.rect.top) / anchor.rect.height : 0;

      docZoom = nextZoom;
      document.documentElement.classList.toggle('fn-doc-zoomed', docZoom !== 1);
      bar.classList.toggle('doc-zoomed', inSidebar && docZoom !== 1 && !fullscreen);
      if (docZoom === 1) document.documentElement.style.removeProperty('zoom');
      else document.documentElement.style.zoom = String(docZoom);

      const ratio = docZoom / prevZoom;
      const nextLeft = Math.max(0, (prevLeft + ox) * ratio - ox);
      let nextTop = Math.max(0, (prevTop + oy) * ratio - oy);
      if (anchor) {
        const afterRect = anchor.node.getBoundingClientRect();
        if (afterRect && afterRect.height > 0) {
          nextTop = Math.max(0, scroller.scrollTop + (afterRect.top + fy * afterRect.height - oy));
        }
      }
      scroller.scrollTo({ left: nextLeft, top: nextTop, behavior: 'instant' });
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
      if (!inSidebar || hasEmbed || isUnsupported || factor === 1) return;
      if (isImage || isVideo) zoomMediaBy(factor, pendingPinchX, pendingPinchY);
      else setDocZoom(docZoom * factor, pendingPinchX, pendingPinchY);
    }

    function applyPinchFactor(factor, ox, oy) {
      if (!inSidebar || hasEmbed || isUnsupported) return;
      pendingPinchFactor *= factor;
      pendingPinchX = ox;
      pendingPinchY = oy;
      if (!pinchRaf) pinchRaf = requestAnimationFrame(flushPinchZoom);
    }

    window.addEventListener(
      'wheel',
      (e) => {
        if (!inSidebar || hasEmbed || isUnsupported || !e.ctrlKey) return;
        e.preventDefault();
        applyPinchFactor(Math.exp(-e.deltaY * 0.006), e.clientX, e.clientY);
      },
      { passive: false, capture: true }
    );

    let pinchDist = null;
    window.addEventListener(
      'touchstart',
      (e) => {
        if (!inSidebar || hasEmbed || isUnsupported || e.touches.length !== 2) {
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
        if (!inSidebar || hasEmbed || isUnsupported || e.touches.length !== 2 || !pinchDist) return;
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
        initSidebarMediaStage();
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
