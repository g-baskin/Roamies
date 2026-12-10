// Text for the Sidekick's bubbles (agent.js): LED glyphs, emoji clusters, wrapping, the typing caret, and the small
// spring and promise helpers the agent modules share. API: Roamie.agentType, and Roamie.caretAt as before.
(() => {
  const R = window.Roamie;
  // ---------- dot-matrix glyphs: real font, supersampled, thresholded to two brightness levels ----------
  const CW = 6, CH = 10, SS = 4;
  const glyphs = new Map();
  let gcan = null, gctx = null;
  const glyph = (ch) => {
    let g = glyphs.get(ch);
    if (g) return g;
    if (!gcan) {
      gcan = document.createElement('canvas'); gcan.width = CW * SS; gcan.height = CH * SS;
      gctx = gcan.getContext('2d', { willReadFrequently: true });
    }
    gctx.clearRect(0, 0, gcan.width, gcan.height);
    gctx.fillStyle = '#fff'; gctx.textAlign = 'center'; gctx.textBaseline = 'alphabetic';
    gctx.font = `700 ${9 * SS}px Menlo, "SF Mono", ui-monospace, monospace`;
    gctx.fillText(ch, 2.5 * SS, 8 * SS);
    const px = gctx.getImageData(0, 0, gcan.width, gcan.height).data;
    const pts = [];
    for (let y = 0; y < CH; y++) for (let x = 0; x < CW - 1; x++) {
      let a = 0;
      for (let j = 0; j < SS; j++) for (let i = 0; i < SS; i++) a += px[((y * SS + j) * gcan.width + x * SS + i) * 4 + 3];
      a /= SS * SS * 255;
      if (a > 0.5) pts.push(x, y, 2); else if (a > 0.26) pts.push(x, y, 1);
    }
    g = pts; glyphs.set(ch, g);
    return g;
  };

  // Emoji: drawn as two cells of coloured LED dots. They take two UTF-16 units (a surrogate pair, or a symbol
  // plus its emoji selector), which is also two columns in the layout, so wrapping and streaming line up.
  const EMOJI = /\p{Extended_Pictographic}/u;
  const emojis = new Map();
  let ecan = null, ectx = null;
  // Returns [x, y, r, g, b, ...] dots on a (2*CW-1) x CH grid, or null if this font can't draw it.
  const emojiGlyph = (cluster) => {
    if (emojis.has(cluster)) return emojis.get(cluster);
    const EW = CW * 2 - 1, S = 8;
    if (!ecan) { ecan = document.createElement('canvas'); ecan.width = EW * S; ecan.height = CH * S; ectx = ecan.getContext('2d', { willReadFrequently: true }); }
    ectx.clearRect(0, 0, ecan.width, ecan.height);
    ectx.textAlign = 'center'; ectx.textBaseline = 'middle';
    ectx.font = `${CH * S * 0.82}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    ectx.fillText(cluster, (EW * S) / 2, (CH * S) / 2 + S * 0.3);
    const px = ectx.getImageData(0, 0, ecan.width, ecan.height).data;
    const pts = [];
    for (let y = 0; y < CH; y++) for (let x = 0; x < EW; x++) {
      let r = 0, g = 0, bl = 0, a = 0;
      for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
        const o = ((y * S + j) * ecan.width + x * S + i) * 4, al = px[o + 3] / 255;
        r += px[o] * al; g += px[o + 1] * al; bl += px[o + 2] * al; a += al;
      }
      if (a / (S * S) > 0.35) pts.push(x, y, Math.round(r / a), Math.round(g / a), Math.round(bl / a));
    }
    const g = pts.length ? pts : null;
    emojis.set(cluster, g);
    return g;
  };
  // At index j of s: the emoji that starts there and how many units it covers, or null.
  const emojiAt = (s, j) => {
    const cp = s.codePointAt(j);
    if (cp == null || !(cp > 0xffff || EMOJI.test(String.fromCodePoint(cp)))) return null;
    const len = (c) => (c > 0xffff ? 2 : 1), ri = (c) => c >= 0x1f1e6 && c <= 0x1f1ff;
    let n = len(cp);
    if (ri(cp) && ri(s.codePointAt(j + 2))) n = 4; // a flag is two regional letters
    for (;;) {
      const c = s.codePointAt(j + n);
      if (c == null) break;
      if (c === 0x200d && s.codePointAt(j + n + 1) != null) n += 1 + len(s.codePointAt(j + n + 1)); // joined: 👨‍👩‍👧
      else if (c === 0xfe0f || c === 0x20e3 || (c >= 0x1f3fb && c <= 0x1f3ff) || (c >= 0xe0020 && c <= 0xe007f)) n += len(c);
      else break;
    }
    const cluster = s.slice(j, j + n);
    if (!EMOJI.test(cluster) && cp <= 0xffff) return null;
    if (!EMOJI.test(cluster) && !ri(cp)) return null; // other astral characters (rare scripts) stay as text
    return { cluster, n };
  };

  const wrap = (text, cols) => {
    const lines = [];
    let i = 0;
    const n = text.length;
    while (i <= n) {
      let end = i, lastSpace = -1;
      while (end < n && text[end] !== '\n' && end - i < cols) { if (text[end] === ' ') lastSpace = end; end++; }
      if (end < n && text[end] !== '\n' && end - i >= cols && lastSpace > i) end = lastSpace;
      // Never cut an emoji (a surrogate pair) across two lines.
      else if (end < n && end > i + 1 && /[\ud800-\udbff]/.test(text[end - 1])) end--;
      lines.push({ start: i, s: text.slice(i, end) });
      if (end >= n) break;
      i = text[end] === ' ' || text[end] === '\n' ? end + 1 : end;
    }
    return lines;
  };
  // The typing caret (an index into the text) as a wrapped line and column, so it's drawn where the next letter goes.
  const caretAt = (lines, caret) => {
    let li = 0;
    while (li + 1 < lines.length && lines[li + 1].start <= caret) li++;
    return { li, col: Math.max(0, Math.min(lines[li]?.s.length ?? 0, caret - (lines[li]?.start ?? 0))) };
  };
  R.caretAt = caretAt;

  const spring = (s, target, k, c, dt) => { s.v += ((target - s.x) * k - s.v * c) * dt; s.x += s.v * dt; return s.x; };
  const sp = (x = 0) => ({ x, v: 0 });
  const deferred = () => { let res; const p = new Promise((r) => (res = r)); p.resolve = res; return p; };

  R.agentType = { CW, CH, glyph, emojiGlyph, emojiAt, wrap, caretAt, spring, sp, deferred };
})();
