import test from "node:test";
import assert from "node:assert/strict";
import { buildShadowrocketLink, buildProfile } from "../lib/wgcf.js";

const reg = { privateKey: "a+b/c=".padEnd(44,"A"), v4: "172.16.0.2",
  v6: "2606:4700:110:1::2", peerKey: "x+y/z=".padEnd(44,"B"),
  endpoint: "engage.cloudflareclient.com:2408", reserved: [1,2,3] };

test("SR wg link round-trip", () => {
  const link = buildShadowrocketLink(reg, "MYWG01AA", {});
  const u = new URL(link);
  assert.equal(u.protocol, "wg:");
  assert.equal(u.host, "162.159.192.1:2408"); // IP, not hostname
  assert.equal(u.searchParams.get("privateKey"), reg.privateKey);
  assert.equal(u.searchParams.get("publicKey"), reg.peerKey);
  assert.equal(u.searchParams.get("ip"), "172.16.0.2");
  assert.equal(u.searchParams.get("reserved"), "1,2,3");
  assert.equal(u.searchParams.get("udp"), "1");
  assert.equal(u.searchParams.get("mtu"), "1280");
  assert.equal(decodeURIComponent(u.hash.slice(1)), "MYWG01AA");
});
test("conf starts with [Interface] for SR clipboard detection", () => {
  assert.ok(buildProfile(reg, {}).startsWith("[Interface]"));
});
