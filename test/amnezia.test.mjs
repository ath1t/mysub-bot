import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { buildAmneziaProfile, buildAmneziaVpnLink, amneziaParams } from "../lib/wgcf.js";
const reg = { privateKey: "a".repeat(43)+"=", v4: "172.16.0.2", v6: "2606:4700::2",
  peerKey: "b".repeat(43)+"=", endpoint: "engage.cloudflareclient.com:2408", reserved: [1,2,3] };
test("AWG params in Amnezia ranges, S/H standard for plain WG server", () => {
  for (let i=0;i<200;i++){ const p=amneziaParams();
    assert.ok(p.jc>=4&&p.jc<=12); assert.ok(p.jmin<p.jmax&&p.jmax<1280);
    assert.deepEqual([p.s1,p.s2,p.h1,p.h2,p.h3,p.h4],[0,0,1,2,3,4]); }
});
test("AWG conf structure: junk in Interface, Reserved, IP endpoint", () => {
  const c = buildAmneziaProfile(reg, {}, () => 0.5);
  assert.match(c, /^\[Interface\]/); assert.match(c, /^Jc = \d+$/m);
  assert.match(c, /^Reserved = 1, 2, 3$/m);
  assert.match(c, /^Endpoint = 162\.159\.192\.1:2408$/m);
});
test("vpn:// link qCompress round-trip", () => {
  const c = buildAmneziaProfile(reg, {}, () => 0.5);
  const raw = Buffer.from(buildAmneziaVpnLink(c).slice(6), "base64url");
  assert.equal(raw.readUInt32BE(0), Buffer.byteLength(c));
  assert.equal(inflateSync(raw.subarray(4)).toString(), c);
});
