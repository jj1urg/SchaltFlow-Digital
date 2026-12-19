import { runSimulation } from './simulator';
import type { SimWorkerRequest, SimWorkerResponse } from './simWorker';
import type { HdlSourceFile, SimOptions, SimResult } from './types';

export interface SimEngineClient {
  run: (files: HdlSourceFile[], options?: SimOptions) => Promise<SimResult>;
  dispose: () => void;
}

/**
 * Creates a simulation client backed by a dedicated Web Worker (when available),
 * falling back to synchronous execution in non-browser/test environments.
 */
export function createSimEngineClient(): SimEngineClient {
  let worker: Worker | null = null;
  let nextReqId = 1;
  const pending = new Map<number, (res: SimResult) => void>();

  const ensureWorker = (): Worker | null => {
    if (typeof Worker === 'undefined') return null;
    if (!worker) {
      try {
        worker = new Worker(new URL('./simWorker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (event: MessageEvent<SimWorkerResponse>) => {
          const { requestId, result } = event.data;
          const resolver = pending.get(requestId);
          if (resolver) {
            pending.delete(requestId);
            resolver(result);
          }
        };
        worker.onerror = () => {
          // Reject/resolve pending requests gracefully and fallback on next run
          for (const [, resolve] of pending) {
            resolve({
              ok: false,
              diagnostics: [
                { severity: 'error', message: 'シミュレーション Worker でエラーが発生しました。' },
              ],
              elaborated: null,
              trace: null,
              stats: { eventsProcessed: 0, elapsedMs: 0, finishedByDirective: false },
            });
          }
          pending.clear();
          worker?.terminate();
          worker = null;
        };
      } catch {
        worker = null;
      }
    }
    return worker;
  };

  return {
    run(files, options) {
      const w = ensureWorker();
      if (!w) {
        return Promise.resolve(runSimulation(files, options));
      }
      const requestId = nextReqId++;
      return new Promise<SimResult>((resolve) => {
        pending.set(requestId, resolve);
        const msg: SimWorkerRequest = { requestId, files, options };
        w.postMessage(msg);
      });
    },
    dispose() {
      for (const [, resolve] of pending) {
        resolve({
          ok: false,
          aborted: true,
          diagnostics: [],
          elaborated: null,
          trace: null,
          stats: { eventsProcessed: 0, elapsedMs: 0, finishedByDirective: false },
        });
      }
      pending.clear();
      worker?.terminate();
      worker = null;
    },
  };
}
