import test from "node:test";
import assert from "node:assert/strict";
import {
  compositeTradeKey,
  watermarkOf,
  mergeTrades,
  sincetimeForWatermark,
  compressBytes,
  decompressBytes,
  createMemoryAdapter,
  createIdbAdapter,
  createTradeBucket,
  createGlobalTradeBudget,
  fullSyncIntervalMs,
  clearLegacyTradeLocalStorage,
} from "../src/tradeCache.js";

function trade(timestamp, overrides = {}) {
  return {
    buyer: "buyer1",
    seller: "seller1",
    card_id: 42,
    season: 4,
    category: "L",
    price: 100,
    timestamp,
    card_name: "Testlandia",
    ...overrides,
  };
}

// --- Minimal fake IndexedDB implementing only what createIdbAdapter uses ---
class FakeRequest {
  constructor() {
    this.result = undefined;
    this.error = null;
    this.onsuccess = null;
    this.onerror = null;
    this.onupgradeneeded = null;
  }
  succeed(result) {
    this.result = result;
    queueMicrotask(() => this.onsuccess?.());
  }
}
class FakeObjectStore {
  constructor(map) {
    this.map = map;
  }
  get(key) {
    const req = new FakeRequest();
    const value = this.map.get(key);
    req.succeed(value ? structuredClone(value) : undefined);
    return req;
  }
  put(value) {
    const req = new FakeRequest();
    this.map.set(value.key, structuredClone(value));
    req.succeed(value.key);
    return req;
  }
  delete(key) {
    const req = new FakeRequest();
    this.map.delete(key);
    req.succeed(undefined);
    return req;
  }
  clear() {
    const req = new FakeRequest();
    this.map.clear();
    req.succeed(undefined);
    return req;
  }
  getAll() {
    const req = new FakeRequest();
    req.succeed([...this.map.values()].map((v) => structuredClone(v)));
    return req;
  }
}
class FakeTransaction {
  constructor(db) {
    this.db = db;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
    this.error = null;
    setTimeout(() => this.oncomplete?.(), 0);
  }
  objectStore() {
    return new FakeObjectStore(this.db.stores.get("entries"));
  }
}
class FakeDatabase {
  constructor() {
    this.stores = new Map([["entries", new Map()]]);
    this.objectStoreNames = { contains: (n) => this.stores.has(n) };
  }
  createObjectStore(name) {
    if (!this.stores.has(name)) this.stores.set(name, new Map());
    return new FakeObjectStore(this.stores.get(name));
  }
  transaction() {
    return new FakeTransaction(this);
  }
}
class FakeIndexedDB {
  constructor() {
    this.dbs = new Map();
  }
  open(name) {
    const req = new FakeRequest();
    const isNew = !this.dbs.has(name);
    if (isNew) this.dbs.set(name, new FakeDatabase());
    req.result = this.dbs.get(name);
    if (isNew) {
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        queueMicrotask(() => req.onsuccess?.());
      });
    } else {
      queueMicrotask(() => req.onsuccess?.());
    }
    return req;
  }
}

test("mergeTrades unions by identity, dedupes overlap, sorts newest first", () => {
  const existing = [trade(300), trade(200), trade(100)];
  const incoming = [trade(400), trade(300), trade(200)]; // 300/200 are overlap
  const merged = mergeTrades(existing, incoming);
  assert.deepEqual(merged.map((t) => t.timestamp), [400, 300, 200, 100]);
});

test("mergeTrades preserves genuine duplicate rows (multiset max)", () => {
  const gift = trade(100, { price: 0 });
  const existing = [gift, { ...gift }];
  const merged = mergeTrades(existing, [{ ...gift }]); // overlap redelivers one copy
  assert.equal(merged.length, 2);
  const grown = mergeTrades(existing, [{ ...gift }, { ...gift }, { ...gift }]);
  assert.equal(grown.length, 3);
});

test("mergeTrades with empty incoming returns a copy of existing", () => {
  const existing = [trade(2), trade(1)];
  const merged = mergeTrades(existing, []);
  assert.deepEqual(merged, existing);
  assert.notEqual(merged, existing);
});

test("compositeTradeKey distinguishes records differing in any field", () => {
  const base = trade(100);
  assert.notEqual(compositeTradeKey(base), compositeTradeKey({ ...base, price: 101 }));
  assert.notEqual(compositeTradeKey(base), compositeTradeKey({ ...base, buyer: "other" }));
  assert.equal(compositeTradeKey(base), compositeTradeKey({ ...base }));
});

test("watermarkOf returns max timestamp or null", () => {
  assert.equal(watermarkOf([trade(5), trade(9), trade(2)]), 9);
  assert.equal(watermarkOf([]), null);
});

