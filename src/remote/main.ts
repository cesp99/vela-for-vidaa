// The phone remote: a sea, a sail, and three screens.

import type { Light } from '../link/protocol';
import { phase } from '../home/daylight';
import { createLock } from './lock';
import { createPad } from './pad';
import { createSea } from './sea';
import { createSky } from './sky';
import { createTiles } from './tiles';
import { Link, post, session } from './link';
import { title } from './face';
import { startViewport } from './viewport';

type Screen = 'none' | 'lock' | 'pad' | 'tiles';

const NO_LINE = 'No connection to the TV';
const NO_VELA = 'Vela is not open on the TV';

startViewport();
const app = document.getElementById('app')!;
const sea = createSea();
const sky = createSky();
let screen: Screen = 'none';
let name = '';
let lost = false; // on the lock: the TV does not answer

const show = (s: Screen): void => {
  screen = s;
  app.dataset.screen = s;
  render();
};

const link = new Link(render, () => { void enter(); });

const lock = createLock({
  entered: begin,
  stale: (note) => { void enter(note); },
  unreachable: () => { lost = true; render(); again(); },
  refused: () => sea.shake()
});
const pad = createPad(link, sea, sky, () => {
  // An entry of its own, so the phone's back gesture leads back to the remote.
  history.pushState({ tiles: true }, '');
  show('tiles');
});
const tiles = createTiles({
  open(id) { link.send({ t: 'open', id }); history.back(); },
  order: (ids) => link.send({ t: 'order', ids }),
  close: () => history.back(),
  leave() {
    history.back();
    post('/api/logout').then(() => enter(), () => render());
  }
});
window.addEventListener('popstate', () => { if (screen === 'tiles') { tiles.letGo(); show('pad'); } });

app.append(sea.el, sky.el, pad.el, tiles.el, lock.el);
app.dataset.screen = screen;

// ---- what there is to see -----------------------------------------------------
function local(): Light {
  const p = phase(new Date());
  return p.mix < 0.5 ? p.a : p.b;
}

function render(): void {
  const s = link.state;
  sea.light((screen !== 'lock' && s && s.light) || local());

  if (screen === 'lock') {
    sky.say(lost ? NO_LINE : name, lost ? 'line' : 'name');
    sea.sail(!lost);
    lock.hold(lost);
    return;
  }
  if (screen === 'none') {
    if (lost) sky.say(NO_LINE, 'line');
    sea.sail(!lost);
    return;
  }

  pad.update();
  tiles.update(s);
  const gone = link.line === 'lost' || link.line === 'away';
  if (screen === 'tiles' && (gone || (link.line === 'on' && !s))) { history.back(); return; }
  sea.sail(!gone && screen === 'pad');
  if (link.line === 'lost') sky.say(NO_LINE, 'line');
  else if (link.line === 'away') sky.say(NO_VELA, 'line');
  // While a field is open the words in the sky are what is being written.
  else if (link.line === 'on' && !pad.typing()) sky.say(s ? title(s) : '', 'name', pad.way());
}

// ---- who are you ----------------------------------------------------------------
let timer = 0;
let asking = false;

function begin(): void {
  window.clearTimeout(timer);
  lost = false;
  link.start();
  show('pad');
}

function again(): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => { if (document.visibilityState !== 'hidden') void enter(); }, 2000);
}

/** Ask the TV whether it knows this phone, and show the lock if it does not. */
async function enter(note?: string): Promise<void> {
  window.clearTimeout(timer);
  if (asking) return;
  asking = true;
  link.stop();
  try {
    const s = await session();
    const back = lost && screen === 'lock';
    lost = false;
    name = s.name;
    if (s.signedIn) begin();
    else {
      // Coming back from a lost line keeps what was already typed.
      if (!back) lock.open(s.needsSetup, note);
      show('lock');
    }
  } catch (_e) {
    lost = true;
    render();
    again();
  }
  asking = false;
}
const wake = (): void => { if (lost && document.visibilityState !== 'hidden') void enter(); };
document.addEventListener('visibilitychange', wake);
window.addEventListener('online', wake);
window.setInterval(() => { if (!link.state) render(); }, 60000);

render();
void enter();
