import { parentPort, workerData } from 'node:worker_threads';
import { csvFor, historyFor, readingsFor } from '../core/historyQuery.js';

/** One history question, answered in its own thread, so a long period never holds up Apple Home. Only reads files. */
const { kind, dir, p } = workerData as { kind: 'history' | 'readings' | 'csv'; dir: string; p: Record<string, string> };
const answer = kind === 'history' ? historyFor(dir, p) : kind === 'readings' ? readingsFor(dir, p) : csvFor(dir, p);
parentPort?.postMessage(answer === undefined ? '' : JSON.stringify(answer));
