// Dynamic CSS dark-theme engine for local HTML documents (used when Dark
// Reader is absent or unavailable in subframes, avoiding crude filter: invert()).
// Exposes window.FnDynamicTheme.{ enable, refresh, disable, isActive }.

(() => {
  if (window.FnDynamicTheme) return;

  const BASE_ID = 'fn-dynamic-theme-base';
  const SHEETS_ID = 'fn-dynamic-theme-sheets';
  const INLINE_ID = 'fn-dynamic-theme-inline';
  const ATTR = 'data-fn-dr';
  const IGNORE_ATTR = 'data-fn-ignore';
  const SKIP_TAGS = new Set([
    'HTML', 'HEAD', 'META', 'TITLE', 'LINK', 'STYLE', 'SCRIPT', 'NOSCRIPT',
    'BASE', 'TEMPLATE', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'PICTURE',
    'SOURCE', 'TRACK', 'EMBED', 'OBJECT', 'PARAM', 'BR', 'WBR', 'AREA', 'MAP',
  ]);
  const SVG_SHAPES = new Set([
    'svg', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan',
  ]);
  const COLOR_PROPS = new Set([
    'color',
    'background-color',
    'border-color',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'outline-color',
    'text-decoration-color',
    'column-rule-color',
    'caret-color',
    'fill',
    'stroke',
  ]);
  const BORDER_PROPS = new Set([
    'border-color',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'outline-color',
    'column-rule-color',
  ]);
  const COMPOUND_PROPS = new Set(['background', 'background-image', 'box-shadow', 'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'outline']);

  let active = false;
  let observer = null;
  let refreshTimer = null;
  let batchHandle = null;
  let colorCtx = null;
  const colorCache = new Map();
  let nextDrId = 1;
  const ruleByRuleKey = new Map();
  const inlineRules = [];
  const dirtyNodes = new Set();
  let dirtyFull = false;
  let nativeDark = false;
  let activePalette = { bg: '#181a1b', fg: '#e8e6e3' };

  function ensureColorCtx() {
    if (colorCtx) return colorCtx;
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    colorCtx = canvas.getContext('2d');
    return colorCtx;
  }

  function parseNumericColor(raw) {
    const s = raw.trim().toLowerCase();
    if (!s) return null;
    if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

    const hex = s.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (hex) {
      const h = hex[1];
      if (h.length === 3 || h.length === 4) {
        return {
          r: parseInt(h[0] + h[0], 16),
          g: parseInt(h[1] + h[1], 16),
          b: parseInt(h[2] + h[2], 16),
          a: h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1,
        };
      }
      return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
        a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
      };
    }

    const rgb = s.match(/^rgba?\(\s*([^\s,/)]+)[\s,]+([^\s,/)]+)[\s,]+([^\s,/)]+)(?:\s*[,/]\s*([^)]+))?\s*\)$/);
    if (rgb) {
      const ch = (v) => (v.endsWith('%') ? Math.round((parseFloat(v) / 100) * 255) : Math.round(parseFloat(v)));
      const aRaw = rgb[4]?.trim();
      const a = aRaw == null ? 1 : aRaw.endsWith('%') ? parseFloat(aRaw) / 100 : parseFloat(aRaw);
      const r = ch(rgb[1]), g = ch(rgb[2]), b = ch(rgb[3]);
      if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a: clamp(a, 0, 1) };
    }

    const hsl = s.match(/^hsla?\(\s*([^,\s/)]+)[\s,]+([^,\s/)]+)%[\s,]+([^,\s/)]+)%(?:\s*[,/]\s*([^)]+))?\s*\)$/);
    if (hsl) {
      const h = ((parseFloat(hsl[1]) % 360) + 360) % 360;
      const sat = clamp(parseFloat(hsl[2]) / 100, 0, 1);
      const lit = clamp(parseFloat(hsl[3]) / 100, 0, 1);
      const aRaw = hsl[4]?.trim();
      const a = aRaw == null ? 1 : aRaw.endsWith('%') ? parseFloat(aRaw) / 100 : parseFloat(aRaw);
      if ([h, sat, lit, a].every(Number.isFinite)) {
        const { r, g, b } = hslToRgb(h, sat, lit);
        return { r, g, b, a: clamp(a, 0, 1) };
      }
    }

    // Fallback: ask Chromium's 2D canvas parser for CSS named colors & modern notations.
    if (/^(var|env|calc|inherit|initial|unset|revert|currentcolor|none)\b/i.test(s)) return null;
    try {
      const ctx = ensureColorCtx();
      ctx.fillStyle = '#010203';
      ctx.fillStyle = s;
      const outA = ctx.fillStyle;
      ctx.fillStyle = '#fe0203';
      ctx.fillStyle = s;
      const outB = ctx.fillStyle;
      if (outA !== outB) return null;
      return outA === s ? null : parseNumericColor(outA);
    } catch {
      return null;
    }
  }

  function parseColor(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const key = raw.trim().toLowerCase();
    if (colorCache.has(key)) return colorCache.get(key);
    const parsed = parseNumericColor(key);
    if (colorCache.size < 4000) colorCache.set(key, parsed);
    return parsed;
  }

  function clamp(n, min, max) {
    return n < min ? min : n > max ? max : n;
  }

  function relativeLuminance(r, g, b) {
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function rgbToHsl(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l };
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = 0;
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    return { h: h * 60, s, l };
  }

  function hslToRgb(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    return {
      r: Math.round((r + m) * 255),
      g: Math.round((g + m) * 255),
      b: Math.round((b + m) * 255),
    };
  }

  function formatColor(r, g, b, a = 1) {
    if (a >= 0.999) return `rgb(${r}, ${g}, ${b})`;
    return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
  }

  // Perceptual HSL color transforms modeled after Dark Reader Dynamic Mode.
  function modifyColor(rgba, role) {
    if (!rgba || rgba.a < 0.02) return null;
    const { r, g, b, a } = rgba;
    const { h, s, l } = rgbToHsl(r, g, b);

    if (role === 'bg') {
      if (l <= 0.25) return null;
      if (l >= 0.45) {
        if (s < 0.1) {
          // Pure white (#fff) -> #181a1b; subtle light grays (#eee) keep slight elevation.
          const t = clamp((1 - l) / 0.55, 0, 1);
          const nr = Math.round(24 + t * 22);
          const ng = Math.round(26 + t * 23);
          const nb = Math.round(27 + t * 24);
          return formatColor(nr, ng, nb, a);
        }
        if (l <= 0.62 && s >= 0.45) {
          const out = hslToRgb(h, clamp(s * 0.85, 0.35, 0.78), clamp(l * 0.68, 0.28, 0.4));
          return formatColor(out.r, out.g, out.b, a);
        }
        const nl = clamp(0.11 + (1 - l) * 0.26, 0.11, 0.27);
        const ns = clamp(s * 0.65, 0.08, 0.52);
        const out = hslToRgb(h, ns, nl);
        return formatColor(out.r, out.g, out.b, a);
      }
      // Mid-tones: keep vivid buttons/badges intact, softly tame muddy mid-grays.
      if (s < 0.25) {
        const out = hslToRgb(h, s * 0.8, clamp(l * 0.68, 0.14, 0.3));
        return formatColor(out.r, out.g, out.b, a);
      }
      return null;
    }

    if (role === 'fg') {
      if (l >= 0.62) return null;
      if (s < 0.16) {
        // #000 -> #e8e6e3, #666 -> ~#9e9589 so hierarchy stays readable.
        const t = clamp(l / 0.62, 0, 1);
        const nr = Math.round(232 - t * 62);
        const ng = Math.round(230 - t * 65);
        const nb = Math.round(227 - t * 70);
        return formatColor(nr, ng, nb, a);
      }
      const nl = clamp(0.62 + (0.62 - l) * 0.24, 0.62, 0.8);
      const ns = clamp(Math.max(s, 0.48), 0.35, 0.92);
      const out = hslToRgb(h, ns, nl);
      return formatColor(out.r, out.g, out.b, a);
    }

    if (role === 'border') {
      if (l >= 0.45) {
        const nl = clamp(0.24 + (1 - l) * 0.14, 0.22, 0.38);
        const ns = clamp(s * 0.5, 0, 0.45);
        const out = hslToRgb(s < 0.08 ? 200 : h, s < 0.08 ? 0.06 : ns, nl);
        return formatColor(out.r, out.g, out.b, a);
      }
      if (l < 0.16 && s < 0.12) {
        return formatColor(63, 68, 71, a);
      }
      return null;
    }

    if (role === 'shadow') {
      if (l < 0.45) return null;
      const nl = clamp(0.14 + (1 - l) * 0.12, 0.1, 0.26);
      const out = hslToRgb(h, s * 0.4, nl);
      return formatColor(out.r, out.g, out.b, a);
    }

    return null;
  }

  // Splits a CSS value string cleanly at top-level whitespace or commas while keeping
  // function tokens like rgba(...) and linear-gradient(...) intact.
  function transformCssColorsInValue(value, role) {
    if (!value || !value.trim() || /\bvar\s*\(/i.test(value)) return null;
    let changed = false;
    const out = replaceColorTokens(value, role, () => (changed = true));
    return changed ? out : null;
  }

  function replaceColorTokens(str, role, onChange) {
    // Walk character by character to preserve url(...) untouched while recursing gradients
    // and evaluating hex / functional / named colors cleanly.
    let result = '';
    let i = 0;
    while (i < str.length) {
      const ch = str[i];
      if (ch === '#') {
        const m = str.slice(i).match(/^#[0-9a-f]{3,8}\b/i);
        if (m) {
          const next = modifyColor(parseColor(m[0]), role);
          result += next || m[0];
          if (next) onChange();
          i += m[0].length;
          continue;
        }
      }
      if (/[a-zA-Z]/.test(ch) && (i === 0 || !/[a-zA-Z0-9_-]/.test(str[i - 1]))) {
        const word = str.slice(i).match(/^[a-zA-Z][a-zA-Z0-9-]*/)[0];
        const nextIdx = i + word.length;
        if (str[nextIdx] === '(') {
          const end = findMatchingParen(str, nextIdx);
          if (end !== -1) {
            const full = str.slice(i, end + 1);
            const fnLower = word.toLowerCase();
            if (fnLower === 'url') {
              result += full;
              i = end + 1;
              continue;
            }
            if (/^(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)$/.test(fnLower)) {
              const next = modifyColor(parseColor(full), role);
              result += next || full;
              if (next) onChange();
              i = end + 1;
              continue;
            }
            if (fnLower.includes('gradient')) {
              const inner = replaceColorTokens(str.slice(nextIdx + 1, end), role, onChange);
              result += `${word}(${inner})`;
              i = end + 1;
              continue;
            }
          }
        } else {
          const prev = i > 0 ? str[i - 1] : ' ';
          if (!/[-.]/.test(prev)) {
            const lower = word.toLowerCase();
            if (lower !== 'none' && lower !== 'auto' && lower !== 'normal' && lower !== 'solid' && lower !== 'inset' && lower !== 'transparent' && lower !== 'currentcolor') {
              const parsed = parseColor(lower);
              if (parsed) {
                const next = modifyColor(parsed, role);
                result += next || word;
                if (next) onChange();
                i = nextIdx;
                continue;
              }
            }
          }
        }
        result += word;
        i = nextIdx;
        continue;
      }
      result += ch;
      i++;
    }
    return result;
  }

  function findMatchingParen(str, openIdx) {
    let depth = 0;
    let quote = null;
    for (let i = openIdx; i < str.length; i++) {
      const ch = str[i];
      if (quote) {
        if (ch === '\\') { i++; continue; }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '(') {
        depth++;
      } else if (ch === ')') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function inferVarRole(varName, parsedColor) {
    const n = varName.toLowerCase();
    if (/(border|outline|divider|ring|separator)/.test(n)) return 'border';
    if (/(text|fg|foreground|ink|font|heading|title|caption|muted|link|anchor|icon|glyph|fill|stroke)/.test(n)) return 'fg';
    if (/(bg|background|surface|canvas|card|panel|paper|body|page|sheet|modal|popover|menu|sidebar|header|footer|nav|table|row|cell|code|pre|well|callout)/.test(n)) return 'bg';
    if (/(shadow)/.test(n)) return 'shadow';
    if (!parsedColor) return null;
    const { l } = rgbToHsl(parsedColor.r, parsedColor.g, parsedColor.b);
    if (l >= 0.72) return 'bg';
    if (l <= 0.32) return 'fg';
    return null;
  }

  function transformStyleDeclaration(style) {
    const decls = [];
    for (let i = 0; i < style.length; i++) {
      const prop = style[i];
      const val = style.getPropertyValue(prop);
      if (!val || val === 'none' || val === 'transparent' || val === 'inherit' || val === 'initial' || val === 'unset') continue;
      const priority = style.getPropertyPriority(prop) ? ' !important' : '';

      if (prop.startsWith('--')) {
        const parsed = parseColor(val);
        const role = inferVarRole(prop, parsed);
        if (!role) continue;
        if (parsed) {
          const next = modifyColor(parsed, role);
          if (next) decls.push(`${prop}: ${next}${priority};`);
        } else if (/gradient/i.test(val)) {
          const next = transformCssColorsInValue(val, role);
          if (next) decls.push(`${prop}: ${next}${priority};`);
        }
        continue;
      }

      if (COLOR_PROPS.has(prop)) {
        const role = prop === 'color' || prop === 'text-decoration-color' || prop === 'caret-color' || prop === 'fill' || prop === 'stroke'
          ? 'fg'
          : BORDER_PROPS.has(prop)
            ? 'border'
            : 'bg';
        const parsed = parseColor(val);
        const next = parsed ? modifyColor(parsed, role) : transformCssColorsInValue(val, role);
        if (next) decls.push(`${prop}: ${next}${priority};`);
        continue;
      }

      if (COMPOUND_PROPS.has(prop)) {
        const role = prop === 'box-shadow'
          ? 'shadow'
          : prop.startsWith('border') || prop === 'outline'
            ? 'border'
            : 'bg';
        const next = transformCssColorsInValue(val, role);
        if (next) decls.push(`${prop}: ${next}${priority};`);
      }
    }
    return decls;
  }

  function collectRuleList(ruleList, chunks) {
    for (const rule of ruleList) {
      if (rule.type === CSSRule.STYLE_RULE) {
        const decls = transformStyleDeclaration(rule.style);
        if (decls.length) chunks.push(`${rule.selectorText} { ${decls.join(' ')} }`);
      } else if (rule.type === CSSRule.MEDIA_RULE) {
        if (!rule.conditionText || matchMedia(rule.conditionText).matches) {
          collectRuleList(rule.cssRules, chunks);
        }
      } else if (rule.type === CSSRule.SUPPORTS_RULE) {
        if (!rule.conditionText || CSS.supports(rule.conditionText)) {
          collectRuleList(rule.cssRules, chunks);
        }
      } else if (rule.cssRules) {
        collectRuleList(rule.cssRules, chunks);
      }
    }
  }

  function buildStylesheetOverrides() {
    const chunks = [];
    for (const sheet of document.styleSheets) {
      const owner = sheet.ownerNode;
      if (owner?.id === BASE_ID || owner?.id === SHEETS_ID || owner?.id === INLINE_ID) continue;
      if (owner?.classList?.contains('darkreader')) continue;
      try {
        if (!sheet.cssRules) continue;
        collectRuleList(sheet.cssRules, chunks);
      } catch {
        // Cross-origin CSS on file:// or remote CDN: Layer C computed pass covers its elements.
      }
    }
    return chunks.join('\n');
  }

  function isNativeDarkDocument() {
    const schemeMeta = document.querySelector('meta[name="color-scheme"]')?.getAttribute('content') || '';
    if (/\bdark\b/i.test(schemeMeta) && !/\blight\b/i.test(schemeMeta)) return true;
    const html = document.documentElement;
    const body = document.body;
    for (const target of [body, html]) {
      if (!target) continue;
      const bg = parseColor(getComputedStyle(target).backgroundColor);
      if (bg && bg.a >= 0.2) {
        const lum = relativeLuminance(bg.r, bg.g, bg.b);
        if (lum < 0.16) return true;
        if (lum >= 0.4) return false;
      }
    }
    return false;
  }

  function getOrCreateStyle(id) {
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement('style');
      el.id = id;
      (document.head || document.documentElement).append(el);
    }
    return el;
  }

  function injectBaseStyles() {
    const el = getOrCreateStyle(BASE_ID);
    const bg = activePalette?.bg || '#181a1b';
    const fg = activePalette?.fg || '#e8e6e3';
    el.textContent = `
      :root, html {
        color-scheme: dark !important;
        background-color: ${bg};
        color: ${fg};
      }
      body {
        background-color: ${bg};
        color: ${fg};
        min-height: 100%;
      }
      a { color: #3391ff; }
      a:visited { color: #9c86ff; }
      ::selection { background: #004daa; color: #e8e6e3; }
      input, textarea, select, button {
        color-scheme: dark;
        background-color: #202325;
        color: #e8e6e3;
        border-color: #3e4446;
      }
      pre, code, kbd, samp { background-color: #202325; color: #e8e6e3; }
      blockquote { border-color: #3e4446; color: #b8b2a8; }
      table, th, td { border-color: #3a3f42; }
      th { background-color: #202325; }
      hr { border-color: #3a3f42; }
      * { scrollbar-color: #454a4d #181a1b; }
    `;
  }

  function ruleIdForBody(body) {
    let id = ruleByRuleKey.get(body);
    if (!id) {
      id = `r${nextDrId++}`;
      ruleByRuleKey.set(body, id);
      inlineRules.push(`[${ATTR}~="${id}"] { ${body} }`);
      return { id, added: true };
    }
    return { id, added: false };
  }

  // Pure style-read phase: inspects computed styles without writing to the DOM so batches avoid layout thrashing.
  function readElementPatch(el) {
    if (!el || el.nodeType !== 1 || SKIP_TAGS.has(el.tagName)) return null;
    if (el.hasAttribute(IGNORE_ATTR) || el.closest(`[${IGNORE_ATTR}]`)) return null;
    const tag = el.tagName.toLowerCase();
    const isSvgNode = SVG_SHAPES.has(tag) || el instanceof SVGElement;
    const cs = getComputedStyle(el);
    const decls = [];

    const legacyBg = el.getAttribute('bgcolor');
    if (legacyBg) {
      const next = modifyColor(parseColor(legacyBg), 'bg');
      if (next) decls.push(`background-color: ${next} !important;`);
    }
    const legacyText = el.getAttribute('text') || (tag === 'font' ? el.getAttribute('color') : null);
    if (legacyText) {
      const next = modifyColor(parseColor(legacyText), 'fg');
      if (next) decls.push(`color: ${next} !important;`);
    }

    const bgImg = cs.backgroundImage;
    const hasBgUrl = bgImg && bgImg !== 'none' && /url\(/i.test(bgImg);
    if (bgImg && bgImg !== 'none' && /gradient/i.test(bgImg)) {
      const nextGrad = transformCssColorsInValue(bgImg, 'bg');
      if (nextGrad) decls.push(`background-image: ${nextGrad} !important;`);
    }

    const bg = parseColor(cs.backgroundColor);
    if (bg && bg.a >= 0.12) {
      const nextBg = modifyColor(bg, 'bg');
      if (nextBg) decls.push(`background-color: ${nextBg} !important;`);
    }

    if (!hasBgUrl && !isSvgNode) {
      const fg = parseColor(cs.color);
      if (fg && fg.a >= 0.12) {
        const nextFg = modifyColor(fg, 'fg');
        if (nextFg) decls.push(`color: ${nextFg} !important;`);
      }
    }

    for (const side of ['top', 'right', 'bottom', 'left']) {
      if (cs.getPropertyValue(`border-${side}-style`) === 'none' || cs.getPropertyValue(`border-${side}-width`) === '0px') continue;
      const bCol = parseColor(cs.getPropertyValue(`border-${side}-color`));
      if (bCol && bCol.a >= 0.1) {
        const nextB = modifyColor(bCol, 'border');
        if (nextB) decls.push(`border-${side}-color: ${nextB} !important;`);
      }
    }

    if (cs.boxShadow && cs.boxShadow !== 'none') {
      const nextSh = transformCssColorsInValue(cs.boxShadow, 'shadow');
      if (nextSh) decls.push(`box-shadow: ${nextSh} !important;`);
    }

    if (isSvgNode) {
      const modifySvgPaint = (raw) => {
        const parsed = parseColor(raw);
        if (!parsed) return null;
        const { s, l } = rgbToHsl(parsed.r, parsed.g, parsed.b);
        if (s >= 0.25 && l >= 0.28) return null;
        return modifyColor(parsed, 'fg');
      };
      const attrFill = el.getAttribute('fill')?.trim().toLowerCase();
      const fill = cs.fill;
      if (fill && fill !== 'none' && attrFill !== 'currentcolor') {
        const nextFill = modifySvgPaint(fill);
        if (nextFill) decls.push(`fill: ${nextFill} !important;`);
      }
      const attrStroke = el.getAttribute('stroke')?.trim().toLowerCase();
      const stroke = cs.stroke;
      if (stroke && stroke !== 'none' && attrStroke !== 'currentcolor') {
        const nextStroke = modifySvgPaint(stroke);
        if (nextStroke) decls.push(`stroke: ${nextStroke} !important;`);
      }
    }

    return decls.length ? decls.join(' ') : null;
  }

  // Batched DOM-write phase: applies collected [el, cssBody] patches cleanly without layout thrashing.
  function applyElementBatch(nodes, start = 0, end = nodes.length) {
    const writes = [];
    for (let i = start; i < end; i++) {
      const body = readElementPatch(nodes[i]);
      if (body) writes.push([nodes[i], body]);
    }
    if (!writes.length) return;
    let sheetDirty = false;
    for (const [el, body] of writes) {
      const { id, added } = ruleIdForBody(body);
      if (added) sheetDirty = true;
      el.setAttribute(ATTR, id);
    }
    if (sheetDirty) flushInlineSheet();
  }

  function flushInlineSheet() {
    getOrCreateStyle(INLINE_ID).textContent = inlineRules.join('\n');
  }

  function clearInlineMarkers() {
    ruleByRuleKey.clear();
    inlineRules.length = 0;
    nextDrId = 1;
    for (const el of document.querySelectorAll(`[${ATTR}]`)) el.removeAttribute(ATTR);
  }

  function runPass() {
    if (!active) return;
    dirtyFull = false;
    dirtyNodes.clear();
    if (batchHandle !== null) {
      cancelAnimationFrame(batchHandle);
      batchHandle = null;
    }

    document.getElementById(BASE_ID)?.remove();
    document.getElementById(SHEETS_ID)?.remove();
    document.getElementById(INLINE_ID)?.remove();
    clearInlineMarkers();

    nativeDark = isNativeDarkDocument();
    if (nativeDark) {
      const base = getOrCreateStyle(BASE_ID);
      base.textContent = ':root, html { color-scheme: dark; }';
      return;
    }

    injectBaseStyles();
    const sheetCss = buildStylesheetOverrides();
    if (sheetCss) getOrCreateStyle(SHEETS_ID).textContent = sheetCss;

    const targets = [];
    if (document.body) {
      targets.push(document.body);
      targets.push(...document.body.querySelectorAll('*'));
    } else {
      targets.push(...document.documentElement.querySelectorAll('*'));
    }

    const syncCap = Math.min(targets.length, 2000);
    applyElementBatch(targets, 0, syncCap);

    if (targets.length > syncCap) {
      let idx = syncCap;
      const step = () => {
        if (!active) return;
        const end = Math.min(idx + 800, targets.length);
        applyElementBatch(targets, idx, end);
        batchHandle = idx < targets.length ? requestAnimationFrame(step) : null;
      };
      batchHandle = requestAnimationFrame(step);
    }
  }

  function flushDirtyWork() {
    if (!active) return;
    if (dirtyFull) {
      runPass();
      return;
    }
    if (nativeDark || !dirtyNodes.size) {
      dirtyNodes.clear();
      return;
    }
    const batch = [];
    for (const el of dirtyNodes) {
      if (!el.isConnected) continue;
      batch.push(el);
      if (el.children.length) batch.push(...el.querySelectorAll('*'));
    }
    dirtyNodes.clear();
    if (batch.length > 2500) {
      runPass();
      return;
    }
    for (const el of batch) el.removeAttribute(ATTR);
    applyElementBatch(batch);
  }

  function scheduleRefresh() {
    if (!active) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(flushDirtyWork, 50);
  }

  function ensureObserver() {
    if (observer) return;
    observer = new MutationObserver((mutations) => {
      if (!active) return;
      let queued = false;
      for (const m of mutations) {
        if (m.type === 'attributes') {
          if (m.attributeName === ATTR || m.attributeName?.startsWith('data-darkreader')) continue;
          if (m.target.hasAttribute?.(IGNORE_ATTR) || m.target.closest?.(`[${IGNORE_ATTR}]`)) continue;
          dirtyNodes.add(m.target);
          queued = true;
          continue;
        }
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.id === BASE_ID || node.id === SHEETS_ID || node.id === INLINE_ID) continue;
          if (node.hasAttribute?.(IGNORE_ATTR) || node.classList?.contains('darkreader')) continue;
          if (node.tagName === 'STYLE' || (node.tagName === 'LINK' && node.rel === 'stylesheet')) {
            dirtyFull = true;
          } else {
            dirtyNodes.add(node);
          }
          queued = true;
        }
      }
      if (queued) scheduleRefresh();
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'bgcolor', 'text', 'color'],
    });
  }

  function enable(palette = null) {
    if (palette?.bg || palette?.fg) {
      activePalette = { bg: palette.bg || '#181a1b', fg: palette.fg || '#e8e6e3' };
    } else {
      activePalette = { bg: '#181a1b', fg: '#e8e6e3' };
    }
    if (active) {
      scheduleRefresh();
      return;
    }
    active = true;
    runPass();
    ensureObserver();
  }

  function refresh() {
    if (!active) return;
    dirtyFull = true;
    runPass();
  }

  function disable() {
    if (!active && !document.getElementById(BASE_ID)) return;
    active = false;
    dirtyFull = false;
    dirtyNodes.clear();
    clearTimeout(refreshTimer);
    if (batchHandle !== null) {
      cancelAnimationFrame(batchHandle);
      batchHandle = null;
    }
    observer?.disconnect();
    observer = null;
    document.getElementById(BASE_ID)?.remove();
    document.getElementById(SHEETS_ID)?.remove();
    document.getElementById(INLINE_ID)?.remove();
    clearInlineMarkers();
  }

  window.FnDynamicTheme = {
    enable,
    refresh,
    disable,
    isActive: () => active,
  };
})();
