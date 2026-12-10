// Where the Sidekick is (agent.js): showing and hiding, its home spot and getting out of the cursor's way, following
// the cursor, the native follower (buddy.swift) and the pen it turns into for drawings.
// Roamie.agentMotion(kit, ag): ag is the agent's shared state (the open bubble, the clock, the screen size and edges).
(() => {
  const R = window.Roamie;
  const { clamp, lerp } = R;

  R.agentMotion = (k, ag) => {
    const { m } = k;
    // Presence: in auto mode the sidekick hides when idle and comes back for anything it has to do.
    const ORDER = ['materialize', 'crt', 'drop'];
    const forcedVariant = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('enter') : null;
    // ptr: the real cursor whenever it's on this screen (even when it hasn't moved for a while), else null.
    const presence = { auto: false, idle: 3, summonIdle: 9, lastActive: 0, summoned: false, cursor: null, ptr: null, n: 0 };
    // The visible screen: overlay minus menu bar / Dock / taskbar.
    const bounds = () => ({ l: ag.SAFE.left, t: ag.SAFE.top, r: ag.W - ag.SAFE.right, b: ag.H - ag.SAFE.bottom });

    // Station: the sidekick keeps a home spot and idles around it. When the cursor works nearby it
    // scoots to the closest spot that's clear of the cursor; dropping it somewhere makes that home.
    // byCursor: the cursor position it popped up beside, while it's still there for that request.
    const station = { x: null, y: null, flee: 0, moving: false, quietUntil: 0, held: false, byCursor: null };
    // The pen: while a drawing holds it, the Sidekick is its cursor form and goes only where the drawing moves its
    // tip (no station, following, fleeing, idle acts or native follower). tip: the arrow's tip, in overlay px.
    // home: where it was when taken, to go back to when the cursor isn't on this screen. tw: running moves (resolved on the agent's clock). idle: a
    // little motion while parked on a control (tapping, circling).
    // speed: above 1 when a drawing has fallen behind its voice and is catching up.
    const pen = { held: false, tip: [0, 0], home: null, follow: false, tw: [], idle: null, idleAt: 0, reduced: false, v: [0, 0], speed: 1 };
    const AVOID = () => k.R * 5;
    const spotOK = (x, y) => {
      const S = bounds(), r = k.R;
      return x >= S.l + r * 1.6 && x <= S.r - r * 1.6 && y >= S.t + r * 1.8 && y <= S.b - r * 1.5;
    };
    const pickSpot = (cx, cy, fromX, fromY) => {
      const S = bounds(), r = k.R, c = [];
      const xs = [S.l + r * 2.4, (S.l + S.r) / 2, S.r - r * 2.4], ys = [S.t + r * 2.4, (S.t + S.b) / 2, S.b - r * 1.9];
      for (const x of xs) for (const y of ys) if (x !== xs[1] || y !== ys[1]) c.push([x, y]);
      if (fromX != null) for (const rr of [3.5, 5, 7]) for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; c.push([fromX + Math.cos(a) * rr * r, fromY + Math.sin(a) * rr * r]); }
      // Never onto a card or button a drawing left on screen (ink.js), where it would cover what it just drew.
      const onInk = (x, y) => !!R.inkHit && [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]].some(([dx, dy]) => R.inkHit(x + dx * r * 1.2, y + dy * r * 1.2));
      const usable = c.filter(([x, y]) => spotOK(x, y) && !onInk(x, y));
      const clear = usable.filter(([x, y]) => cx == null || Math.hypot(x - cx, y - cy) >= AVOID());
      // Shortest trip from where it is; the very first spot prefers the bottom-right corner.
      const ref = fromX != null ? [fromX, fromY] : [S.r, S.b];
      if (clear.length) return clear.sort((p, q) => Math.hypot(p[0] - ref[0], p[1] - ref[1]) - Math.hypot(q[0] - ref[0], q[1] - ref[1]))[0];
      if (usable.length && cx != null) return usable.sort((p, q) => Math.hypot(q[0] - cx, q[1] - cy) - Math.hypot(p[0] - cx, p[1] - cy))[0];
      // Nowhere better (cards fill the free space): stay where it is rather than jump to the middle of the screen.
      if (fromX != null && spotOK(fromX, fromY)) return [fromX, fromY];
      return [(S.l + S.r) / 2, (S.t + S.b) / 2];
    };
    const setStation = (x, y, byCursor = null) => { station.x = x; station.y = y; station.byCursor = byCursor; m.anchor = { x, y, r: k.R * 0.35 }; };
    // Pop up right beside the cursor, like a buddy at your elbow: to its right and a little below the tip
    // (the arrow's body points down-right), else its left, else above or below. Bubbles then open on the
    // side away from the cursor, so whatever it's pointing at stays visible.
    const besideCursor = (side = 'right', at = presence.ptr) => {
      const p = at;
      if (!p) return null;
      const [cx, cy] = p, rad = m.radius, gx = rad + 22;
      const R0 = [[cx + gx, cy + rad * 0.45], [cx + gx, cy - rad * 0.9]], L0 = [[cx - gx, cy + rad * 0.45], [cx - gx, cy - rad * 0.9]];
      const c = [...(side === 'left' ? [L0[0], R0[0], L0[1], R0[1]] : [R0[0], L0[0], R0[1], L0[1]]), [cx + 10, cy + rad + 34], [cx, cy - rad - 18]];
      const ok = c.find(([x, y]) => spotOK(x, y));
      if (ok) return ok;
      const S = bounds(), r = k.R;
      return [clamp(c[0][0], S.l + r * 1.6, S.r - r * 1.6), clamp(c[0][1], S.t + r * 1.8, S.b - r * 1.5)];
    };
    // Following the cursor (after popping up beside it): every display frame it
    // aims at the cursor plus an offset and gets there through a stiff, critically damped spring, which rounds off
    // sudden flicks without wobbling. A slow, deliberate move onto it (or its bubble) holds it still.
    // side: which side of the cursor it keeps (1 right, -1 left): chosen when it
    // appears, kept through pauses (reaching for its bubble) and only swapped at a screen edge. keep: it's been
    // chosen for this appearance.
    const fol = { on: false, ox: 0, oy: 0, side: 1, keep: false, high: false, hold: 0, reach: 0, rest: 0, x: 0, y: 0, vx: 0, vy: 0 };
    const FOLLOW_W = 90;
    // The follow rules, shared with the native follower (buddy.swift) so a handover lands in the same place.
    const folRules = () => {
      const rr = m.radius, r = k.R;
      return { gx: rr + 22, room: r * 1.6, low: rr * 0.45, highY: -rr * 0.9, bot: r * 1.5, pad: rr * 0.6 };
    };
    const followHold = (p) => {
      const sp = Math.hypot(env0.mouse.vx ?? 0, env0.mouse.vy ?? 0);
      // Only the bubble counts, not the body: it sits right beside the cursor, so heading its way is just moving
      // the cursor, and holding still for that let the cursor slide past it (it then seemed to swap sides).
      const open = ag.b && !ag.b.closing;
      const x0 = open ? ag.b.x.x : 0, x1 = open ? ag.b.x.x + ag.b.w.x : 0, y0 = open ? ag.b.y.x : 0, y1 = open ? ag.b.y.x + ag.b.h.x : 0;
      const nx = open ? clamp(p[0], x0, x1) - p[0] : 1e4, ny = open ? clamp(p[1], y0, y1) - p[1] : 0, dz = Math.hypot(nx, ny);
      const typing = ag.b?.input && !ag.b.input.listen;
      // Reaching for a reply bubble: a slow, steady move towards it for a moment, or resting on it.
      // Thinking bubbles have nothing to click, so they never hold it.
      const toward = dz > 0 ? ((env0.mouse.vx ?? 0) * nx + (env0.mouse.vy ?? 0) * ny) / dz : 0;
      const something = (ag.b && !ag.b.closing && ag.b.kind !== 'thought' && !ag.b.input?.listen);
      fol.reach = something && dz < 100 && toward > 40 && sp < 320 ? fol.reach + env0.dt : Math.max(0, fol.reach - env0.dt * 2);
      // Resting on it for a moment (not just passing over it after a fast flick).
      fol.rest = something && dz === 0 && sp < 200 ? fol.rest + env0.dt : 0;
      const onIt = fol.rest > 0.2;
      return fol.reach > 0.15 || onIt || typing || R.panelHit?.(p[0], p[1]);
    };
    const env0 = { mouse: {}, dt: 0 };
    // From the tip to the body point: the cursor form's arrow tip sits up and left of it. The same offset in every form,
    // so the body doesn't jump when it turns into the cursor while held.
    const tipOff = () => k.tip ?? [0, 0];
    const penEase = (u) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
    // A hand's pace: a gentle start and finish, steady in between.
    const penSmooth = (u) => { const a = 0.18; return u < a ? (u * u) / (2 * a * (1 - a)) : u > 1 - a ? 1 - ((1 - u) ** 2) / (2 * a * (1 - a)) : (u - a / 2) / (1 - a); };
    const penTween = (dur, f) => new Promise((res) => {
      // Not held (hidden with Esc, say): nothing moves it, so a move finishes at once instead of never.
      if (pen.reduced || dur <= 0 || !pen.held) { f(1); res(); return; }
      pen.tw.push({ t0: null, dur: dur / pen.speed, f, res });
    });
    const penWait = (sec) => penTween(sec, () => {});
    const penAt = (pts, u) => {
      const f = clamp(u, 0, 1) * (pts.length - 1), i = Math.floor(f), q = f - i, a = pts[i], c = pts[Math.min(i + 1, pts.length - 1)];
      return [lerp(a[0], c[0], q), lerp(a[1], c[1], q)];
    };
    // Travel: one smooth glide that speeds up and settles, curving a little like a wrist, never a snap.
    const penFly = (x, y) => {
      pen.idle = null;
      const [x0, y0] = pen.tip, d = Math.hypot(x - x0, y - y0);
      if (d < 2) return Promise.resolve();
      const dur = clamp(0.16 + d / 2600, 0.18, 0.5), c = [(x0 + x) / 2 - (y - y0) * 0.1, (y0 + y) / 2 + (x - x0) * 0.08];
      return penTween(dur, (u) => { const e = penEase(u); pen.tip = [(1 - e) ** 2 * x0 + 2 * (1 - e) * e * c[0] + e * e * x, (1 - e) ** 2 * y0 + 2 * (1 - e) * e * c[1] + e * e * y]; });
    };
    const penRelease = () => { pen.held = false; pen.idle = null; for (const t of pen.tw) t.res(); pen.tw = []; if (m.drive === penDrive) m.drive = null; };
    const penDrive = (dt) => {
      const [ox, oy] = tipOff(), x = pen.tip[0] + ox, y = pen.tip[1] + oy;
      if (dt > 0) { m.vx = (x - m.x) / dt; m.vy = (y - m.y) / dt; }
      m.x = x; m.y = y; m.tx = x; m.ty = y; m.mode = 'rest'; m.rest = 1;
    };
    const drive = (dt, env) => {
      const p = [env.mouse.x, env.mouse.y], S = bounds(), F = folRules();
      if (!fol.on) {
        fol.on = true; fol.ox = m.x - p[0]; fol.oy = m.y - p[1];
        // Starting again after a pause: back to the side it had, not whichever side the cursor left it on.
        if (!fol.keep) { fol.side = fol.ox < 0 ? -1 : 1; fol.keep = true; }
        fol.x = m.x; fol.y = m.y; fol.vx = fol.vy = 0;
      }
      // Side: stays put until that side runs out of screen, so fast moves never flip it back and forth.
      if (fol.side > 0 && p[0] + F.gx > S.r - F.room) fol.side = -1;
      else if (fol.side < 0 && p[0] - F.gx < S.l + F.room) fol.side = 1;
      if (!fol.high && p[1] + F.low > S.b - F.bot) fol.high = true;
      else if (fol.high && p[1] + F.low < S.b - F.bot - 40) fol.high = false;
      const tx = fol.side * F.gx, ty = fol.high ? F.highY : F.low;
      const k1 = 1 - Math.exp(-dt / 0.07);
      fol.ox += (tx - fol.ox) * k1; fol.oy += (ty - fol.oy) * k1;
      const gx2 = clamp(p[0] + fol.ox, S.l + F.pad, S.r - F.pad), gy2 = clamp(p[1] + fol.oy, S.t + F.pad, S.b - F.pad);
      // Exact critically damped step, so it's stable at any frame time.
      const e = Math.exp(-FOLLOW_W * dt);
      const sx = fol.x - gx2, tvx = (fol.vx + FOLLOW_W * sx) * dt;
      fol.vx = (fol.vx - FOLLOW_W * tvx) * e; fol.x = gx2 + (sx + tvx) * e;
      const sy = fol.y - gy2, tvy = (fol.vy + FOLLOW_W * sy) * dt;
      fol.vy = (fol.vy - FOLLOW_W * tvy) * e; fol.y = gy2 + (sy + tvy) * e;
      m.vx = fol.vx; m.vy = fol.vy;
      m.x = fol.x; m.y = fol.y; m.tx = gx2; m.ty = gy2; m.mode = 'rest'; m.rest = 1;
    };
    // macOS: while it only follows the cursor in its cursor form (nothing open, nothing playing), the voice helper
    // draws it on the display's clock (buddy.swift) and this page stops repainting. Anything else takes it back at once;
    // until the helper says it's drawing, the page keeps drawing too, so there's never a gap.
    const nat = { on: false, ask: 0, askAt: 0, ok: 0, back: 0, n: 0 };
    const onBuddy = (e) => {
      if (e.state === 'shown' && nat.ask && e.id === nat.ask) { nat.on = true; nat.ask = 0; m.native = true; }
      else if (e.state === 'gone') { nat.on = false; nat.ask = 0; m.native = false; nat.back = ag.now + 5; }
      // Hidden without being asked (the page always lets go first when it asks): draw it here again.
      else if (e.state === 'hidden' && nat.on) { nat.on = false; m.native = false; nat.back = ag.now + 1; }
    };
    const nativeStep = (dt, self) => {
      const B = R.buddy;
      if (!B) return;
      if (B.onEvent !== onBuddy) B.onEvent = onBuddy;
      const ok = B.available() && k.form === 'cursor' && k.presence === 'shown' && !!m.drive && !pen.held && !station.moving
        && !!self.quiet?.() && !!k.calmBody?.();
      nat.ok = ok ? nat.ok + dt : 0;
      if (!ok) {
        if (nat.on || nat.ask) { B.hide(); nat.on = false; nat.ask = 0; m.native = false; }
        return;
      }
      if (nat.on) return;
      if (nat.ask) {
        // No word back: draw it here, and leave the helper alone for a while.
        if (ag.now - nat.askAt > 0.8) { B.hide(); nat.ask = 0; nat.back = ag.now + 10; }
        return;
      }
      if (nat.ok < 0.15 || ag.now < nat.back) return;
      const img = k.sprite?.();
      if (!img) return;
      nat.ask = ++nat.n; nat.askAt = ag.now;
      B.show({ id: nat.ask, x: m.x, y: m.y, vx: m.vx, vy: m.vy, ox: fol.ox, oy: fol.oy, side: fol.side, high: fol.high, ...folRules(), ...bounds(), img });
    };
    const follow = (env, dt) => {
      const p = presence.ptr;
      env0.mouse = env.mouse; env0.dt = dt;
      if (followHold(p)) fol.hold = ag.now + 0.2;
      if (ag.now < fol.hold) { fol.on = false; m.drive = null; return; }
      m.drive = drive;
      setStation(m.x, m.y, p.slice());
      station.moving = station.rush = false;
    };

    // A new request (talking, typing, summoning): come over to the cursor if it's somewhere else now.
    const comeToCursor = () => {
      const p = presence.ptr;
      if (!p || !visible() || pen.held || m.dragging || m.flung) return;
      if (station.byCursor && Math.hypot(p[0] - station.byCursor[0], p[1] - station.byCursor[1]) < k.R * 2.5) return;
      const [x, y] = besideCursor(fol.keep && fol.side < 0 ? 'left' : 'right');
      setStation(x, y, p.slice()); m.goTo(x, y);
      station.moving = true; station.rush = true; station.flee = 0; station.quietUntil = ag.now + 4;
    };
    const nextVariant = () => (ORDER.includes(forcedVariant) ? forcedVariant : ORDER[presence.n++ % ORDER.length]);
    // Popping up at the cursor: in place (materialize or crt), never dropping in from the top of the screen.
    const entrance = () => { let v = nextVariant(); if (v === 'drop' && station.byCursor && !forcedVariant) v = nextVariant(); return v; };
    const visible = () => k.presence === 'shown' || k.presence === 'in';
    // Bubbles and tools wait until the body has (nearly) arrived.
    const stage = () => k.presence === 'shown' || (k.presence === 'in' && k.presU > 0.72);
    // Appear beside the cursor. With the cursor on another screen: at home, unless the cursor is there
    // now, then at the nearest spot that's clear of it.
    const spot = () => {
      const near = besideCursor();
      if (near) { setStation(near[0], near[1], presence.ptr.slice()); station.quietUntil = ag.now + 4; return near; }
      const [cx, cy] = presence.cursor ?? [null, null];
      const clearOf = (x, y) => cx == null || Math.hypot(x - cx, y - cy) >= AVOID();
      if (station.x != null && spotOK(station.x, station.y) && clearOf(station.x, station.y)) return [station.x, station.y];
      const p = pickSpot(cx, cy, station.x, station.y);
      setStation(p[0], p[1]);
      return p;
    };
    const ensureShown = () => {
      presence.lastActive = ag.now;
      if (visible()) return;
      fol.keep = false; // a new appearance picks its side afresh
      const [x, y] = spot();
      k.appear(entrance(), x, y);
    };

    return {
      presence, bounds, station, pen, pickSpot, setStation, besideCursor, fol, tipOff, penEase, penSmooth, penTween, penWait,
      penAt, penFly, penRelease, penDrive, nat, nativeStep, follow, comeToCursor, nextVariant, entrance, visible, stage, spot, ensureShown,
    };
  };
})();
