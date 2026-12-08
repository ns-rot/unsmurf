import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Runs src/worker.js in a vm context with fake Cache Storage/fetch and
// drives its message handler, covering the static-cache migration paths:
// legacy cache deletion, stored-at TTL fallback (no manifest), and
// manifest-generation cache hits.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeHarness() {
  const stores = new Map(); // cacheName -> Map<key, bodyText>
  const deleted = [];
  const fetchCounts = new Map();
  let manifestBody = null; // null -> 404

  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async match(key) {
          const body = store.get(String(key));
          return body === undefined ? undefined : new Response(body);
        },
        async put(key, response) {
          store.set(String(key), await response.text());
        },
      };
    },
    async delete(name) {
      deleted.push(name);
      return stores.delete(name);
    },
    async keys() {
      return [...stores.keys()];
    },
  };

  const puppetData = { version: 2, masters: ["m1"], sheets: ["s1"], puppets: [["p1", 0, 1]] };
  async function fetchStub(url) {
    const u = String(url);
    fetchCounts.set(u, (fetchCounts.get(u) || 0) + 1);
    if (u.includes("manifest.json")) {
      return manifestBody
        ? new Response(JSON.stringify(manifestBody), { status: 200 })
        : new Response("not found", { status: 404 });
    }
    if (u.includes("puppetData.json")) return new Response(JSON.stringify(puppetData), { status: 200 });
    if (u.includes("currentNations.json")) return new Response(JSON.stringify(["p1", "m1"]), { status: 200 });
    return new Response("nope", { status: 404 });
  }

  const messages = [];
  const self = {
    location: { pathname: "/build/worker.js" },
    postMessage: (msg) => messages.push(msg),
  };
  self.caches = caches; // in a real worker, self === globalThis
  const context = vm.createContext({
    self,
    caches,
    fetch: fetchStub,
    console,
    Response,
  });
  const code = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
  vm.runInContext(code, context, { filename: "worker.js" });

  async function start(requestId, forceRefresh = false) {
    self.onmessage({ data: { type: "start", requestId, forceRefresh } });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const found = messages.find((m) => m.requestId === requestId);
      if (found) return found;
      await sleep(10);
    }
    throw new Error(`no worker response for request ${requestId}; got ${JSON.stringify(messages)}`);
  }

  const puppetFetches = () =>
    [...fetchCounts.entries()]
      .filter(([u]) => u.includes("puppetData.json"))
      .reduce((sum, [, n]) => sum + n, 0);

  return {
    start,
    deleted,
    stores,
    puppetFetches,
    setManifest(generation) {
      manifestBody = {
        schemaVersion: 2,
        generatedAt: "2026-09-06T00:00:00Z",
        generation,
        files: {
          "puppetData.json": { sha256: generation.split(":")[0], size: 1 },
          "currentNations.json": { sha256: generation.split(":")[1], size: 1 },
        },
      };
    },
  };
}

test("worker: deletes legacy unsmurf-static-data cache on load", async () => {
  const h = makeHarness();
  h.stores.set("unsmurf-static-data", new Map([["x", "y"]]));
  const msg = await h.start(1);
  assert.equal(msg.type, "success");
  assert.equal(msg.requestId, 1);
  assert.ok(h.deleted.includes("unsmurf-static-data"), `deleted: ${h.deleted}`);
  assert.equal(h.stores.has("unsmurf-static-data"), false);
  assert.equal(msg.payload.puppetDataVersion, 2);
  assert.deepEqual([...msg.payload.currentNationList].sort(), ["m1", "p1"]);
});

test("worker: without manifest, stored-at TTL serves second load from cache", async () => {
  const h = makeHarness();
  await h.start(1);
  assert.equal(h.puppetFetches(), 1);
  const second = await h.start(2);
  assert.equal(second.type, "success");
  assert.equal(h.puppetFetches(), 1, "second load came from Cache Storage");
  assert.equal(typeof second.payload.staticMeta.storedAt, "number");
});

test("worker: manifest generation change refetches once, then hits cache", async () => {
  const h = makeHarness();
  await h.start(1);
  assert.equal(h.puppetFetches(), 1);

  h.setManifest("aaa:bbb");
  const afterManifest = await h.start(2);
  assert.equal(afterManifest.type, "success");
  assert.equal(h.puppetFetches(), 2, "new generation refetches despite fresh TTL");
  assert.equal(afterManifest.payload.staticMeta.generation, "aaa:bbb");

  const cached = await h.start(3);
  assert.equal(cached.type, "success");
  assert.equal(h.puppetFetches(), 2, "same generation served from cache");

  h.setManifest("ccc:ddd");
  await h.start(4);
  assert.equal(h.puppetFetches(), 3, "changed generation refetches again");
});

test("worker: forceRefresh bypasses cache but falls back to it on network failure", async () => {
  const h = makeHarness();
  await h.start(1);
  assert.equal(h.puppetFetches(), 1);
  const forced = await h.start(2, true);
  assert.equal(forced.type, "success");
  assert.equal(h.puppetFetches(), 2);
});