test("sincetimeForWatermark subtracts the margin and formats a UTC date", () => {
  const wm = Math.floor(Date.parse("2026-09-06T02:53:54Z") / 1000);
  assert.equal(sincetimeForWatermark(wm, 7), "2026-08-30");
  assert.equal(sincetimeForWatermark(wm, 0), "2026-09-06");
});

test("gzip compression round-trips and shrinks repetitive trade JSON a lot", async () => {
  const trades = Array.from({ length: 500 }, (_, i) =>
    trade(1700000000 + i * 3600, { buyer: `buyer_${i % 40}`, seller: `seller_${i % 60}` })
  );
  const raw = new TextEncoder().encode(JSON.stringify(trades));
  if (typeof CompressionStream === "undefined") {
    const { codec } = await compressBytes(raw);
    assert.equal(codec, "none");
    return;
  }
  const { codec, bytes } = await compressBytes(raw);
  assert.equal(codec, "gzip");
  assert.ok(bytes.byteLength < raw.byteLength / 3, `expected big shrink, got ${bytes.byteLength} vs ${raw.byteLength}`);
  const back = await decompressBytes(bytes, codec);
  assert.equal(new TextDecoder().decode(back), new TextDecoder().decode(raw));
});

test("bucket: cold miss loads full, fresh hit performs no network", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 1000000;
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 60000 });
  let fullCalls = 0;
  const loadFull = async () => {
    fullCalls++;
    return [trade(3000), trade(2000)];
  };
  const first = await bucket.fetchThrough("seller:k16", { loadFull });
  assert.equal(first.source, "network");
  assert.equal(first.value.length, 2);
  assert.equal(fullCalls, 1);

  // Simulate a reload: a new bucket over the same storage (cold memory tier).
  const reloaded = createTradeBucket({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 60000 });
  const second = await reloaded.fetchThrough("seller:k16", {
    loadFull: async () => {
      throw new Error("must not be called");
    },
  });
  assert.equal(second.source, "cache-fresh");
  assert.deepEqual(second.value.map((t) => t.timestamp), [3000, 2000]);
  assert.equal(second.watermark, 3000);
});

test("bucket: stale entry is served instantly and delta-merged via sincetime", async () => {
  const adapter = createMemoryAdapter();
  const t0 = Date.parse("2026-09-06T12:00:00Z");
  let nowVal = t0;
  const bucket = createTradeBucket({
    namespace: "card-trades",
    adapter,
    now: () => nowVal,
    freshMs: 1000,
    deltaMarginDays: 7,
  });
  await bucket.fetchThrough("card:1:4", {
    loadFull: async () => [trade(300), trade(200), trade(100)],
  });

  nowVal = t0 + 5000; // stale
  let seenSince = null;
  let update = null;
  const stale = await bucket.fetchThrough("card:1:4", {
    loadFull: async () => {
      throw new Error("delta path must not full-fetch");
    },
    loadDelta: async (since) => {
      seenSince = since;
      return [trade(400), trade(300)]; // 400 new, 300 overlap
    },
    onUpdate: (res) => {
      update = res;
    },
  });
  assert.equal(stale.source, "cache-stale");
  assert.deepEqual(stale.value.map((t) => t.timestamp), [300, 200, 100]); // old data immediately
  await stale.revalidated;
  // watermark 300 (epoch +300s) - 7 days -> 1969-12-25 (small synthetic timestamps)
  assert.equal(seenSince, sincetimeForWatermark(300, 7));
  assert.ok(update, "onUpdate fired");
  assert.equal(update.mode, "delta");
  assert.equal(update.changed, true);
  assert.deepEqual(update.value.map((t) => t.timestamp), [400, 300, 200, 100]);

  // fetchedAt advanced: next read is fresh again, no network.
  const after = await bucket.fetchThrough("card:1:4", {
    loadFull: async () => {
      throw new Error("must not be called");
    },
  });
  assert.equal(after.source, "cache-fresh");
  assert.deepEqual(after.value.map((t) => t.timestamp), [400, 300, 200, 100]);
});

test("bucket: unchanged delta does not rewrite value but refreshes freshness", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 0;
  const bucket = createTradeBucket({ namespace: "card-trades", adapter, now: () => nowVal, freshMs: 1000 });
  await bucket.fetchThrough("card:1:4", { loadFull: async () => [trade(300), trade(200)] });
  nowVal = 5000;
  let update = null;
  const stale = await bucket.fetchThrough("card:1:4", {
    loadFull: async () => {
      throw new Error("must not be called");
    },
    loadDelta: async () => [trade(300)], // pure overlap, nothing new
    onUpdate: (res) => {
      update = res;
    },
  });
  await stale.revalidated;
  assert.equal(update.changed, false);
  const after = await bucket.fetchThrough("card:1:4", {
    loadFull: async () => {
      throw new Error("must not be called");
    },
  });
  assert.equal(after.source, "cache-fresh");
});

