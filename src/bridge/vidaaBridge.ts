// The bridge on the television. Reading the model and firmware works wherever
// VIDAA offers it. Everything else is null until it has been found and tried on
// the set itself, so the screens say so instead of pretending.

import type { LauncherBridge } from './bridge';
import { link } from '../link/tvLink';
import { fromAfar } from '../link/served';
import { mockBridge } from './mockBridge';
import { embed } from '../core/embed';

declare global {
  interface Window {
    Hisense_GetModelName?: () => string;
    Hisense_GetFirmWareVersion?: () => string;
  }
}

// The vendor functions only exist for installed apps. The set's own browser has
// none of them, but it is still the television and must not get the preview's
// make-believe one. It may not call itself either name, so where the page came
// from counts as well: inside the television's own home shell it is the
// television, whatever the page says.
function calledTelevision(): boolean {
  return (
    !!embed ||
    typeof window.Hisense_GetModelName === 'function' ||
    /vidaa|hisense/i.test(navigator.userAgent)
  );
}

function ask(fn: (() => string) | undefined, known: string): string {
  try {
    return (fn && fn()) || known;
  } catch (_e) {
    return known;
  }
}

function makeVidaaBridge(): LauncherBridge {
  // The model and the name are what this set says on the network. Its firmware
  // changes, so that is only shown when the set itself can be asked.
  const info = {
    model: ask(window.Hisense_GetModelName, '43A5FE'),
    firmware: ask(window.Hisense_GetFirmWareVersion, ''),
    name: 'Living room'
  };
  return {
    isMock: false,
    systemInfo: () => info,
    // The page cannot switch the set. The server does when it can (`do`, see
    // src/link/tvLink.ts).
    reaches: (d) => link.can(d.kind === 'app' ? 'app' : 'source'),
    activate: () => undefined,
    picture: null,
    network: null,
    sound: null,
    power: null
  };
}

export async function getBridge(): Promise<LauncherBridge> {
  return calledTelevision() || (await fromAfar()) ? makeVidaaBridge() : mockBridge;
}
