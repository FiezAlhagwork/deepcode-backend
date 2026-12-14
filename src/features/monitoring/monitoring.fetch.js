import { FETCH_TIMEOUT_MS } from "./monitoring.config.js";

/**
 * A failed upstream call, reduced to a short machine-readable `reason` that
 * is safe to return to the dashboard and to log. Never carries the request
 * URL or headers, so credentials (HardBrain headers, the Telegram token in
 * its URL) can't leak through it.
 */
export class UpstreamError extends Error {
  constructor(reason, status) {
    super(status ? `${reason} (HTTP ${status})` : reason);
    this.name = "UpstreamError";
    this.reason = reason;
    this.status = status ?? null;
  }
}

export const reasonForStatus = (status) => {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  return "upstream_unavailable";
};

/**
 * `fetch` with a hard timeout (AbortController). `read(response)` runs inside
 * the timeout window too, so a slow body can't hang the caller. Network
 * failures and timeouts become `UpstreamError("network_error" | "timeout")`.
 */
export const timedFetch = async (url, init = {}, read = async (response) => response, timeoutMs = FETCH_TIMEOUT_MS) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let response;
    try {
      response = await fetch(url, { ...init, signal: controller.signal });
    } catch (error) {
      throw new UpstreamError(error.name === "AbortError" ? "timeout" : "network_error");
    }

    try {
      return await read(response);
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      throw new UpstreamError(error.name === "AbortError" ? "timeout" : "bad_response");
    }
  } finally {
    clearTimeout(timer);
  }
};

/** GET `url` as JSON. Throws `UpstreamError` on any failure, including non-2xx. */
export const fetchJson = (url, { headers, timeoutMs } = {}) =>
  timedFetch(
    url,
    { headers },
    async (response) => {
      if (!response.ok) {
        await response.body?.cancel();
        throw new UpstreamError(reasonForStatus(response.status), response.status);
      }
      return response.json();
    },
    timeoutMs,
  );
