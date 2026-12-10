/** Next.js startup hook: boot the RailIQ runtime (and its background worker) with the server. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { bootRuntime } = await import("./server/runtime.ts");
    bootRuntime();
  }
}
