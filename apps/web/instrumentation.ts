/**
 * Next.js instrumentation hook: runs once when the Node server starts.
 * Starts the in-process missed-fill monitor schedule on the Railway web service.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { startMonitorSchedule } = await import("./lib/monitor-scheduler");
  startMonitorSchedule();
}
