/**
 * Dev-only activity log.
 *
 * Wraps every store action and every WorkerBridge command so each call is
 * recorded with its arguments, along with metric snapshots and errors.
 * Entries are batched and POSTed to the dev server, which appends them to
 * logs/app.jsonl (see the dev-log plugin in vite.config.ts).
 *
 * main.tsx calls installDevLog() before the first render, only when
 * import.meta.env.DEV is true, so production builds drop this module.
 */

import { useArchitectureStore } from './stores/architecture-store';
import { useSimulationStore } from './stores/simulation-store';
import { useMetricsStore } from './stores/metrics-store';
import { useUIStore } from './stores/ui-store';
import { WorkerBridge } from './engine/worker-bridge';

interface LogEntry {
  seq: number;
  at: string;
  kind: string;
  name: string;
  args: unknown[];
}

const FLUSH_INTERVAL_MS = 250;

// setCurrentTime fires with every metric snapshot and carries the same simTime.
const SKIPPED_ACTIONS = new Set(['simulation.setCurrentTime']);

let seq = 0;
let pending: LogEntry[] = [];

function record(kind: string, name: string, args: unknown[]): void {
  pending.push({ seq: seq++, at: new Date().toISOString(), kind, name, args });
}

function flush(): void {
  if (pending.length === 0) return;
  const body = JSON.stringify(pending);
  pending = [];
  fetch('/__dev-log', { method: 'POST', body, keepalive: true }).catch(() => {
    // The dev server is gone; nothing to log to.
  });
}

interface ActionStore {
  getState: () => object;
  setState: (partial: Record<string, unknown>) => void;
}

function wrapStoreActions(storeName: string, store: ActionStore): void {
  const state = store.getState() as Record<string, unknown>;
  const wrapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(state)) {
    if (typeof value !== 'function') continue;
    const name = `${storeName}.${key}`;
    if (SKIPPED_ACTIONS.has(name)) continue;
    const kind = name === 'metrics.pushSnapshot' ? 'metrics' : 'action';
    const original = value as (...args: unknown[]) => unknown;
    wrapped[key] = (...args: unknown[]) => {
      record(kind, name, args);
      return original(...args);
    };
  }
  store.setState(wrapped);
}

const MOVE_SETTLE_MS = 300;

// Node drags write positions straight to the architecture store on every
// frame (App.tsx onNodesChange), bypassing its actions. Log one entry per
// component once it has stopped moving.
function logComponentMoves(): void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  useArchitectureStore.subscribe((state, prev) => {
    for (const comp of state.components) {
      const before = prev.components.find((c) => c.id === comp.id);
      if (!before) continue;
      if (before.position.x === comp.position.x && before.position.y === comp.position.y) continue;
      clearTimeout(timers.get(comp.id));
      timers.set(comp.id, setTimeout(() => {
        timers.delete(comp.id);
        record('action', 'architecture.moveComponent', [comp.id, comp.position]);
      }, MOVE_SETTLE_MS));
    }
  });
}

// Records what the details pane shows shortly after each selection, so a
// pane that does not follow the selection shows up in the log.
function logPaneAfterSelection(): void {
  useUIStore.subscribe((state, prev) => {
    if (state.selectedComponentId === prev.selectedComponentId) return;
    const selected = state.selectedComponentId;
    setTimeout(() => {
      const pane = document.querySelector('.app-sidebar-right');
      const shown = pane?.textContent?.slice(0, 80) ?? null;
      const label = useArchitectureStore.getState().components.find((c) => c.id === selected)?.label ?? null;
      record('check', 'pane.afterSelect', [{ selected, label, shown }]);
    }, 300);
  });
}

const BRIDGE_COMMANDS = ['start', 'pause', 'resume', 'step', 'reset', 'setSpeed'] as const;

function wrapBridgeCommands(): void {
  const proto = WorkerBridge.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const command of BRIDGE_COMMANDS) {
    const original = proto[command];
    proto[command] = function (this: WorkerBridge, ...args: unknown[]) {
      record('command', `bridge.${command}`, args);
      return original.apply(this, args);
    };
  }
}

function captureErrors(): void {
  const originalError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    record('error', 'console.error', args.map(String));
    originalError(...args);
  };
  window.addEventListener('error', (event) => {
    record('error', 'window.error', [event.message, event.filename, event.lineno]);
  });
  window.addEventListener('unhandledrejection', (event) => {
    record('error', 'unhandledrejection', [String(event.reason)]);
  });
}

export function installDevLog(): void {
  wrapStoreActions('architecture', useArchitectureStore);
  wrapStoreActions('simulation', useSimulationStore);
  wrapStoreActions('metrics', useMetricsStore);
  wrapStoreActions('ui', useUIStore);
  logComponentMoves();
  logPaneAfterSelection();
  wrapBridgeCommands();
  captureErrors();

  record('session', 'page.load', [location.href]);
  setInterval(flush, FLUSH_INTERVAL_MS);
  window.addEventListener('pagehide', flush);
}
