// Vela entry point: build the home, register the pages, route the remote.

import './styles/theme.css';

import { catchBack, askForScreen } from './core/screen';
import type { LauncherBridge } from './bridge/bridge';
import { getBridge } from './bridge/vidaaBridge';
import { createHome } from './home/index';
import { registerFeatures } from './features/index';
import { startRest } from './features/rest';
import { createInput, actionFor } from './core/input';
import type { Action } from './core/input';
import { closeView, isViewOpen, onViewChange, openView, routeToView, setLayer } from './core/views';
import { playDay } from './core/clock';
import { startLink } from './link/tvLink';
import { embed } from './core/embed';

function start(bridge: LauncherBridge): void {
  const home = createHome(bridge);
  // Inside the television's shell the home is built in the host the shell gave;
  // the page's own body is not ours to fill there, and neither is its history.
  const host = embed ? embed.host : document.getElementById('app') || document.body;
  if (embed) {
    const overlay = document.createElement('div');
    overlay.id = 'overlay';
    host.appendChild(overlay);
    setLayer(overlay);
  }
  host.appendChild(home.el);
  registerFeatures(bridge, home);
  onViewChange((name) => home.away(name === 'quick' ? 'glance' : name ? 'page' : null));
  const rest = startRest(home);

  // Every key takes this path, from the remote in your hand or from a phone.
  function press(a: Action): void {
    if (rest.wake()) return;
    if (a === 'home') {
      closeView();
      home.showTiles();
    } else if (isViewOpen()) routeToView(a);
    else if (a === 'menu' && !home.playing()) openView('quick');
    else home.handle(a);
  }

  let guard: { check(): void; pressed(): void };
  if (embed) {
    guard = { check: () => undefined, pressed: () => undefined };
  } else {
    askForScreen();
    guard = catchBack(() => isViewOpen() || !!home.playing(), () => press('back'));
  }
  onViewChange(guard.check);
  home.onChange(guard.check);
  const input = createInput((a) => {
    if (a === 'back') guard.pressed();
    press(a);
  });
  if (embed) {
    // The shell's own key events. Back with nothing to go back from is left to
    // the shell, and a key the shell repeats while held is one press, not many.
    const held: Record<number, number> = {};
    window.__vela = {
      key: (code: number): boolean => {
        const a = actionFor(code);
        if (!a) return false;
        if (a === 'back' && !isViewOpen() && !home.playing()) return false;
        const repeat = a !== 'up' && a !== 'down' && a !== 'left' && a !== 'right' &&
          Date.now() - (held[code] || 0) < 300;
        held[code] = Date.now();
        return input.key(code, repeat, 'shell');
      }
    };
  }
  input.listen();
  // The wheel of a pointer remote is up and down, one step at a time.
  let turned = 0;
  window.addEventListener('wheel', (e: WheelEvent) => {
    if (!e.deltaY || Date.now() - turned < 90) return;
    turned = Date.now();
    press(e.deltaY > 0 ? 'down' : 'up');
  });

  home.start();
  startLink({ home, press, wake: () => { rest.wake(); } });

  // Preview only: T plays a whole day in twelve seconds, and the console and the
  // tests can drive the home as `vela`.
  if (bridge.isMock && !embed) {
    (window as unknown as { vela: unknown }).vela = home;
    window.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 't' && !isViewOpen()) playDay();
    });
  }
}

getBridge().then(start);
