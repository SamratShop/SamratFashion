import assert from "assert";
import { UpstashRedisStore } from "../middleware/rateLimitStore";

async function runOrphanCleanupTests() {
  console.log("=== STARTING RATE LIMIT ORPHAN KEY CLEANUP TESTS ===");
  let passed = 0;
  const pass = (msg: string) => {
    passed++;
    console.log(`  PASS: ${msg}`);
  };

  const originalFetch = globalThis.fetch;
  const originalFailClosed = process.env.RATE_LIMIT_FAIL_CLOSED;

  try {
    // 1. Double PEXPIRE failure under fail-closed triggers DEL cleanup and returns saturating count
    const calledUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("/incr/")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ result: 1 }),
        } as Response;
      }
      if (url.includes("/pexpire/")) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ error: "PEXPIRE error" }),
        } as Response;
      }
      if (url.includes("/del/")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ result: 1 }),
        } as Response;
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    delete process.env.RATE_LIMIT_FAIL_CLOSED;
    const failClosedStore = new UpstashRedisStore("test:orphan", "https://mock.upstash.local", "tok", true);
    failClosedStore.init({ windowMs: 60_000 } as any);

    const failClosedResult = await failClosedStore.increment("1.2.3.4");
    assert.strictEqual(failClosedResult.totalHits, Number.MAX_SAFE_INTEGER);
    assert.strictEqual(calledUrls.filter((u) => u.includes("/incr/")).length, 1);
    assert.strictEqual(calledUrls.filter((u) => u.includes("/pexpire/")).length, 2);
    assert.strictEqual(calledUrls.filter((u) => u.includes("/del/")).length, 1);
    const incrKey = calledUrls.find((u) => u.includes("/incr/"))!.split("/incr/")[1];
    const delKey = calledUrls.find((u) => u.includes("/del/"))!.split("/del/")[1];
    assert.strictEqual(delKey, incrKey);
    pass("1. Double PEXPIRE failure triggers DEL on exact bucketKey and returns fail-closed saturating count");

    // 2. Double PEXPIRE failure with DEL itself throwing never throws and still returns fail-open fallback when opted out
    const calledUrls2: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls2.push(url);
      if (url.includes("/incr/")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ result: 1 }),
        } as Response;
      }
      if (url.includes("/pexpire/")) {
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: "PEXPIRE unavailable" }),
        } as Response;
      }
      if (url.includes("/del/")) {
        throw new Error("DEL network failure");
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    process.env.RATE_LIMIT_FAIL_CLOSED = "false";
    const failOpenStore = new UpstashRedisStore("test:orphan2", "https://mock.upstash.local", "tok", true);
    failOpenStore.init({ windowMs: 60_000 } as any);

    const failOpenResult = await failOpenStore.increment("5.6.7.8");
    assert.strictEqual(failOpenResult.totalHits, 1);
    assert.strictEqual(calledUrls2.filter((u) => u.includes("/del/")).length, 1);
    pass("2. DEL cleanup failure is swallowed silently and fail-open fallback returns memory result");

    console.log(`\nRate Limit Orphan Cleanup Results: ${passed} passed, 0 failed`);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalFailClosed === undefined) delete process.env.RATE_LIMIT_FAIL_CLOSED;
    else process.env.RATE_LIMIT_FAIL_CLOSED = originalFailClosed;
  }
}

runOrphanCleanupTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Rate limit orphan cleanup test fatal error:", err);
    process.exit(1);
  });
