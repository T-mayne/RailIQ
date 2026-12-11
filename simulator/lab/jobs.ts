import type { ExperimentJobs } from "../../lib/api/experiments-api.ts";
import type { EstimatorModel } from "../../lib/estimation/hierarchical.ts";
import type { LatencyModel } from "../../lib/estimation/latency.ts";
import { experimentIdFor, type ExperimentDefinition } from "../../lib/experiments/definition.ts";
import type { PaymentStore, Scope } from "../../lib/store/types.ts";
import { runAndStore } from "./runner.ts";

interface Job {
  scope: Scope;
  controller: AbortController;
  done: number;
  total: number;
}

export interface JobRunnerOptions {
  store: PaymentStore;
  model: EstimatorModel;
  latency: LatencyModel;
  software: () => { commit: string; dirty: boolean; source_sha256?: string };
  /** Yield to the event loop every N requests (keeps the API responsive). */
  yieldEvery?: number;
  log?: (line: string) => void;
}

const key = (s: Scope) => `${s.merchant_id}|${s.environment}`;

/**
 * In-process background experiment jobs for the server (M8b). One job per workspace; jobs are
 * cancellable and report progress. A process restart loses running jobs: `recoverInterrupted`
 * marks them failed at startup — they are never silently resumed (ADR-043).
 */
export function createExperimentJobs(o: JobRunnerOptions): ExperimentJobs & {
  recoverInterrupted(at: string): Promise<string[]>;
  /** Tests: wait for a job to settle. */
  settled(experimentId: string): Promise<void>;
} {
  const jobs = new Map<string, Job>(); // by experiment id
  const settledBy = new Map<string, Promise<void>>();
  const runningIn = (scope: Scope) => {
    for (const [id, j] of jobs) if (key(j.scope) === key(scope)) return id;
    return null;
  };

  return {
    running: (scope) => runningIn(scope),

    async start(scope, def: ExperimentDefinition, createdBy) {
      // Re-checked synchronously here: two concurrent requests cannot both start a job.
      const busy = runningIn(scope);
      if (busy) throw new Error(`experiment ${busy} is still running`);
      const id = experimentIdFor(def);
      const job: Job = {
        scope,
        controller: new AbortController(),
        done: 0,
        total: def.arms.length * def.seeds.length,
      };
      jobs.set(id, job);
      let written!: () => void;
      let failedEarly!: (e: unknown) => void;
      const started = new Promise<void>((res, rej) => {
        written = res;
        failedEarly = rej;
      });
      const run = runAndStore(
        def,
        {
          model: o.model,
          latency: o.latency,
          software: o.software(),
          signal: job.controller.signal,
          ...(o.yieldEvery ? { yieldEvery: o.yieldEvery } : {}),
          onArmResult: () => {
            job.done += 1;
          },
        },
        { store: o.store, scope, kind: "lab", createdBy, onRecorded: () => written() },
      )
        .then(
          () => o.log?.(`experiment ${id} completed`),
          (e: unknown) => {
            failedEarly(e);
            o.log?.(`experiment ${id} ended: ${e instanceof Error ? e.message : "error"}`);
          },
        )
        .finally(() => {
          jobs.delete(id);
        });
      settledBy.set(id, run);
      await started;
    },

    cancel(experimentId) {
      const j = jobs.get(experimentId);
      if (!j) return false;
      j.controller.abort();
      return true;
    },

    progress(experimentId) {
      const j = jobs.get(experimentId);
      return j ? { done: j.done, total: j.total } : null;
    },

    recoverInterrupted(at) {
      return o.store.failRunningExperiments(
        "The server restarted before this run finished; it was not resumed.",
        at,
      );
    },

    async settled(experimentId) {
      await settledBy.get(experimentId);
    },
  };
}
