// Rest: when nobody has touched the remote for a while the tiles sink away and
// leave the sea, the sail and the clock. The first key only brings them back.

import { meter } from '../core/meter';
import { pointing } from '../core/pointer';
import { closeView } from '../core/views';
import { onPrefs, prefs } from '../core/prefs';
import type { Home } from '../home/index';

export interface Rest {
  /** Someone is here. True if that ended a rest, which uses the key up. */
  wake(): boolean;
}

export function startRest(home: Home): Rest {
  let on = false;
  let timer = 0;
  const arm = (): void => {
    window.clearTimeout(timer);
    if (!on && prefs.rest > 0 && !home.playing()) timer = window.setTimeout(sleep, prefs.rest * 60000);
  };
  function sleep(): void {
    on = true;
    closeView();
    home.rest(true);
  }
  function wake(): boolean {
    const was = on;
    on = false;
    meter.begin();
    if (was) home.rest(false);
    arm();
    return was;
  }
  // The minutes count from the last touch, and from the moment a source or an
  // app is left.
  let playing: string | null = null;
  home.onChange(() => {
    if (home.playing() !== playing) { playing = home.playing(); arm(); }
  });
  let minutes = prefs.rest;
  onPrefs(() => { if (prefs.rest !== minutes) { minutes = prefs.rest; arm(); } });
  window.addEventListener('mousemove', () => { if (pointing()) wake(); });
  // A click that wakes is used up, like a key.
  window.addEventListener('click', (e) => { if (wake()) e.stopPropagation(); }, true);
  arm();
  return { wake };
}
