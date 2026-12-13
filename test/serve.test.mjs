import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { isReachable } from "../src/gate/serve.mjs";

/**
 * The reachability probe must not use `fetch`: undici refuses "bad ports"
 * (4190, 6000, …) that dev servers legitimately use, and a raw socket answers
 * the only question the gate asks.
 */
test("isReachable probes a live server and refuses a closed one", async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(204);
    response.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = /** @type {any} */ (server.address()).port;

  try {
    const live = await isReachable(`http://127.0.0.1:${port}/`, 1500);
    assert.equal(live.reachable, true);
    assert.equal(live.status, 204);

    const closed = await isReachable("http://127.0.0.1:1/", 1500);
    assert.equal(closed.reachable, false);
    assert.equal(typeof closed.error, "string");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("isReachable reports an invalid URL instead of throwing", async () => {
  const result = await isReachable("not a url", 500);
  assert.equal(result.reachable, false);
  assert.match(String(result.error), /invalid URL/);
});

test("isReachable accepts a non-2xx answer: something is listening", async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(500, { "content-type": "text/plain" });
    response.end("boom");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = /** @type {any} */ (server.address()).port;
  try {
    const result = await isReachable(`http://127.0.0.1:${port}/`, 1500);
    assert.equal(result.reachable, true);
    assert.equal(result.status, 500);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
