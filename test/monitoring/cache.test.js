import { test } from "node:test";
import assert from "node:assert/strict";
import { createTtlCache } from "../../src/features/monitoring/monitoring.cache.js";

const fakeClock = (start = 1_000_000) => {
  let current = start;
  return { now: () => current, advance: (ms) => (current += ms) };
};

test("concurrent calls share one in-flight fetch", async () => {
  const cache = createTtlCache({ ttlMs: 30_000 });
  let calls = 0;
  let release;
  const fetcher = () => {
    calls += 1;
    return new Promise((resolve) => (release = () => resolve("value")));
  };

  const pending = [cache.get("k", fetcher), cache.get("k", fetcher), cache.get("k", fetcher)];
  release();
  const results = await Promise.all(pending);

  assert.equal(calls, 1);
  for (const result of results) assert.equal(result.value, "value");
});

test("reuses a result within the TTL and refetches after it", async () => {
  const clock = fakeClock();
  const cache = createTtlCache({ ttlMs: 30_000, now: clock.now });
  let calls = 0;
  const fetcher = async () => ++calls;

  assert.equal((await cache.get("k", fetcher)).value, 1);
  clock.advance(29_999);
  assert.equal((await cache.get("k", fetcher)).value, 1);
  clock.advance(1);
  assert.equal((await cache.get("k", fetcher)).value, 2);
});

test("a failure after a success returns the last good value as stale", async () => {
  const clock = fakeClock();
  const cache = createTtlCache({ ttlMs: 30_000, now: clock.now });
  const firstFetchAt = clock.now();

  await cache.get("k", async () => "good");
  clock.advance(30_000);
  const result = await cache.get("k", async () => {
    throw Object.assign(new Error("boom"), { reason: "timeout" });
  });

  assert.equal(result.value, "good");
  assert.equal(result.stale, true);
  assert.equal(result.lastSuccessAt, firstFetchAt);
  assert.equal(result.error, "timeout");
});

test("a failure with no previous success returns only the error", async () => {
  const cache = createTtlCache({ ttlMs: 30_000 });
  const result = await cache.get("k", async () => {
    throw Object.assign(new Error("boom"), { reason: "unauthorized" });
  });

  assert.deepEqual(result, { error: "unauthorized" });
});

test("a failure is cached for the TTL too, so a down upstream isn't hammered", async () => {
  const clock = fakeClock();
  const cache = createTtlCache({ ttlMs: 30_000, now: clock.now });
  let calls = 0;
  const failing = async () => {
    calls += 1;
    throw new Error("down");
  };

  await cache.get("k", failing);
  await cache.get("k", failing);
  assert.equal(calls, 1);

  clock.advance(30_000);
  await cache.get("k", failing);
  assert.equal(calls, 2);
});

test("a synchronously throwing fetcher doesn't wedge the cache", async () => {
  const clock = fakeClock();
  const cache = createTtlCache({ ttlMs: 30_000, now: clock.now });

  await cache.get("k", () => {
    throw new Error("sync");
  });
  clock.advance(30_000);
  const result = await cache.get("k", async () => "recovered");

  assert.equal(result.value, "recovered");
});
