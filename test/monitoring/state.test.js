import { test } from "node:test";
import assert from "node:assert/strict";
import { createStateTracker } from "../../src/features/monitoring/monitoring.state.js";

const fail = { up: false, ms: null, msg: "HTTP 500" };
const ok = { up: true, ms: 120, msg: "" };

test("one failure is pending (still up), two in a row is down", () => {
  const tracker = createStateTracker({ failsBeforeDown: 2 });

  assert.equal(tracker.record("k", fail, 1000), null);
  assert.equal(tracker.view("k", 1000).up, true);
  assert.equal(tracker.view("k", 1000).pending, true);

  assert.deepEqual(tracker.record("k", fail, 2000), { type: "down" });
  assert.equal(tracker.view("k", 2000).up, false);
  assert.equal(tracker.view("k", 2000).pending, undefined);
});

test("the down transition fires only once per outage", () => {
  const tracker = createStateTracker({ failsBeforeDown: 2 });
  tracker.record("k", fail, 1);
  tracker.record("k", fail, 2);
  assert.equal(tracker.record("k", fail, 3), null);
});

test("recovery reports when the outage started; a blip recovers silently", () => {
  const tracker = createStateTracker({ failsBeforeDown: 2 });
  tracker.record("k", fail, 1000);
  tracker.record("k", fail, 2000);
  assert.deepEqual(tracker.record("k", ok, 3000), { type: "recovered", downSince: 1000 });

  tracker.record("k", fail, 4000);
  assert.equal(tracker.record("k", ok, 5000), null);
  assert.equal(tracker.view("k", 5000).pending, undefined);
});

test("unknown key → null; recordError → { error }", () => {
  const tracker = createStateTracker();
  assert.equal(tracker.view("nope"), null);
  tracker.recordError("k", "not_reported", 1);
  assert.deepEqual(tracker.view("k", 1), { error: "not_reported" });
});

test("a result older than staleAfterMs is stale", () => {
  const tracker = createStateTracker({ staleAfterMs: 1000 });
  tracker.record("k", ok, 0);
  assert.equal(tracker.view("k", 1000).stale, false);
  const stale = tracker.view("k", 1001);
  assert.equal(stale.stale, true);
  assert.equal(stale.lastCheckedAt, new Date(0).toISOString());
});
