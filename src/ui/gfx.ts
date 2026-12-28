// Drawing: isometric projection, neon sigils, monsters, the player, tiles. All art is vector code — no image files.

export const TW = 64, TH = 32; // one tile is a 64×32 diamond

export const C = {
  bg: '#05070d', panel: '#0a101c', ink: '#d7e3f4', mute: '#6b7a90',
  cyan: '#22e3ff', magenta: '#ff2bd6', lime: '#a6ff3d', amber: '#ffb020', red: '#ff4d5e', violet: '#9d6bff', white: '#f2f7ff',
};
/** FIRE, FROST, SHOCK, VENOM, LIGHT, SHADOW */
export const EL_COLORS = ['#ff6a3d', '#5cc8ff', '#ffe14a', '#7dff6a', '#f5f7ff', '#b06aff'];
/** RED, BLUE, YELLOW, GREEN, WHITE, BLACK monsters */
export const MON_COLORS = ['#ff4d5e', '#4d9bff', '#ffd23d', '#5dff8a', '#eef4ff', '#8f7bff'];
export const ZONE_COLORS = ['#22e3ff', '#ff7a45', '#ffe14a', '#45c8ff', '#dfe9ff', '#9d6bff'];
export const NEUTRAL = '#8fa3bf';

export function iso(x: number, y: number): { x: number; y: number } {
  return { x: (x - y) * (TW / 2), y: (x + y) * (TH / 2) };
}
export function uniso(sx: number, sy: number): { x: number; y: number } {
  const a = sx / (TW / 2), b = sy / (TH / 2);
  return { x: (a + b) / 2, y: (b - a) / 2 };
}

export function rgba(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

type Ctx = CanvasRenderingContext2D;

export function glow(ctx: Ctx, color: string, blur: number) { ctx.shadowColor = color; ctx.shadowBlur = blur; }
export function noGlow(ctx: Ctx) { ctx.shadowBlur = 0; }

export function diamond(ctx: Ctx, cx: number, cy: number, w = TW, h = TH) {
  ctx.beginPath();
  ctx.moveTo(cx, cy - h / 2);
  ctx.lineTo(cx + w / 2, cy);
  ctx.lineTo(cx, cy + h / 2);
  ctx.lineTo(cx - w / 2, cy);
  ctx.closePath();
}

/** An extruded isometric block standing on the tile at (cx, cy). */
export function block(ctx: Ctx, cx: number, cy: number, height: number, top: string, edge: string, edgeAlpha: number, w = TW, h = TH) {
  const hw = w / 2, hh = h / 2;
  ctx.fillStyle = '#080d18';
  ctx.beginPath(); ctx.moveTo(cx - hw, cy); ctx.lineTo(cx, cy + hh); ctx.lineTo(cx, cy + hh - height); ctx.lineTo(cx - hw, cy - height); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#060a13';
  ctx.beginPath(); ctx.moveTo(cx + hw, cy); ctx.lineTo(cx, cy + hh); ctx.lineTo(cx, cy + hh - height); ctx.lineTo(cx + hw, cy - height); ctx.closePath(); ctx.fill();
  diamond(ctx, cx, cy - height, w, h);
  ctx.fillStyle = top; ctx.fill();
  ctx.strokeStyle = rgba(edge, edgeAlpha); ctx.lineWidth = 1.2; ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - hw, cy - height); ctx.lineTo(cx - hw, cy); ctx.lineTo(cx, cy + hh); ctx.lineTo(cx + hw, cy); ctx.lineTo(cx + hw, cy - height);
  ctx.moveTo(cx, cy + hh - height); ctx.lineTo(cx, cy + hh);
  ctx.strokeStyle = rgba(edge, edgeAlpha * 0.45); ctx.stroke();
}

// --- sigils --------------------------------------------------------------------

function hexPath(ctx: Ctx, cx: number, cy: number, r: number) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 6 + (i * Math.PI) / 3;
    const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

