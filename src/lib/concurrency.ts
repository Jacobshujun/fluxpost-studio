export const canvasRunConcurrencySetting = {
  key: "WORKER_CANVAS_RUN_CONCURRENCY",
  defaultValue: 32,
} as const;

export const imageConcurrencySetting = {
  key: "WORKER_IMAGE_CONCURRENCY",
  defaultValue: 100,
} as const;

export const concurrencyConfig = {
  crawl: readConcurrencyEnv("WORKER_CRAWL_CONCURRENCY", 12, 50),
  media: readConcurrencyEnv("WORKER_MEDIA_CONCURRENCY", 30, 100),
  gpt: readConcurrencyEnv("WORKER_GPT_CONCURRENCY", 50, 50),
  get image() {
    return readEditableConcurrency(imageConcurrencySetting);
  },
  localImage: readConcurrencyEnv("WORKER_LOCAL_IMAGE_CONCURRENCY", 1, 1),
  libraryThumbnail: readConcurrencyEnv("WORKER_LIBRARY_THUMBNAIL_CONCURRENCY", 4, 4),
  libraryColor: 2,
  mediaMetadata: readConcurrencyEnv("WORKER_MEDIA_METADATA_CONCURRENCY", 2, 4),
  localVideo: readConcurrencyEnv("WORKER_LOCAL_VIDEO_CONCURRENCY", 1, 4),
  feishu: readConcurrencyEnv("WORKER_FEISHU_CONCURRENCY", 50, 50),
  feishuAttachment: readConcurrencyEnv("WORKER_FEISHU_ATTACHMENT_CONCURRENCY", 3, 10),
  production: readConcurrencyEnv("WORKER_PRODUCTION_CONCURRENCY", 30, 50),
  get canvasRun() {
    return readEditableConcurrency(canvasRunConcurrencySetting);
  },
  originalBatch: readConcurrencyEnv("WORKER_ORIGINAL_BATCH_CONCURRENCY", 2, 8),
  distributionRecord: readConcurrencyEnv("WORKER_DISTRIBUTION_RECORD_CONCURRENCY", 2, 10),
  distributionGpt: readConcurrencyEnv("WORKER_DISTRIBUTION_GPT_CONCURRENCY", 6, 15),
  distributionFeishuRead: readConcurrencyEnv("WORKER_DISTRIBUTION_FEISHU_READ_CONCURRENCY", 2, 10),
  distributionFeishuWrite: readConcurrencyEnv("WORKER_DISTRIBUTION_FEISHU_WRITE_CONCURRENCY", 1, 3),
} as const;

export type ConcurrencyPoolName = keyof typeof concurrencyConfig;

type PoolStats = {
  limit: number;
  active: number;
  queued: number;
};

class ConcurrencyPool {
  private active = 0;
  private readonly queue: Array<{ start: () => void; cancel: () => void }> = [];

  constructor(private capacity: number) {}

  get limit() {
    return this.capacity;
  }

  resize(limit: number) {
    this.capacity = limit;
    this.admitWaiters();
  }

  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      signal?.throwIfAborted();
      return await task();
    } finally {
      this.release();
    }
  }

  stats(): PoolStats {
    return {
      limit: this.limit,
      active: this.active,
      queued: this.queue.length,
    };
  }

  private acquire(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const index = this.queue.indexOf(waiter);
        if (index !== -1) this.queue.splice(index, 1);
        waiter.cancel();
        reject(signal!.reason);
      };
      const waiter = {
        start: () => {
          waiter.cancel();
          this.active += 1;
          resolve();
        },
        cancel: () => signal?.removeEventListener("abort", onAbort),
      };
      this.queue.push(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private release() {
    this.active = Math.max(0, this.active - 1);
    this.admitWaiters();
  }

  private admitWaiters() {
    while (this.active < this.limit && this.queue.length) {
      this.queue.shift()!.start();
    }
  }
}

type GlobalConcurrencyState = typeof globalThis & {
  __fluxpostConcurrencyPools?: Partial<Record<ConcurrencyPoolName, ConcurrencyPool>>;
};

const globalState = globalThis as GlobalConcurrencyState;
const pools = (globalState.__fluxpostConcurrencyPools ||= {});

export function runWithConcurrencyPool<T>(name: ConcurrencyPoolName, task: () => Promise<T>, options: { signal?: AbortSignal } = {}) {
  return getPool(name).run(task, options.signal);
}

export function refreshImageConcurrency() {
  getPool("image");
}

export function getConcurrencySnapshot(): Record<ConcurrencyPoolName, PoolStats> {
  return Object.fromEntries(
    (Object.keys(concurrencyConfig) as ConcurrencyPoolName[]).map((name) => [name, getPool(name).stats()]),
  ) as Record<ConcurrencyPoolName, PoolStats>;
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, Math.floor(concurrency)), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const currentIndex = nextIndex;
        nextIndex += 1;
        results[currentIndex] = await mapper(items[currentIndex], currentIndex);
      }
    }),
  );

  return results;
}

function getPool(name: ConcurrencyPoolName) {
  const limit = concurrencyConfig[name];
  const current = pools[name];
  if (current && current.limit === limit) return current;
  if (name === "image" && current) {
    current.resize(limit);
    return current;
  }
  const next = new ConcurrencyPool(limit);
  pools[name] = next;
  return next;
}

function readEditableConcurrency({ key, defaultValue }: { key: string; defaultValue: number }) {
  const value = Number(process.env[key]);
  return Number.isSafeInteger(value) && value >= 1 ? value : defaultValue;
}

function readConcurrencyEnv(envName: string, fallback: number, hardMax: number) {
  const raw = process.env[envName];
  const value = raw === undefined || raw.trim() === "" ? fallback : Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.floor(value), 1), hardMax);
}
