// Tiny DOM helpers: element builder, toasts, and the one modal panel.

export type Child = Node | string | number | null | undefined | false | Child[];
type Attrs = Record<string, unknown> | null;

export function h(tag: string, attrs?: Attrs, ...kids: Child[]): HTMLElement {
  const el = document.createElement(tag);
  if (attrs) {
    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'html') el.innerHTML = String(v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
      else if (k === 'style') el.setAttribute('style', String(v));
      else if (k === 'value') (el as HTMLInputElement).value = String(v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  add(el, kids);
  return el;
}

export function add(el: Node, kids: Child) {
  if (kids === null || kids === undefined || kids === false) return;
  if (Array.isArray(kids)) { for (const k of kids) add(el, k); return; }
  el.appendChild(kids instanceof Node ? kids : document.createTextNode(String(kids)));
}

export function clear(el: Element) { while (el.firstChild) el.removeChild(el.firstChild); }
export function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error('missing element #' + id);
  return el;
}

export function toast(msg: string, kind: 'info' | 'good' | 'bad' = 'info', ms = 2600) {
  const box = $('toasts');
  const t = h('div', { class: 'toast ' + kind, text: msg });
  box.appendChild(t);
  while (box.children.length > 4) box.removeChild(box.children[0]);
  window.setTimeout(() => { t.classList.add('out'); window.setTimeout(() => t.remove(), 300); }, ms);
}

let onClose: (() => void) | null = null;
let lockClose = false;

export function panelOpen(): boolean { return !$('overlay').hidden; }

export interface PanelOpts { wide?: boolean; onClose?: () => void; modal?: boolean; id?: string }

/** Opens the modal panel, replacing any panel already open. */
export function openPanel(title: string, body: Child, opts: PanelOpts = {}) {
  const ov = $('overlay');
  const prev = onClose;
  onClose = null;
  if (prev && !ov.hidden) prev();
  clear(ov);
  lockClose = !!opts.modal;
  const close = lockClose ? null : h('button', { class: 'x', title: 'Close (Esc)', onclick: () => closePanel() }, '×');
  const head = h('div', { class: 'panel-head' }, h('span', { class: 'panel-title', text: title }), close);
  const panel = h('div', { class: 'panel' + (opts.wide ? ' wide' : ''), id: opts.id ?? 'panel', role: 'dialog' }, head, h('div', { class: 'panel-body' }, body));
  ov.appendChild(panel);
  ov.hidden = false;
  onClose = opts.onClose ?? null;
}

export function closePanel(force = false) {
  const ov = $('overlay');
  if (ov.hidden || (lockClose && !force)) return;
  ov.hidden = true;
  clear(ov);
  lockClose = false;
  const cb = onClose;
  onClose = null;
  if (cb) cb();
}

/**
 * A folded part: one line to click, the rest behind it. For what is worth knowing and nobody has to read first:
 * the screen shows what to do, and the reasons wait here.
 */
export function more(label: string, body: Child, open = false): HTMLElement {
  const d = h('details', { class: 'more' }, h('summary', { text: label }), h('div', { class: 'more-body' }, body));
  if (open) d.setAttribute('open', '');
  return d;
}

export function button(text: string, onclick: () => void, cls = '', disabled = false, title = ''): HTMLElement {
  return h('button', { class: 'btn ' + cls, onclick, disabled, title: title || null }, text);
}
