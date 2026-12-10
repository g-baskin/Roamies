// Agent layer for the sidekick. Speech, question and listening bubbles, the thinking tag and the task tag are drawn in
// the card look (glass.js) over the LED body; talking, thinking and tools drive the pose, face and voice blips.
// API: agent.say(text) / agent.think(text) return handles with append(), end() and a `closed` promise.
// The pieces: agent-type.js (text helpers), agent-motion.js (where it is), agent-bubbles.js (bubbles and the task tag).
(() => {
  const R = window.Roamie;
  const { clamp, lerp } = R;
  const { wrap, deferred } = R.agentType;

  R.agentPlugin = (k) => {
    const { m, face, PAL, L, th, put, setPx } = k;
    // Shared with agent-motion.js and agent-bubbles.js: the open bubble, closing ones, the clock, the screen and the mouth.
    const ag = { b: null, dying: [], now: 0, W: 800, H: 600, mouthT: 0, mouthMode: null, SAFE: R.safe };
    const dying = ag.dying;
    let gestT = 0;
    let tool = null, lastPose = null, lookAt = null, actUntil = 0, typedAt = -9;
    // Context handed to tool performances (agent-tools.js): timing, sounds and the face; the task tag shows the rest.
    const C = {
      k, sq: k.sq, face, S: k.S,
      get P() { return k.P; }, get R() { return k.R; }, get now() { return ag.now; }, get W() { return ag.W; }, get H() { return ag.H; },
      get bx() { return m.x + (lastPose?.ox ?? 0); },
      get by() { return m.y + (lastPose?.oy ?? 0); },
      look: (x, y) => { lookAt = [x, y]; },
    };

    const {
      presence, bounds, station, pen, pickSpot, setStation, besideCursor, fol, tipOff, penEase, penSmooth, penTween, penWait,
      penAt, penFly, penRelease, penDrive, nat, nativeStep, follow, comeToCursor, nextVariant, entrance, visible, stage, spot, ensureShown,
    } = R.agentMotion(k, ag);
    const { MAX_COLS, open, close, step, drawBubble, drawText, drawTag, tagBox, hitBubble } = R.agentBubbles(k, ag, { bounds, fol, pen, station });

    const api = {
      say: (text, opts) => { ensureShown(); return open('speech', text, opts); },
      think: (text, opts = {}) => {
        ensureShown();
        const h = open('thought', text, { ...opts, stream: true });
        if (!opts.quiet) k.S('hmm');
        if (opts.dur) setTimeout(() => { h.end(); }, opts.dur * 1000);
        return h;
      },
      hush: () => { if (ag.b) close(ag.b); },
      // Act out an emote (wave, hype, upset, remind, motivate). Skipped while a tool is on stage.
      act: (name) => { if (tool) return false; ensureShown(); actUntil = ag.now + (k.presence === 'in' ? 4.2 : 3.3); k.startAct(name); return true; },
      show: ({ summoned = false, variant } = {}) => {
        presence.lastActive = ag.now; presence.summoned = summoned;
        if (visible()) { if (summoned) comeToCursor(); return false; }
        const [x, y] = spot();
        return k.appear(variant ?? entrance(), x, y);
      },
      hide: ({ instant = false, variant } = {}) => {
        if (pen.held) penRelease();
        if (ag.b) close(ag.b);
        if (tool) tool.finish(true);
        presence.summoned = false;
        return k.vanish(instant ? null : variant ?? nextVariant(), instant);
      },
      toggle: () => (visible() ? api.hide() : api.show({ summoned: true })),
      // First-run hello: drop in from the menu bar right under the tray icon (x in overlay px) and point up at it.
      intro: (x, text) => {
        // The raised hand (not the body) goes under the icon: the hand reaches HAND_DX radii right of
        // the body, so the body sits that much to the left. Near the right edge it can't, so it shifts
        // and the hand angles over instead.
        const S = bounds(), r = k.R, HAND_DX = 0.35;
        const px = clamp(x - HAND_DX * r, S.l + r * 1.7, S.r - r * 1.7), py = S.t + r * 2.1;
        const reach = clamp((x - px) / r, -1.2, 1.2);
        if (visible()) k.vanish(null, true);
        setStation(px, py);
        presence.summoned = true; presence.lastActive = ag.now;
        k.appear('drop', px, py);
        return api.say(text, { mood: 'happy', point: [reach, -1.75] });
      },
      // The pen, for drawings (ink.js): take() turns it into its cursor and holds it; the tip then only moves where told
      // (move: glide there; trace: draw along points at a hand's pace, onP(u) as it goes; tap: a little press; park:
      // tap or circle on the spot while waiting); release() glides home and grows back to its own size.
      pen: {
        get held() { return pen.held; },
        set speed(v) { pen.speed = clamp(v, 1, 3); },
        get tip() { return pen.tip.slice(); },
        get home() { return pen.home?.slice() ?? null; },
        async take() {
          ensureShown();
          if (ag.b) close(ag.b);
          k.stopAct?.();
          // Coming on screen (it hides when idle): let it land first, so the tip starts where the body really is.
          for (let i = 0; i < 40 && k.presence !== 'shown'; i++) await new Promise((r) => setTimeout(r, 50));
          if (!pen.held) {
            const [ox, oy] = tipOff();
            pen.home = [station.x ?? m.x, station.y ?? m.y]; pen.follow = !!station.byCursor; pen.tip = [m.x - ox, m.y - oy]; pen.held = true;
            presence.summoned = true; fol.on = false; station.moving = station.rush = false; m.drive = penDrive;
          }
          if (k.form !== 'cursor') await k.morph?.('cursor');
        },
        move: (x, y) => penFly(x, y),
        // Straight there this frame (it's dragging something: a card's corner, a part being moved).
        set(x, y) { if (pen.held && !pen.tw.length) { pen.idle = null; pen.tip = [x, y]; } },
        async trace(pts, dur, onP = () => {}) {
          if (!pts?.length) return;
          await penFly(pts[0][0], pts[0][1]); await penWait(0.03);
          await penTween(dur, (u) => { const e = penSmooth(u); pen.tip = penAt(pts, e); onP(e); });
          onP(1); await penWait(0.04);
        },
        async tap(x, y) { await penFly(x, y); k.S('pip'); await penTween(0.16, (u) => { pen.tip = [x, y + Math.sin(u * Math.PI) * 3]; }); },
        // Drift just off a finished mark (down and right of it), so the cursor never covers it.
        rest(x, y) { const [x0, y0] = pen.tip, tx = x + 16, ty = y + 14; return penTween(0.2, (u) => { const e = penEase(u); pen.tip = [lerp(x0, tx, e), lerp(y0, ty, e)]; }); },
        park(kind, x, y) {
          pen.idleAt = ag.now;
          pen.idle = kind === 'tap' ? (t) => [x, y + Math.max(0, Math.sin(t * 4.5)) * 3]
            : kind === 'circle' ? (t) => [x + Math.cos(t * 2.4) * 6, y + Math.sin(t * 2.4) * 4] : null;
        },
        wait: (sec) => penWait(sec),
        async release() {
          if (!pen.held) return;
          pen.idle = null;
          // Back beside the cursor wherever it is now (they may have moved on while it drew), else where it started.
          const [hx, hy] = (presence.ptr && besideCursor(fol.side < 0 ? 'left' : 'right', presence.ptr)) ?? pen.home ?? [m.x, m.y], [ox, oy] = tipOff();
          await penFly(hx - ox, hy - oy);
          if (!pen.held) return;
          penRelease();
          api.place(hx, hy);
          // It was following the cursor before the drawing: carry on, or it treats the cursor as in its way and hops off.
          if (pen.follow && presence.ptr) station.byCursor = presence.ptr.slice();
          presence.lastActive = ag.now;
          if (k.userForm && k.userForm !== k.form) await k.morph?.(k.userForm);
        },
      },
      // Make (x, y) home and move there now, e.g. to restore where the user last left it.
      place: (x, y) => {
        setStation(x, y); m.x = x; m.y = y; m.vx = m.vy = 0; m.mode = 'rest'; m.rest = 1;
        station.moving = false; station.flee = 0; station.quietUntil = ag.now + 1;
      },
      setAuto: (on, idle) => { presence.auto = !!on; if (idle) presence.idle = idle; presence.lastActive = ag.now; },
      get visible() { return visible(); },
      get station() { return { ...station }; },
      // Where it is, or where it's arriving (an entrance can start off to the side).
      get pos() { return k.presence === 'in' && station.x != null ? { x: station.x, y: station.y, r: m.radius } : { x: m.x, y: m.y, r: m.radius }; },
      get presence() { return k.presence; },
      // A listening bubble: live transcript plus a voice meter. set() takes the latest transcript.
      listen: (opts = {}) => {
        comeToCursor();
        ensureShown();
        const h = open('speech', '', { stream: true });
        const bb = ag.b;
        bb.input = { placeholder: opts.placeholder ?? 'Listening…', focused: true, caretAt: ag.now, listen: true, level: 0, target: 0, levels: [], processing: false };
        bb.wait = 0;
        k.S('listen');
        return {
          set(text) {
            let i = 0;
            while (i < text.length && i < bb.text.length && text[i] === bb.text[i]) i++;
            for (let j = i; j < text.length; j++) bb.at[j] = ag.now;
            bb.text = text; bb.sty = null; bb.lines = wrap(text, MAX_COLS); bb.shown = text.length;
            return this;
          },
          level(v) { bb.input.target = clamp(v, 0, 1); return this; },
          processing() { bb.input.processing = true; return this; },
          close() { if (ag.b === bb) close(bb); },
          get open() { return ag.b === bb && !bb.closing; },
          get closed() { return h.closed; },
        };
      },
      // An input bubble: the host feeds it keystrokes with set(); it never times out.
      prompt: (opts = {}) => {
        comeToCursor();
        ensureShown();
        const h = open('speech', '', { stream: true });
        const bb = ag.b;
        bb.input = { placeholder: opts.placeholder ?? '', mask: !!opts.mask, focused: true, caretAt: ag.now, onPress: opts.onPress };
        bb.wait = 0;
        return {
          // caret: where the field's own caret is (it moves with the arrow keys and clicks); the end if not given.
          set(value, caret = value.length) {
            const v = bb.input.mask ? '•'.repeat(value.length) : value;
            bb.input.caret = clamp(caret, 0, v.length);
            const prev = bb.text.length;
            if (v.length > prev) { k.S('key', 0.9 + Math.random() * 0.25); k.sq.kick(1.2); typedAt = ag.now; }
            else if (v.length < prev) k.S('tick');
            bb.text = v; bb.sty = null; bb.lines = wrap(v, MAX_COLS); bb.shown = v.length;
            for (let i = prev; i < v.length; i++) bb.at[i] = ag.now;
            bb.input.caretAt = ag.now;
            return this;
          },
          focus(on) { bb.input.focused = on; bb.input.caretAt = ag.now; return this; },
          close() { if (ag.b === bb) close(bb); },
          get closed() { return h.closed; },
        };
      },
      tool: (name, opts = {}) => {
        const def = R.agentTools?.[name];
        if (!def) throw new Error(`unknown tool ${name}`);
        ensureShown();
        if (tool) tool.finish(true);
        const st = {
          name, def, variant: opts.variant ?? def.variants[0], label: opts.label ?? def.label, detail: opts.detail ?? '',
          age: 0, out: 0, status: null, p: null, d: {}, seed: Math.random() * 999, closed: deferred(),
        };
        st.live = !!opts.live;
        st.finish = (ok = true) => {
          if (st.status) return;
          // Live calls: when the animation reaches its end before the real tool, hold there (spinner keeps going).
          if (st.live && st.real === undefined) { st.parked = true; return; }
          const final = st.live ? st.real && ok : ok;
          st.status = final ? 'ok' : 'fail'; k.S(final ? 'done' : 'error');
        };
        tool = st;
        def.start?.(st, C);
        k.S('toolstart');
        if (opts.dur) setTimeout(() => st.finish(true), opts.dur * 1000);
        const done = (ok = true) => {
          if (!st.live) return st.finish(ok);
          if (st.real !== undefined) return;
          st.real = ok;
          // The terminal plays its own failure beat; every other tool fails on the spot.
          if (!ok && st.name === 'run') { st.variant = 'fail'; return; }
          if (st.parked || !ok) st.finish(ok);
        };
        // target(rect): the real area being worked on (e.g. the window being captured), in overlay px.
        if (opts.rect) { st.target = opts.rect; st.targetName = opts.rectName; }
        return { progress(p) { st.p = p; return this; }, target(rect, name) { st.target = rect; st.targetName = name; st.def.retarget?.(st, C); return this; }, done(ok = true) { done(ok); return this; }, get closed() { return st.closed; }, state: st };
      },
      get busy() { return !!(ag.b || tool); },
      get bubble() { return ag.b; },
    };

    const plugin = {
      api,
      busy: () => !!(ag.b || tool || pen.held),
      // Held as the pen: clicks go through it to the app underneath (it may be parked right on the thing to click).
      ghost: () => pen.held,
      // A bubble is up: emotes keep their gestures but drop icons and particles, so the text stays readable.
      calm: () => !!(ag.b && !ag.b.closing),
      hit: (x, y) => hitBubble(ag.b, x, y),
      press: (x, y) => {
        if (!ag.b) return;
        if (ag.b.input) { ag.b.input.onPress?.(); return; }
        if (ag.b.overflow || ag.b.expanded) { ag.b.expanded = !ag.b.expanded; ag.b.follow = false; ag.b.dwell = 0; k.S('expand'); if (!ag.b.expanded) ag.b.scrollTarget = 0; }
        else close(ag.b);
      },
      wheel: (dy) => {
        if (!ag.b) return;
        ag.b.follow = false; ag.b.dwell = 0;
        ag.b.scrollTarget = (ag.b.scrollTarget ?? 0) + dy / 40;
        if (ag.b.scrollTarget >= ag.b.lines.length - ag.b.rows) ag.b.follow = ag.b.ended ? false : true;
      },
      pose: (dt) => {
        lookAt = null;
        if (ag.now < actUntil && !tool) { lastPose = null; return null; }
        const tp0 = tool ? tool.def.pose(tool, C) : null, tp = tp0 && { ...tp0, arms: 0, tl: undefined, tr: undefined };
        const bp = bubblePose(dt);
        let p = tp ?? bp;
        if (tp && bp && ag.b?.kind === 'speech' && ag.mouthT > 0) p = { ...tp, mouth: bp.mouth };
        if (tool && tool.status && tool.out > 0.35) p = p && { ...p, arms: tool.out > 0.6 ? 0 : p.arms };
        lastPose = p;
        return p;
      },
    };
    function bubblePose(dt) {
      {
        const t = ag.now;
        if (!ag.b) return null;
        if (ag.b.input?.listen) {
          const lv = ag.b.input.level, wig = Math.sin(t * 7) * 0.04 * lv;
          return {
            arms: 1, tr: [0.98 + wig, -0.42 - lv * 0.08], tl: [-0.62, 0.88 + Math.sin(t * 2) * 0.03],
            ox: k.R * 0.05, oy: -lv * k.R * 0.06, mouth: ag.b.input.processing ? 'o' : 'flat', brow: 'raised', mode: 'listen', heard: lv,
          };
        }
        if (ag.b.input) {
          const typing = ag.now - typedAt < 0.35, bob = Math.sin(t * 2.2) * 0.03;
          return { arms: 0.8, tl: [-0.42, 0.95 + bob], tr: [0.42, 0.95 - bob], oy: typing ? -k.R * 0.025 : 0, mouth: typing ? 'o' : 'flat', brow: ag.b.text ? null : 'raised' };
        }
        if (ag.b.kind === 'thought') {
          return {
            arms: 1, tl: [-0.08, 0.5 + Math.sin(t * 2) * 0.03], tr: [0.98, 0.34], ox: Math.sin(t * 1.3) * k.R * 0.04,
            mouth: Math.sin(t * 0.9) > 0.6 ? 'o' : 'flat', brow: 'raised', mode: 'think',
          };
        }
        const talking = ag.b.shown < ag.b.text.length || !!R.voiceOut?.playing();
        gestT += dt * (talking ? 1 : 0.3);
        const g = Math.sin(gestT * 3.1), g2 = Math.sin(gestT * 1.7 + 1);
        const brow = ag.b.mood === 'annoyed' ? 'angry' : ag.b.mood === 'concerned' ? 'raised' : ag.b.mood === 'determined' ? 'determined' : null;
        if (ag.b.point) {
          const bob = Math.sin(t * 5) * 0.06;
          return { arms: 1, tr: [ag.b.point[0], ag.b.point[1] + bob], tl: [-0.9, 0.45], mouth: ag.mouthT > 0 ? ag.mouthMode : 'grin', brow: 'raised', mode: talking ? 'talk' : null };
        }
        return {
          arms: talking ? 1 : 0.4,
          tr: [0.95 + g * 0.08, 0.05 - Math.max(0, g) * 0.35], tl: [-0.98 - g2 * 0.06, 0.25 - Math.max(0, g2) * 0.18],
          // No hop while it talks: the body (and the bubble and cards placed from it) stays level to be read.
          mouth: ag.mouthT > 0 ? ag.mouthMode : ag.b.mood === 'annoyed' ? 'frown' : null, brow, mode: talking ? 'talk' : null,
        };
      }
    }
    const self = {
      ...plugin,
      update: (dt, env) => {
        ag.now += dt; ag.W = env.w; ag.H = env.h; ag.SAFE = env.safe ?? R.safe;
        pen.reduced = !!env.reduced;
        if (pen.held) {
          presence.lastActive = ag.now;
          const tw = pen.tw[0];
          if (tw) {
            tw.t0 ??= ag.now;
            const u = clamp((ag.now - tw.t0) / tw.dur, 0, 1);
            tw.f(u);
            if (u >= 1) { pen.tw.shift(); tw.res(); }
          } else if (pen.idle) pen.tip = pen.idle(ag.now - pen.idleAt);
        }
        // Popping up beside the cursor keeps up with it too, so it never sits still while appearing.
        const popping = k.presence === 'in' && station.byCursor && !pen.held && !m.dragging;
        if (k.presence !== 'shown' && !popping && m.drive && !pen.held) { m.drive = null; fol.on = false; }
        if (k.presence !== 'shown' && (nat.on || nat.ask)) { R.buddy?.hide(); nat.on = false; nat.ask = 0; m.native = false; }
        if (env.mouse?.active || presence.cursor == null) presence.cursor = [env.mouse?.x ?? ag.W / 2, env.mouse?.y ?? ag.H / 2];
        const mx = env.mouse?.x, my = env.mouse?.y;
        presence.ptr = mx != null && mx >= 0 && my >= 0 && mx <= ag.W && my <= ag.H ? [mx, my] : null;
        if (popping) { if (presence.ptr) follow(env, dt); else { m.drive = null; fol.on = false; } }
        const onStage = stage();
        if (presence.auto) {
          const hover = env.mouse?.active && Math.hypot(env.mouse.x - m.x, env.mouse.y - m.y) < k.R * 1.5;
          const busyNow = ag.b || dying.length || tool || pen.held || ag.now < actUntil || m.dragging || m.flung || hover || k.presence === 'in' || R.panel?.working;
          if (busyNow) presence.lastActive = ag.now;
          const idleFor = presence.summoned ? presence.summonIdle : presence.idle;
          if (k.presence === 'shown' && ag.now - presence.lastActive > idleFor) { presence.summoned = false; k.vanish(nextVariant()); }
        }
        if (!onStage) {
          // Bubbles closed by hide() still need to finish dissolving (unseen) so their promises settle.
          for (let i = dying.length - 1; i >= 0; i--) { dying[i].closing += dt; if (dying[i].closing > 0.35) { dying[i].closed.resolve(); dying.splice(i, 1); } }
          return;
        }
        ag.mouthT -= dt;
        if (k.presence === 'shown') {
          if (station.x == null) setStation(m.x, m.y);
          const held = m.dragging || m.flung;
          if (held && !station.held) station.from = [m.x, m.y];
          // Dropped somewhere new: that's home now, and the cursor gets a moment to move off.
          // A plain click (press without moving it) isn't a move.
          if (station.held && !held && station.from && Math.hypot(m.x - station.from[0], m.y - station.from[1]) > k.R * 0.5) {
            setStation(m.x, m.y); station.quietUntil = ag.now + 2.5; station.moving = false;
          }
          station.held = held;
          // Popped up beside the cursor: it goes where the cursor goes (until it's dragged somewhere).
          if (pen.held) { fol.on = false; m.drive = held ? null : penDrive; station.flee = 0; }
          else if (!held && station.byCursor && presence.ptr) { follow(env, dt); station.flee = 0; }
          else { fol.on = false; m.drive = null; }
          nativeStep(dt, self);
          // While drawing, stay put: the user's cursor is supposed to come over here.
          if (!held && env.mouse && !pen.held && !station.byCursor) {
            const cx = env.mouse.x, cy = env.mouse.y, dBody = Math.hypot(cx - m.x, cy - m.y);
            // Pointing right at it or its bubble means "I want this"; hovering around it means "you're in my way".
            const onIt = dBody < m.radius * 1.1 || (ag.b && hitBubble(ag.b, cx, cy));
            const pad = k.R * 0.7;
            const nearBubble = ag.b && !ag.b.closing && cx > ag.b.x.x - pad && cx < ag.b.x.x + ag.b.w.x + pad && cy > ag.b.y.x - pad && cy < ag.b.y.x + ag.b.h.x + pad;
            const near = dBody < k.R * 3 || nearBubble;
            // Popped up beside the cursor for a request: stay there while it's talking, listening or working.
            const engaged = station.byCursor && ((ag.b && !ag.b.closing) || tool);
            station.flee = near && !onIt && !engaged && ag.now > station.quietUntil ? station.flee + dt : Math.max(0, station.flee - dt * 2);
            if (station.flee > 0.45 && !station.moving) {
              const [x, y] = pickSpot(cx, cy, m.x, m.y);
              k.stopAct?.(); setStation(x, y); m.goTo(x, y);
              station.moving = true; station.flee = 0; k.S('hop'); k.sq.kick(4);
            }
          }
          if (station.moving && Math.hypot(m.x - station.x, m.y - station.y) < k.R * 0.4) { station.moving = station.rush = false; m.mode = 'rest'; m.rest = 0.6; }
        }
        // Called over to the cursor: get there in well under a second, even from across the screen.
        m.speedMul = station.rush ? 7 : station.moving ? 2.6 : ag.b ? (ag.b.kind === 'thought' ? 0.15 : 0.35) : 1;
        if (ag.b?.input?.listen) {
          const inp = ag.b.input;
          inp.level = R.damp(inp.level, inp.target, inp.target > inp.level ? 30 : 8, dt);
          inp.target *= Math.exp(-dt * 3);
          inp.acc = (inp.acc ?? 0) + dt;
          if (inp.acc > 0.045) { inp.acc = 0; inp.levels.push(inp.level); }
        }
        // The research card is filling up: glance over at it now and then while following the cursor.
        const card = !ag.b && !tool ? R.panel?.center : null;
        if (card && R.panel.working && Math.sin(ag.now * 0.9) > 0.2) {
          const dx = card.x - m.x, dy = card.y - m.y, dd = Math.hypot(dx, dy) || 1;
          face.lookX = R.damp(face.lookX, (dx / dd) * 0.9, 6, dt); face.lookY = R.damp(face.lookY, (dy / dd) * 0.9, 6, dt);
        }
        if (ag.b) {
          ag.b.hover = env.mouse.active && hitBubble(ag.b, env.mouse.x, env.mouse.y);
          step(ag.b, dt, env);
          if (ag.b?.input?.listen && !tool) { face.lookX = R.damp(face.lookX, 0.25, 6, dt); face.lookY = R.damp(face.lookY, 0.05, 6, dt); }
          else if (ag.b && (ag.b.kind === 'thought' || ag.b.input) && !tool) { face.lookX = R.damp(face.lookX, clamp((ag.b.x.x + ag.b.w.x / 2 - m.x) / 160, -0.9, 0.9), 6, dt); face.lookY = R.damp(face.lookY, ag.b.below ? 0.8 : -0.85, 6, dt); }
        }
        if (tool) {
          tool.age += dt;
          tool.def.update?.(tool, C, dt);
          if (tool.status) { tool.out += dt; if (tool.out > 0.9) { tool.closed.resolve(); tool = null; } }
        }
        if (lookAt) {
          const dx = lookAt[0] - m.x, dy = lookAt[1] - m.y, dd = Math.hypot(dx, dy) || 1, s = Math.min(1, dd / 120);
          face.lookX = R.damp(face.lookX, (dx / dd) * s, 9, dt); face.lookY = R.damp(face.lookY, (dy / dd) * s, 9, dt);
        }
        for (let i = dying.length - 1; i >= 0; i--) {
          step(dying[i], dt, env);
          if (dying[i].closing > 0.35) { dying[i].closed.resolve(); dying.splice(i, 1); }
        }
      },
      gridOver: () => {},
      // The area drawn off the grid (bubbles, their tails, the task tag), so the patch on screen covers it.
      extent: () => {
        if (!stage()) return null;
        let e = null;
        const add = (x0, y0, x1, y1) => { e = e ? [Math.min(e[0], x0), Math.min(e[1], y0), Math.max(e[2], x1), Math.max(e[3], y1)] : [x0, y0, x1, y1]; };
        for (const bb of [ag.b, ...dying]) if (bb) { add(bb.x.x - 8, bb.y.x - 8, bb.x.x + bb.w.x * 1.08 + 8, bb.y.x + bb.h.x * 1.08 + 8); add(bb.tail.x.x - 8, bb.tail.y.x - 8, bb.tail.x.x + 8, bb.tail.y.x + 8); }
        if (tool) { const g = tagBox(tool); add(g.x, g.y - 10, g.x + g.w, g.y + g.h); }
        return e;
      },
      // The body is drawn snapped to its grid cell while it follows (10-dither.js): bubbles riding with it move too.
      shift: (dx, dy) => {
        for (const bb of [ag.b, ...dying]) {
          if (!bb) continue;
          bb.x.x += dx; bb.y.x += dy; bb.tail.x.x += dx; bb.tail.y.x += dy;
          if (bb.mx != null) { bb.mx += dx; bb.my += dy; }
          if (bb.ax != null) { bb.ax += dx; bb.ay += dy; }
        }
      },
      // Nothing drawn outside the LED grid this frame, so the grid alone decides whether the picture changed.
      quiet: () => !ag.b && !dying.length && !tool,
      over: (ctx, env) => {
        if (!stage()) return;
        for (const bb of dying) { drawBubble(ctx, bb); drawText(ctx, env, bb); }
        if (ag.b) { drawBubble(ctx, ag.b); drawText(ctx, env, ag.b); }
        if (tool) drawTag(ctx, tool);
      },
    };
    return self;
  };
})();
