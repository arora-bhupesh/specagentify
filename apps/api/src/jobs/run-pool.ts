/**
 * Works through `items`, a few at a time, until they are done or `stopAt`
 * passes. The first error stops new work, waits for what is running, then is
 * thrown. Returns the items nobody started.
 */
export async function runPool<T>(
  items: readonly T[],
  options: { concurrency: number; stopAt: number },
  work: (item: T) => Promise<void>,
): Promise<T[]> {
  const queue = [...items];
  const errors: unknown[] = [];
  const lane = async (): Promise<void> => {
    while (errors.length === 0 && queue.length > 0 && Date.now() < options.stopAt) {
      try {
        await work(queue.shift()!);
      } catch (error) {
        errors.push(error);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(options.concurrency, items.length) }, lane),
  );
  if (errors.length > 0) throw errors[0];
  return queue;
}
