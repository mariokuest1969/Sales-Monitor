/** Short-lived success cache and failure cooldown. Never serves an expired value. */
export function createSingleFlightCache<T>(
  load: () => Promise<T>,
  options: { ttlMs?: number; failureMs?: number; now?: () => number } = {},
) {
  const now = options.now ?? Date.now;
  let generation = 0;
  let cached: { value: T; until: number } | undefined;
  let failed: { error: unknown; until: number } | undefined;
  let pending: Promise<T> | undefined;
  return {
    get(): Promise<T> {
      if (cached && now() < cached.until) return Promise.resolve(cached.value);
      if (pending) return pending;
      if (failed && now() < failed.until) return Promise.reject(failed.error);
      const version = generation;
      const request = Promise.resolve().then(load).then(value => {
        if (version === generation) {
          cached = { value, until: now() + (options.ttlMs ?? 30_000) };
          failed = undefined;
        }
        return value;
      }, error => {
        if (version === generation) failed = { error, until: now() + (options.failureMs ?? 5_000) };
        throw error;
      }).finally(() => { if (pending === request) pending = undefined; });
      pending = request;
      return request;
    },
    clear() {
      generation++;
      cached = undefined;
      failed = undefined;
      pending = undefined;
    },
    set(value: T) {
      this.clear();
      cached = { value, until: now() + (options.ttlMs ?? 30_000) };
    },
  };
}