test("bucket: entries older than fullSyncMs reconcile with a full fetch", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 0;
  const bucket = createTradeBucket({
    namespace: "card-trades",
    adapter,
    now: () => nowVal,
    freshMs: 1000,
    fullSyncMs: 10000,
  });
  await bucket.fetchThrough("card:1:4", { loadFull: async () => [trade(300)] });
  nowVal = 20000; // past full-sync horizon
  let deltaCalled = false;
  const stale = await bucket.fetchThrough("card:1:4", {
    loadFull: async () => [trade(500), trade(300)],
    loadDelta: async () => {
      deltaCalled = true;
      return [];
    },
  });
  const res = await stale.revalidated;
  assert.equal(deltaCalled, false);
  assert.equal(res.mode, "full");
  assert.deepEqual(res.value.map((t) => t.timestamp), [500, 300]);
});

test("bucket: concurrent stale revalidations are deduplicated", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 0;
  const bucket = createTradeBucket({ namespace: "card-trades", adapter, now: () => nowVal, freshMs: 1000 });
  await bucket.fetchThrough("card:1:4", { loadFull: async () => [trade(300)] });
  nowVal = 5000;
  let deltaCalls = 0;
  let resolveDelta;
  const gate = new Promise((r) => {
    resolveDelta = r;
  });
  const loadDelta = async () => {
    deltaCalls++;
    return gate;
  };
  const [a, b] = await Promise.all([
    bucket.fetchThrough("card:1:4", { loadFull: async () => [], loadDelta }),
    bucket.fetchThrough("card:1:4", { loadFull: async () => [], loadDelta }),
  ]);
  assert.equal(deltaCalls, 1);
  resolveDelta([trade(400)]);
  const [ra, rb] = await Promise.all([a.revalidated, b.revalidated]);
  assert.equal(ra, rb);
  assert.deepEqual(ra.value.map((t) => t.timestamp), [400, 300]);
});

test("bucket: fullRefresh always full-fetches; failure falls back to stale", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 0;
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 60000 });
  await bucket.fetchThrough("buyer:x", { loadFull: async () => [trade(100)] });

  const forced = await bucket.fetchThrough("buyer:x", {
    fullRefresh: true,
    loadFull: async () => [trade(200), trade(100)],
  });
  assert.equal(forced.source, "network");
  assert.equal(forced.mode, "full");
  assert.deepEqual(forced.value.map((t) => t.timestamp), [200, 100]);

  const fallback = await bucket.fetchThrough("buyer:x", {
    fullRefresh: true,
    loadFull: async () => {
      throw new Error("network down");
    },
  });
  assert.equal(fallback.source, "cache-stale");
  assert.ok(fallback.error instanceof Error);
  assert.deepEqual(fallback.value.map((t) => t.timestamp), [200, 100]);

  await assert.rejects(
    bucket.fetchThrough("buyer:never-seen", {
      fullRefresh: true,
      loadFull: async () => {
        throw new Error("network down");
      },
    }),
    /network down/
  );
});

test("bucket: manual forceRefresh is incremental (wide-margin delta), full only without watermark", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 0;
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 60000 });
  await bucket.fetchThrough("buyer:x", { loadFull: async () => [trade(300), trade(200)] });

  // Still fresh, but manual refresh must bypass freshness via delta only.
  let seenSince = null;
  const refreshed = await bucket.fetchThrough("buyer:x", {
    forceRefresh: true,
    loadFull: async () => {
      throw new Error("manual refresh must not full-fetch");
    },
    loadDelta: async (since) => {
      seenSince = since;
      return [trade(400), trade(300)];
    },
  });
  assert.equal(refreshed.source, "network");
  assert.equal(refreshed.mode, "delta");
  assert.deepEqual(refreshed.value.map((t) => t.timestamp), [400, 300, 200]);
  assert.equal(seenSince, sincetimeForWatermark(300, 30), "manual refresh uses the 30-day overlap margin");

  // Delta failure on manual refresh: keep serving the cached entry.
  const fallback = await bucket.fetchThrough("buyer:x", {
    forceRefresh: true,
    loadFull: async () => {
      throw new Error("must not full-fetch");
    },
    loadDelta: async () => {
      throw new Error("delta down");
    },
  });
  assert.equal(fallback.source, "cache-stale");
  assert.ok(fallback.error instanceof Error);
  assert.deepEqual(fallback.value.map((t) => t.timestamp), [400, 300, 200]);

  // Empty cached dataset has no watermark -> manual refresh full-fetches.
  await bucket.fetchThrough("buyer:empty", { loadFull: async () => [] });
  const filled = await bucket.fetchThrough("buyer:empty", {
    forceRefresh: true,
    loadFull: async () => [trade(10)],
    loadDelta: async () => {
      throw new Error("no delta without watermark");
    },
  });
  assert.equal(filled.mode, "full");
  assert.deepEqual(filled.value.map((t) => t.timestamp), [10]);
});

