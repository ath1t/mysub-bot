import test from "node:test";
import assert from "node:assert/strict";
import { validMasqueEdge, pickBestEdge, fetchFreeportMasqueEdges } from "../lib/freeport.js";
import { buildHiddifyPaste, buildHiddifyMasqueConfig } from "../lib/usque.js";
import { issuanceNamePrefix, ISSUANCE_NAME_RE } from "../lib/admin.js";
import { mainMenu, startMessage } from "../lib/bot.js";

test("freeport edge validation: MASQUE range only", () => {
  assert.ok(validMasqueEdge({ addr: "162.159.198.1", port: 4500 }));
  assert.ok(validMasqueEdge({ addr: "162.159.199.2", port: 443 }));
  assert.equal(validMasqueEdge({ addr: "162.159.192.1", port: 2408 }), false);
  assert.equal(validMasqueEdge({ addr: "1.2.3.4", port: 443 }), false);
  assert.equal(validMasqueEdge({ addr: "162.159.198.1", port: 0 }), false);
  assert.equal(pickBestEdge({ edges: [{ addr: "8.8.8.8", port: 443 },
    { addr: "162.159.198.9", port: 8443 }] }).addr, "162.159.198.9");
  assert.equal(pickBestEdge({ error: "bad query" }), null);
});

test("fetchFreeportMasqueEdges verbatim + fallback null", async () => {
  const ok = async (url) => ({ ok: true, json: async () => ({ edges: [
    url.includes("masque-h3") ? { addr: "162.159.198.1", port: 4500 }
      : { addr: "162.159.198.114", port: 8095 }] }) });
  const fp = await fetchFreeportMasqueEdges(ok);
  assert.deepEqual(fp.h3, { addr: "162.159.198.1", port: 4500 });
  assert.deepEqual(fp.h2, { addr: "162.159.198.114", port: 8095 });
  const down = async () => { throw new Error("down"); };
  assert.equal(await fetchFreeportMasqueEdges(down), null);
});

test("FPWG naming + chat menu is Open App only", () => {
  assert.equal(issuanceNamePrefix("fpwg"), "FPWG");
  assert.ok(ISSUANCE_NAME_RE.test("FPWG01AA"));
  const flat = mainMenu().inline_keyboard.flat().map((b) => b.text);
  assert.deepEqual(flat, [">_ Open MySub App"]);
  assert.match(startMessage().text, /MYWG \+ FPWG: 1 link, 1 tab/);
});

test("freeport edges verbatim in paste + file", async () => {
  const { generateMasqueKeypair, buildUsqueConfig } = await import("../lib/usque.js");
  const { privateKey } = generateMasqueKeypair();
  const { generateKeyPairSync } = await import("node:crypto");
  const pin = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .publicKey.export({ type: "spki", format: "pem" });
  const cfg = buildUsqueConfig({ privateKey, id: "dev1", accessToken: "t",
    data: { config: { interface: { addresses: { v4: "172.16.0.2/32", v6: "2606:4700:110::2/128" } },
      peers: [{ public_key: pin, endpoint: { v4: "162.159.198.1:0", v6: "[2606:4700:103::]:0" } }] } } });
  const server = { freeport: { h3: { addr: "162.159.198.1", port: 4500 },
    h2: { addr: "162.159.198.114", port: 8095 } } };
  const paste = buildHiddifyPaste(cfg, "FPWG01AA", server);
  assert.ok(paste.includes(encodeURIComponent("162.159.198.1:4500")) ||
    paste.includes("162.159.198.1%3A4500"));
  assert.ok(paste.includes("FPWG01AA"));
  const file = buildHiddifyMasqueConfig(cfg, "FPWG01AA", server);
  assert.ok(file.includes("162.159.198.1:4500"));
  assert.ok(file.includes("162.159.198.114:8095"));
});
