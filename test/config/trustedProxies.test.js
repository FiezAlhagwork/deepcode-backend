import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { TRUSTED_PROXIES } from "../../src/config/trustedProxies.js";

const VISITOR = "203.0.113.9";
const CLOUDFLARE = "172.70.1.1";

/** What `req.ip` becomes for a request nginx hands over with this header. */
const ipFor = async (t, forwardedFor) => {
  const app = express();
  app.set("trust proxy", TRUSTED_PROXIES);
  app.get("/", (req, res) => res.json({ ip: req.ip }));

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());

  const response = await fetch(`http://127.0.0.1:${server.address().port}/`, {
    headers: { "X-Forwarded-For": forwardedFor, Connection: "close" },
  });
  return (await response.json()).ip;
};

test("through Cloudflare, req.ip is the visitor, not Cloudflare", async (t) => {
  assert.equal(await ipFor(t, `${VISITOR}, ${CLOUDFLARE}`), VISITOR);
});

test("works for IPv6 visitors and Cloudflare's IPv6 addresses", async (t) => {
  assert.equal(await ipFor(t, "2001:db8::5, 2606:4700::1111"), "2001:db8::5");
});

test("a forged header can't change the IP, through Cloudflare or around it", async (t) => {
  assert.equal(await ipFor(t, `1.2.3.4, ${VISITOR}, ${CLOUDFLARE}`), VISITOR);
  assert.equal(await ipFor(t, "1.2.3.4, 198.51.100.7"), "198.51.100.7");
  assert.equal(await ipFor(t, `${CLOUDFLARE}, 198.51.100.7`), "198.51.100.7");
});
