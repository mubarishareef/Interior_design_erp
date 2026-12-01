/**
 * A small concurrency limiter: at most `max` jobs run at once, up to `maxQueue` more wait their turn, anything beyond that is refused
 * with 429 straight away. Used for work that costs a lot of memory (unpacking spreadsheets), so a burst of requests can never
 * start dozens of them at the same time and take the server down for everybody.
 */
export function makeLimiter(max: number, maxQueue: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  const stats = () => ({ running, waiting: waiting.length });
  async function run<T>(job: () => Promise<T>): Promise<T> {
    if (running >= max) {
      if (waiting.length >= maxQueue) throw Object.assign(new Error('The server is busy reading other spreadsheets. Try again in a minute.'), { statusCode: 429 });
      await new Promise<void>((resume) => waiting.push(resume)); // the finishing job hands its place straight to us
    } else {
      running++;
    }
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next(); // keep `running` as it is: the place passes to the next waiting job
      else running--;
    }
  }
  return Object.assign(run, { stats });
}
