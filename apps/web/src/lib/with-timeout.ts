/** Runs `action` with a signal that aborts after `ms`, or as soon as `signal` does. */
export async function withTimeout<T>(
  signal: AbortSignal,
  ms: number,
  action: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController()
  const stop = (): void => controller.abort()
  if (signal.aborted) stop()
  const timer = setTimeout(stop, ms)
  signal.addEventListener('abort', stop)
  try {
    return await action(controller.signal)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}
