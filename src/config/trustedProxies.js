/**
 * The only addresses whose `X-Forwarded-For` is believed, for Express's
 * `trust proxy` (which decides `req.ip`).
 *
 * In production a request passes through two proxies:
 *   visitor -> Cloudflare -> nginx (same machine) -> this app
 * so the header reads "<visitor>, <Cloudflare>". Express walks it from the
 * right, skips the addresses listed here, and takes the first one it doesn't
 * know: the visitor. Listing addresses instead of a hop count also keeps a
 * request sent straight to the server (around Cloudflare) from choosing its
 * own IP with a forged header.
 *
 * Cloudflare's list: https://www.cloudflare.com/ips (checked 2026-12-19, rarely changes).
 * A range missing from here means its visitors share one rate limit.
 */
export const TRUSTED_PROXIES = [
  "loopback",

  // Cloudflare IPv4
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",

  // Cloudflare IPv6
  "2400:cb00::/32",
  "2606:4700::/32",
  "2803:f800::/32",
  "2405:b500::/32",
  "2405:8100::/32",
  "2a06:98c0::/29",
  "2c0f:f248::/32",
];