test("bucket: delta failure keeps serving stale and does not poison the entry", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 0;
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 1000 });
  await bucket.fetchThrough("seller:y", { loadFull: async () => [trade(100)] });
  nowVal = 5000;
  const stale = await bucket.fetchThrough("seller:y", {
    loadFull: async () => [trade(100)],
    loadDelta: async () => {
      throw new Error("delta down");
    },
  });
  assert.equal(stale.source, "cache-stale");
  await assert.rejects(stale.revalidated, /delta down/);
  const still = await bucket.get("seller:y");
  assert.deepEqual(still.value.map((t) => t.timestamp), [100]);
});

test("bucket: invalid data from loaders is rejected, not cached", async () => {
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter: createMemoryAdapter() });
  await assert.rejects(bucket.fetchThrough("seller:z", { loadFull: async () => ({ trades: [] }) }), TypeError);
  assert.equal(await bucket.get("seller:z"), null);
});

test("bucket: schema-mismatched and corrupt records are treated as misses and removed", async () => {
  const adapter = createMemoryAdapter();
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter });
  await adapter.set("seller:old", {
    key: "seller:old",
    schemaVersion: 99,
    codec: "none",
    bytes: new TextEncoder().encode("[]"),
    fetchedAt: 1,
    lastFullSyncAt: 1,
    watermark: null,
    count: 0,
    sizeBytes: 2,
    lastUsedAt: 1,
  });
  assert.equal(await bucket.get("seller:old"), null);
  assert.equal((await adapter.list()).length, 0);

  if (typeof CompressionStream !== "undefined") {
    await adapter.set("seller:corrupt", {
      key: "seller:corrupt",
      schemaVersion: 1,
      codec: "gzip",
      bytes: new TextEncoder().encode("not gzip data at all"),
      fetchedAt: 1,
      lastFullSyncAt: 1,
      watermark: null,
      count: 0,
      sizeBytes: 20,
      lastUsedAt: 1,
    });
    assert.equal(await bucket.get("seller:corrupt"), null);
    assert.equal((await adapter.list()).length, 0);
  }
});

test("bucket: LRU eviction is confined to its own namespace budget", async () => {
  // Incompressible-ish payloads so compressed sizes are predictable.
  const makeTrades = (seed) =>
    Array.from({ length: 200 }, (_, i) =>
      trade(1700000000 + i, { buyer: `b_${seed}_${i}_${Math.random().toString(36).slice(2, 12)}` })
    );
  let nowVal = 0;
  const nations = createTradeBucket({
    namespace: "nation-trades",
    adapter: createMemoryAdapter(),
    budgetBytes: 6000,
    now: () => nowVal,
  });
  const cards = createTradeBucket({
    namespace: "card-trades",
    adapter: createMemoryAdapter(),
    budgetBytes: 6000,
    now: () => nowVal,
  });

  nowVal = 1000;
  await nations.fetchThrough("seller:a", { loadFull: async () => makeTrades("a") });
  await cards.fetchThrough("card:9:4", { loadFull: async () => makeTrades("c") });
  const cardStatsBefore = await cards.stats();
  assert.equal(cardStatsBefore.entries, 1);

  nowVal = 2000;
  await nations.fetchThrough("seller:b", { loadFull: async () => makeTrades("b") });
  nowVal = 3000;
  await nations.fetchThrough("seller:c", { loadFull: async () => makeTrades("c") });

  // Nations bucket holds at most ~6000 bytes: the oldest entry was evicted.
  assert.equal(await nations.get("seller:a"), null);
  assert.ok(await nations.get("seller:c"));
  const nationStats = await nations.stats();
  assert.ok(nationStats.bytes <= 6000, `nation bucket over budget: ${nationStats.bytes}`);

  // Card bucket untouched by nation churn.
  const cardStatsAfter = await cards.stats();
  assert.equal(cardStatsAfter.entries, 1);
  assert.equal(cardStatsAfter.bytes, cardStatsBefore.bytes);
  assert.ok(await cards.get("card:9:4"));
});

