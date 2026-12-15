import { Store, Options, IncrementResponse, MemoryStore } from "express-rate-limit";

/**
 * Shared Upstash REST Redis Store for express-rate-limit
 *
 * Implements express-rate-limit's Store interface directly against Upstash's
 * HTTP REST API using standard global fetch. Zero native C/C++ dependencies,
 * zero connection pool leaks, and fully shared across serverless/container instances.
 */
export class UpstashRedisStore implements Store {
  localKeys = false;
  prefix: string;
  private url: string;
  private token: string;
  private windowMs: number = 60 * 1000;
  private failClosed: boolean;
  private memoryFallback: MemoryStore;

  constructor(prefix: string, url: string, token: string, failClosed: boolean = true) {
    this.prefix = prefix;
    this.url = url.replace(/\/+$/, "");
    this.token = token;
    this.failClosed = failClosed;
    this.memoryFallback = new MemoryStore();
  }

  init(options: Options): void {
    if (options.windowMs) {
      this.windowMs = options.windowMs;
    }
    this.memoryFallback.init(options);
  }

  private getBucketKey(key: string, now: number = Date.now()): { bucketKey: string; bucketEnd: number } {
    const bucketStart = Math.floor(now / this.windowMs) * this.windowMs;
    return {
      bucketKey: `${this.prefix}:${key}:${bucketStart}`,
      bucketEnd: bucketStart + this.windowMs,
    };
  }

  async increment(key: string): Promise<IncrementResponse> {
    const now = Date.now();
    const { bucketKey, bucketEnd } = this.getBucketKey(key, now);
    let keyWasIncremented = false;
    try {
      // Single-command fixed-window INCR cuts Upstash usage in half (1 command/req vs 2-3).
      const response = await fetch(`${this.url}/incr/${encodeURIComponent(bucketKey)}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}` },
      });

      if (!response.ok) {
        throw new Error(`Upstash request failed with HTTP ${response.status}`);
      }

      const incrRes = (await response.json()) as { result: number };
      const totalHits = Number(incrRes?.result) || 1;
      keyWasIncremented = true;

      if (totalHits === 1) {
        const ttlMs = Math.max(1000, bucketEnd - now);
        const pexpireUrl = `${this.url}/pexpire/${encodeURIComponent(bucketKey)}/${ttlMs}`;
        let pexpireRes = await fetch(pexpireUrl, {
          method: "POST",
          headers: { Authorization: `Bearer ${this.token}` },
        });
        if (!pexpireRes.ok) {
          pexpireRes = await fetch(pexpireUrl, {
            method: "POST",
            headers: { Authorization: `Bearer ${this.token}` },
          });
        }
        if (!pexpireRes.ok) {
          throw new Error(`Upstash PEXPIRE failed with HTTP ${pexpireRes.status}`);
        }
      }

      return { totalHits, resetTime: new Date(bucketEnd) };
    } catch (err) {
      console.warn(`[RateLimitStore] Upstash unavailable (${this.prefix}). Handling rate limiter fallback:`, err);
      // N-H4: Fail-closed by default. An outage blocks requests (429/503) rather than silently bypassing limits.
      // An explicit opt-out via RATE_LIMIT_FAIL_CLOSED="false" enables in-memory fallback for local development only.
      const isExplicitOptOut = process.env.RATE_LIMIT_FAIL_CLOSED?.trim().toLowerCase() === "false";
      const result: IncrementResponse =
        this.failClosed && !isExplicitOptOut
          ? { totalHits: Number.MAX_SAFE_INTEGER, resetTime: new Date(now + this.windowMs) }
          : await this.memoryFallback.increment(key);

      if (keyWasIncremented) {
        await fetch(`${this.url}/del/${encodeURIComponent(bucketKey)}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${this.token}` },
        }).catch(() => {});
      }

      return result;
    }
  }

  async decrement(key: string): Promise<void> {
    const { bucketKey } = this.getBucketKey(key);
    try {
      await fetch(`${this.url}/decr/${encodeURIComponent(bucketKey)}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}` },
      });
    } catch {
      await this.memoryFallback.decrement(key);
    }
  }

  async resetKey(key: string): Promise<void> {
    const { bucketKey } = this.getBucketKey(key);
    try {
      await fetch(`${this.url}/del/${encodeURIComponent(bucketKey)}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}` },
      });
    } catch {
      await this.memoryFallback.resetKey(key);
    }
  }
}

/**
 * Store factory:
 * If UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are configured,
 * returns an UpstashRedisStore instance. Otherwise falls back to MemoryStore
 * for local development and test environments.
 */
export function getRateLimitStore(prefix: string, failClosed: boolean = true): Store {
  if (
    process.env.USE_MEMORY_RATE_LIMIT_IN_TEST === "true" &&
    process.env.NODE_ENV !== "production" &&
    process.env.NODE_ENV !== "staging"
  ) {
    return new MemoryStore();
  }
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  const isPlaceholder =
    !url ||
    !token ||
    url.includes("your-database.upstash.io") ||
    url.includes("example.com") ||
    token.includes("your_upstash_rest_token");

  if (!isPlaceholder && url && token) {
    return new UpstashRedisStore(prefix, url, token, failClosed);
  }

  return new MemoryStore();
}
