/**
 * Runs `worker` over `items` with at most `limit` promises in flight.
 *
 * Used for the supplier balance fan-out: with more than a handful of suppliers a
 * sequential loop turns one click into minutes of waiting, while
 * `Promise.all(items.map(...))` opens as many connections as there are suppliers
 * and gets rate limited. A fixed window keeps both numbers bounded.
 *
 * Results come back in the same order as `items`; a rejection stops the remaining
 * work and rejects the whole call, so callers that must isolate failures have to
 * catch inside `worker`.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];

  const window = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runners = Array.from({ length: window }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });

  await Promise.all(runners);
  return results;
}
