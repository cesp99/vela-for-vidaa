// Registers every page the home screen, Search or the menu key can open.

import './pages.css';

import type { LauncherBridge } from '../bridge/bridge';
import type { Home } from '../home/index';
import { PAGES } from '../data/catalog';
import { registerView } from '../core/views';
import { quickActions, quickView } from './quick';
import { searchView } from './search';
import { settingsView } from './settings';

export function registerFeatures(bridge: LauncherBridge, home: Home): void {
  registerView('search', searchView(home));
  registerView('settings', settingsView(bridge, home, 'settings'));
  PAGES.forEach((p) => registerView(p.id, settingsView(bridge, home, p.id)));
  if (quickActions(bridge).length) registerView('quick', quickView(bridge, home), -30);
}
