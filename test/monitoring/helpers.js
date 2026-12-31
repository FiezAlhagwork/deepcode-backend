// Shared fixtures for the monitoring tests. `fetch` is always mocked — no
// test ever calls the real HardBrain API, Telegram, or a monitored site.

export const GB = 1024 ** 3;

export const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Mocks global fetch for the duration of test `t`; `handler(url, init)` returns a Response. */
export const mockFetch = (t, handler) =>
  t.mock.method(globalThis, "fetch", async (url, init) => handler(String(url), init));

/**
 * A fake HardBrain server, shaped like the real `GET /servers/{id}` and
 * `GET /servers/{id}/metrics` responses (trimmed). `cpu` is a percentage,
 * memory is in GB here and sent as MB like HardBrain does.
 */
export const hbBody = ({ status = "running", cpu = 10, usedGb = 4, totalGb = 12, available = true } = {}) => ({
  server: {
    data: {
      id: 9,
      hostname: "test-kvm-1",
      status: "active",
      ip: "203.0.113.9",
      specs: { vcpu: 1, memory_mb: totalGb * 1024, disk_gb: 40 },
      live: { available, power_state: status, busy: false, operation: null, uptime_seconds: 5208, os: "Ubuntu 22.04.5 LTS" },
      power_actions: ["start", "stop", "reboot", "shutdown"],
    },
  },
  metrics: {
    data: {
      server_id: 9,
      current: {
        cpu_percent: cpu,
        memory_used_mb: usedGb * 1024,
        memory_total_mb: totalGb * 1024,
        disk_used_gb: 8.9,
        disk_total_gb: 40,
        network_in_bytes: 7784662059,
        network_out_bytes: 1030010267,
        uptime_seconds: 5208,
      },
      series: [],
    },
  },
});

/**
 * Fake HardBrain: one server per id (`hb[id]` → an `hbBody()`, or
 * `{ httpStatus }` for an HTTP error on both calls, or `{ ...hbBody(),
 * metricsStatus }` for an error on the metrics call only), `hbDefault` for the
 * rest.
 */
export const hardbrain = ({ hb = {}, hbDefault = hbBody() } = {}) => (url) => {
  const match = url.match(/^https:\/\/hardbrain\.test\/api\/v1\/servers\/([^/]+)(\/metrics)?$/);
  if (!match) throw new Error(`Unexpected fetch in test: ${url}`);

  const entry = hb[decodeURIComponent(match[1])] ?? hbDefault;
  const isMetrics = Boolean(match[2]);
  const httpStatus = entry.httpStatus ?? (isMetrics ? entry.metricsStatus : null);
  if (httpStatus) return jsonResponse({ error: { code: "test", message: "test" } }, httpStatus);
  return jsonResponse(isMetrics ? entry.metrics : entry.server);
};