test("bucket: entry larger than the whole budget is served from memory but not persisted", async () => {
  const adapter = createMemoryAdapter();
  const bucket = createTradeBucket({
    namespace: "nation-trades",
    adapter,
    budgetBytes: 10,
  });
  let calls = 0;
  const loadFull = async () => {
    calls++;
    return [trade(1), trade(2)];
  };
  const res = await bucket.fetchThrough("seller:huge", { loadFull });
  assert.equal(res.value.length, 2);
  // Session memory tier still serves it (no refetch within this bucket)...
  assert.equal((await bucket.get("seller:huge")).value.length, 2);
  await bucket.fetchThrough("seller:huge", { loadFull });
  assert.equal(calls, 1);
  // ...but nothing reached storage, so a fresh bucket (a reload) refetches.
  const reloaded = createTradeBucket({ namespace: "nation-trades", adapter, budgetBytes: 10 });
  assert.equal(await reloaded.get("seller:huge"), null);
  await reloaded.fetchThrough("seller:huge", { loadFull });
  assert.equal(calls, 2);
});

test("bucket: storage write failure degrades to session memory", async () => {
  const failingAdapter = createMemoryAdapter();
  failingAdapter.set = async () => {
    throw new Error("quota exceeded");
  };
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter: failingAdapter });
  let calls = 0;
  const loadFull = async () => {
    calls++;
    return [trade(10)];
  };
  const res = await bucket.fetchThrough("seller:x", { loadFull });
  assert.equal(res.value.length, 1);
  const again = await bucket.fetchThrough("seller:x", { loadFull });
  assert.equal(again.source, "cache-fresh");
  assert.equal(calls, 1);
});

test("idb adapter: persists across bucket instances over the same database", async () => {
  const fake = new FakeIndexedDB();
  const trades = [trade(300), trade(200), trade(100)];
  const b1 = createTradeBucket({
    namespace: "card-trades",
    adapter: createIdbAdapter("card-trades", { indexedDBImpl: fake, envSuffix: "prod" }),
  });
  await b1.fetchThrough("card:7:2", { loadFull: async () => trades });

  const b2 = createTradeBucket({
    namespace: "card-trades",
    adapter: createIdbAdapter("card-trades", { indexedDBImpl: fake, envSuffix: "prod" }),
  });
  const got = await b2.get("card:7:2");
  assert.deepEqual(got.value, trades);
  assert.equal(got.watermark, 300);
  assert.equal((await b2.stats()).entries, 1);

  // Different env suffix = different database (beta isolation).
  const betaGet = await createIdbAdapter("card-trades", { indexedDBImpl: fake, envSuffix: "beta" }).get("card:7:2");
  assert.equal(betaGet, undefined);

  await b2.clear();
  assert.equal(await b2.get("card:7:2"), null);
});

test("bucket: trimToBytes evicts oldest entries down to a target size", async () => {
  const makeTrades = (seed) =>
    Array.from({ length: 200 }, (_, i) =>
      trade(1700000000 + i, { buyer: `b_${seed}_${i}_${Math.random().toString(36).slice(2, 12)}` })
    );
  let nowVal = 1000;
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter: createMemoryAdapter(), budgetBytes: 1024 * 1024, now: () => nowVal });
  await bucket.fetchThrough("seller:a", { loadFull: async () => makeTrades("a") });
  nowVal = 2000;
  await bucket.fetchThrough("seller:b", { loadFull: async () => makeTrades("b") });
  const before = await bucket.stats();
  assert.equal(before.entries, 2);

  const after = await bucket.trimToBytes(3000);
  assert.ok(after <= 3000, `trimmed to ${after}`);
  assert.equal(await bucket.get("seller:a"), null); // oldest evicted
  assert.ok(await bucket.get("seller:b"));
});

test("global budget: combined cap evicts across buckets, newest write survives", async () => {
  const makeTrades = (seed) =>
    Array.from({ length: 200 }, (_, i) =>
      trade(1700000000 + i, { buyer: `b_${seed}_${i}_${Math.random().toString(36).slice(2, 12)}` })
    );
  let nowVal = 1000;
  const globalBudget = createGlobalTradeBudget({ totalBytes: 4500, floorPerBucketBytes: 0 });
  const nations = createTradeBucket({
    namespace: "nation-trades",
    adapter: createMemoryAdapter(),
    budgetBytes: 1024 * 1024,
    globalBudget,
    now: () => nowVal,
  });
  const cards = createTradeBucket({
    namespace: "card-trades",
    adapter: createMemoryAdapter(),
    budgetBytes: 1024 * 1024,
    globalBudget,
    now: () => nowVal,
  });

  await nations.fetchThrough("seller:a", { loadFull: async () => makeTrades("a") });
  nowVal = 2000;
  await cards.fetchThrough("card:9:4", { loadFull: async () => makeTrades("c") });

  const combined = (await nations.stats()).bytes + (await cards.stats()).bytes;
  assert.ok(combined <= 4500, `combined ${combined} over global cap`);
  assert.ok(await cards.get("card:9:4"), "just-written entry survives");
  assert.equal(await nations.get("seller:a"), null, "older sibling entry evicted");
});

