import test from "node:test";
import assert from "node:assert/strict";
import { buildShadowrocketLink, buildShadowrocketLinks, buildProfile } from "../lib/wgcf.js";

const reg = { privateKey: "a+b/c=".padEnd(44,"A"), v4: "172.16.0.2",
  v6: "2606:4700:110:1::2", peerKey: "x+y/z=".padEnd(44,"B"),
  endpoint: "engage.cloudflareclient.com:2408", reserved: [1,2,3] };

test("SR-1 exact WARP-Clash format: raw keys, no encoding, no reserved", () => {
  const link = buildShadowrocketLink(reg, "MYWG01AA", {});
  assert.ok(link.startsWith("wg://162.159.192.1:2408?publicKey=" + reg.peerKey +
    "&privateKey=" + reg.privateKey + "&dns=1.1.1.1,1.0.0.1&ip=172.16.0.2&udp=1#MYWG01AA-SR1"));
  assert.ok(!link.includes("%2B") && !link.includes("%2C"), "no URL-encoded keys/commas");
});
test("SR variants: port ladder + reserved slash/comma", () => {
  const links = buildShadowrocketLinks(reg, "MYWG01AA", {});
  assert.equal(links.length, 5);
  const hosts = links.map(l => new URL(l.link).host);
  assert.deepEqual(hosts, ["162.159.192.1:2408","162.159.192.1:500",
    "162.159.193.1:1701","188.114.97.1:4500","162.159.192.1:8443"]);
  assert.ok(links[1].link.includes("&reserved=1/2/3"));
  assert.ok(links[2].link.includes("&reserved=1,2,3"));
  for (const [i,l] of links.entries()) {
    assert.ok(l.link.includes("privateKey=" + reg.privateKey), "raw private key");
    assert.ok(l.link.endsWith("#MYWG01AA-SR" + (i+1)));
    assert.match(l.label, new RegExp("^SR-" + (i+1) + " ·"));
  }
});
test("conf starts with [Interface] for SR clipboard detection", () => {
  assert.ok(buildProfile(reg, {}).startsWith("[Interface]"));
});
