// Chests: pick the changes, try the lock, and watch the frames travel through the simulated network.
import { S, persist } from './app.ts';
import { h, clear, toast, openPanel, closePanel, button } from './dom.ts';
import { C, rgba } from './gfx.ts';
import { chest, evaluate, applied, solve, difficulty } from '../core/puzzles/chests.ts';
import type { ChestPuzzle, Run, Verdict } from '../core/puzzles/chests.ts';
import type { NetSpec } from '../core/net/sim.ts';
import { openChestReward } from '../core/game/progress.ts';

const VLAN_COLORS: Record<string, string> = { '10': '#22e3ff', '20': '#ff2bd6', '30': '#ffb020', '40': '#a6ff3d', '99': '#9d6bff' };
const tagColor = (tag: string) => (tag === '--' ? '#f2f7ff' : VLAN_COLORS[tag.slice(1)] ?? '#9d6bff');

interface TraceEv { t: number; dev: string; kind: string; port: number; tag: string; body: string; reason: string; text: string }

function parseTrace(trace: string[]): TraceEv[] {
  const out: TraceEv[] = [];
  for (const line of trace) {
    const m = /^(\d+) (\S+) (tx|rx|drop|learn|age|ok|fail) ?(.*)$/.exec(line);
    if (!m) continue;
    const ev: TraceEv = { t: Number(m[1]), dev: m[2], kind: m[3], port: -1, tag: '--', body: '', reason: '', text: line.replace(/^\d+ /, '') };
    if (ev.kind === 'tx' || ev.kind === 'rx' || ev.kind === 'drop') {
      const f = /^p(\d+) \S+>\S+ (\S+) (.*?)(?: : (\S+))?$/.exec(m[4]);
      if (f) { ev.port = Number(f[1]); ev.tag = f[2]; ev.body = f[3]; ev.reason = f[4] ?? ''; }
    }
    out.push(ev);
  }
  return out;
}

interface View { spec: NetSpec; run: Run | null; events: TraceEv[]; t: number; t0: number; t1: number; playing: boolean; rate: number }

