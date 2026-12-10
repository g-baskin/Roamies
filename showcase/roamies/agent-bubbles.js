// The Sidekick's bubbles (agent.js): speech, thinking, listening and typing bubbles in the card look (glass.js), their
// layout and words, and the task tag under the body.
// Roamie.agentBubbles(kit, ag, motion): ag is the agent's shared state, motion what agent-motion.js returns.
(() => {
  const R = window.Roamie;
  const { clamp } = R;
  const { CH, wrap, caretAt, spring, sp, deferred, emojiAt } = R.agentType;

  R.agentBubbles = (k, ag, { bounds, fol, pen, station }) => {
    const { m, face, PAL, L } = k;
    const dying = ag.dying;
    const DARK = PAL[0], EDGE = PAL[Math.max(1, L - 2)], RIM = PAL[L - 1], HOT = PAL[L];
    const css = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
    const tcan = document.createElement('canvas');
    const tctx = tcan.getContext('2d');
    const MAX_COLS = 38, MAX_LINES = 7, THINK_COLS = 28, THINK_LINES = 1, METER = 7;
    // Bubble text: Martian Mono (0.7 em per letter), sized to the bubble's line grid.
    const fontPx = (t) => Math.round(CH * t * 0.64 * 2) / 2;
    const colW = (t) => fontPx(t) * 0.7 + 0.35;
    const TEXT_INK = '#dcfff6', TEXT_ACCENT = '#78ffe2';
    const T = () => clamp(k.P * 0.42, 1.4, 2.4);
    const G = R.glass;
    // Padding inside a bubble. The thinking tag is slim, one line, with its three dots before the words.
    const DOTS_W = 24;
    const padX = (bb) => (bb.kind === 'thought' ? 13 : k.P * 3), padY = (bb) => (bb.kind === 'thought' ? 5 : k.P * 3);
    const dotsDx = (bb) => (bb.kind === 'thought' && bb.text ? DOTS_W + 10 : 0);
    // Under a question: how to answer it.
    const HINT = 'enter to send · esc to skip', HINT_F = `400 11px ${G.MONO}`, HINT_H = 18;
    const hintH = (bb) => (bb.input && !bb.input.listen ? HINT_H : 0);

    const make = (kind) => ({
      kind, text: '', lines: [{ start: 0, s: '' }], shown: 0, at: [], ended: false, age: 0, wait: 0,
      x: sp(m.x - 40), y: sp(m.y - k.R * 2), w: sp(k.P * 6), h: sp(k.P * 4), pop: sp(0), cloud: sp(kind === 'thought' ? 1 : 0),
      scroll: sp(0), follow: true, expanded: false, closing: 0, dwell: 0, hover: false, trail: 0, mood: null,
      tail: { x: sp(m.x), y: sp(m.y) }, below: false, closed: deferred(), revealed: deferred(), speed: kind === 'thought' ? 75 : 38,
    });

    const handle = (bb) => ({
      append(s) {
        if (bb.ended) return this;
        // Markdown: the bubble shows the text without its markers, each letter carrying its style.
        bb.raw = (bb.raw ?? '') + s;
        const f = R.md ? R.md.flat(bb.raw) : { s: bb.raw, sty: null };
        bb.text = f.s; bb.sty = f.sty;
        bb.lines = wrap(bb.text, bb.kind === 'thought' ? THINK_COLS : MAX_COLS);
        return this;
      },
      end() { bb.ended = true; return this; },
      get closed() { return bb.closed; },
      get revealed() { return bb.revealed; },
    });

    const open = (kind, text, opts = {}) => {
      if (ag.b && kind === 'speech' && ag.b.kind === 'thought' && !ag.b.closing) {
        // Morph the thought cloud straight into the speech bubble.
        ag.b.kind = 'speech'; ag.b.text = ''; ag.b.raw = ''; ag.b.sty = null; ag.b.lines = [{ start: 0, s: '' }]; ag.b.shown = 0; ag.b.at = []; ag.b.ended = false;
        ag.b.speed = 38; ag.b.scroll = sp(0); ag.b.follow = true; ag.b.dwell = 0; ag.b.wait = 0.12;
        const old = ag.b.closed; ag.b.closed = deferred(); ag.b.revealed = deferred(); old.resolve();
        ag.b.pop.v += 4;
      } else {
        if (ag.b) close(ag.b);
        ag.b = make(kind);
        const tip = tipPoint();
        ag.b.x.x = tip.x - k.P * 4; ag.b.y.x = tip.y - k.P * 6; ag.b.tail.x.x = tip.x; ag.b.tail.y.x = tip.y;
        k.S('pop');
      }
      ag.b.mood = opts.mood ?? null;
      // point: hand target in body radii (e.g. [0.3, -1.6] points up) held while the bubble is open.
      ag.b.point = opts.point ?? null;
      if (ag.b.mood === 'happy') face.set('happy', 0.9);
      const h = handle(ag.b);
      if (text) h.append(text);
      if (!opts.stream) h.end();
      return h;
    };

    const close = (bb) => {
      if (bb.closing) return;
      bb.closing = 0.0001;
      dying.push(bb);
      if (ag.b === bb) ag.b = null;
      k.S('poof');
    };

    const tipPoint = () => ({ x: m.x + Math.sign((ag.b?.x.x ?? m.x) + (ag.b?.w.x ?? 0) / 2 - m.x) * k.R * 0.25, y: ag.b?.below ? m.y + k.R * 0.95 : m.y - k.R * 1.02 });

    // ---- layout targets ----
    const innerSize = (bb) => {
      const t = T();
      if (bb.kind === 'thought' && !bb.text) return { cols: 4, rows: 1, w: DOTS_W + 6, h: CH * t };
      const maxCols = bb.kind === 'thought' ? THINK_COLS : bb.expanded ? Math.min(72, Math.floor((ag.W - 80) / colW(t))) : MAX_COLS;
      const maxRows = bb.kind === 'thought' ? THINK_LINES : bb.expanded ? Math.max(MAX_LINES, Math.floor((ag.H * 0.62) / (CH * t))) : MAX_LINES;
      if (bb.input) {
        const src = bb.text ? bb.lines : wrap(bb.input.placeholder || ' ', MAX_COLS);
        // A live transcript arrives in jumps, so its bubble is full width from the start and only grows down.
        let cols = bb.input.listen ? MAX_COLS : 18;
        for (const l of src) cols = Math.max(cols, Math.min(l.s.length + 1, MAX_COLS));
        const rows = clamp(src.length, 1, MAX_LINES);
        const meter = bb.input.listen ? (METER + 1) * k.P : 0;
        return { cols, rows, maxRows: MAX_LINES, w: Math.max(cols * colW(t), hintH(bb) ? G.textW(HINT, HINT_F) : 0), h: rows * CH * t + meter + hintH(bb) };
      }
      const shownLines = bb.lines.filter((l) => l.start < Math.max(1, bb.shown) || l === bb.lines[0]);
      let cols = 4;
      for (const l of (bb.expanded ? bb.lines : shownLines)) cols = Math.max(cols, Math.min(l.s.length, maxCols));
      if (bb.lines.length > 1) cols = Math.max(cols, Math.min(maxCols, 18));
      const rows = clamp(bb.expanded ? bb.lines.length : shownLines.length, 1, maxRows);
      return { cols, rows, maxRows, w: cols * colW(t) + dotsDx(bb), h: rows * CH * t };
    };

    const step = (bb, dt, env) => {
      bb.age += dt;
      const P = k.P;
      // reveal
      if (bb.wait > 0) bb.wait -= dt;
      else if (bb.shown < bb.text.length) {
        const backlog = bb.text.length - bb.shown;
        const speed = bb.speed * (backlog > 120 ? 3 : backlog > 50 ? 1.6 : 1) * (bb.expanded ? 3 : 1);
        const before = Math.floor(bb.shown);
        bb.shown = Math.min(bb.text.length, bb.shown + speed * dt);
        for (let i = before; i < Math.floor(bb.shown); i++) {
          bb.at[i] = ag.now;
          const ch = bb.text[i];
          if (bb.kind === 'speech') {
            if ('.!?'.includes(ch)) bb.wait = 0.2; else if (ch === ',') bb.wait = 0.08; else if (ch === '\n') bb.wait = 0.25;
            if (ch === '!') { k.sq.kick(3); bb.pop.v += 2.5; }
            if (/[aeiouy]/i.test(ch)) k.S('blip', 0.85 + (ch.charCodeAt(0) % 7) * 0.06);
            ag.mouthMode = /[aeiouAEIOU]/.test(ch) ? (/[oO]/.test(ch) ? 'talk2' : 'talk1') : /\s/.test(ch) ? null : 'flat';
            ag.mouthT = 0.09;
          } else if (i % 9 === 0) k.S('tick');
          if (bb.wait) break;
        }
      } else if (bb.text.length && Math.floor(bb.shown) >= bb.text.length) {
        bb.revealed.resolve();
      }
      const done = bb.ended && bb.shown >= bb.text.length;
      const inner = innerSize(bb);
      const tw = Math.ceil(inner.w + padX(bb) * 2), thh = Math.ceil(inner.h + padY(bb) * 2);
      // Input bubbles track their text tightly (near-critical damping) so new lines never outrun the frame. Speech
      // grows critically damped too: an overshoot as each line arrives bobbed the text up and down mid-read.
      const [sk, sc] = bb.input ? [460, 42] : [190, 28];
      spring(bb.w, tw, sk, sc, dt); spring(bb.h, thh, sk, sc, dt);
      spring(bb.pop, bb.closing ? 0 : 1, 240, 15, dt);
      spring(bb.cloud, bb.kind === 'thought' ? 1 : 0, 120, 13, dt);
      // scroll: follow the newest line while speaking
      const totalLines = bb.lines.filter((l) => l.start <= bb.shown).length;
      const maxScroll = Math.max(0, (bb.expanded ? bb.lines.length : totalLines) - inner.rows);
      if (bb.follow) bb.scrollTarget = maxScroll;
      // Typing: keep the caret's line in view, wherever it's been moved to.
      if (bb.input && !bb.input.listen && bb.text) { const { li } = caretAt(bb.lines, bb.input.caret ?? bb.text.length); bb.scrollTarget = clamp(bb.scrollTarget ?? 0, li - inner.rows + 1, li); }
      bb.scrollTarget = clamp(bb.scrollTarget ?? 0, 0, Math.max(0, bb.lines.length - inner.rows));
      spring(bb.scroll, bb.scrollTarget, bb.input ? 300 : 120, bb.input ? 34 : 18, dt);
      bb.overflow = bb.lines.length > inner.rows;
      bb.rows = inner.rows; bb.cols = inner.cols;
      // Placement: above the head, else below, else beside; always fully inside the visible screen.
      // The thinking tag sits where the reply will open, so it turns into the reply without moving.
      const S = bounds(), edge = P * 2 + 4, gap = k.R * 0.5 + P * 2;
      const w = bb.w.x, h = bb.h.x, L0 = S.l + edge, T0 = S.t + edge, R0 = S.r - edge, B0 = S.b - edge;
      // The text holds still to be read: the body's small drifts while it idles and talks don't move the bubble
      // (each one jumped the text a whole cell). It moves once the body really has, or rides with it while it's
      // carried along with the cursor.
      if (bb.ax == null || m.drive || Math.hypot(m.x - bb.ax, m.y - bb.ay) > k.R * 0.6) { bb.ax = m.x; bb.ay = m.y; }
      const ax = bb.ax, ay = bb.ay;
      const skew = clamp((ax - ag.W / 2) * -0.15, -w * 0.3, w * 0.3);
      const place = {
        above: { x: ax - w / 2 + skew, y: ay - k.R * 1.1 - gap - h },
        below: { x: ax - w / 2 + skew, y: ay + k.R * 1.1 + gap },
        // Beside it, the top stays put level with its head and the bubble grows down: centred on it, every new
        // line pushed the whole bubble (and what you're reading) up by half a line.
        right: { x: ax + k.R * 1.2 + gap, y: ay - k.R * 0.95 },
        left: { x: ax - k.R * 1.2 - gap - w, y: ay - k.R * 0.95 },
      };
      const fits = (sd, slack = 0) => {
        const c = place[sd];
        return sd === 'above' || sd === 'below' ? c.y >= T0 - slack && c.y + h <= B0 + slack : c.x >= L0 - slack && c.x + w <= R0 + slack;
      };
      const roomRight = m.x < (S.l + S.r) / 2;
      // Beside the cursor: open away from it first, so the bubble never covers what the cursor is on. Following,
      // that's the side it keeps (fol.side), not where it is this instant: a fast flick can carry the cursor past
      // it for a moment, which used to swing the bubble across and back.
      const away = station.byCursor ? (m.drive && fol.keep ? (fol.side > 0 ? 'right' : 'left') : m.x >= station.byCursor[0] ? 'right' : 'left') : null;
      const order = away ? [away, 'above', 'below', away === 'right' ? 'left' : 'right'] : ['above', 'below', roomRight ? 'right' : 'left', roomRight ? 'left' : 'right'];
      // Keep the current side while it still fits, so the bubble doesn't flicker between sides; it changes only
      // when it would run off the screen. Pushed off its first choice by an edge, it goes back once there's clear
      // room again (not the moment it just fits, which flickered at the edge).
      if (!bb.side || bb.order !== order[0] || !fits(bb.side, P * 2)) {
        bb.order = order[0];
        bb.side = order.find((sd) => fits(sd)) ?? (m.y - T0 > B0 - m.y ? 'above' : 'below');
      } else if (bb.side !== order[0] && fits(order[0], -P * 6)) bb.side = order[0];
      bb.below = bb.side === 'below';
      const tgt = place[bb.side], maxX = Math.max(L0, R0 - w), maxY = Math.max(T0, B0 - h);
      // Following the cursor: carry the bubble along with the body exactly, so it can't trail or wobble.
      if (m.drive && bb.mx != null) {
        const ddx = m.x - bb.mx, ddy = m.y - bb.my;
        bb.x.x += ddx; bb.y.x += ddy; bb.tail.x.x += ddx; bb.tail.y.x += ddy;
      }
      bb.mx = m.x; bb.my = m.y;
      // It opens where it belongs (its pop-in is the entrance), rather than sliding there and overshooting.
      if (!bb.placed) { bb.placed = true; bb.x.x = clamp(tgt.x, L0, maxX); bb.y.x = clamp(tgt.y, T0, maxY); bb.x.v = bb.y.v = 0; }
      spring(bb.x, clamp(tgt.x, L0, maxX), 70, 17, dt); spring(bb.y, clamp(tgt.y, T0, maxY), 70, 17, dt);
      // Hard clamp after the spring: lag or overshoot must never push it past the edge.
      bb.x.x = clamp(bb.x.x, L0, maxX); bb.y.x = clamp(bb.y.x, T0, maxY);
      const beside = bb.side === 'left' || bb.side === 'right';
      const tip = beside
        ? { x: m.x + (bb.side === 'right' ? 1 : -1) * k.R * 0.92, y: m.y - k.R * 0.25 }
        : { x: m.x + clamp((bb.x.x + w / 2 - m.x) * 0.25, -k.R * 0.4, k.R * 0.4), y: bb.below ? m.y + k.R * 0.95 : m.y - k.R * 0.98 };
      spring(bb.tail.x, tip.x, 90, 9, dt); spring(bb.tail.y, tip.y, 90, 9, dt);
      bb.trail = clamp(bb.trail + dt * (bb.kind === 'thought' ? 3 : -4), 0, 1);
      // lifetime
      if (bb.closing) { bb.closing += dt; return; }
      if (done) {
        if (!bb.hover && !bb.expanded && !R.voiceOut?.playing()) bb.dwell += dt;
        const linger = clamp(2.2 + bb.text.length * 0.03, 2.6, bb.overflow ? 16 : 9);
        if (bb.kind === 'speech' && bb.dwell > linger) close(bb);
        if (bb.kind === 'thought' && bb.dwell > 0.4) close(bb);
      }
    };

    // ---- bubbles: the card look, with a stepped tail to the body (or, thinking, two little steps up from it) ----
    // The frame as drawn this instant: it pops in and out around the point its tail comes from.
    const bubbleBox = (bb) => {
      const pop = clamp(bb.pop.x, 0, 1.08), beside = bb.side === 'left' || bb.side === 'right';
      const ax = beside ? (bb.side === 'right' ? bb.x.x : bb.x.x + bb.w.x) : bb.tail.x.x;
      const ay = beside ? clamp(bb.tail.y.x, bb.y.x, bb.y.x + bb.h.x) : bb.below ? bb.y.x : bb.y.x + bb.h.x;
      const X = (v) => ax + (v - ax) * pop, Y = (v) => ay + (v - ay) * pop, x = X(bb.x.x), y = Y(bb.y.x);
      return { x, y, w: X(bb.x.x + bb.w.x) - x, h: Y(bb.y.x + bb.h.x) - y };
    };
    const TAIL_SIDE = { above: 'bottom', below: 'top', right: 'left', left: 'right' };
    const drawBubble = (ctx, bb) => {
      const fade = bb.closing ? clamp(1 - bb.closing / 0.3, 0, 1) : clamp(bb.age / 0.22, 0, 1);
      const f = (bb.frame = bubbleBox(bb));
      if (fade <= 0 || f.w < 12 || f.h < 10) return;
      const P = k.P, tip = [bb.tail.x.x, bb.tail.y.x], side = TAIL_SIDE[bb.side] ?? 'bottom', across = side === 'top' || side === 'bottom';
      const speechTail = 1 - bb.cloud.x;
      ctx.save();
      ctx.globalAlpha *= fade;
      if (bb.cloud.x > 0.05) {
        const base = across ? [clamp(tip[0], f.x + 12, f.x + f.w - 12), side === 'top' ? f.y : f.y + f.h] : [side === 'left' ? f.x : f.x + f.w, clamp(tip[1], f.y + 8, f.y + f.h - 8)];
        [[0.32, 8], [0.7, 5]].forEach(([u, sz], i) => {
          if (bb.trail < i * 0.3) return;
          const s = sz * bb.cloud.x, cx = base[0] + (tip[0] - base[0]) * u, cy = base[1] + (tip[1] - base[1]) * u;
          G.chrome(ctx, cx - s / 2, cy - s / 2, s, s, { corner: i ? 1 : 2, glint: false });
        });
      }
      const tail = speechTail > 0.05 ? { side, at: across ? tip[0] : tip[1], to: tip, w: 14 * speechTail } : null;
      G.chrome(ctx, f.x, f.y, f.w, f.h, { tail });
      // A light running along the top edge while words arrive or it waits for typing.
      const streaming = bb.kind !== 'thought' && (bb.shown < bb.text.length || (bb.input?.focused && !bb.input.processing && !bb.closing));
      if (streaming && f.w > 40) {
        const run = f.w - 32, u = pen.reduced ? 0.4 : (ag.now * 0.8) % 1;
        ctx.save(); ctx.shadowColor = G.rgba(G.ACC, 0.8); ctx.shadowBlur = 6; ctx.fillStyle = G.HOT;
        ctx.fillRect(f.x + 8 + run * u, f.y - 0.25, 16, 1.5); ctx.restore();
      }
      // Thinking: three small squares, one lit at a time; before the words when there are any.
      if (bb.kind === 'thought' && bb.cloud.x > 0.3) {
        const dx = bb.text ? f.x + padX(bb) : f.x + (f.w - DOTS_W) / 2, cy = f.y + f.h / 2, lit = Math.floor(ag.now * 5) % 3;
        for (let i = 0; i < 3; i++) {
          const on = i === lit;
          ctx.save();
          if (on) { ctx.shadowColor = G.rgba(G.ACC, 0.8); ctx.shadowBlur = 6; } else ctx.globalAlpha *= 0.55;
          ctx.fillStyle = on ? G.ACC : G.MID; ctx.fillRect(Math.round(dx + i * 10), Math.round(cy - 2 - (on ? 1.5 : 0)), 4, 4);
          ctx.restore();
        }
      }
      // Listening: the voice level as thin glowing bars under the transcript, a sweep while it's finished off.
      if (bb.input?.listen) {
        const inp = bb.input, mh = METER * P, x0 = f.x + padX(bb), x1 = f.x + f.w - padX(bb), bot = f.y + f.h - padY(bb);
        const n = Math.max(1, Math.floor((x1 - x0) / 5));
        while (inp.levels.length < n) inp.levels.unshift(0);
        if (inp.levels.length > n) inp.levels.splice(0, inp.levels.length - n);
        ctx.save(); ctx.shadowColor = G.rgba(G.ACC, 0.6); ctx.shadowBlur = 4; ctx.fillStyle = G.ACC;
        for (let i = 0; i < n; i++) {
          let v = inp.levels[i];
          if (inp.processing) v = 0.15 + 0.7 * Math.max(0, Math.sin(ag.now * 9 - i * 0.55)) ** 3;
          const bh = Math.max(2, v * mh);
          ctx.fillRect(x0 + i * 5, bot - bh, 2, bh);
        }
        ctx.restore();
      }
      if (hintH(bb) && bb.pop.x > 0.6) G.typed(ctx, HINT, f.x + padX(bb), f.y + f.h - padY(bb) - HINT_H / 2 + 2, HINT_F, G.DIM);
      // Long text: a thin scrollbar, and a little chevron while there's more below.
      if (bb.overflow && bb.kind === 'speech') {
        const bx = f.x + f.w - 7, top = f.y + padY(bb), len = Math.max(4, f.h - padY(bb) * 2);
        const total = bb.lines.length, frac = bb.rows / total, pos = bb.scroll.x / Math.max(1, total - bb.rows);
        const tl = Math.max(6, len * frac), t0 = top + (len - tl) * clamp(pos, 0, 1);
        ctx.fillStyle = G.rgba(G.ACC, 0.15); ctx.fillRect(bx, top, 2, len);
        ctx.fillStyle = G.ACC; ctx.fillRect(bx, t0, 2, tl);
        if (bb.ended && bb.scroll.x < total - bb.rows - 0.05) {
          const cx = f.x + f.w - 20, cy = f.y + f.h - 7 + (Math.sin(ag.now * 6) > 0 ? 1 : 0);
          ctx.fillStyle = G.HOT;
          for (const [dx, dy] of [[-4, -2], [-2, 0], [0, 2], [2, 0], [4, -2]]) ctx.fillRect(cx + dx - 1, cy + dy - 1, 2, 2);
        }
      }
      ctx.restore();
    };

    // ---- the bubble's words: real type, crisp at any size ----
    const drawText = (ctx, env, bb) => {
      const ph = bb.input && !bb.text;
      const fr = bb.frame;
      if (!fr || (!bb.text && !bb.input)) return;
      const P = k.P, t = T(), dpr = env.dpr || 1, cw = colW(t), lh = CH * t;
      const fade = bb.closing ? clamp(1 - bb.closing / 0.25, 0, 1) : clamp((bb.age - 0.08) / 0.2, 0, 1);
      if (fade <= 0 || bb.pop.x < 0.6) return;
      const ix = fr.x + padX(bb) + dotsDx(bb), iy = fr.y + padY(bb);
      const iw = bb.cols * cw, ih = bb.rows * lh;
      const pw = Math.ceil(iw * dpr) + 2, phh = Math.ceil(ih * dpr) + 2;
      if (tcan.width !== pw || tcan.height !== phh) { tcan.width = pw; tcan.height = phh; }
      tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      tctx.clearRect(0, 0, iw + 2, ih + 2);
      const dim = bb.kind === 'thought' || ph;
      const lines = ph ? wrap(bb.input.placeholder || '', MAX_COLS) : bb.lines;
      const s0 = ph ? 0 : bb.scroll.x, first = Math.max(0, Math.floor(s0)), last = Math.min(lines.length - 1, first + bb.rows);
      const shown = ph ? 1e9 : Math.floor(bb.shown);
      const shownLines = lines.filter((l) => l.start < shown).length;
      const fadeTop = s0 > 0.02, fadeBot = s0 + bb.rows < shownLines - 0.02;
      // Real type, not LED dots: crisp at any size, so a long answer stays easy to read.
      const fpx = fontPx(t), base = bb.kind === 'thought' ? 400 : 500, md = R.md;
      const fonts = new Map();
      const fontFor = (st) => {
        let f = fonts.get(st);
        if (!f) {
          const w = st & (md?.BOLD ?? 0) ? 700 : base, it = st & (md?.ITAL ?? 0) ? 'italic ' : '';
          f = `${it}${w} ${fpx}px "Martian Mono", Menlo, ui-monospace, monospace`; fonts.set(st, f);
        }
        return f;
      };
      let curFont = '';
      tctx.textBaseline = 'middle'; tctx.textAlign = 'left';
      const ink = dim ? css(PAL[L - 2], 0.9) : TEXT_INK, accent = dim ? ink : TEXT_ACCENT;
      for (let li = first; li <= last; li++) {
        const line = lines[li], cy = (li - s0 + 0.5) * lh;
        // Lines scrolling past the top or bottom fade out instead of being cut in half.
        const edge = Math.min(1, fadeTop ? (cy / lh) * 1.2 : 1, fadeBot ? ((ih - cy) / lh) * 1.2 : 1);
        if (edge <= 0.02) continue;
        tctx.globalAlpha = clamp(edge, 0, 1);
        for (let j = 0; j < line.s.length; j++) {
          const idx = line.start + j;
          if (idx >= shown) break;
          if (line.s[j] === ' ') {
            // A link's underline runs on under the spaces between its words.
            if (R.md && (bb.sty?.[idx] ?? 0) & R.md.LINK && (bb.sty?.[idx + 1] ?? 0) & R.md.LINK) { tctx.fillStyle = TEXT_ACCENT; tctx.fillRect(j * cw, cy + lh * 0.36, cw, Math.max(1, t * 0.4)); }
            continue;
          }
          const em = emojiAt(line.s, j);
          const ch = em ? em.cluster : line.s[j];
          // Each new letter lands white, then settles to the text colour (code and links in the accent). It lands
          // in place: a little hop per letter made the line being read shake while it streamed in.
          const st = ph ? 0 : bb.sty?.[idx] ?? 0, f = fontFor(st);
          if (f !== curFont) { tctx.font = f; curFont = f; }
          const age = ph ? 9 : ag.now - (bb.at[idx] ?? 0), x = j * cw + (em ? cw * 0.15 : 0), y = cy;
          const marked = md && st & (md.CODE | md.LINK);
          tctx.fillStyle = age < 0.12 ? '#ffffff' : marked ? accent : ink;
          tctx.fillText(ch, x, y);
          if (md && st & md.LINK) tctx.fillRect(x, cy + lh * 0.36, cw, Math.max(1, t * 0.4));
          if (em) j += em.n - 1;
        }
      }
      tctx.globalAlpha = 1;
      if (bb.input?.focused && !bb.input.listen && Math.floor((ag.now - bb.input.caretAt) * 2.2) % 2 === 0) {
        // caret where the next letter goes (or at the start, over the placeholder)
        let li = 0, col = 0;
        if (bb.text) ({ li, col } = caretAt(bb.lines, bb.input.caret ?? bb.text.length));
        if (col >= bb.cols) col = bb.cols - 1;
        const cy = (li - s0) * lh;
        if (cy > -1 && cy < ih) { tctx.fillStyle = css(HOT); tctx.fillRect(col * cw + 0.5, cy + lh * 0.15, Math.max(1.5, t * 0.8), lh * 0.7); }
      }
      // Clip to the frame as it is this instant: it may still be growing, or shrinking away on close.
      const cx1 = fr.x + fr.w - padX(bb) + 2, cy1 = fr.y + fr.h - padY(bb) - (bb.input?.listen ? (METER + 1) * P : 0) - hintH(bb) + 2;
      const cwid = Math.min(iw + t, cx1 - ix), chgt = Math.min(ih + t, cy1 - iy);
      if (cwid <= t || chgt <= t) return;
      ctx.save();
      ctx.beginPath(); ctx.rect(ix, iy, cwid, chgt); ctx.clip();
      ctx.globalAlpha = fade;
      ctx.drawImage(tcan, 0, 0, pw, phh, ix, iy, pw / dpr, phh / dpr);
      ctx.restore();
    };

    // ---- the task tag under the body: a spinner, what it's doing (dim) and what on (bright), then a tick or a cross ----
    const TAG_VERB = `400 12px ${G.MONO}`, TAG_THING = `500 12px ${G.MONO}`, TAG_H = 30, TAG_MAX = 340;
    // label is the verb ("running"), detail the thing ("npm test"); a label alone shows bright.
    const tagWords = (st) => {
      if (st.words) return st.words;
      const verb = st.detail ? String(st.label ?? '') : '', room = TAG_MAX - 50 - (verb ? G.textW(verb, TAG_VERB) + 7 : 0);
      let thing = String(st.detail || st.label || '');
      if (G.textW(thing, TAG_THING) > room) { while (thing.length > 1 && G.textW(`${thing}…`, TAG_THING) > room) thing = thing.slice(0, -1); thing = `${thing.trimEnd()}…`; }
      return (st.words = { verb, thing });
    };
    const tagBox = (st) => {
      const { verb, thing } = tagWords(st), S = bounds(), below = !ag.b || ag.b.side !== 'below';
      const w = Math.round(36 + (verb ? G.textW(verb, TAG_VERB) + 7 : 0) + G.textW(thing, TAG_THING) + 14);
      const y = below ? m.y + k.R * 1.32 : m.y - k.R * 1.5 - TAG_H;
      return { w, h: TAG_H, x: clamp(m.x - w / 2, S.l + 8, Math.max(S.l + 8, S.r - w - 8)), y: clamp(y, S.t + 8, Math.max(S.t + 8, S.b - TAG_H - 8)) };
    };
    const drawTag = (ctx, st) => {
      const g = tagBox(st), { verb, thing } = tagWords(st), fail = st.status === 'fail';
      const u = clamp(st.age / 0.2, 0, 1), alpha = u * (1 - (st.status ? clamp((st.out - 0.45) / 0.3, 0, 1) : 0));
      if (alpha <= 0) return;
      ctx.save();
      ctx.globalAlpha *= alpha;
      // It lands in three small steps.
      ctx.translate(0, pen.reduced ? 0 : -Math.round((1 - u) * 3) * 3);
      G.chrome(ctx, g.x, g.y, g.w, g.h, { edge: fail ? G.CORAL : G.ACC });
      const sx = g.x + 20, sy = g.y + g.h / 2;
      if (!st.status) {
        const head = Math.floor(ag.now * 14) % 8;
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 - Math.PI / 2, d = (head - i + 8) % 8;
          ctx.fillStyle = d === 0 ? G.HOT : d < 3 ? G.ACC : G.DEEP;
          ctx.fillRect(Math.round(sx + Math.cos(a) * 5) - 1, Math.round(sy + Math.sin(a) * 5) - 1, 2, 2);
        }
        // Its progress along the bottom edge when known, else a light running along it.
        const run = g.w - 32;
        ctx.save(); ctx.shadowColor = G.rgba(G.ACC, 0.8); ctx.shadowBlur = 6; ctx.fillStyle = G.ACC;
        if (st.p != null) ctx.fillRect(g.x + 16, g.y + g.h - 1.5, run * clamp(st.p, 0, 1), 1.5);
        else ctx.fillRect(g.x + 16 + (run - 14) * (pen.reduced ? 0.3 : (ag.now * 0.9) % 1), g.y + g.h - 1.5, 14, 1.5);
        ctx.restore();
      } else if (!fail) {
        ctx.fillStyle = G.ACC;
        for (const [dx, dy] of [[-4, 0], [-3, 1], [-2, 2], [-1, 3], [0, 4], [1, 3], [2, 2], [3, 1], [4, 0], [5, -1], [6, -2]]) ctx.fillRect(sx + dx - 1, sy + dy - 1, 2, 2);
      } else {
        ctx.fillStyle = G.CORAL;
        for (let q = -4; q <= 4; q += 2) { ctx.fillRect(sx + q - 1, sy + q - 1, 2, 2); ctx.fillRect(sx + q - 1, sy - q - 1, 2, 2); }
      }
      let tx = g.x + 36;
      if (verb) tx += G.typed(ctx, verb, tx, sy + 0.5, TAG_VERB, G.DIM, (st.age - 0.08) / 0.25) + 7;
      G.typed(ctx, thing, tx, sy + 0.5, TAG_THING, fail ? G.CORAL : G.TEXT, (st.age - 0.2) / 0.35);
      ctx.restore();
    };

    const hitBubble = (bb, x, y) => bb && !bb.closing && x >= bb.x.x && x <= bb.x.x + bb.w.x && y >= bb.y.x && y <= bb.y.x + bb.h.x;

    return { MAX_COLS, open, close, step, drawBubble, drawText, drawTag, tagBox, hitBubble };
  };
})();
