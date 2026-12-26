// Remote / D-pad input. TV remotes send legacy `keyCode` values (not `key`),
// so keyCode mapping is intentional and authoritative here. We also map a few
// desktop keys for development convenience.

export type Action = 'up' | 'down' | 'left' | 'right' | 'select' | 'back' | 'menu' | 'home';

// keyCode -> Action. Back/exit has many vendor-specific codes across TVs.
const MAP: Record<number, Action> = {
  37: 'left',
  38: 'up',
  39: 'right',
  40: 'down',
  13: 'select',
  32: 'select',
  8: 'back',
  27: 'back',
  166: 'back', // browser back (some remotes)
  461: 'back', // LG back
  10009: 'back', // Tizen / Samsung return
  427: 'back', // some VIDAA / vendor return
  10182: 'menu', // vendor menu-ish
  93: 'menu', // context menu key on a PC keyboard
  36: 'home'
};

const MOVES: Action[] = ['up', 'down', 'left', 'right'];

export function actionFor(code: number): Action | undefined {
  return MAP[code];
}

export interface Input {
  /** One key from somewhere other than a DOM event. True when Vela knows the key. */
  key(code: number, repeat?: boolean, source?: string): boolean;
  /** The page's own keyboard. */
  listen(): void;
}

// The same press can arrive twice when Vela runs inside another page: once as
// the page's keydown and once as the shell's own key event. A key from the
// other source, right after one that was taken, is that second copy.
const SAME_PRESS_MS = 60;

export function createInput(handler: (a: Action) => void): Input {
  let lastCode = -1;
  let lastAt = 0;
  let lastSource = '';
  const key = (code: number, repeat = false, source = 'dom'): boolean => {
    const action = MAP[code];
    if (!action) return false;
    if (code === lastCode && source !== lastSource && Date.now() - lastAt < SAME_PRESS_MS) return true;
    lastCode = code;
    lastAt = Date.now();
    lastSource = source;
    // Holding an arrow travels; holding OK or Back must not press twice.
    if (repeat && MOVES.indexOf(action) < 0) return true;
    handler(action);
    return true;
  };
  const listen = (): void => {
    window.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        // capture: get the key before anything else swallows it.
        if (key(e.keyCode, e.repeat)) e.preventDefault();
      },
      true
    );
  };
  return { key, listen };
}

export function initInput(handler: (a: Action) => void): void {
  createInput(handler).listen();
}
