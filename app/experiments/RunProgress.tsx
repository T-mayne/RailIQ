"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { apiSend, errorText } from "../_lib/client-api.ts";

/** Polls a running experiment, refreshes the page when it ends, and offers cancellation. */
export function RunProgress({
  id,
  initial,
  canCancel,
}: {
  id: string;
  initial: { done: number; total: number | null } | null;
  canCancel: boolean;
}) {
  const router = useRouter();
  const [progress, setProgress] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    const t = setInterval(async () => {
      const r = await apiSend<{
        status: string;
        progress: { done: number; total: number | null } | null;
      }>("GET", `/experiments/${id}`);
      if (!r.ok) return setError(errorText(r));
      if (r.body.status !== "running") {
        clearInterval(t);
        router.refresh();
        return;
      }
      setProgress(r.body.progress);
    }, 1500);
    return () => clearInterval(t);
  }, [id, router]);

  async function cancel() {
    setCancelling(true);
    const r = await apiSend("POST", `/experiments/${id}/cancel`);
    if (!r.ok) {
      setCancelling(false);
      setError(errorText(r));
    }
  }

  const pct =
    progress?.total && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <section className="card" aria-labelledby="run-h">
      <h3 id="run-h">Running</h3>
      <p role="status" aria-live="polite">
        {progress?.total
          ? `${progress.done} of ${progress.total} arm × seed runs finished`
          : "Running…"}
      </p>
      <progress max={100} value={pct} aria-label="Experiment progress" />
      {error ? (
        <p className="state err" role="alert">
          {error}
        </p>
      ) : null}
      {canCancel ? (
        <p>
          <button className="btn secondary" onClick={cancel} disabled={cancelling}>
            {cancelling ? "Cancelling…" : "Cancel run"}
          </button>
        </p>
      ) : null}
      <p className="muted small">
        A cancelled or failed run stays on record with the arms finished so far.
      </p>
    </section>
  );
}