test("global budget: per-bucket floor is respected even when total stays over cap", async () => {
  const makeTrades = (seed) =>
    Array.from({ length: 200 }, (_, i) =>
      trade(1700000000 + i, { buyer: `b_${seed}_${i}_${Math.random().toString(36).slice(2, 12)}` })
    );
  const globalBudget = createGlobalTradeBudget({ totalBytes: 1000, floorPerBucketBytes: 2500 });
  const nations = createTradeBucket({
    namespace: "nation-trades",
    adapter: createMemoryAdapter(),
    budgetBytes: 1024 * 1024,
    globalBudget,
  });
  const cards = createTradeBucket({
    namespace: "card-trades",
    adapter: createMemoryAdapter(),
    budgetBytes: 1024 * 1024,
    globalBudget,
  });
  await nations.fetchThrough("seller:a", { loadFull: async () => makeTrades("a") });
  await cards.fetchThrough("card:9:4", { loadFull: async () => makeTrades("c") });
  // Each bucket's sole entry would breach its floor if evicted, so both stay
  // even though the combined total exceeds the (impossible) 1000-byte cap.
  assert.ok(await nations.get("seller:a"));
  assert.ok(await cards.get("card:9:4"));
});

test("fullSyncIntervalMs scales with dataset size, capped at 6x", () => {
  const base = 30 * 86400000;
  assert.equal(fullSyncIntervalMs(0, base), base);
  assert.equal(fullSyncIntervalMs(25000, base), base);
  assert.equal(fullSyncIntervalMs(50000, base), base * 2);
  assert.equal(fullSyncIntervalMs(150000, base), base * 6);
  assert.equal(fullSyncIntervalMs(1000000, base), base * 6);
});

test("bucket: huge datasets defer full reconciliation past the base interval", async () => {
  const many = Array.from({ length: 26000 }, (_, i) => trade(1700000000 - i));
  let nowVal = 0;
  const bucket = createTradeBucket({
    namespace: "nation-trades",
    adapter: createMemoryAdapter(),
    now: () => nowVal,
    freshMs: 1000,
    fullSyncMs: 10000,
  });
  await bucket.fetchThrough("buyer:giant", { loadFull: async () => many });
  // scaled interval = 10000 * 26000/25000 = 10400
  nowVal = 10200; // past base 10000, within scaled interval -> delta, not full
  let deltaCalls = 0;
  let fullCalls = 0;
  const loaders = {
    loadFull: async () => {
      fullCalls++;
      return many;
    },
    loadDelta: async () => {
      deltaCalls++;
      return [];
    },
  };
  const stale1 = await bucket.fetchThrough("buyer:giant", loaders);
  const res1 = await stale1.revalidated;
  assert.equal(res1.mode, "delta");
  assert.equal(fullCalls, 0);

  nowVal = 11201; // past scaled interval (10400) and past fresh window -> full reconciliation
  const stale2 = await bucket.fetchThrough("buyer:giant", loaders);
  const res2 = await stale2.revalidated;
  assert.equal(res2.mode, "full");
  assert.equal(fullCalls, 1);
  assert.equal(deltaCalls, 1);
});

test("segment append: delta writes only additions; reload merges base + segment", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 100000;
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 1000 });
  const base = Array.from({ length: 2000 }, (_, i) => trade(3000 - i));
  await bucket.fetchThrough("seller:s", { loadFull: async () => base });
  const baseBefore = await adapter.get("seller:s");

  nowVal += 5000;
  const stale = await bucket.fetchThrough("seller:s", {
    loadFull: async () => {
      throw new Error("delta path must not full-fetch");
    },
    loadDelta: async () => [trade(4000), trade(3000)], // 4000 new, 3000 overlap
  });
  const res = await stale.revalidated;
  assert.equal(res.mode, "delta");
  assert.equal(res.value.length, 2001);
  assert.deepEqual(res.value.slice(0, 2).map((t) => t.timestamp), [4000, 3000]);

  const records = await adapter.list();
  const segments = records.filter((r) => r.kind === "segment");
  assert.equal(segments.length, 1);
  assert.equal(segments[0].count, 1); // only the genuinely new trade
  assert.ok(segments[0].bytes.byteLength < baseBefore.bytes.byteLength);
  const baseAfter = records.find((r) => r.key === "seller:s");
  assert.equal(baseAfter.bytes, baseBefore.bytes); // payload untouched (no recompression)

  const reloaded = createTradeBucket({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 1000 });
  const got = await reloaded.get("seller:s");
  assert.equal(got.value.length, 2001);
  assert.deepEqual(got.value.slice(0, 2).map((t) => t.timestamp), [4000, 3000]);
  assert.equal(got.watermark, 4000);
});

