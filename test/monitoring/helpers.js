// Shared fixtures for the monitoring tests. `fetch` is always mocked — no
// test ever calls the real HardBrain API, Telegram, or a monitored site.

export const GB = 1024 ** 3;

export const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Mocks global fetch for the duration of test `t`; `handler(url, init)` returns a Response. */
export const mockFetch = (t, handler) =>
  t.mock.method(globalThis, "fetch", async (url, init) => handler(String(url), init));

export const hbBody = ({ status = "running", cpu = 0.1, usedGb = 4, totalGb = 12 } = {}) => ({
  success: true,
  timestamp: "2026-12-09T14:01:47.394Z",
  data: {
    status,
    online: status === "running",
    cpu_usage: cpu,
    memory_usage: usedGb * GB,
    memory_total: totalGb * GB,
    disk_usage: 0,
    disk_total: 107374182400,
    network_in: 0,
    network_out: 0,
    uptime: 5208,
  },
});

/**
 * Fake HardBrain: status per svc id (`hb[svcId]` → a body, or
 * `{ httpStatus }` for an HTTP error), `hbDefault` for the rest.
 */
export const hardbrain = ({ hb = {}, hbDefault = hbBody() } = {}) => (url) => {
  const match = url.match(/^https:\/\/hardbrain\.test\/reseller\/v1\/servers\/([^/]+)\/status$/);
  if (!match) throw new Error(`Unexpected fetch in test: ${url}`);

  const entry = hb[decodeURIComponent(match[1])] ?? hbDefault;
  return entry.httpStatus
    ? jsonResponse({ success: false, error: "test" }, entry.httpStatus)
    : jsonResponse(entry);
};
