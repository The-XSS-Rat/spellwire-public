// The player's own zoom, on top of the fit each view picks for the window: wheel, + and − keys, the two
// buttons, or a pinch. One factor for the world and the fights, kept in this browser.

export const ZOOM_MIN = 0.6, ZOOM_MAX = 2;
const STEP = 1.15;
const KEY = 'sw-zoom';

function load(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v > 0 ? clampZoom(v) : 1;
  } catch { return 1; }
}

export function clampZoom(z: number): number { return z < ZOOM_MIN ? ZOOM_MIN : z > ZOOM_MAX ? ZOOM_MAX : z; }

export const view = { zoom: typeof localStorage === 'undefined' ? 1 : load() };

export function setZoom(z: number) {
  view.zoom = clampZoom(Math.round(z * 1000) / 1000);
  try { localStorage.setItem(KEY, String(view.zoom)); } catch { /* storage blocked: it lasts until the page closes */ }
  for (const f of listeners) f();
}
export const zoomIn = () => setZoom(view.zoom * STEP);
export const zoomOut = () => setZoom(view.zoom / STEP);
export const zoomReset = () => setZoom(1);

const listeners: (() => void)[] = [];
export function onZoom(f: () => void) { listeners.push(f); }

/** The zoom a wheel turn of `deltaY` leads to: one step per notch, smaller steps for a trackpad's small deltas. */
export function wheelZoom(z: number, deltaY: number): number {
  const notches = Math.max(-3, Math.min(3, -deltaY / 100));
  return clampZoom(z * Math.pow(STEP, notches));
}

/**
 * Hooks the canvas: the wheel zooms, and two fingers pinch. Returns `pinching()`, true while two fingers are down,
 * so a pinch is not also taken for a tap.
 */
export function attachZoom(canvas: HTMLCanvasElement, active: () => boolean): { pinching: () => boolean } {
  canvas.addEventListener('wheel', (e) => {
    if (!active()) return;
    e.preventDefault();
    setZoom(wheelZoom(view.zoom, e.deltaY));
  }, { passive: false });
  const touches = new Map<number, { x: number; y: number }>();
  let start = 0, startZoom = 1;
  const spread = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) { start = spread(); startZoom = view.zoom; }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2 && start > 0 && active()) setZoom(startZoom * (spread() / start));
  });
  const up = (e: PointerEvent) => { touches.delete(e.pointerId); if (touches.size < 2) start = 0; };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  return { pinching: () => touches.size >= 2 };
}
