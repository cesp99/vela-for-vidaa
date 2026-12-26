// The remote itself: the whole sea to swipe on, and a few tiles at the bottom.

import type { FromPhone, Key } from '../link/protocol';
import { glyphs } from '../data/marks';
import type { Link } from './link';
import type { Sea } from './sea';
import type { Dir } from './swipe';
import type { Sky } from './sky';
import { button, buzz, h } from './dom';
import { createKeys } from './keys';
import { press } from './press';
import { watchSwipe } from './swipe';
import { onView, view } from './viewport';

export interface Pad {
  el: HTMLElement;
  update(): void;
  /** The way of a swipe made just now, so the name can follow it. */
  way(): Dir | null;
  /** The TV has a text field open: the words in the sky are it. */
  typing(): boolean;
}

const ICON = (body: string): string =>
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';

export function createPad(link: Link, sea: Sea, sky: Sky, toTiles: () => void): Pad {
  const el = h('div', 'screen pad');
  const send = (m: FromPhone): boolean => link.send(m);
  const key = (k: Key) => (): void => { send({ t: 'key', k }); };

  // ---- the water ------------------------------------------------------------
  const water = h('div', 'water');
  let went: Dir | null = null;
  let wentAt = 0;
  let phoneKeys = false;
  const swipe = watchSwipe(water, {
    down() {
      phoneKeys = view.kb > 0;
      if (link.line === 'on') sea.hold();
    },
    drag(dx, dy, axis) { if (link.line === 'on') sea.drag(dx, dy, axis); },
    step(d) {
      if (!send({ t: 'key', k: d })) { swipe.cancel(); return; }
      went = d;
      wentAt = performance.now();
      sea.tick();
      buzz(8);
    },
    tap() {
      // Under the phone's own keyboard, touching the water puts that away and
      // nothing else.
      if (phoneKeys) { input.blur(); return; }
      if (!send({ t: 'key', k: 'select' })) return;
      went = null;
      sea.dip();
      buzz(12);
    },
    end: (vx, vy) => sea.release(vx, vy)
  });

  // The same five things for people who cannot swipe: found by a screen reader,
  // seen by nobody else.
  const spoken = h('div', 'sr');
  const words: Array<[Key, string]> = [
    ['up', 'Up'], ['down', 'Down'], ['left', 'Left'], ['right', 'Right'], ['select', 'OK']
  ];
  words.forEach(([k, label]) => {
    const b = button('', label, label);
    b.tabIndex = -1;
    b.addEventListener('click', key(k));
    spoken.append(b);
  });

  // ---- corners ----------------------------------------------------------------
  const power = button('mark tl', 'Power', glyphs.power);
  press(power, { tap: key('power') });
  const tiles = button('mark tr', 'Tiles',
    ICON('<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/>' +
      '<rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/>'));
  press(tiles, { tap: toTiles });

  // ---- bottom tiles -------------------------------------------------------------
  const deck = h('div', 'deck');
  const back = button('glass tile', 'Back', 'Back');
  const home = button('glass tile', 'Home', 'Home');
  press(back, { tap: key('back') });
  press(home, { tap: key('home') });
  const volume = h('div', 'glass volume');
  const down = button('tile', 'Volume down', ICON('<path d="M5 12h14"/>'));
  const mute = button('tile', 'Mute', 'Mute');
  const up = button('tile', 'Volume up', ICON('<path d="M5 12h14"/><path d="M12 5v14"/>'));
  press(down, { hold: key('voldown') });
  press(mute, { tap: key('mute') });
  press(up, { hold: key('volup') });
  volume.append(down, mute, up);

  // ---- the TV's text field --------------------------------------------------------
  // The words in the sky show it, the keys write it. This input lies unseen over
  // the words: touching them brings the phone's own keyboard, for dictation,
  // accents and pasting, and a screen reader finds a field with a name.
  const form = h('form', 'ask');
  const input = h('input', '');
  input.type = 'text';
  input.autocomplete = 'off';
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('autocapitalize', 'none');
  input.spellcheck = false;
  input.enterKeyHint = 'done';
  form.append(input);

  let open = false;
  let label = '';
  let value = '';
  let unsent = false;
  // What the TV may still say from before it heard the latest: the last value it
  // confirmed, then everything sent since. None of that is news.
  let echoes: string[] = [];
  let late = 0;

  const draw = (): void => {
    if (input.value !== value) input.value = value;
    sky.type(label, value);
  };
  const tell = (): void => { unsent = !send({ t: 'text', v: value }); };
  const write = (v: string): void => {
    if (!open || v === value) return;
    value = v;
    echoes.push(v);
    draw();
    // Always the whole text, so if the line is just being mended nothing is
    // lost: the newest goes out as soon as it can.
    tell();
    window.clearTimeout(late);
    late = window.setTimeout(() => {
      echoes = [value];
      hear();
    }, 1500);
  };
  const hear = (): void => {
    const f = link.state && link.state.field;
    if (!open || !f || unsent) return;
    const i = echoes.indexOf(f.value);
    if (i >= 0 && echoes.length > 1) { echoes = echoes.slice(i); return; }
    echoes = [f.value];
    if (f.value !== value) { value = f.value; draw(); }
  };
  const enter = (): void => {
    if (!open || !send({ t: 'text', v: value, done: true })) return;
    input.blur();
    sea.dip();
  };

  const keys = createKeys({
    touch: () => buzz(8),
    type: (ch) => write(value + ch),
    // Array.from, so an accent or an emoji from the phone goes in one piece.
    erase: () => write(Array.from(value).slice(0, -1).join('')),
    enter
  });
  // The words stand elsewhere than its own unseen letters do, so a touch in the
  // middle would lie about where it writes. It always writes at the end.
  const toEnd = (): void => {
    if (input.selectionStart === input.selectionEnd) input.setSelectionRange(input.value.length, input.value.length);
  };
  input.addEventListener('focus', toEnd);
  input.addEventListener('click', toEnd);
  input.addEventListener('input', () => write(input.value));
  form.addEventListener('submit', (e) => { e.preventDefault(); enter(); });
  // A computer has keys of its own.
  document.addEventListener('keydown', (e) => {
    if (!open || e.target === input || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (!el.closest('[data-screen=pad]')) return;
    // Someone moving through the buttons with Tab means the button.
    const onButton = !!document.activeElement && document.activeElement.matches('button:focus-visible');
    if (onButton && (e.key === 'Enter' || e.key === ' ')) return;
    if (e.key === 'Backspace') write(Array.from(value).slice(0, -1).join(''));
    else if (e.key === 'Enter') { if (!e.repeat) enter(); }
    else if (Array.from(e.key).length === 1) write(value + e.key);
    else return;
    e.preventDefault();
  });

  deck.append(keys.el, volume, back, home);
  el.append(water, spoken, power, tiles, form, deck);

  let hadPhoneKeys = false;
  const arrange = (): void => {
    const up = view.kb > 0;
    deck.classList.toggle('under', up);
    // Android can put its keyboard away and leave the field focused.
    if (hadPhoneKeys && !up && document.activeElement === input) input.blur();
    hadPhoneKeys = up;
    // On its side there is no water left between the words and the keys, so the
    // whole sea comes up and the sail lies beside the words.
    sea.raise(open && view.wide && view.h <= 500 ? deck.offsetTop + keys.el.offsetTop : null);
  };
  onView(arrange);

  return {
    el,
    way: () => (went && performance.now() - wentAt < 900 ? went : null),
    typing: () => open,
    update() {
      const { line, caps, state } = link;
      const tv = line === 'on';
      // Volume and power are the television's own and work without Vela.
      const set = tv || line === 'away';
      back.disabled = home.disabled = !tv;
      down.disabled = up.disabled = mute.disabled = power.disabled = !set;
      tiles.disabled = !tv || !state || !state.tiles.length;
      volume.hidden = !caps.volume;
      power.hidden = !caps.power;

      const f = tv && state ? state.field : null;
      if (f && (!open || f.label !== label)) {
        label = f.label;
        value = f.value;
        echoes = [value];
        unsent = false;
        input.setAttribute('aria-label', label);
        draw();
      } else if (f) {
        if (unsent) tell();
        hear();
      } else if (open) {
        window.clearTimeout(late);
        keys.letGo();
        input.blur();
      }
      open = !!f;
      input.disabled = !f;
      el.classList.toggle('typing', open);
      arrange();
    }
  };
}
