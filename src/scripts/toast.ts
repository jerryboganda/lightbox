// One polite live region for the whole app. Usable from islands and plain scripts.
/** A button in the toast, such as Undo or Retry. The toast stays longer and closes once it is pressed. */
export interface ToastAction {
  label: string;
  run: () => void;
}
export function toast(message: string, tone: 'ok' | 'bad' | 'info' = 'info', action?: ToastAction) {
  let host = document.getElementById('lb-toasts');
  if (!host) {
    host = document.createElement('div');
    host.id = 'lb-toasts';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    document.body.append(host);
  }
  const el = document.createElement('div');
  el.className = `lb-toast t-${tone}`;
  el.textContent = message;
  const close = () => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  };
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'lb-toast-act';
    b.textContent = action.label;
    b.addEventListener('click', () => {
      close();
      action.run();
    });
    el.append(' ', b);
  }
  host.append(el);
  setTimeout(close, action ? 7000 : 2600);
}
