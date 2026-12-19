// Run async jobs with at most `n` in flight; the rest wait in FIFO order.
export function createLimiter(
  n: number,
): <T>(job: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  const next = (): void => {
    const go = waiting.shift();
    if (go) go();
  };
  return <T>(job: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const start = (): void => {
        active++;
        job()
          .then(resolve, reject)
          .finally(() => {
            active--;
            next();
          });
      };
      if (active < n) start();
      else waiting.push(start);
    });
}
