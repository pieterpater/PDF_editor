import { h } from '../util/dom';

type ToastKind = 'info' | 'success' | 'warning' | 'error';

let container: HTMLElement | null = null;

export function toast(message: string, kind: ToastKind = 'info', timeout = kind === 'error' || kind === 'warning' ? 6000 : 3000) {
  if (!container) {
    container = h('div', { className: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(container);
  }
  const el = h('div', { className: `toast toast-${kind}` }, message);
  container.append(el);
  requestAnimationFrame(() => el.classList.add('show'));
  const close = () => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 250);
  };
  el.addEventListener('click', close);
  setTimeout(close, timeout);
}
