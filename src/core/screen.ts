// The whole screen, and what a browser's own Back does.

interface Vendor {
  webkitRequestFullscreen?: () => unknown;
  webkitRequestFullScreen?: () => unknown;
  mozRequestFullScreen?: () => unknown;
  msRequestFullscreen?: () => unknown;
}
interface VendorDoc {
  webkitFullscreenElement?: Element;
  mozFullScreenElement?: Element;
  msFullscreenElement?: Element;
}

export function isWhole(): boolean {
  const d = document as Document & VendorDoc;
  return (
    !!(d.fullscreenElement || d.webkitFullscreenElement || d.mozFullScreenElement || d.msFullscreenElement) ||
    (window.innerWidth >= window.screen.width && window.innerHeight >= window.screen.height)
  );
}

// Browsers only allow it from a real press, and some do not count an arrow key as
// one, so ask on the first and, if refused, on the next few. Once it was given and
// left again, that is what the person wants. The press itself goes on to do what
// it was for.
export function askForScreen(): void {
  let tries = 0;
  const ask = (e: Event): void => {
    const k = e as KeyboardEvent;
    if (!e.isTrusted || k.key === 'Escape' || k.ctrlKey || k.altKey || k.metaKey) return;
    if (isWhole() || ++tries >= 8) enough();
    if (isWhole()) return;
    const el = document.documentElement as HTMLElement & Vendor;
    const go =
      el.requestFullscreen || el.webkitRequestFullscreen || el.webkitRequestFullScreen ||
      el.mozRequestFullScreen || el.msRequestFullscreen;
    try {
      const p = go && (go.call(el) as unknown);
      if (p && (p as Promise<void>).catch) (p as Promise<void>).catch(() => undefined);
    } catch (_e) {
      // Refused: a window is fine too.
    }
  };
  const enough = (): void => {
    window.removeEventListener('keydown', ask, true);
    window.removeEventListener('click', ask, true);
  };
  ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'].forEach((n) =>
    document.addEventListener(n, enough)
  );
  window.addEventListener('keydown', ask, true);
  window.addEventListener('click', ask, true);
}

// On some televisions Back never reaches the page: the browser goes back in its
// history, which would leave Vela. While there is something to go back from, one
// extra entry in the history catches that and hands it to Vela. With nothing open
// the browser's Back leaves, as it should.
export function catchBack(busy: () => boolean, back: () => void): { check(): void; pressed(): void } {
  let armed = false;
  let key = 0;
  const check = (): void => {
    if (armed || !busy()) return;
    armed = true;
    window.history.pushState({ vela: 1 }, '');
  };
  window.addEventListener('popstate', () => {
    armed = false;
    // The same press may arrive both ways.
    if (busy() && Date.now() - key > 500) back();
    check();
  });
  return { check, pressed: () => { key = Date.now(); } };
}