test("segment append: compaction rewrites base and drops segments after 8 deltas", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 0;
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 1000 });
  const base = Array.from({ length: 20000 }, (_, i) => trade(20000 - i));
  await bucket.fetchThrough("seller:big", { loadFull: async () => base });

  let nextTs = 20001;
  for (let i = 0; i < 9; i++) {
    nowVal += 5000;
    const newTrade = trade(nextTs++);
    const stale = await bucket.fetchThrough("seller:big", {
      loadFull: async () => {
        throw new Error("delta path must not full-fetch");
      },
      loadDelta: async () => [newTrade],
    });
    await stale.revalidated;
    if (i === 7) {
      const segs = (await adapter.list()).filter((r) => r.kind === "segment");
      assert.equal(segs.length, 8);
    }
  }
  const records = await adapter.list();
  assert.equal(records.filter((r) => r.kind === "segment").length, 0, "compaction dropped segments");
  const got = await bucket.get("seller:big");
  assert.equal(got.count, 20009);
  assert.equal(got.watermark, 20009);
});

test("segment append: corrupt segment invalidates the whole entry", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 0;
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 1000 });
  const base = Array.from({ length: 2000 }, (_, i) => trade(2000 - i));
  await bucket.fetchThrough("seller:s", { loadFull: async () => base });
  nowVal = 5000;
  const stale = await bucket.fetchThrough("seller:s", {
    loadFull: async () => base,
    loadDelta: async () => [trade(3000)],
  });
  await stale.revalidated;
  const seg = (await adapter.list()).find((r) => r.kind === "segment");
  assert.ok(seg);
  await adapter.set(seg.key, { ...seg, bytes: new TextEncoder().encode("garbage-not-gzip") });

  const reloaded = createTradeBucket({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 1000 });
  assert.equal(await reloaded.get("seller:s"), null);
  assert.equal((await adapter.list()).length, 0, "base and segments cleaned up");
});

test("segment append: budget eviction removes base and segments together", async () => {
  const makeTrades = (seed, startTs, count = 300) =>
    Array.from({ length: count }, (_, i) =>
      trade(startTs + i, { buyer: `b_${seed}_${i}_${Math.random().toString(36).slice(2, 12)}` })
    );
  const adapter = createMemoryAdapter();
  let nowVal = 1000;
  const bucket = createTradeBucket({
    namespace: "nation-trades",
    adapter,
    budgetBytes: 6000,
    freshMs: 1000,
    now: () => nowVal,
  });
  await bucket.fetchThrough("seller:a", { loadFull: async () => makeTrades("a", 1700000000) });
  nowVal = 3000;
  const additions = makeTrades("a2", 1700001000, 30); // small vs base: stays a segment
  const stale = await bucket.fetchThrough("seller:a", {
    loadFull: async () => {
      throw new Error("delta path must not full-fetch");
    },
    loadDelta: async () => additions,
  });
  await stale.revalidated;
  assert.equal((await adapter.list()).filter((r) => r.kind === "segment").length, 1);

  nowVal = 4000;
  await bucket.fetchThrough("seller:b", { loadFull: async () => makeTrades("b", 1700002000) });
  assert.equal(await bucket.get("seller:a"), null);
  assert.ok(await bucket.get("seller:b"));
  const records = await adapter.list();
  assert.equal(records.filter((r) => r.kind === "segment").length, 0, "no orphaned segments left");
  assert.ok((await bucket.stats()).bytes <= 6000);
});

test("bucket: clear() during in-flight revalidation is not undone by its persist", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 0;
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 1000 });
  await bucket.fetchThrough("seller:z", { loadFull: async () => [trade(100)] });
  nowVal = 5000;
  let resolveDelta;
  const stale = await bucket.fetchThrough("seller:z", {
    loadFull: async () => [trade(100)],
    loadDelta: () => new Promise((r) => { resolveDelta = r; }),
  });
  await bucket.clear();
  resolveDelta([trade(200)]);
  await stale.revalidated;
  assert.equal(await bucket.get("seller:z"), null);
  assert.equal((await adapter.list()).length, 0);
});

