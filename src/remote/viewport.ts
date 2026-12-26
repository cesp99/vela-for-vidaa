// The size of the app, and how much of it the keyboard covers. The picture
// must not jump when a keyboard opens, so while someone is typing the app
// keeps the height it had and only the field moves.

export interface View {
  w: number;
  h: number;
  kb: number; // pixels hidden at the bottom while typing
  wide: boolean;
}

export const view: View = { w: 0, h: 0, kb: 0, wide: false };
const watchers: Array<() => void> = [];

const typing = (): boolean => {
  const a = document.activeElement;
  return !!a && a.tagName === 'INPUT';
};

function measure(): void {
  const vv = window.visualViewport;
  const w = window.innerWidth;
  const t = typing();
  if (!t || w !== view.w) view.h = window.innerHeight;
  view.w = w;
  const hidden = t && vv ? view.h - (vv.height + vv.offsetTop) : 0;
  // Less than this is a browser bar, not a keyboard.
  view.kb = hidden > 100 ? hidden : 0;
  view.wide = view.w > view.h;
  document.documentElement.style.setProperty('--h', view.h + 'px');
  watchers.forEach((f) => f());
}

export function onView(cb: () => void): void {
  watchers.push(cb);
  cb();
}

export function startViewport(): void {
  measure();
  window.addEventListener('resize', measure);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', measure);
    window.visualViewport.addEventListener('scroll', measure);
  }
  document.addEventListener('focusin', measure);
  document.addEventListener('focusout', () => {
    window.setTimeout(() => {
      // iOS leaves the page nudged up after its keyboard goes away.
      if (!typing()) window.scrollTo(0, 0);
      measure();
    }, 60);
  });

  // An app, not a page: nothing scrolls, zooms or bounces.
  document.addEventListener('touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('contextmenu', (e) => {
    if ((e.target as HTMLElement).tagName !== 'INPUT') e.preventDefault();
  });
}