function drawNet(canvas: HTMLCanvasElement, p: ChestPuzzle, v: View) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = canvas.clientWidth || 560, Hh = canvas.clientHeight || 340;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(Hh * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(Hh * dpr); }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, Hh);
  const spec = v.spec;
  const ids = Object.keys(p.layout);
  const xs = ids.map((i) => p.layout[i][0] / 10), ys = ids.map((i) => p.layout[i][1] / 10);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const padX = 74, padTop = 46, padBot = 62;
  const sc = Math.min((W - padX * 2) / Math.max(0.5, maxX - minX), (Hh - padTop - padBot) / Math.max(0.5, maxY - minY), 150);
  const ox = (W - (maxX - minX) * sc) / 2 - minX * sc, oy = padTop + (Hh - padTop - padBot - (maxY - minY) * sc) / 2 - minY * sc;
  const pos = (id: string) => { const q = p.layout[id] ?? [0, 0]; return { x: ox + (q[0] / 10) * sc, y: oy + (q[1] / 10) * sc }; };
  const font = (px: number, bold = false) => { ctx.font = `${bold ? '700' : '500'} ${px}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`; };
  const text = (s: string, x: number, y: number, col: string, px = 10, align: CanvasTextAlign = 'center', bold = false) => {
    font(px, bold); ctx.textBaseline = 'middle';
    // keep every label inside the picture
    const wd = ctx.measureText(s).width;
    const left = align === 'center' ? x - wd / 2 : align === 'right' ? x - wd : x;
    x += left < 4 ? 4 - left : left + wd > W - 4 ? W - 4 - (left + wd) : 0;
    ctx.textAlign = align;
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(5,8,14,0.9)'; ctx.strokeText(s, x, y);
    ctx.fillStyle = col; ctx.fillText(s, x, y);
  };
  const isSwitch = (id: string) => spec.switches.some((s) => s.id === id);

  // each cable, with what each end carries; parallel cables are drawn side by side
  const ends: { key: string; ax: number; ay: number; bx: number; by: number }[] = [];
  spec.links.forEach((l, i) => {
    const a = pos(l.a), b = pos(l.b);
    const same = spec.links.filter((q) => (q.a === l.a && q.b === l.b) || (q.a === l.b && q.b === l.a));
    const k = same.indexOf(l);
    const off = same.length > 1 ? (k - (same.length - 1) / 2) * 16 : 0;
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.max(1, Math.hypot(dx, dy));
    const nx = (-dy / len) * off, ny = (dx / len) * off;
    const ax = a.x + nx, ay = a.y + ny, bx = b.x + nx, by = b.y + ny;
    ends.push({ key: `${l.a}:${l.ap}`, ax, ay, bx, by }, { key: `${l.b}:${l.bp}`, ax: bx, ay: by, bx: ax, by: ay });
    ctx.strokeStyle = rgba(C.cyan, 0.5); ctx.lineWidth = 1.6; ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    const end = (dev: string, port: number, x0: number, y0: number, x1: number, y1: number, second: boolean) => {
      const sw = spec.switches.find((s) => s.id === dev);
      if (!sw) return;
      const ps = sw.ports[port];
      const lab = !ps ? `p${port}` : ps.mode === 'access' ? `p${port} v${ps.vlan}` : `p${port} T:${ps.allowed.join(',')}${ps.native !== 1 ? ` n${ps.native}` : ''}`;
      // sit just outside the switch's box, along the cable
      const len2 = Math.max(1, Math.hypot(x1 - x0, y1 - y0));
      const ux = (x1 - x0) / len2, uy = (y1 - y0) / len2;
      const reach = Math.min(len2 * 0.46, Math.abs(ux) > 0.5 ? 66 : 34);
      // the two ends of one cable write on opposite sides of it, so short cables stay readable
      const kx = x0 + ux * reach + (Math.abs(ux) > 0.5 ? 0 : second ? 34 : -34), ky = y0 + uy * reach + (Math.abs(ux) > 0.5 ? (second ? 10 : -10) : 0);
      const blocked = v.run?.ports.find((q) => q.sw === dev && q.port === port && q.state === 'blocking');
      if (blocked) {
        ctx.strokeStyle = C.red; ctx.lineWidth = 2.4; ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + (x1 - x0) * 0.5, y0 + (y1 - y0) * 0.5); ctx.stroke(); ctx.setLineDash([]);
        text('✕ blocked', x0 + ux * len2 * 0.5, y0 + uy * len2 * 0.5 + (Math.abs(ux) > 0.5 ? 22 : 0), C.red, 9.5, 'center', true);
      }
      const col = ps && ps.mode === 'access' ? VLAN_COLORS[String(ps.vlan)] ?? '#cfe3ff' : '#cfe3ff';
      text(lab, kx, ky, col, 9.5);
    };
    end(l.a, l.ap, ax, ay, bx, by, false);
    end(l.b, l.bp, bx, by, ax, ay, isSwitch(l.a));
    void i;
  });

  // devices
  for (const s of spec.switches) {
    const q = pos(s.id);
    const col = s.stp ? C.lime : C.amber;
    ctx.fillStyle = '#0a1322'; ctx.strokeStyle = col; ctx.lineWidth = 1.6;
    ctx.shadowColor = col; ctx.shadowBlur = 10;
    ctx.beginPath(); ctx.roundRect(q.x - 36, q.y - 19, 72, 38, 6); ctx.fill(); ctx.stroke();
    ctx.shadowBlur = 0;
    text(s.id, q.x, q.y - 7, '#fff', 12, 'center', true);
    text(`STP ${s.stp ? 'on' : 'off'}${s.priority !== 32768 ? ' · ' + s.priority : ''}`, q.x, q.y + 8, col, 9);
    let ly = q.y + 30;
    if (v.run && s.stp && v.run.roots[s.id] === s.id) { text('♛ root', q.x, q.y - 29, C.amber, 10, 'center', true); }
    for (const st of s.statics ?? []) { text(`static ${st.mac} → p${st.port}`, q.x, ly, C.amber, 9); ly += 12; }
  }
  for (const r of spec.routers) {
    const q = pos(r.id);
    ctx.fillStyle = '#140a1e'; ctx.strokeStyle = C.magenta; ctx.lineWidth = 1.6; ctx.shadowColor = C.magenta; ctx.shadowBlur = 10;
    ctx.beginPath(); ctx.arc(q.x, q.y, 21, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.shadowBlur = 0;
    text(r.id, q.x, q.y, '#fff', 12, 'center', true);
    let ly = q.y + 32;
    const side = q.x < W / 2 ? -1 : 1;
    for (const f of r.ifaces) { text(`${f.vlan === null ? 'p' + f.port : 'v' + f.vlan} ${f.ip.split('/')[0]}`, q.x + side * 30, ly - 50, '#e8c6ff', 9, side < 0 ? 'right' : 'left'); ly += 12; }
    let ry = q.y + 32;
    for (const rt of r.routes ?? []) { text(`route ${rt.net} via ${rt.via}`, q.x, ry, C.amber, 9); ry += 12; }
  }
  const mainHostMacs = spec.hosts.map((x) => x.mac);
  const dupMac = (m: string) => mainHostMacs.filter((x) => x === m).length > 1;
  for (const hst of spec.hosts) {
    const q = pos(hst.id);
    ctx.fillStyle = '#0d1424'; ctx.strokeStyle = '#e6eeff'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.roundRect(q.x - 13, q.y - 13, 26, 26, 4); ctx.fill(); ctx.stroke();
    text(hst.id, q.x, q.y, '#fff', 13, 'center', true);
    const left = q.x < W / 2;
    const tx = q.x + (left ? -18 : 18), al: CanvasTextAlign = left ? 'right' : 'left';
    text(hst.ip.split('/')[0], tx, q.y - 6, '#cfe3ff', 9, al);
    text(hst.mac, tx, q.y + 6, dupMac(hst.mac) ? C.red : C.mute, 9, al);
    if (hst.gw) text(`gw ${hst.gw}`, tx, q.y + 18, C.mute, 9, al);
  }

  // frames in flight
  if (v.run) {
    for (const e of v.events) {
      const dt = v.t - e.t;
      if (e.kind === 'tx' && dt >= 0 && dt < 1) {
        const en = ends.find((q) => q.key === `${e.dev}:${e.port}`);
        if (!en) continue;
        const x = en.ax + (en.bx - en.ax) * dt, y = en.ay + (en.by - en.ay) * dt;
        const col = tagColor(e.tag);
        ctx.shadowColor = col; ctx.shadowBlur = 12; ctx.fillStyle = col;
        ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
        text(`${e.body.split(' ')[0]}${e.tag === '--' ? '' : ' ' + e.tag}`, x, y - 12, col, 9);
      } else if (e.kind === 'drop' && dt >= 0 && dt < 1.6) {
        const q = pos(e.dev);
        ctx.globalAlpha = 1 - dt / 1.6;
        text(`✕ ${e.reason}`, q.x, q.y - 30 - dt * 8, C.red, 12, 'center', true);
        ctx.globalAlpha = 1;
      } else if (e.kind === 'ok' && dt >= 0 && dt < 1.6) {
        const q = pos(e.dev);
        ctx.strokeStyle = C.lime; ctx.lineWidth = 2; ctx.globalAlpha = 1 - dt / 1.6;
        ctx.beginPath(); ctx.arc(q.x, q.y, 16 + dt * 14, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
    if (v.run.storm) text('BROADCAST STORM', W / 2, 16, C.red, 13, 'center', true);
  }
  void isSwitch;
}

export function openChest(n: number) {
  const s = S();
  const p = chest(n);
  const st = s.chests[String(n)] ?? { solved: false, tries: 0, seconds: 0, diff: 0, fun: 0 };
  s.chests[String(n)] = st;
  const picked: string[] = [];
  const opened = Date.now();
  let open = true;
  let verdict: Verdict | null = null;
  let tries = st.tries;
  const seconds = () => st.seconds + (st.solved ? 0 : Math.round((Date.now() - opened) / 1000));

  const canvas = h('canvas', { class: 'net' }) as HTMLCanvasElement;
  const log = h('div', { class: 'netlog' });
  const controls = h('div', { class: 'row wrap' });
  const options = h('div', { class: 'changes' });
  const result = h('div', { class: 'test-result', id: 'chest-result' });
  const tryBtn = button('Try the lock', () => attempt(), 'primary');
  tryBtn.id = 'try-lock';
  const count = h('span', { class: 'mini' });
  const view: View = { spec: applied(p, picked), run: null, events: [], t: 0, t0: 0, t1: 0, playing: false, rate: 3 };

  const renderLog = () => {
    clear(log);
    if (!view.run) { log.appendChild(h('div', { class: 'mini', text: 'Try the lock to send the test pings. Then you can watch every frame.' })); return; }
    const shown = view.events.filter((e) => e.t <= view.t).slice(-9);
    for (const e of shown) log.appendChild(h('div', { class: 'logline ' + (e.kind === 'drop' || e.kind === 'fail' ? 'bad' : e.kind === 'ok' ? 'good' : e.kind === 'learn' || e.kind === 'age' ? 'dim' : '') },
      h('b', { text: String(e.t).padStart(3, ' ') }), ' ' + e.text));
  };
  const renderControls = () => {
    clear(controls);
    if (!view.run) return;
    controls.appendChild(h('span', { class: 'mini', text: `Frames — ${view.run.label}` }));
    controls.appendChild(button(view.playing ? 'Pause' : view.t >= view.t1 ? 'Watch again' : 'Play', () => {
      if (view.t >= view.t1) view.t = view.t0;
      view.playing = !view.playing;
      renderControls();
    }, 'small'));
    controls.appendChild(button(`Speed ×${view.rate === 3 ? 1 : view.rate === 8 ? 2 : 4}`, () => { view.rate = view.rate === 3 ? 8 : view.rate === 8 ? 20 : 3; renderControls(); }, 'small'));
    controls.appendChild(button('Step', () => { view.playing = false; view.t = Math.min(view.t1, Math.floor(view.t) + 1); renderLog(); renderControls(); }, 'small'));
  };
  const play = (run: Run) => {
    view.run = run;
    view.spec = run.spec;
    view.events = parseTrace(run.trace);
    const first = view.events.length ? view.events[0].t : run.firstTick;
    view.t0 = first - 0.4;
    view.t1 = Math.min(view.events.length ? view.events[view.events.length - 1].t + 2 : first + 2, first + 150);
    view.t = view.t0;
    view.playing = true;
    renderControls(); renderLog();
  };

  const renderOptions = () => {
    clear(options);
    for (const c of p.changes) {
      const on = picked.includes(c.id);
      options.appendChild(h('button', { class: 'chg' + (on ? ' sel' : ''), 'data-id': c.id, onclick: () => {
        if (on) picked.splice(picked.indexOf(c.id), 1);
        else {
          const clash = p.changes.find((o) => o.group === c.group && picked.includes(o.id));
          if (clash) picked.splice(picked.indexOf(clash.id), 1);
          if (picked.length >= p.locks) { toast(`This lock takes ${p.locks} change${p.locks > 1 ? 's' : ''}. Take one off first.`, 'bad'); renderOptions(); return; }
          picked.push(c.id);
        }
        // back to the live wiring: the old run no longer describes it
        view.run = null; view.events = []; view.playing = false; view.spec = applied(p, picked);
        verdict = null;
        renderOptions(); renderControls(); renderLog();
      } }, c.label));
    }
    count.textContent = `${picked.length} of ${p.locks} picked`;
    (tryBtn as HTMLButtonElement).disabled = picked.length === 0;
  };

  const rating = (label: string, key: 'diff' | 'fun') => {
    const row = h('div', { class: 'rate' }, h('span', { class: 'mini', text: label }));
    const draw = () => {
      while (row.children.length > 1) row.removeChild(row.children[1]);
      for (let i = 1; i <= 5; i++) row.appendChild(h('button', { class: 'star' + (st[key] >= i ? ' on' : ''), title: `${i} of 5`, onclick: () => { st[key] = i; persist(); draw(); } }, st[key] >= i ? '★' : '☆'));
    };
    draw();
    return row;
  };

  function attempt() {
    if (picked.length === 0) return;
    tries++;
    st.tries = tries;
    verdict = evaluate(p, picked);
    clear(result);
    if (!verdict.ok) {
      persist();
      result.appendChild(h('div', { class: 'res bad', text: `The lock stays shut (try ${tries}).` }));
      for (const f of verdict.fails.slice(0, 6)) result.appendChild(h('div', { class: 'res', text: f }));
      play(verdict.runs.find((r) => r.fails.length > 0) ?? verdict.runs[0]);
      return;
    }
    const secs = seconds();
    const rew = openChestReward(s, n, secs, tries);
    persist();
    result.appendChild(h('div', { class: 'res good', text: `THE CHEST OPENS — ${tries} tr${tries === 1 ? 'y' : 'ies'}, ${Math.floor(secs / 60)} min ${secs % 60} s.` }));
    if (rew) {
      result.appendChild(h('div', { class: 'res', text: `+${rew.xp} xp · +${rew.coins} coins · +${rew.empties} empty rune${rew.item ? ` · ${rew.item.name} (${rew.item.desc}) — wear it under Character` : ''}` }));
      for (const lv of rew.levels) result.appendChild(h('div', { class: 'res good', text: `LEVEL ${lv}` }));
    } else result.appendChild(h('div', { class: 'res', text: 'You had opened this chest before: no second reward.' }));
    const proof = solve(p, p.locks);
    result.appendChild(h('div', { class: 'res', id: 'solver-proof', text: `Solver: ${proof.tried} picks tried, ${proof.solutions.length} open${proof.solutions.length === 1 ? 's' : ''} it, none shorter. Rated ${'★'.repeat(difficulty(p, proof))}${'☆'.repeat(5 - difficulty(p, proof))}.` }));
    result.appendChild(h('div', { class: 'cap', text: 'HOW WAS IT? (this tunes the difficulty rating)' }));
    result.appendChild(rating('difficulty', 'diff'));
    result.appendChild(rating('fun', 'fun'));
    result.appendChild(button('Done', () => closePanel(), 'primary'));
    play(verdict.runs[0]);
  }

  const pings = p.flows.filter((f) => f.want === 'ping').map((f) => `${f.a} ↔ ${f.b}`);
  const apart = p.flows.filter((f) => f.want === 'apart').map((f) => `${f.a} and ${f.b}`);
  const body = h('div', { class: 'chest' },
    h('div', { class: 'chest-left' },
      h('div', { class: 'banner' }, h('b', { text: `Chest #${p.n} — ${p.name}` }), ` · lesson: ${p.lesson}${st.solved ? ' · already opened ✓' : ''}`, h('div', { text: p.story })),
      canvas, controls, log),
    h('div', { class: 'chest-right' },
      h('div', { class: 'cap', text: 'MUST PING' }), h('div', { class: 'flows' }, pings.map((t) => h('span', { class: 'flow good', text: t }))),
      apart.length ? [h('div', { class: 'cap', text: 'MUST STAY SEPARATE (neither hears the other)' }), h('div', { class: 'flows' }, apart.map((t) => h('span', { class: 'flow bad', text: t })))] : null,
      h('div', { class: 'cap', text: 'RULES' }), h('ul', { class: 'rules' }, p.rules.map((r) => h('li', { text: r }))),
      h('div', { class: 'cap', text: `THE LOCK TAKES ${p.locks} CHANGE${p.locks > 1 ? 'S' : ''} — pick them` }), options,
      h('div', { class: 'row wrap' }, tryBtn, button('Clear', () => { picked.length = 0; view.run = null; view.events = []; view.spec = applied(p, picked); clear(result); renderOptions(); renderControls(); renderLog(); }, 'small'), count),
      result));
  renderOptions(); renderControls(); renderLog();

  openPanel('NETWORK LOCK', body, {
    wide: true, id: 'chest',
    onClose: () => { open = false; if (!st.solved) st.seconds = seconds(); persist(); },
  });

  let last = performance.now();
  const loop = (ms: number) => {
    if (!open) return;
    const dt = Math.min(0.1, (ms - last) / 1000);
    last = ms;
    if (view.playing && view.run) {
      const before = Math.floor(view.t);
      view.t += dt * view.rate;
      if (view.t >= view.t1) { view.t = view.t1; view.playing = false; renderControls(); }
      if (Math.floor(view.t) !== before) renderLog();
    }
    drawNet(canvas, p, view);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
