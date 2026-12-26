// Where a launch transition lands. On the TV the picture takes over here. Where
// it cannot, this says so, and Back plays the transition in reverse.

import type { LauncherBridge } from '../bridge/bridge';
import type { Dest } from '../data/catalog';
import { h } from './dom';

export interface Stage {
  el: HTMLElement;
  playing(): Dest | null;
  enter(d: Dest): void;
  leave(): void;
}

export function createStage(bridge: LauncherBridge): Stage {
  const el = h('div', 'stage');
  const note = h('div', 'stage-note');
  el.appendChild(note);
  let current: Dest | null = null;

  return {
    el,
    playing: () => current,
    enter(d: Dest): void {
      current = d;
      note.textContent = bridge.isMock
        ? (d.kind === 'input' ? 'On the TV, its picture appears here. ' : 'On the TV, the app opens here. ') +
          'Press Back to return.'
        : bridge.reaches(d)
          ? ''
          : 'Vela cannot ' + (d.kind === 'input' ? 'switch to ' : 'open ') + d.title + ' yet. Press Back to return.';
      bridge.activate(d);
      el.classList.add('is-on');
    },
    leave(): void {
      current = null;
      el.classList.remove('is-on');
    }
  };
}