/** The glyph of a spell type, inside a hexagonal rune chip (no chip for staff and charm). */
export function drawSigil(ctx: Ctx, type: string, color: string, cx: number, cy: number, size: number, dim = false) {
  const r = size / 2;
  const u = r * 0.56; // glyph unit
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const chip = type !== 'staff' && type !== 'charm';
  if (chip) {
    hexPath(ctx, cx, cy, r * 0.96);
    const g = ctx.createRadialGradient(cx, cy - r * 0.3, r * 0.1, cx, cy, r);
    g.addColorStop(0, rgba(color, dim ? 0.08 : 0.22));
    g.addColorStop(1, 'rgba(6,10,18,0.95)');
    ctx.fillStyle = g; ctx.fill();
    glow(ctx, color, dim ? 0 : r * 0.35);
    ctx.strokeStyle = rgba(color, dim ? 0.35 : 0.9); ctx.lineWidth = Math.max(1, r * 0.06); ctx.stroke();
    noGlow(ctx);
    // circuit traces in the corners
    ctx.strokeStyle = rgba(color, dim ? 0.15 : 0.35); ctx.lineWidth = Math.max(0.6, r * 0.03);
    ctx.beginPath();
    for (const s of [-1, 1]) {
      ctx.moveTo(cx + s * r * 0.82, cy); ctx.lineTo(cx + s * r * 0.66, cy); ctx.lineTo(cx + s * r * 0.58, cy + r * 0.14);
      ctx.moveTo(cx + s * r * 0.36, cy - r * 0.74); ctx.lineTo(cx + s * r * 0.28, cy - r * 0.62);
      ctx.moveTo(cx + s * r * 0.36, cy + r * 0.74); ctx.lineTo(cx + s * r * 0.28, cy + r * 0.62);
    }
    ctx.stroke();
  }
  glow(ctx, color, dim ? 0 : r * 0.45);
  ctx.strokeStyle = dim ? rgba(color, 0.45) : color;
  ctx.fillStyle = dim ? rgba(color, 0.45) : color;
  ctx.lineWidth = Math.max(1.2, r * 0.1);
  const L = (pts: number[]) => { ctx.beginPath(); for (let i = 0; i < pts.length; i += 2) { const x = cx + pts[i] * u, y = cy + pts[i + 1] * u; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); } ctx.stroke(); };
  const dot = (x: number, y: number, rad: number) => { ctx.beginPath(); ctx.arc(cx + x * u, cy + y * u, rad * u, 0, Math.PI * 2); ctx.fill(); };
  const ring = (x: number, y: number, rad: number) => { ctx.beginPath(); ctx.arc(cx + x * u, cy + y * u, rad * u, 0, Math.PI * 2); ctx.stroke(); };
  switch (type) {
    case 'strike':
      L([-0.75, 0.8, 0.8, -0.8]);                 // blade
      L([-0.7, 0.2, -0.15, 0.75]);                // guard
      L([0.8, -0.8, 0.45, -0.75]); L([0.8, -0.8, 0.75, -0.45]);
      break;
    case 'bolt':
      L([-0.8, 0.8, 0.75, -0.75]);
      L([0.1, -0.8, 0.8, -0.8, 0.8, -0.1]);       // arrow head
      L([-0.8, 0.35, -0.35, 0.8]);                // fletching
      break;
    case 'beam':
      L([-0.9, -0.22, 0.9, -0.22]); L([-0.9, 0.22, 0.9, 0.22]);
      L([-0.5, -0.75, -0.25, -0.5]); L([0.5, -0.75, 0.25, -0.5]); L([-0.5, 0.75, -0.25, 0.5]); L([0.5, 0.75, 0.25, 0.5]);
      dot(0, 0, 0.12);
      break;
    case 'burst':
      for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4; L([Math.cos(a) * 0.42, Math.sin(a) * 0.42, Math.cos(a) * (i % 2 ? 0.78 : 0.98), Math.sin(a) * (i % 2 ? 0.78 : 0.98)]); }
      ring(0, 0, 0.2);
      break;
    case 'field':
      L([0, -0.95, 0.95, 0, 0, 0.95, -0.95, 0, 0, -0.95]);
      for (const [x, y] of [[0, -0.45], [-0.45, 0], [0, 0], [0.45, 0], [0, 0.45]]) dot(x, y, 0.1);
      break;
    case 'curse':
      ctx.beginPath(); ctx.arc(cx, cy - 0.15 * u, 0.68 * u, Math.PI * 0.95, Math.PI * 0.05); ctx.stroke(); // skull dome
      L([-0.66, -0.05, -0.42, 0.42, 0.42, 0.42, 0.66, -0.05]);
      L([-0.28, 0.42, -0.28, 0.82, 0.28, 0.82, 0.28, 0.42]); L([0, 0.5, 0, 0.82]);
      dot(-0.28, -0.12, 0.15); dot(0.28, -0.12, 0.15);
      break;
    case 'bind':
      ring(-0.3, -0.18, 0.42); ring(0.3, 0.18, 0.42);
      L([-0.92, 0.75, -0.6, 0.45]); L([0.92, -0.75, 0.6, -0.45]);
      break;
    case 'staff':
      L([-0.8, 0.95, 0.45, -0.45]);
      ctx.beginPath(); ctx.moveTo(cx + 0.62 * u, cy - 1.0 * u); ctx.lineTo(cx + 0.98 * u, cy - 0.62 * u); ctx.lineTo(cx + 0.62 * u, cy - 0.26 * u); ctx.lineTo(cx + 0.26 * u, cy - 0.62 * u); ctx.closePath(); ctx.fill();
      L([-0.55, 0.42, -0.3, 0.68]);
      break;
    case 'charm':
      ctx.beginPath(); ctx.arc(cx, cy - 0.55 * u, 0.85 * u, Math.PI * 0.12, Math.PI * 0.88); ctx.stroke(); // chain
      ctx.beginPath(); ctx.moveTo(cx, cy + 0.1 * u); ctx.lineTo(cx + 0.42 * u, cy + 0.52 * u); ctx.lineTo(cx, cy + 0.98 * u); ctx.lineTo(cx - 0.42 * u, cy + 0.52 * u); ctx.closePath(); ctx.stroke();
      dot(0, 0.52, 0.12);
      break;
    default:
      ring(0, 0, 0.5);
  }
  ctx.restore();
}

