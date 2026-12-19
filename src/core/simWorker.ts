/**
 * Web Worker entry point for SchaltFlow Digital simulation engine.
 * Designed as a swappable boundary: the internal `runSimulation` call can be
 * replaced with a Rust/WASM module without changing the UI protocol.
 */
import { runSimulation } from './simulator';
import type { HdlSourceFile, SimOptions, SimResult } from './types';

export interface SimWorkerRequest {
  requestId: number;
  files: HdlSourceFile[];
  options?: SimOptions;
}

export interface SimWorkerResponse {
  requestId: number;
  result: SimResult;
}

self.onmessage = (event: MessageEvent<SimWorkerRequest>) => {
  const { requestId, files, options } = event.data;
  try {
    const result = runSimulation(files, options);
    const resp: SimWorkerResponse = { requestId, result };
    self.postMessage(resp);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const resp: SimWorkerResponse = {
      requestId,
      result: {
        ok: false,
        diagnostics: [{ severity: 'error', message: `シミュレーション内部エラー: ${message}` }],
        elaborated: null,
        trace: null,
        stats: { eventsProcessed: 0, elapsedMs: 0, finishedByDirective: false },
      },
    };
    self.postMessage(resp);
  }
};
