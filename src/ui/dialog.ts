import { h } from '../util/dom';
import { icon } from './icons';

export interface DialogAction<T> {
  label: string;
  value: T;
  primary?: boolean;
  danger?: boolean;
}

export interface DialogOptions<T> {
  title: string;
  body: Node | string;
  actions: DialogAction<T>[];
  /** Value returned when the dialog is dismissed (Escape, close button, backdrop). */
  dismissValue: T;
  className?: string;
  /** Called before the dialog closes with a value; return false to keep it open. */
  beforeClose?: (value: T) => boolean;
  /** Element to focus initially. */
  focus?: HTMLElement;
}

export interface DialogHandle<T> {
  result: Promise<T>;
  close(value: T): void;
  element: HTMLElement;
}

export function openDialog<T>(opts: DialogOptions<T>): DialogHandle<T> {
  const previouslyFocused = document.activeElement as HTMLElement | null;
  let resolve!: (value: T) => void;
  const result = new Promise<T>((r) => (resolve = r));

  const close = (value: T, force = false) => {
    if (!force && value !== opts.dismissValue && opts.beforeClose && !opts.beforeClose(value)) return;
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
    previouslyFocused?.focus?.();
    resolve(value);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(opts.dismissValue, true);
    } else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLButtonElement)) {
      const primary = opts.actions.find((a) => a.primary);
      if (primary) {
        e.preventDefault();
        close(primary.value);
      }
    }
    e.stopPropagation();
  };

  const buttons = opts.actions.map((a) =>
    h(
      'button',
      {
        type: 'button',
        className: `btn${a.primary ? ' btn-primary' : ''}${a.danger ? ' btn-danger' : ''}`,
        onclick: () => close(a.value),
      },
      a.label,
    ),
  );

  const dialog = h(
    'div',
    { className: `dialog ${opts.className ?? ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title },
    h(
      'header',
      { className: 'dialog-header' },
      h('h2', {}, opts.title),
      h('button', { type: 'button', className: 'icon-btn', 'aria-label': 'Close', onclick: () => close(opts.dismissValue, true) }, icon('x')),
    ),
    h('div', { className: 'dialog-body' }, opts.body),
    buttons.length ? h('footer', { className: 'dialog-footer' }, buttons) : null,
  );
  const backdrop = h('div', { className: 'dialog-backdrop' }, dialog);
  backdrop.addEventListener('pointerdown', (e) => {
    if (e.target === backdrop) close(opts.dismissValue, true);
  });
  document.addEventListener('keydown', onKey, true);
  document.body.append(backdrop);
  (opts.focus ?? buttons.find((_, i) => opts.actions[i].primary) ?? buttons[0])?.focus();

  return { result, close: (v) => close(v, true), element: dialog };
}

export function confirmDialog(title: string, message: string, confirmLabel = 'OK', danger = false): Promise<boolean> {
  return openDialog<boolean>({
    title,
    body: h('p', {}, message),
    actions: [
      { label: 'Cancel', value: false },
      { label: confirmLabel, value: true, primary: true, danger },
    ],
    dismissValue: false,
  }).result;
}

export function promptPassword(fileName: string, incorrect: boolean): Promise<string | null> {
  const input = h('input', { type: 'password', className: 'input', autocomplete: 'off', 'aria-label': 'Password' });
  const body = h(
    'div',
    { className: 'stack' },
    h('p', {}, `“${fileName}” is password protected.`),
    incorrect ? h('p', { className: 'error-text' }, 'Incorrect password, please try again.') : null,
    input,
  );
  return openDialog<string | null>({
    title: 'Password required',
    body,
    actions: [
      { label: 'Cancel', value: null },
      { label: 'Open', value: '', primary: true },
    ],
    dismissValue: null,
    focus: input,
  }).result.then((v) => (v === null ? null : input.value));
}