/** A small canvas holding one sigil, for use inside panels. */
export function sigilCanvas(type: string, element: number, size: number, dim = false): HTMLCanvasElement {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const c = document.createElement('canvas');
  c.width = Math.round(size * dpr); c.height = Math.round(size * dpr);
  c.style.width = size + 'px'; c.style.height = size + 'px';
  c.className = 'sigil';
  const ctx = c.getContext('2d');
  if (ctx) { ctx.scale(dpr, dpr); drawSigil(ctx, type, element >= 0 ? EL_COLORS[element] : NEUTRAL, size / 2, size / 2, size, dim); }
  return c;
}

// --- creatures -------------------------------------------------------------------

function shadowBlob(ctx: Ctx, cx: number, cy: number, r: number) {
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath(); ctx.ellipse(cx, cy, r, r * 0.42, 0, 0, Math.PI * 2); ctx.fill();
}

/** Draws a monster standing on (cx, cy). t is seconds, for idle motion. alpha fades it out. */
export function drawMonster(ctx: Ctx, shape: string, col: string, cx: number, cy: number, s: number, t: number, alpha = 1, flash = 0) {
  ctx.save();
  ctx.globalAlpha = alpha;
  shadowBlob(ctx, cx, cy, 15 * s);
  ctx.translate(cx, cy);
  ctx.scale(s, s);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.lineWidth = 2;
  ctx.strokeStyle = flash > 0 ? '#ffffff' : col;
  ctx.fillStyle = flash > 0 ? rgba('#ffffff', 0.5) : 'rgba(7,11,20,0.88)';
  glow(ctx, col, 10);
  const bob = Math.sin(t * 3 + cx * 0.05) * 2.5;
  const P = (pts: number[], close = false, fill = false) => {
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 2) { if (i === 0) ctx.moveTo(pts[i], pts[i + 1]); else ctx.lineTo(pts[i], pts[i + 1]); }
    if (close) ctx.closePath();
    if (fill) ctx.fill();
    ctx.stroke();
  };
  const circ = (x: number, y: number, r: number, fill = true) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); if (fill) ctx.fill(); ctx.stroke(); };
  const eye = (x: number, y: number, r = 1.6) => { const f = ctx.fillStyle; ctx.fillStyle = flash > 0 ? '#fff' : col; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = f; };
  switch (shape) {
    case 'bat': {
      const f = Math.sin(t * 13 + cx);
      const y = -30 + bob;
      for (const d of [-1, 1]) P([d * 5, y - 2, d * 17, y - 10 - f * 7, d * 27, y + f * 5, d * 19, y + 3, d * 14, y + 8 - f * 2, d * 6, y + 5], true, true);
      ctx.beginPath(); ctx.ellipse(0, y, 6, 8, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      P([-5, y - 6, -6, y - 13, -1, y - 8]); P([5, y - 6, 6, y - 13, 1, y - 8]);
      eye(-2.5, y - 1); eye(2.5, y - 1);
      break;
    }
    case 'slug': {
      const q = Math.sin(t * 2.5 + cx) * 1.5;
      ctx.beginPath(); ctx.ellipse(-9 - q, -6, 12, 6, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(1, -9, 10, 8, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(10 + q, -14, 7, 7, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      P([12 + q, -20, 15 + q, -29]); P([8 + q, -20, 6 + q, -29]);
      eye(15 + q, -30, 1.8); eye(6 + q, -30, 1.8);
      P([-16, -3, -2, -2]); P([-12, -9, -6, -8]);
      break;
    }
    case 'spider': {
      const w = Math.sin(t * 8 + cx) * 2;
      for (const d of [-1, 1]) for (let i = 0; i < 4; i++) P([d * 5, -14, d * (11 + i * 3), -24 - (i % 2 ? w : -w) - i, d * (15 + i * 4), -1 - (i % 2) * 2]);
      circ(-1, -17, 9);
      circ(0, -12, 5);
      eye(-2, -11, 1.3); eye(2, -11, 1.3); eye(0, -14, 1);
      P([-3, -22, 0, -19, 3, -22]);
      break;
    }
    case 'wisp': {
      const y = -26 + bob * 1.4;
      ctx.fillStyle = rgba(col, 0.35);
      circ(0, y, 7);
      ctx.beginPath(); ctx.ellipse(0, y, 13, 4.5, t * 1.6, 0, Math.PI * 1.5); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(0, y, 13, 4.5, -t * 1.6 + 1, 0, Math.PI * 1.5); ctx.stroke();
      for (let i = 0; i < 3; i++) { const a = t * 3 + (i * Math.PI * 2) / 3; eye(Math.cos(a) * 16, y + Math.sin(a) * 9, 1.4); }
      P([-3, y + 9, 0, y + 16, 3, y + 9]);
      break;
    }
    case 'golem': {
      P([-10, -12, -10, 0, -3, 0, -3, -12], true, true); P([3, -12, 3, 0, 10, 0, 10, -12], true, true);
      P([-13, -36, 13, -36, 13, -12, -13, -12], true, true);
      P([-20, -34, -14, -34, -14, -14 + bob * 0.4, -20, -14 + bob * 0.4], true, true); P([14, -34, 20, -34, 20, -14 - bob * 0.4, 14, -14 - bob * 0.4], true, true);
      P([-6, -46, 6, -46, 6, -37, -6, -37], true, true);
      eye(-2.5, -41.5); eye(2.5, -41.5);
      P([2, -32, -3, -24, 2, -24, -2, -16]);
      break;
    }
    case 'hound': {
      const r = Math.sin(t * 9 + cx) * 2;
      P([-12, -10, -13 - r, 0]); P([-6, -10, -5 + r, 0]); P([6, -10, 5 - r, 0]); P([11, -11, 12 + r, 0]);
      P([-16, -18, 8, -20, 14, -27, 21, -23, 17, -14, 8, -10, -14, -10], true, true);
      P([-16, -17, -25, -27 + r]);
      P([12, -26, 13, -33, 17, -27]);
      eye(16, -22);
      P([17, -17, 21, -18]);
      break;
    }
    case 'wraith': {
      const y = bob;
      const w = Math.sin(t * 5 + cx) * 2;
      ctx.beginPath();
      ctx.moveTo(0, -46 + y);
      ctx.quadraticCurveTo(13, -42 + y, 13, -28 + y);
      ctx.lineTo(15, -8 + y); ctx.lineTo(9 + w, -3 + y); ctx.lineTo(5, -10 + y); ctx.lineTo(0 + w, -2 + y); ctx.lineTo(-5, -10 + y); ctx.lineTo(-9 + w, -3 + y); ctx.lineTo(-15, -8 + y);
      ctx.lineTo(-13, -28 + y);
      ctx.quadraticCurveTo(-13, -42 + y, 0, -46 + y);
      ctx.fill(); ctx.stroke();
      P([-6, -33 + y, -2, -31 + y]); P([6, -33 + y, 2, -31 + y]);
      P([-13, -24 + y, -20, -16 + y]); P([13, -24 + y, 20, -16 + y]);
      break;
    }
    case 'serpent': {
      ctx.lineWidth = 5;
      ctx.beginPath();
      let hx = 0, hy = 0;
      for (let i = 0; i <= 12; i++) {
        const x = -20 + i * 3.2, y = -5 - Math.sin(i * 0.85 + t * 5) * 4.5 - i * 1.5;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        hx = x; hy = y;
      }
      ctx.stroke();
      ctx.lineWidth = 2;
      P([hx - 2, hy - 6, hx + 9, hy - 3, hx - 1, hy + 4], true, true);
      eye(hx + 2, hy - 2, 1.4);
      P([hx + 9, hy - 3, hx + 14, hy - 5]); P([hx + 9, hy - 3, hx + 14, hy - 1]);
      break;
    }
    case 'moth': {
      const f = 0.55 + Math.abs(Math.sin(t * 9 + cx)) * 0.45;
      const y = -28 + bob;
      for (const d of [-1, 1]) {
        ctx.beginPath(); ctx.moveTo(0, y - 2); ctx.bezierCurveTo(d * 10 * f, y - 22, d * 26 * f, y - 16, d * 20 * f, y - 1); ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, y + 1); ctx.bezierCurveTo(d * 16 * f, y + 4, d * 15 * f, y + 16, d * 4, y + 9); ctx.closePath(); ctx.fill(); ctx.stroke();
        P([d * 1, y - 8, d * 5, y - 16]);
      }
      P([0, y - 8, 0, y + 10]);
      ctx.beginPath(); ctx.ellipse(0, y - 20, 8, 2.6, 0, 0, Math.PI * 2); ctx.stroke();
      break;
    }
    case 'sentinel': {
      const y = bob * 0.6;
      P([0, -54 + y, 9, -38 + y, 6, -8 + y, 0, -1 + y, -6, -8 + y, -9, -38 + y], true, true);
      circ(0, -36 + y, 4.5, false);
      eye(0, -36 + y, 1.8);
      for (const d of [-1, 1]) { const a = t * 1.5 * d; const x = d * 17 + Math.cos(a) * 2, yy = -28 + y + Math.sin(a) * 5; P([x, yy - 6, x + 3, yy, x, yy + 6, x - 3, yy], true, true); }
      P([-4, -20 + y, 4, -20 + y]); P([-3, -15 + y, 3, -15 + y]);
      break;
    }
    case 'stalker': {
      const r = Math.sin(t * 6 + cx) * 2;
      P([-5, -14, -9, 0]); P([5, -14, 9, 0]);
      P([0, -36, 10, -14, -10, -14], true, true);
      P([0, -46, 5, -40, 0, -35, -5, -40], true, true);
      P([-8, -26, -21, -14 + r, -25, -2 + r]); P([8, -26, 21, -14 - r, 25, -2 - r]);
      P([-25, -2 + r, -28, -9 + r]); P([25, -2 - r, 28, -9 - r]);
      eye(-2, -40, 1.2); eye(2, -40, 1.2);
      break;
    }
    case 'reaper': {
      const y = bob * 0.7;
      P([18, 2, 20, -52 + y]);
      ctx.beginPath(); ctx.moveTo(20, -52 + y); ctx.quadraticCurveTo(4, -58 + y, -8, -44 + y); ctx.quadraticCurveTo(6, -50 + y, 19, -46 + y); ctx.closePath(); ctx.fill(); ctx.stroke();
      P([0, -48 + y, 11, -32 + y, 13, 0, -13, 0, -11, -32 + y], true, true);
      ctx.beginPath(); ctx.ellipse(0, -37 + y, 5.5, 6.5, 0, 0, Math.PI * 2); ctx.stroke();
      eye(-2.2, -37 + y, 1.3); eye(2.2, -37 + y, 1.3);
      P([-13, 0, -9, -5, -5, 0, 0, -5, 5, 0, 9, -5, 13, 0]);
      break;
    }
    default: { // training dummy
      P([0, 0, 0, -30]); P([-13, -22, 13, -22]); P([-8, 0, 8, 0]);
      circ(0, -38, 8);
      circ(0, -38, 4, false);
      eye(0, -38, 1.3);
    }
  }
  ctx.restore();
}

/** The player: a hooded runner with a visor and a staff whose gem takes the staff's element colour. */
export function drawPlayer(ctx: Ctx, cx: number, cy: number, s: number, t: number, gem: string, walking = false, alpha = 1, flash = 0, tint: string = C.cyan) {
  ctx.save();
  ctx.globalAlpha = alpha;
  shadowBlob(ctx, cx, cy, 14 * s);
  ctx.translate(cx, cy);
  ctx.scale(s, s);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const step = walking ? Math.sin(t * 16) * 2.5 : 0;
  const bob = walking ? Math.abs(Math.sin(t * 16)) * -1.5 : Math.sin(t * 2.2) * 0.8;
  const col = flash > 0 ? '#ffffff' : tint;
  ctx.lineWidth = 2;
  ctx.strokeStyle = col;
  ctx.fillStyle = flash > 0 ? 'rgba(255,255,255,0.5)' : 'rgba(7,11,20,0.9)';
  glow(ctx, tint, 10);
  // legs
  ctx.beginPath(); ctx.moveTo(-4, -12); ctx.lineTo(-5 - step, 0); ctx.moveTo(4, -12); ctx.lineTo(5 + step, 0); ctx.stroke();
  // coat
  ctx.beginPath(); ctx.moveTo(0, -40 + bob); ctx.lineTo(9, -27 + bob); ctx.lineTo(11, -9); ctx.lineTo(0, -5); ctx.lineTo(-11, -9); ctx.lineTo(-9, -27 + bob); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, -36 + bob); ctx.lineTo(0, -8); ctx.strokeStyle = rgba(tint, 0.45); ctx.stroke();
  // head + hood
  ctx.strokeStyle = col;
  ctx.beginPath(); ctx.arc(0, -45 + bob, 6.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, -45 + bob, 9, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
  glow(ctx, C.magenta, 8);
  ctx.strokeStyle = flash > 0 ? '#fff' : C.magenta;
  ctx.beginPath(); ctx.moveTo(-4.5, -45.5 + bob); ctx.lineTo(4.5, -45.5 + bob); ctx.stroke(); // visor
  // staff
  glow(ctx, gem, 12);
  ctx.strokeStyle = flash > 0 ? '#fff' : rgba('#b9c7dc', 0.9);
  ctx.beginPath(); ctx.moveTo(14, 1); ctx.lineTo(16, -50 + bob); ctx.stroke();
  ctx.fillStyle = gem; ctx.strokeStyle = gem;
  ctx.beginPath(); ctx.moveTo(16, -59 + bob); ctx.lineTo(20, -54 + bob); ctx.lineTo(16, -49 + bob); ctx.lineTo(12, -54 + bob); ctx.closePath(); ctx.fill();
  ctx.restore();
}

// --- small shared pieces -------------------------------------------------------------

export function label(ctx: Ctx, text: string, x: number, y: number, color: string, size = 11, align: CanvasTextAlign = 'center', glowing = true) {
  ctx.save();
  ctx.font = `600 ${size}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
  ctx.textAlign = align; ctx.textBaseline = 'middle';
  if (glowing) glow(ctx, color, 8);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

/** Width of a label's text, as label() draws it. */
export function labelWidth(ctx: Ctx, text: string, size = 11): number {
  ctx.save();
  ctx.font = `600 ${size}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
  const w = ctx.measureText(text).width;
  ctx.restore();
  return w;
}

/** A label on a dark plate, so it stays readable over whatever is behind it. */
export function plateLabel(ctx: Ctx, text: string, x: number, y: number, color: string, size = 10) {
  const w = labelWidth(ctx, text, size) + 10, hh = size + 6;
  ctx.save();
  ctx.fillStyle = 'rgba(5, 7, 13, 0.82)';
  ctx.fillRect(x - w / 2, y - hh / 2, w, hh);
  ctx.restore();
  label(ctx, text, x, y, color, size);
}

/** A thin bar: used for health above units. */
export function bar(ctx: Ctx, x: number, y: number, w: number, h: number, frac: number, color: string) {
  ctx.save();
  ctx.fillStyle = 'rgba(4,7,12,0.85)';
  ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
  ctx.fillStyle = rgba(color, 0.22);
  ctx.fillRect(x, y, w, h);
  glow(ctx, color, 6);
  ctx.fillStyle = color;
  ctx.fillRect(x, y, Math.max(0, Math.min(1, frac)) * w, h);
  ctx.restore();
}

export function fitCanvas(canvas: HTMLCanvasElement): { w: number; h: number; dpr: number } {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const pw = Math.max(1, Math.round(w * dpr)), ph = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
  return { w, h, dpr };
}

/** A speech bubble over a head: one of the preset phrases. */
export function bubble(ctx: Ctx, text: string, x: number, y: number, color: string, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = '600 11px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
  const w = ctx.measureText(text).width + 16;
  ctx.fillStyle = 'rgba(8,13,24,0.94)';
  ctx.strokeStyle = color; ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - 11, w, 22, 6); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x - 4, y + 11); ctx.lineTo(x, y + 17); ctx.lineTo(x + 4, y + 11); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
  ctx.restore();
}
