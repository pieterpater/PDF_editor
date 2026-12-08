/** Dialog for drawing or typing a signature; returns a transparent PNG. */
import { canvasToBlob } from '../model/assets';
import { h } from '../util/dom';
import { openDialog } from './dialog';
import { icon } from './icons';

const STORAGE_KEY = 'pdf-editor.signatures';
const MAX_SAVED = 6;
const PAD_W = 520;
const PAD_H = 180;

const SCRIPT_FONTS: [string, string][] = [
  ['"Segoe Script", "Brush Script MT", "Snell Roundhand", "URW Chancery L", cursive', 'Script'],
  ['"Lucida Handwriting", "Bradley Hand", "Comic Sans MS", cursive', 'Handwriting'],
  ['Georgia, "Times New Roman", serif', 'Serif italic'],
];

const INKS = ['#111827', '#1d4ed8', '#7c3aed'];

function loadSaved(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string' && v.startsWith('data:image/png')) : [];
  } catch {
    return [];
  }
}

function storeSaved(list: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_SAVED)));
  } catch {
    // Storage may be unavailable or full; saving signatures is best-effort.
  }
}

function dataUrlToBlob(url: string): Blob {
  const [header, data] = url.split(',', 2);
  const mime = /data:([^;]+)/.exec(header)?.[1] ?? 'image/png';
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/** Crops a canvas to its non-transparent content. Returns null for an empty canvas. */
function trimCanvas(source: HTMLCanvasElement): HTMLCanvasElement | null {
  const ctx = source.getContext('2d')!;
  const { width, height } = source;
  const data = ctx.getImageData(0, 0, width, height).data;
  let x1 = width;
  let y1 = height;
  let x2 = -1;
  let y2 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < x1) x1 = x;
        if (x > x2) x2 = x;
        if (y < y1) y1 = y;
        if (y > y2) y2 = y;
      }
    }
  }
  if (x2 < 0) return null;
  const pad = 4;
  x1 = Math.max(0, x1 - pad);
  y1 = Math.max(0, y1 - pad);
  x2 = Math.min(width - 1, x2 + pad);
  y2 = Math.min(height - 1, y2 + pad);
  const out = document.createElement('canvas');
  out.width = x2 - x1 + 1;
  out.height = y2 - y1 + 1;
  out.getContext('2d')!.drawImage(source, x1, y1, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

export async function openSignatureDialog(): Promise<Blob | null> {
  const dpr = Math.max(2, window.devicePixelRatio || 1);
  let ink = INKS[0];
  let mode: 'draw' | 'type' = 'draw';

  // --- Draw pad
  const pad = h('canvas', { className: 'signature-pad', width: PAD_W * dpr, height: PAD_H * dpr, 'aria-label': 'Signature drawing area' });
  pad.style.width = `${PAD_W}px`;
  pad.style.height = `${PAD_H}px`;
  const pctx = pad.getContext('2d')!;
  pctx.scale(dpr, dpr);
  pctx.lineCap = 'round';
  pctx.lineJoin = 'round';
  let drawn = false;
  let last: { x: number; y: number; w: number } | null = null;
  const pos = (e: PointerEvent) => {
    const r = pad.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * PAD_W, y: ((e.clientY - r.top) / r.height) * PAD_H };
  };
  pad.addEventListener('pointerdown', (e) => {
    pad.setPointerCapture(e.pointerId);
    const p = pos(e);
    last = { ...p, w: 2.4 };
    pctx.fillStyle = ink;
    pctx.beginPath();
    pctx.arc(p.x, p.y, 1.2, 0, Math.PI * 2);
    pctx.fill();
    drawn = true;
    placeholder.hidden = true;
  });
  pad.addEventListener('pointermove', (e) => {
    if (!last) return;
    const events = typeof e.getCoalescedEvents === 'function' && e.getCoalescedEvents().length ? e.getCoalescedEvents() : [e];
    for (const ev of events) {
      const p = pos(ev);
      const dist = Math.hypot(p.x - last.x, p.y - last.y);
      // Slightly thinner strokes when moving fast, like a pen.
      const w: number = Math.max(1.2, Math.min(3.2, 3.4 - dist * 0.12)) * 0.5 + last.w * 0.5;
      pctx.strokeStyle = ink;
      pctx.lineWidth = w;
      pctx.beginPath();
      pctx.moveTo(last.x, last.y);
      pctx.lineTo(p.x, p.y);
      pctx.stroke();
      last = { ...p, w };
    }
  });
  const end = () => (last = null);
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  const placeholder = h('div', { className: 'signature-placeholder' }, 'Sign here');
  const clear = () => {
    pctx.clearRect(0, 0, PAD_W, PAD_H);
    drawn = false;
    placeholder.hidden = false;
  };

  // --- Typed signature
  const nameInput = h('input', { type: 'text', className: 'input', placeholder: 'Type your name', 'aria-label': 'Name' });
  const fontSelect = h('select', { className: 'select', 'aria-label': 'Signature style' }, SCRIPT_FONTS.map(([v, label]) => h('option', { value: v }, label)));
  const preview = h('div', { className: 'signature-preview' });
  const updatePreview = () => {
    preview.textContent = nameInput.value || 'Your name';
    preview.style.fontFamily = fontSelect.value;
    preview.style.fontStyle = fontSelect.selectedIndex === 2 ? 'italic' : 'normal';
    preview.style.color = ink;
    preview.classList.toggle('muted', !nameInput.value);
  };
  nameInput.addEventListener('input', updatePreview);
  fontSelect.addEventListener('change', updatePreview);
  updatePreview();

  const renderTyped = (): HTMLCanvasElement | null => {
    const text = nameInput.value.trim();
    if (!text) return null;
    const size = 64;
    const font = `${fontSelect.selectedIndex === 2 ? 'italic ' : ''}${size}px ${fontSelect.value}`;
    const c = document.createElement('canvas');
    const m = c.getContext('2d')!;
    m.font = font;
    const width = Math.ceil(m.measureText(text).width + size);
    c.width = width * dpr;
    c.height = Math.ceil(size * 1.6) * dpr;
    const cx = c.getContext('2d')!;
    cx.scale(dpr, dpr);
    cx.font = font;
    cx.fillStyle = ink;
    cx.textBaseline = 'middle';
    cx.fillText(text, size / 2, size * 0.8);
    return c;
  };

  // --- Layout
  const drawPanel = h(
    'div',
    { className: 'signature-panel' },
    h('div', { className: 'signature-pad-wrap' }, pad, placeholder),
    h('div', { className: 'row' }, h('button', { type: 'button', className: 'btn btn-sm', onclick: clear }, icon('trash', 14), 'Clear')),
  );
  const typePanel = h('div', { className: 'signature-panel', hidden: true }, h('div', { className: 'row' }, nameInput, fontSelect), preview);

  const inkButtons = INKS.map((c) => {
    const b = h('button', { type: 'button', className: 'swatch', style: `--swatch:${c}`, 'aria-label': `Ink ${c}`, title: 'Ink colour' });
    b.addEventListener('click', () => {
      ink = c;
      inkButtons.forEach((x) => x.classList.toggle('active', x === b));
      updatePreview();
    });
    return b;
  });
  inkButtons[0].classList.add('active');

  const tabDraw = h('button', { type: 'button', className: 'tab active', role: 'tab' }, 'Draw');
  const tabType = h('button', { type: 'button', className: 'tab', role: 'tab' }, 'Type');
  const setMode = (m: 'draw' | 'type') => {
    mode = m;
    tabDraw.classList.toggle('active', m === 'draw');
    tabType.classList.toggle('active', m === 'type');
    drawPanel.hidden = m !== 'draw';
    typePanel.hidden = m !== 'type';
    if (m === 'type') nameInput.focus();
  };
  tabDraw.addEventListener('click', () => setMode('draw'));
  tabType.addEventListener('click', () => setMode('type'));

  const remember = h('input', { type: 'checkbox', checked: true });
  let chosenSaved: string | null = null;

  const saved = loadSaved();
  const savedList = h('div', { className: 'saved-signatures' });
  const renderSaved = () => {
    savedList.replaceChildren(
      ...saved.map((url, i) =>
        h(
          'div',
          { className: 'saved-signature' },
          h('button', {
            type: 'button',
            className: 'saved-signature-use',
            title: 'Use this signature',
            onclick: () => {
              chosenSaved = url;
              dialog.close('use');
            },
          }, h('img', { src: url, alt: 'Saved signature' })),
          h('button', {
            type: 'button',
            className: 'icon-btn saved-signature-delete',
            title: 'Remove',
            'aria-label': 'Remove saved signature',
            onclick: () => {
              saved.splice(i, 1);
              storeSaved(saved);
              renderSaved();
            },
          }, icon('x', 14)),
        ),
      ),
    );
    savedSection.hidden = saved.length === 0;
  };
  const savedSection = h('div', { className: 'field' }, h('div', { className: 'field-label' }, 'Saved signatures'), savedList);
  renderSaved();

  const body = h(
    'div',
    { className: 'stack' },
    savedSection,
    h('div', { className: 'tabs', role: 'tablist' }, tabDraw, tabType, h('span', { className: 'spacer' }), ...inkButtons),
    drawPanel,
    typePanel,
    h('label', { className: 'checkbox' }, remember, 'Remember this signature on this device'),
  );

  const dialog = openDialog<'use' | 'add' | null>({
    title: 'Add signature',
    className: 'dialog-wide',
    body,
    actions: [
      { label: 'Cancel', value: null },
      { label: 'Add to page', value: 'add', primary: true },
    ],
    dismissValue: null,
    beforeClose: (value) => {
      if (value !== 'add') return true;
      const ok = mode === 'draw' ? drawn : nameInput.value.trim().length > 0;
      if (!ok) (mode === 'draw' ? pad : nameInput).classList.add('shake');
      setTimeout(() => {
        pad.classList.remove('shake');
        nameInput.classList.remove('shake');
      }, 400);
      return ok;
    },
  });

  const result = await dialog.result;
  if (result === 'use' && chosenSaved) return dataUrlToBlob(chosenSaved);
  if (result !== 'add') return null;
  const source = mode === 'draw' ? pad : renderTyped();
  const trimmed = source && trimCanvas(source);
  if (!trimmed) return null;
  if (remember.checked) {
    const url = trimmed.toDataURL('image/png');
    storeSaved([url, ...saved.filter((s) => s !== url)]);
  }
  return canvasToBlob(trimmed, 'image/png');
}