test("bucket: manual refresh does not join a weaker in-flight delta; it chains after", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 0;
  const bucket = createTradeBucket({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 1000 });
  await bucket.fetchThrough("seller:m", { loadFull: async () => [trade(300), trade(200)] });
  nowVal = 5000;

  const sinces = [];
  const deferreds = [];
  const loadDelta = (since) => {
    sinces.push(since);
    return new Promise((r) => deferreds.push(r));
  };
  const auto = await bucket.fetchThrough("seller:m", {
    loadFull: async () => { throw new Error("must not full-fetch"); },
    loadDelta,
  });
  assert.equal(auto.source, "cache-stale");
  const manualPromise = bucket.fetchThrough("seller:m", {
    forceRefresh: true,
    loadFull: async () => { throw new Error("must not full-fetch"); },
    loadDelta,
  });
  deferreds[0]([trade(400)]);
  await auto.revalidated;
  for (let i = 0; i < 100 && deferreds.length < 2; i++) {
    await new Promise((r) => setTimeout(r, 1));
  }
  assert.equal(deferreds.length, 2, "manual refresh chained its own delta after the auto one");
  assert.equal(sinces[0], sincetimeForWatermark(300, 7));
  assert.equal(sinces[1], sincetimeForWatermark(400, 30));
  deferreds[1]([trade(500)]);
  const manual = await manualPromise;
  assert.equal(manual.mode, "delta");
  assert.deepEqual(manual.value.map((t) => t.timestamp), [500, 400, 300, 200]);
});

test("segment append: two buckets (tabs) appending concurrently union their segments", async () => {
  const adapter = createMemoryAdapter();
  let nowVal = 0;
  const base = Array.from({ length: 2000 }, (_, i) => trade(3000 - i));
  const opts = () => ({ namespace: "nation-trades", adapter, now: () => nowVal, freshMs: 1000 });
  const bucketA = createTradeBucket(opts());
  await bucketA.fetchThrough("seller:shared", { loadFull: async () => base });
  const bucketB = createTradeBucket(opts());
  await bucketB.fetchThrough("seller:shared", {
    loadFull: async () => { throw new Error("B must load from storage"); },
  });

  nowVal = 5000;
  const staleA = await bucketA.fetchThrough("seller:shared", {
    loadFull: async () => base,
    loadDelta: async () => [trade(4000)],
  });
  await staleA.revalidated;

  nowVal = 6000;
  const staleB = await bucketB.fetchThrough("seller:shared", {
    loadFull: async () => base,
    loadDelta: async () => [trade(5000)],
  });
  await staleB.revalidated;

  const bucketC = createTradeBucket(opts());
  const got = await bucketC.get("seller:shared");
  assert.equal(got.count, 2002);
  assert.deepEqual(got.value.slice(0, 3).map((t) => t.timestamp), [5000, 4000, 3000]);
  assert.equal((await adapter.list()).filter((r) => r.kind === "segment").length, 2);
});

test("clearLegacyTradeLocalStorage removes prod and beta legacy keys only", () => {
  const storage = {
    unsmurf_cache_buyer_k16: "1",
    unsmurf_cache_card_1_4: "2",
    unsmurfSettings: "keep",
    unsmurf_random_state: "keep",
  };
  Object.defineProperty(storage, "removeItem", {
    value: (k) => delete storage[k],
    enumerable: false,
  });
  const removed = clearLegacyTradeLocalStorage(storage);
  assert.equal(removed, 2);
  assert.deepEqual(Object.keys(storage).sort(), ["unsmurfSettings", "unsmurf_random_state"].sort());
});

test("clearLegacyTradeLocalStorage works under the beta Storage patch (physical keys)", () => {
  // Simulate beta: physical keys carry beta_ prefix and removeItem prepends
  // it again (public/index.html patch). Passing physical keys straight to
  // removeItem would double-prefix and no-op.
  const storage = {
    beta_unsmurf_cache_buyer_k16: "1",
    beta_unsmurf_cache_card_1_4: "2",
    beta_unsmurfSettings: "keep",
    beta_unsmurf_random_state: "keep",
  };
  Object.defineProperty(storage, "removeItem", {
    value: (k) => delete storage[`beta_${k}`],
    enumerable: false,
  });
  const removed = clearLegacyTradeLocalStorage(storage);
  assert.equal(removed, 2);
  assert.deepEqual(Object.keys(storage).sort(), ["beta_unsmurfSettings", "beta_unsmurf_random_state"].sort());
});
