import test from "node:test";
import assert from "node:assert/strict";
import { pickBestEdge, bestWarpEndpoint, isWarpEndpoint, _resetEdgeCache, FALLBACK_ENDPOINT } from "../lib/freeport.js";

test("freeport: picks lowest score in WARP ranges", () => {
  const data = { edges: [
    { addr: "188.114.99.3", port: 1701, score: 395 },
    { addr: "162.159.192.13", port: 1843, score: 425 },
  ]};
  assert.equal(pickBestEdge(data), "188.114.99.3:1701");
});
test("freeport: poisoned out-of-range endpoints rejected", () => {
  const data = { edges: [
    { addr: "1.2.3.4", port: 2408, score: 1 },
    { addr: "162.159.196.1", port: 2408, score: 2 },
    { addr: "188.114.100.1", port: 2408, score: 3 },
    { addr: "evil.example.com", port: 2408, score: 4 },
    { addr: "162.159.192.999", port: 2408, score: 5 },
    { addr: "162.159.192.1", port: 99999, score: 6 },
    { addr: "162.159.195.203", port: 2408, score: 453 },
  ]};
  assert.equal(pickBestEdge(data), "162.159.195.203:2408");
  assert.equal(pickBestEdge({ edges: [{ addr: "8.8.8.8", port: 53, score: 1 }] }), null);
  assert.equal(isWarpEndpoint("162.159.198.1", 443), false); // MASQUE range, not WG
});
test("freeport: failure falls back, success cached 15m", async () => {
  _resetEdgeCache();
  const down = async () => { throw new Error("down"); };
  assert.equal(await bestWarpEndpoint(down), FALLBACK_ENDPOINT);
  let calls = 0;
  const up = async () => { calls++; return { ok: true,
    json: async () => ({ edges: [{ addr: "188.114.97.1", port: 1701, score: 10 }] }) }; };
  const t = Date.now();
  assert.equal(await bestWarpEndpoint(up, t), "188.114.97.1:1701");
  assert.equal(await bestWarpEndpoint(up, t + 60_000), "188.114.97.1:1701");
  assert.equal(calls, 1);
  _resetEdgeCache();
});
