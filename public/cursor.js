// Cursor: one small mark that turns into the control under it.
// Drop this file into any page with one script tag. No dependencies, no build step, no styles to add.
//
//   idle    a 10px dot that inverts what is under it, with a faint rim so it still shows on mid-grey
//   control it fills the control's box exactly and takes the control's own corners (round on round,
//           square on square); no outline of its own, so the control keeps its single border
//   link    a bare text link has no box of its own, so the fill wraps its text with the same margin on every side
//   self    a control that already fills itself on hover gets no fill; the mark shrinks to a 4px dot
//   large   clickable areas bigger than a small card (over 340 by 80 px in area): the dot only grows a little
//   text    a thin bar over text fields
//   press   the fill gets a little stronger and the dot a little smaller
// Position, size and corners move together on one easing, so nothing lags behind anything else.
// It switches itself off on touch screens and follows the reduced motion setting.
//
// Opt a control in or out by hand: data-cursor="fill" or data-cursor="self".
// From keshavjindal.dev. MIT licence.
(() => {
  if (window.__keshCursor || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  window.__keshCursor = true;

  const CLICKABLE = 'a[href], button:not(:disabled), [role="button"], [role="tab"], [role="menuitem"], [role="switch"], summary, label[for], select, input[type="range"], input[type="checkbox"], input[type="radio"], .cursor-pointer, [data-app]';
  const TEXT = 'input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, [contenteditable="true"]';
  const DOT = 10, BIG = 16, SELF = 4, PAD_X = 7, PAD_Y = 4, MAX_W = 340, MAX_H = 120, MAX_AREA = 340 * 80, TAU = 55; // TAU: easing time constant in ms
  const still = matchMedia('(prefers-reduced-motion: reduce)');

  const style = document.createElement('style');
  style.textContent = `
html.kc-on, html.kc-on * { cursor: none !important; }
.kc, .kc-rim { position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none; box-sizing: border-box;
  width: ${DOT}px; height: ${DOT}px; border-radius: ${DOT / 2}px; opacity: 0; will-change: transform, width, height; transition: opacity .12s linear; }
/* White in difference mode: ink on paper, paper on ink. */
.kc { mix-blend-mode: difference; background: #fff; }
/* Difference alone vanishes on 50 percent grey, so a non-blended ink rim sits just outside the dot.
   On paper it merges with the dark dot, on ink it disappears, on grey it outlines the dot. */
.kc-rim { box-shadow: 0 0 0 1.5px rgba(0,0,0,.6); }
.kc.is-on { opacity: 1; }
.kc-rim.is-on { opacity: 1; }
.kc.is-on.is-fill { opacity: .94; }
.kc.is-on.is-fill.is-down { opacity: 1; }
.kc.is-busy { animation: kc-busy 1s ease-in-out infinite; }
@keyframes kc-busy { 50% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .kc.is-busy { animation: none; } }
`;
  document.head.append(style);

  const rim = document.createElement('div');
  const el = document.createElement('div');
  rim.className = 'kc-rim';
  el.className = 'kc';
  for (const n of [rim, el]) n.setAttribute('aria-hidden', 'true');
  (document.body || document.documentElement).append(rim, el);
  document.documentElement.classList.add('kc-on');

  // Selectors whose :hover rule paints a background (or an SVG fill), on the control or inside it. Those controls already fill themselves, and a
  // difference fill on top would invert their fill back, so the cursor leaves them alone.
  // A control can also opt in or out by hand with data-cursor="self" or data-cursor="fill".
  let selfFill = null;
  const collect = rules => {
    for (const r of rules) {
      if (r.cssRules && !(r instanceof CSSStyleRule)) { collect(r.cssRules); continue; }
      if (!(r instanceof CSSStyleRule) || !r.selectorText.includes(':hover')) continue;
      const s = r.style;
      if (!s.backgroundColor && !s.background && !s.backgroundImage && !s.fill) continue;
      for (const part of r.selectorText.split(',')) {
        if (!part.includes(':hover')) continue;
        const sel = part.replace(/:hover/g, '').trim();
        try { document.querySelector(sel); selfFill.push(sel); } catch { /* not a usable selector */ }
      }
    }
  };
  const scan = () => {
    selfFill = [];
    for (const sheet of document.styleSheets) { try { collect(sheet.cssRules); } catch { /* cross-origin sheet */ } }
  };
  // Answers are kept per element (and dropped with the rule list), so moving over the same controls costs nothing.
  let known = new WeakMap();
  const fillsItself = t => {
    const own = t.closest('[data-cursor]')?.getAttribute('data-cursor');
    if (own === 'self') return true;
    if (own === 'fill') return false;
    if (!selfFill) { scan(); known = new WeakMap(); }
    if (known.has(t)) return known.get(t);
    const v = selfFill.some(sel => { try { return t.matches(sel) || !!t.querySelector(sel); } catch { return false; } });
    known.set(t, v);
    return v;
  };

  // A corner radius in px, so a circle and a square interpolate in step with the size.
  const corner = (v, w, h) => {
    const n = parseFloat(v) || 0;
    const px = v.trim().endsWith('%') ? (n / 100) * Math.min(w, h) : n;
    return Math.min(px, w / 2, h / 2);
  };

  // A control with no border and no painted background is a bare link.
  const clear = c => !c || c === 'transparent' || /rgba?\([^)]*,\s*0\)$/.test(c) || / \/ 0\)$/.test(c);
  const isBare = cs => parseFloat(cs.borderTopWidth) === 0 && parseFloat(cs.borderBottomWidth) === 0 && parseFloat(cs.borderLeftWidth) === 0
    && clear(cs.backgroundColor) && cs.backgroundImage === 'none';
  // The union of what is actually drawn inside the link: its text and icons, not its layout box.
  const range = document.createRange();
  const contentBox = t => {
    range.selectNodeContents(t);
    const rects = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0);
    if (!rects.length) return null;
    const left = Math.min(...rects.map(r => r.left)), right = Math.max(...rects.map(r => r.right));
    const top = Math.min(...rects.map(r => r.top)), bottom = Math.max(...rects.map(r => r.bottom));
    return { left, top, width: right - left, height: bottom - top };
  };

  let px = -100, py = -100, target = null, self = false, text = false, down = false, on = false;
  // Current and goal geometry: centre, size and four corners.
  const cur = { x: -100, y: -100, w: DOT, h: DOT, r: [DOT / 2, DOT / 2, DOT / 2, DOT / 2] };
  let frame = 0, last = 0;

  // A control's corners and whether it is a bare link are read once when the pointer reaches it,
  // not on every frame: getComputedStyle on each frame forced a style pass while scrolling.
  let shape = null;
  const shapeOf = t => {
    if (shape && shape.t === t) return shape;
    const cs = getComputedStyle(t);
    shape = { t, bare: isBare(cs), r: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius] };
    return shape;
  };

  const goal = () => {
    if (text) return { mode: 'text', x: px, y: py, w: 2, h: 20, r: [0, 0, 0, 0] };
    if (target && target.isConnected) {
      const b = target.getBoundingClientRect();
      if (self) return { mode: 'self', x: px, y: py, w: SELF, h: SELF, r: [SELF / 2, SELF / 2, SELF / 2, SELF / 2] };
      if (b.width && b.width <= MAX_W && b.height <= MAX_H && b.width * b.height <= MAX_AREA) {
        const cs = shapeOf(target);
        if (cs.bare) {
          // No border and no background: the box is whatever the layout gave the link, which is rarely
          // even around the words. Wrap the content instead, with one margin all round.
          const c = contentBox(target);
          if (c) return { mode: 'fill', x: c.left + c.width / 2, y: c.top + c.height / 2, w: c.width + PAD_X * 2, h: c.height + PAD_Y * 2, r: [0, 0, 0, 0] };
        }
        const r = cs.r.map(v => corner(v, b.width, b.height));
        return { mode: 'fill', x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height, r };
      }
      const s = down ? BIG - 3 : BIG;
      return { mode: 'big', x: px, y: py, w: s, h: s, r: [s / 2, s / 2, s / 2, s / 2] };
    }
    const s = down ? DOT - 2 : DOT;
    return { mode: 'idle', x: px, y: py, w: s, h: s, r: [s / 2, s / 2, s / 2, s / 2] };
  };

  const paint = now => {
    frame = 0;
    const g = goal();
    const dt = last ? Math.min(now - last, 64) : 16;
    last = now;
    // One easing for every property. While the shape is settled on the pointer, the centre follows it exactly.
    const k = still.matches ? 1 : 1 - Math.exp(-dt / TAU);
    const settled = g.mode !== 'fill' && Math.abs(cur.w - g.w) < 0.5 && Math.abs(cur.h - g.h) < 0.5;
    const step = (a, b) => a + (b - a) * k;
    cur.x = settled ? g.x : step(cur.x, g.x);
    cur.y = settled ? g.y : step(cur.y, g.y);
    cur.w = step(cur.w, g.w);
    cur.h = step(cur.h, g.h);
    cur.r = cur.r.map((r, i) => step(r, g.r[i]));

    const fill = g.mode === 'fill';
    // Classes and styles are written only when they change: every write, even of the same value,
    // invalidated style for the blended mark and repainted what lies under it.
    flag(el, 'is-on', on);
    flag(el, 'is-fill', fill);
    flag(el, 'is-down', down);
    // The rim belongs to the small mark only; a filled control keeps its own single border.
    flag(rim, 'is-on', on && g.mode !== 'fill' && g.mode !== 'self' && cur.w <= BIG + 2 && cur.h <= 22);

    const t = `translate3d(${(cur.x - cur.w / 2).toFixed(1)}px, ${(cur.y - cur.h / 2).toFixed(1)}px, 0)`;
    const w = cur.w.toFixed(1) + 'px', h = cur.h.toFixed(1) + 'px';
    const br = cur.r.map(r => r.toFixed(1) + 'px').join(' ');
    if (t !== drawn.t) { drawn.t = t; el.style.transform = rim.style.transform = t; }
    if (w !== drawn.w || h !== drawn.h) { drawn.w = w; drawn.h = h; el.style.width = rim.style.width = w; el.style.height = rim.style.height = h; }
    if (br !== drawn.br) { drawn.br = br; el.style.borderRadius = rim.style.borderRadius = br; }

    const moving = Math.abs(cur.x - g.x) > 0.3 || Math.abs(cur.y - g.y) > 0.3 || Math.abs(cur.w - g.w) > 0.3 || Math.abs(cur.h - g.h) > 0.3 || cur.r.some((r, i) => Math.abs(r - g.r[i]) > 0.3);
    if (moving) schedule(); else last = 0;
  };
  const drawn = { t: '', w: '', h: '', br: '' };
  const flag = (n, c, v) => { if (n.classList.contains(c) !== v) n.classList.toggle(c, v); };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
  const setBusy = on => el.classList.toggle('is-busy', on);

  addEventListener('pointermove', e => {
    if (e.pointerType === 'touch') return;
    if (!on) { cur.x = e.clientX; cur.y = e.clientY; }
    px = e.clientX; py = e.clientY; on = true;
    schedule();
  }, { passive: true });
  addEventListener('pointerover', e => {
    const t = e.target instanceof Element ? e.target : null;
    text = !!t?.closest(TEXT);
    const next = text ? null : t?.closest(CLICKABLE) || null;
    if (next === target && !text) return;
    target = next;
    self = !!target && fillsItself(target);
    schedule();
  }, { passive: true });
  addEventListener('pointerdown', () => { down = true; schedule(); }, { passive: true });
  addEventListener('pointerup', () => { down = false; schedule(); }, { passive: true });
  // Only a filled control moves with the page; the dot sits under the pointer, which does not scroll.
  addEventListener('scroll', () => { if (target && !self) schedule(); }, { passive: true, capture: true });
  addEventListener('resize', schedule, { passive: true });
  const hide = () => { on = false; schedule(); };
  document.addEventListener('pointerout', e => { if (!e.relatedTarget) hide(); });
  addEventListener('blur', hide);
  // Stylesheets arrive late on client-side navigation; read them again when the page changes.
  new MutationObserver(() => { selfFill = null; }).observe(document.head, { childList: true });

  // Leaving a page: let go of the control at once and return to the dot, so the page transition's
  // pictures never hold a filled box that the next page would show over whatever lies there.
  const drop = () => {
    target = null; self = false; text = false;
    const g = goal();
    cur.x = g.x; cur.y = g.y; cur.w = g.w; cur.h = g.h; cur.r = g.r.slice();
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    paint(performance.now());
  };

  // A same-origin link click breathes until the next page takes over.
  document.addEventListener('click', e => {
    const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
    if (!a || a.target === '_blank' || a.hasAttribute('download') || e.metaKey || e.ctrlKey || e.shiftKey) return;
    try {
      const url = new URL(a.href, location.href);
      if (url.origin === location.origin && url.pathname !== location.pathname) { setBusy(true); setTimeout(() => setBusy(false), 1500); drop(); }
    } catch { /* not a URL */ }
  });
  addEventListener('popstate', () => { setBusy(false); drop(); });
  addEventListener('pageshow', () => setBusy(false));

  // The fullscreen element is the only thing painted, so the cursor has to live inside it.
  document.addEventListener('fullscreenchange', () => (document.fullscreenElement || document.body).append(rim, el));
})();
