// tradeCache.js
//
// Persistent cache for Maki trade history (nation + card queries).
//
// Historical trades are append-only, so this layer is built around three
// ideas:
//
//  1. Separate buckets per namespace (nation trades vs card trades), each
//     with its own byte budget and LRU eviction *within* the bucket. A flood
//     of nation lookups can never starve card entries (or vice versa), and
//     because trades live in IndexedDB — not localStorage — they can never
//     exhaust the small, separate localStorage quota that settings and the
//     random-nation state depend on.
//  2. Compression. Payloads are gzip-compressed (CompressionStream, native
//     in all modern browsers) before storage and held as parsed objects in
//     an in-memory tier during the session. Real payloads compress ~20x,
//     turning "one busy nation doesn't fit in localStorage" into ~100 KB.
//  3. Delta sync via the API's `sincetime` date filter. Instead of
//     re-downloading full history once stale, we ask only for trades since
//     (watermark - overlap margin) and merge. A periodic full fetch (default
//     30 days) reconciles any upstream corrections/deletions.
//
// Reads follow stale-while-revalidate: fresh entries are served directly,
// stale entries are served immediately while revalidation runs in the
// background (callers may pass `onUpdate` to receive the merged result).
// Network failure never discards a usable cached copy.
//
// This module intentionally has no imports so Node's test runner can load
// it directly. Storage is behind a small adapter interface: IndexedDB in
// the browser, an in-memory Map elsewhere (tests / unsupported browsers).

export const TRADE_BUCKET_NATIONS = "nation-trades";
export const TRADE_BUCKET_CARDS = "card-trades";

export const DEFAULT_FRESH_MS = 15 * 60 * 1000;
export const DEFAULT_FULL_SYNC_MS = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_DELTA_MARGIN_DAYS = 7;
// Manual refresh uses a wider overlap than automatic delta sync: a click
// is an explicit "show me everything new", and re-requesting 30 days of a
// dataset's trades is still tiny next to a full history fetch.
export const DEFAULT_REFRESH_MARGIN_DAYS = 30;
export const DEFAULT_BUCKET_BUDGET_BYTES = 32 * 1024 * 1024;
// Combined cap for the two singleton trade buckets. The sum of the
// per-bucket caps (40 MB nations + 24 MB cards) exceeds this, so when both
// namespaces are heavy the global LRU wins — each bucket keeps an 8 MB
// floor so neither can starve the other entirely.
export const DEFAULT_GLOBAL_TRADE_BUDGET_BYTES = 48 * 1024 * 1024;
export const DEFAULT_BUCKET_FLOOR_BYTES = 8 * 1024 * 1024;
// Record schema v1. Segment-append fields (kind/baseKey/segmentKeys/
// nextSegSeq) are optional additions within v1: records without them are
// whole-dataset entries and decode exactly as before. A future incompatible
// shape change should bump this (and the IDB version below, kept in sync);
// readRecord then treats old records as misses and they are refetched —
// cache data is disposable, so drop-and-refetch is the migration path.
const SCHEMA_VERSION = 1;
export const TRADE_CACHE_DB_VERSION = SCHEMA_VERSION;

/** Identity of a trade record. The API exposes no id, so the full row is the key. */
export function compositeTradeKey(trade) {
  return [
    trade?.buyer ?? "",
    trade?.seller ?? "",
    trade?.card_id ?? "",
    trade?.season ?? "",
    trade?.category ?? "",
    trade?.price ?? "",
    trade?.timestamp ?? "",
    trade?.card_name ?? "",
  ].join("\\u0000");
}

export function watermarkOf(trades) {
  let max = null;
  for (const t of trades || []) {
    const ts = t?.timestamp;
    if (typeof ts === "number" && (max === null || ts > max)) max = ts;
  }
  return max;
}

/**
 * Merge a delta slice (trades since some date, possibly overlapping the
 * cached range) into the cached set. Multiset semantics: for each distinct
 * trade identity the merged count is max(cached, delta), so genuine
 * duplicate rows (identical in every field) are preserved and overlap
 * re-delivery never double-counts. Returns a new array, newest first.
 */
/**
 * The records in `incoming` that are genuinely new relative to `existing`
 * (multiset difference). These are exactly what segment-append storage
 * persists per delta sync — usually a handful of trades.
 */
export function addedTrades(existing, incoming) {
  const base = Array.isArray(existing) ? existing : [];
  if (!Array.isArray(incoming) || incoming.length === 0) return [];

  const existingCounts = new Map();
  for (const t of base) {
    const k = compositeTradeKey(t);
    existingCounts.set(k, (existingCounts.get(k) || 0) + 1);
  }

  const incomingByKey = new Map();
  for (const t of incoming) {
    const k = compositeTradeKey(t);
    if (!incomingByKey.has(k)) incomingByKey.set(k, []);
    incomingByKey.get(k).push(t);
  }

  const additions = [];
  for (const [key, records] of incomingByKey) {
    const extra = records.length - (existingCounts.get(key) || 0);
    for (let i = 0; i < extra; i++) additions.push(records[i]);
  }
  return additions;
}

export function mergeTrades(existing, incoming) {
  const base = Array.isArray(existing) ? existing : [];
  if (!Array.isArray(incoming) || incoming.length === 0) return [...base];
  const merged = [...base, ...addedTrades(base, incoming)];
  merged.sort((a, b) => (b?.timestamp || 0) - (a?.timestamp || 0));
  return merged;
}

/**
 * The `sincetime` query value for a delta request: the UTC date of
 * (watermark - margin). Date strings are what the Maki API expects —
 * numeric timestamps make its handler error out.
 */
export function sincetimeForWatermark(watermarkTs, marginDays = DEFAULT_DELTA_MARGIN_DAYS) {
  const ms = (watermarkTs || 0) * 1000 - marginDays * 86400000;
  return new Date(Math.max(0, ms)).toISOString().slice(0, 10);
}

/**
 * Full-reconciliation interval scaled by dataset size. A 200k-trade nation
 * costs Maki ~a minute per full fetch; reconciling it monthly (the base
 * interval) is wasteful when delta sync already catches appends and the
 * 7-day overlap catches late inserts. Datasets up to ~25k trades use the
 * base interval; larger ones scale up to 6x (30d -> 180d at ~150k+).
 */
export function fullSyncIntervalMs(count, baseMs = DEFAULT_FULL_SYNC_MS) {
  if (!count || count <= 25000) return baseMs;
  return baseMs * Math.min(6, count / 25000);
}

function isValidTrades(value) {
  return Array.isArray(value);
}

// --- Compression -----------------------------------------------------------

function bytesToStream(bytes) {
  if (typeof Blob !== "undefined" && typeof Blob.prototype.stream === "function") {
    return new Blob([bytes]).stream();
  }
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function streamToBytes(stream) {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function compressBytes(bytes) {
  if (typeof CompressionStream === "undefined") return { codec: "none", bytes };
  try {
    const stream = bytesToStream(bytes).pipeThrough(new CompressionStream("gzip"));
    return { codec: "gzip", bytes: await streamToBytes(stream) };
  } catch {
    return { codec: "none", bytes };
  }
}

export async function decompressBytes(bytes, codec) {
  if (codec === "none" || codec == null) return bytes;
  if (codec === "gzip") {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("gzip decompression unavailable");
    }
    const stream = bytesToStream(bytes).pipeThrough(new DecompressionStream("gzip"));
    return streamToBytes(stream);
  }
  throw new Error(`unknown trade-cache codec: ${codec}`);
}

// --- Storage adapters --------------------------------------------------------

export function createMemoryAdapter() {
  const store = new Map();
  return {
    async get(key) {
      const rec = store.get(key);
      return rec ? { ...rec } : undefined;
    },
    async set(key, record) {
      store.set(key, record);
    },
    async delete(key) {
      store.delete(key);
    },
    async clear() {
      store.clear();
    },
    async list() {
      return [...store.values()].map((r) => ({ ...r }));
    },
  };
}

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("indexedDB transaction aborted"));
  });
}

/**
 * IndexedDB adapter: one database per bucket namespace
 * (`unsmurf-{env}-{namespace}-v1`), one object store. Records carry the
 * compressed payload plus small metadata (size, timestamps, watermark).
 */
export function createIdbAdapter(namespace, { indexedDBImpl, envSuffix = "prod" } = {}) {
  const idb = indexedDBImpl || globalThis.indexedDB;
  const dbName = `unsmurf-${envSuffix}-${namespace}-v1`;
  let dbPromise = null;

  async function openDb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = idb.open(dbName, TRADE_CACHE_DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("entries")) {
            db.createObjectStore("entries", { keyPath: "key" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      dbPromise.catch(() => {
        dbPromise = null;
      });
    }
    return dbPromise;
  }

  async function store(mode) {
    const db = await openDb();
    const tx = db.transaction("entries", mode);
    const done = transactionDone(tx);
    done.catch(() => {}); // callers that bail on the request must not leak rejections
    return { tx, objectStore: tx.objectStore("entries"), done };
  }

  return {
    async get(key) {
      const { objectStore, done } = await store("readonly");
      const value = await requestToPromise(objectStore.get(key));
      await done.catch(() => {});
      return value;
    },
    async set(key, record) {
      const { objectStore, done } = await store("readwrite");
      const req = objectStore.put(record);
      await requestToPromise(req);
      await done;
    },
    async delete(key) {
      const { objectStore, done } = await store("readwrite");
      await requestToPromise(objectStore.delete(key));
      await done;
    },
    async clear() {
      const { objectStore, done } = await store("readwrite");
      await requestToPromise(objectStore.clear());
      await done;
    },
    async list() {
      const { objectStore, done } = await store("readonly");
      const value = await requestToPromise(objectStore.getAll());
      await done.catch(() => {});
      return value || [];
    },
  };
}

function defaultEnvSuffix() {
  try {
    return globalThis.location?.pathname?.includes("/beta/") ? "beta" : "prod";
  } catch {
    return "prod";
  }
}

export function resolveBucketAdapter(namespace, options = {}) {
  if (options.adapter) return options.adapter;
  const idb = options.indexedDBImpl || globalThis.indexedDB;
  if (idb) {
    return createIdbAdapter(namespace, {
      indexedDBImpl: idb,
      envSuffix: options.envSuffix || defaultEnvSuffix(),
    });
  }
  return createMemoryAdapter();
}

// --- Bucket ------------------------------------------------------------------

// Segment-append storage: a dataset is one base record (full-sync blob) at
// `key` plus small segment records for each delta's additions, indexed by
// `segmentKeys` on the base record. Delta syncs for huge datasets then
// compress/write only the new trades instead of rewriting the whole blob;
// compaction (whole rewrite) happens when segments accumulate past the
// thresholds in persistSegment. Caller keys never contain NUL, so segment
// keys cannot collide with dataset keys.
const SEGMENT_SEP = String.fromCharCode(0);
function segmentKeyFor(baseKey, seq) {
  // Random suffix (seq kept for signature compat): two tabs appending
  // segments concurrently must never collide on the same record key.
  const rand = Math.random().toString(36).slice(2, 10);
  return `${baseKey}${SEGMENT_SEP}seg${SEGMENT_SEP}${seq}-${rand}`;
}

export function createTradeBucket({
  namespace,
  budgetBytes = DEFAULT_BUCKET_BUDGET_BYTES,
  freshMs = DEFAULT_FRESH_MS,
  fullSyncMs = DEFAULT_FULL_SYNC_MS,
  deltaMarginDays = DEFAULT_DELTA_MARGIN_DAYS,
  refreshMarginDays = DEFAULT_REFRESH_MARGIN_DAYS,
  schemaVersion = SCHEMA_VERSION,
  now = () => Date.now(),
  adapter,
  indexedDBImpl,
  envSuffix,
  globalBudget,
} = {}) {
  const store = adapter || resolveBucketAdapter(namespace, { indexedDBImpl, envSuffix });
  const memory = new Map(); // key -> decoded entry (session tier)
  const inflight = new Map(); // key -> { promise, mode, marginDays }
  let cacheGeneration = 0; // bumped by clear(); in-flight persists check it
  let api = null; // assigned at construction; used for global-budget exclusion

  function enforceMemoryCap(excludeKey = null) {
    while (memory.size > 64) {
      const oldest = memory.keys().next().value;
      if (oldest === excludeKey || oldest === undefined) break;
      memory.delete(oldest);
    }
  }

  async function readRecord(key) {
    try {
      const rec = await store.get(key);
      if (!rec || rec.schemaVersion !== schemaVersion || rec.key !== key) {
        if (rec) await store.delete(key).catch(() => {});
        return null;
      }
      return rec;
    } catch {
      return null;
    }
  }

  async function decodeTradesRecord(record) {
    const bytes = await decompressBytes(record.bytes, record.codec);
    const trades = JSON.parse(new TextDecoder().decode(bytes));
    if (!isValidTrades(trades)) throw new Error("cached trades are not an array");
    return trades;
  }

  async function decodeEntry(key, record) {
    const segmentKeys = Array.isArray(record.segmentKeys) ? record.segmentKeys : [];
    try {
      let trades = await decodeTradesRecord(record);
      let segmentBytes = 0;
      for (const segKey of segmentKeys) {
        const segRecord = await readRecord(segKey);
        if (!segRecord || segRecord.kind !== "segment" || segRecord.baseKey !== key) {
          throw new Error("missing or invalid segment record");
        }
        trades = mergeTrades(trades, await decodeTradesRecord(segRecord));
        segmentBytes += segRecord.sizeBytes ?? segRecord.bytes?.byteLength ?? 0;
      }
      const baseBytes = record.sizeBytes ?? record.bytes?.byteLength ?? 0;
      return {
        key,
        raw: record,
        persisted: true,
        trades,
        fetchedAt: record.fetchedAt,
        lastFullSyncAt: record.lastFullSyncAt,
        watermark: record.watermark ?? watermarkOf(trades),
        count: trades.length,
        sizeBytes: baseBytes + segmentBytes,
        segmentKeys: [...segmentKeys],
        segmentBytes,
        nextSegSeq: record.nextSegSeq ?? segmentKeys.length + 1,
      };
    } catch {
      memory.delete(key);
      await store.delete(key).catch(() => {});
      for (const segKey of segmentKeys) await store.delete(segKey).catch(() => {});
      return null;
    }
  }

  async function getEntry(key) {
    if (memory.has(key)) return memory.get(key);
    const record = await readRecord(key);
    if (!record) return null;
    const entry = await decodeEntry(key, record);
    if (entry) {
      memory.set(key, entry);
      enforceMemoryCap(key);
    }
    return entry;
  }

  // Coarse LRU touch: at most once an hour per entry, so cache hits don't
  // rewrite compressed payloads just to bump a timestamp.
  async function touch(entry) {
    if (!entry.persisted || !entry.raw) return;
    const ts = now();
    if (ts - (entry.raw.lastUsedAt || 0) < 3600000) return;
    entry.raw.lastUsedAt = ts;
    await store.set(entry.key, entry.raw).catch(() => {});
  }

  // Evict least-recently-used entries (oldest lastUsedAt first) until the
  // bucket is within maxBytes, never dropping the bucket below floorBytes
  // and never evicting excludeKey. Returns the byte total afterwards.
  async function trimTo(maxBytes, { excludeKey = null, floorBytes = 0 } = {}) {
    let records;
    try {
      records = await store.list();
    } catch {
      return 0;
    }
    let total = 0;
    for (const r of records) total += r.sizeBytes ?? r.bytes?.byteLength ?? 0;
    // Eviction units are whole datasets: a base record plus its segment
    // records evict together (evicting a lone segment would silently
    // truncate the dataset). Orphan segments (base record gone) form
    // their own unit under the missing base key.
    const units = new Map();
    for (const r of records) {
      const baseKey = r.kind === "segment" && r.baseKey ? r.baseKey : r.key;
      if (!units.has(baseKey)) units.set(baseKey, { baseKey, keys: [], bytes: 0, lastUsedAt: 0 });
      const unit = units.get(baseKey);
      unit.keys.push(r.key);
      unit.bytes += r.sizeBytes ?? r.bytes?.byteLength ?? 0;
      unit.lastUsedAt = Math.max(unit.lastUsedAt, r.lastUsedAt || 0);
    }
    const victims = [...units.values()]
      .filter((u) => u.baseKey !== excludeKey)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    for (const victim of victims) {
      if (total <= maxBytes) break;
      if (total - victim.bytes < floorBytes) continue;
      for (const victimKey of victim.keys) await store.delete(victimKey).catch(() => {});
      memory.delete(victim.baseKey);
      total -= victim.bytes;
    }
    return total;
  }

  async function prune(excludeKey = null) {
    return trimTo(budgetBytes, { excludeKey });
  }

  async function persist(key, trades, { fetchedAt, lastFullSyncAt, expectedGen = null }) {
    const previous = memory.get(key);
    let previousSegmentKeys = previous?.segmentKeys || previous?.raw?.segmentKeys || [];
    if (!previous) {
      const existing = await readRecord(key).catch(() => null);
      if (existing && Array.isArray(existing.segmentKeys)) previousSegmentKeys = existing.segmentKeys;
    }
    const text = new TextEncoder().encode(JSON.stringify(trades));
    const { codec, bytes } = await compressBytes(text);
    const sizeBytes = bytes.byteLength;
    const record = {
      key,
      schemaVersion,
      codec,
      bytes,
      fetchedAt,
      lastFullSyncAt,
      watermark: watermarkOf(trades),
      count: trades.length,
      sizeBytes,
      lastUsedAt: fetchedAt,
      segmentKeys: [],
      nextSegSeq: 1,
    };
    const entry = {
      key,
      raw: record,
      persisted: false,
      trades,
      fetchedAt,
      lastFullSyncAt,
      watermark: record.watermark,
      count: trades.length,
      sizeBytes,
      segmentKeys: [],
      segmentBytes: 0,
      nextSegSeq: 1,
    };
    // A clear() during the fetch/compress above must not be undone by
    // this persist resurrecting the entry in memory or storage.
    if (expectedGen !== null && expectedGen !== cacheGeneration) return false;
    // The session memory tier always holds the entry, even when it cannot
    // be persisted (oversize or storage failure) — degradation is to
    // "cache lasts until reload", never to "refetch every lookup".
    memory.set(key, entry);
    enforceMemoryCap(key);
    if (sizeBytes > budgetBytes) return false;

    try {
      await store.set(key, record);
    } catch {
      // Quota pressure: evict within this bucket, then let the global
      // budget reclaim from sibling buckets, and retry once — else give
      // up quietly (memory tier still serves the entry this session).
      await prune(null).catch(() => {});
      await globalBudget?.enforce({ excludeBucket: api, excludeKey: key }).catch(() => {});
      try {
        await store.set(key, record);
      } catch {
        return false;
      }
    }
    if (expectedGen !== null && expectedGen !== cacheGeneration) {
      if (memory.get(key) === entry) memory.delete(key);
      await store.delete(key).catch(() => {});
      return false;
    }
    entry.persisted = true;
    // The new base supersedes any previous segments for this dataset.
    for (const segKey of previousSegmentKeys) {
      if (segKey !== key) await store.delete(segKey).catch(() => {});
    }
    await prune(key).catch(() => {});
    await globalBudget?.enforce({ excludeBucket: api, excludeKey: key }).catch(() => {});
    return true;
  }

  // Append one delta's additions as a segment record instead of rewriting
  // the whole (potentially multi-MB compressed) base blob. Falls back to a
  // whole rewrite when the base was never persisted or storage misbehaves,
  // and compacts (whole rewrite + segment deletion) once segments pile up:
  // more than 8 segments, or segment bytes over 25% of the base / 512 KB.
  async function persistSegment(key, entry, additions, mergedTrades, { fetchedAt, lastFullSyncAt, expectedGen = null }) {
    if (!entry?.persisted || !entry.raw) {
      return persist(key, mergedTrades, { fetchedAt, lastFullSyncAt, expectedGen });
    }
    const { codec, bytes } = await compressBytes(new TextEncoder().encode(JSON.stringify(additions)));
    if (expectedGen !== null && expectedGen !== cacheGeneration) return false;
    const seq = Date.now();
    const segKey = segmentKeyFor(key, seq);
    const segRecord = {
      key: segKey,
      baseKey: key,
      kind: "segment",
      seq,
      schemaVersion,
      codec,
      bytes,
      fetchedAt,
      lastFullSyncAt,
      watermark: watermarkOf(additions),
      count: additions.length,
      sizeBytes: bytes.byteLength,
      lastUsedAt: fetchedAt,
    };
    try {
      await store.set(segKey, segRecord);
    } catch {
      await prune(null).catch(() => {});
      await globalBudget?.enforce({ excludeBucket: api, excludeKey: key }).catch(() => {});
      try {
        await store.set(segKey, segRecord);
      } catch {
        return persist(key, mergedTrades, { fetchedAt, lastFullSyncAt, expectedGen });
      }
    }
    if (expectedGen !== null && expectedGen !== cacheGeneration) {
      await store.delete(segKey).catch(() => {});
      return false;
    }
    // Union with the freshest base index: another tab may have appended
    // its own segment since our entry was loaded — overwriting its
    // segmentKeys list would orphan (lose) that tab's additions.
    const freshBase = await readRecord(key).catch(() => null);
    entry.raw.segmentKeys = [...new Set([...(freshBase?.segmentKeys || []), segKey])];
    entry.raw.nextSegSeq = seq + 1;
    entry.raw.fetchedAt = fetchedAt;
    entry.raw.lastUsedAt = fetchedAt;
    entry.raw.watermark = Math.max(freshBase?.watermark || 0, watermarkOf(mergedTrades));
    entry.raw.count = Math.max(freshBase?.count || 0, mergedTrades.length);
    try {
      await store.set(key, entry.raw);
    } catch {
      return persist(key, mergedTrades, { fetchedAt, lastFullSyncAt, expectedGen });
    }
    entry.trades = mergedTrades;
    entry.fetchedAt = fetchedAt;
    entry.watermark = entry.raw.watermark;
    entry.count = mergedTrades.length;
    entry.segmentKeys = entry.raw.segmentKeys;
    entry.nextSegSeq = seq + 1;
    entry.segmentBytes = (entry.segmentBytes || 0) + bytes.byteLength;
    entry.sizeBytes = (entry.raw.sizeBytes ?? entry.raw.bytes?.byteLength ?? 0) + entry.segmentBytes;

    await prune(key).catch(() => {});
    await globalBudget?.enforce({ excludeBucket: api, excludeKey: key }).catch(() => {});

    const baseBytes = entry.raw.sizeBytes ?? entry.raw.bytes?.byteLength ?? 0;
    if (
      entry.segmentKeys.length > 8 ||
      entry.segmentBytes > 512 * 1024 ||
      (baseBytes > 0 && entry.segmentBytes > baseBytes * 0.25)
    ) {
      await persist(key, mergedTrades, { fetchedAt, lastFullSyncAt, expectedGen });
    }
    return true;
  }

  async function updateFetchedAt(entry, fetchedAt) {
    entry.fetchedAt = fetchedAt;
    if (entry.persisted && entry.raw) {
      entry.raw.fetchedAt = fetchedAt;
      entry.raw.lastUsedAt = fetchedAt;
      await store.set(entry.key, entry.raw).catch(() => {});
    }
  }

  function revalidate(key, entry, { loadFull, loadDelta, forceFull = false, ignoreFullDue = false, marginDays = null }) {
    const mode = forceFull ? "full" : marginDays != null ? "delta-manual" : "delta-auto";
    const existing = inflight.get(key);
    if (existing) {
      // Join only if the in-flight run is at least as strong as requested:
      // full satisfies everything; a manual delta needs full or a manual
      // delta with >= margin; otherwise chain a fresh run after it settles
      // (previously a manual refresh silently joined a background delta).
      const satisfied =
        mode === "delta-auto" ||
        (mode === "delta-manual" &&
          (existing.mode === "full" ||
            (existing.mode === "delta-manual" && (existing.marginDays ?? 0) >= (marginDays ?? 0)))) ||
        (mode === "full" && existing.mode === "full");
      if (satisfied) return existing.promise;
      return existing.promise
        .catch(() => {})
        .then(() => revalidate(key, entry, { loadFull, loadDelta, forceFull, ignoreFullDue, marginDays }));
    }
    const gen = cacheGeneration;
    const promise = (async () => {
      const ts = now();
      const needsFull =
        forceFull ||
        !entry ||
        entry.watermark == null ||
        typeof loadDelta !== "function" ||
        entry.lastFullSyncAt == null ||
        (!ignoreFullDue && ts - entry.lastFullSyncAt > fullSyncIntervalMs(entry.count, fullSyncMs));
      if (needsFull) {
        const trades = await loadFull();
        if (!isValidTrades(trades)) throw new TypeError("full trade fetch did not return an array");
        await persist(key, trades, { fetchedAt: ts, lastFullSyncAt: ts, expectedGen: gen });
        return {
          value: trades,
          fetchedAt: ts,
          watermark: watermarkOf(trades),
          mode: "full",
          changed: true,
        };
      }
      const since = sincetimeForWatermark(entry.watermark, marginDays ?? deltaMarginDays);
      const delta = await loadDelta(since);
      if (!isValidTrades(delta)) throw new TypeError("delta trade fetch did not return an array");
      const merged = mergeTrades(entry.trades, delta);
      const changed = merged.length !== entry.trades.length;
      if (changed) {
        await persistSegment(key, entry, addedTrades(entry.trades, delta), merged, {
          fetchedAt: ts,
          lastFullSyncAt: entry.lastFullSyncAt,
          expectedGen: gen,
        });
      } else if (gen === cacheGeneration) {
        await updateFetchedAt(entry, ts);
      }
      return {
        value: merged,
        fetchedAt: ts,
        watermark: watermarkOf(merged),
        mode: "delta",
        changed,
      };
    })();
    const record = { promise, mode, marginDays };
    inflight.set(key, record);
    const settle = () => {
      if (inflight.get(key) === record) inflight.delete(key);
    };
    promise.then(settle, settle);
    return promise;
  }

  /**
   * fetchThrough(key, { loadFull, loadDelta, forceRefresh, fullRefresh, onUpdate })
   * -> { value, fetchedAt, watermark, source, stale, mode, error, revalidated }
   *
   * - fresh cache hit: no network.
   * - stale hit: returned immediately; revalidation runs in the background
   *   and `onUpdate(result)` fires with the merged value if provided.
   *   `result.revalidated` is the underlying promise.
   * - `forceRefresh` (manual refresh button): awaited *incremental* delta
   *   with a wider overlap margin (default 30d) — trades are append-only,
   *   so this is the same latest data as a full fetch at a fraction of the
   *   cost. Falls back to a full fetch when there is no usable watermark.
   * - `fullRefresh`: awaited authoritative full fetch (escape hatch).
   * - miss: full fetch. All awaited paths fall back to the stale entry on
   *   error if one exists, otherwise throw.
   */
  async function fetchThrough(key, { loadFull, loadDelta, forceRefresh = false, fullRefresh = false, refreshMarginDays: refreshMarginOverride, onUpdate } = {}) {
    if (typeof loadFull !== "function") throw new TypeError("fetchThrough requires loadFull");
    const entry = await getEntry(key).catch(() => null);
    if (entry) touch(entry).catch(() => {});

    const staleResult = (err) => ({
      value: entry.trades,
      fetchedAt: entry.fetchedAt,
      watermark: entry.watermark,
      source: "cache-stale",
      stale: true,
      mode: null,
      error: err,
      revalidated: Promise.resolve(null),
    });

    async function runFull() {
      try {
        const res = await revalidate(key, entry, { loadFull, loadDelta, forceFull: true });
        return { ...res, source: "network", stale: false, error: null, revalidated: Promise.resolve(res) };
      } catch (err) {
        if (entry) return staleResult(err);
        throw err;
      }
    }

    if (fullRefresh) return runFull();

    if (forceRefresh) {
      if (entry && entry.watermark != null && typeof loadDelta === "function") {
        try {
          const res = await revalidate(key, entry, {
            loadFull,
            loadDelta,
            ignoreFullDue: true,
            marginDays: refreshMarginOverride ?? refreshMarginDays,
          });
          return { ...res, source: "network", stale: false, error: null, revalidated: Promise.resolve(res) };
        } catch (err) {
          return staleResult(err);
        }
      }
      return runFull();
    }

    if (entry) {
      if (now() - entry.fetchedAt < freshMs) {
        return {
          value: entry.trades,
          fetchedAt: entry.fetchedAt,
          watermark: entry.watermark,
          source: "cache-fresh",
          stale: false,
          mode: null,
          error: null,
          revalidated: Promise.resolve(null),
        };
      }
      const rev = revalidate(key, entry, { loadFull, loadDelta });
      rev.then(
        (res) => {
          try {
            onUpdate?.(res);
          } catch {}
        },
        () => {}
      );
      return {
        value: entry.trades,
        fetchedAt: entry.fetchedAt,
        watermark: entry.watermark,
        source: "cache-stale",
        stale: true,
        mode: null,
        error: null,
        revalidated: rev,
      };
    }

    const res = await revalidate(key, null, { loadFull, loadDelta, forceFull: true });
    return { ...res, source: "network", stale: false, error: null, revalidated: Promise.resolve(res) };
  }

  api = {
    namespace,
    fetchThrough,
    async get(key) {
      const entry = await getEntry(key).catch(() => null);
      return entry ? { value: entry.trades, fetchedAt: entry.fetchedAt, watermark: entry.watermark, count: entry.count } : null;
    },
    async clear() {
      cacheGeneration++;
      memory.clear();
      inflight.clear();
      await store.clear().catch(() => {});
    },
    async stats() {
      const records = await store.list().catch(() => []);
      let bytes = 0;
      for (const r of records) bytes += r.sizeBytes ?? r.bytes?.byteLength ?? 0;
      return { entries: records.length, bytes };
    },
    async pruneNow() {
      return prune(null);
    },
    async trimToBytes(maxBytes, options) {
      return trimTo(maxBytes, options);
    },
  };
  globalBudget?.register?.(api);
  return api;
}

/**
 * Shared budget across trade buckets. Per-bucket caps alone would let the
 * 3x representation of the same trade (buyer view + seller view + card
 * view, each compressed independently) grow without a combined bound;
 * this coordinator enforces one total across registered buckets, evicting
 * globally least-recently-used entries while respecting a per-bucket
 * floor (best effort: a bucket at/below its floor is never trimmed, even
 * if the global total stays over cap because of the other bucket).
 */
export function createGlobalTradeBudget({
  totalBytes = DEFAULT_GLOBAL_TRADE_BUDGET_BYTES,
  floorPerBucketBytes = DEFAULT_BUCKET_FLOOR_BYTES,
} = {}) {
  const members = new Set();
  return {
    totalBytes,
    floorPerBucketBytes,
    register(bucket) {
      if (bucket) members.add(bucket);
    },
    async enforce({ excludeBucket = null, excludeKey = null } = {}) {
      const sizes = new Map();
      let total = 0;
      for (const bucket of members) {
        const stats = await bucket.stats().catch(() => ({ entries: 0, bytes: 0 }));
        sizes.set(bucket, stats.bytes);
        total += stats.bytes;
      }
      while (total > totalBytes) {
        // Try buckets from largest above-floor excess downwards; a bucket
        // that cannot make progress (e.g. its only entry is the excluded
        // just-written one, or it sits at its floor) must not block the rest.
        const candidates = [...members]
          .map((bucket) => ({ bucket, bytes: sizes.get(bucket) || 0 }))
          .filter(({ bytes }) => bytes > floorPerBucketBytes)
          .sort((a, b) => b.bytes - a.bytes);
        if (candidates.length === 0) break;
        let progressed = false;
        for (const { bucket, bytes } of candidates) {
          const target = Math.max(floorPerBucketBytes, bytes - (total - totalBytes));
          const after = await bucket
            .trimToBytes(target, {
              excludeKey: bucket === excludeBucket ? excludeKey : null,
              floorBytes: floorPerBucketBytes,
            })
            .catch(() => bytes);
          if (after < bytes) {
            total -= bytes - after;
            sizes.set(bucket, after);
            progressed = true;
            break;
          }
        }
        if (!progressed) break;
      }
      return total;
    },
  };
}

export const tradeGlobalBudget = createGlobalTradeBudget();
export const nationTradesBucket = createTradeBucket({
  namespace: TRADE_BUCKET_NATIONS,
  budgetBytes: 40 * 1024 * 1024,
  globalBudget: tradeGlobalBudget,
});
export const cardTradesBucket = createTradeBucket({
  namespace: TRADE_BUCKET_CARDS,
  budgetBytes: 24 * 1024 * 1024,
  globalBudget: tradeGlobalBudget,
});

/** Trim both singleton buckets to their budgets and enforce the combined cap. */
export async function pruneTradeBuckets() {
  await Promise.allSettled([nationTradesBucket.pruneNow(), cardTradesBucket.pruneNow()]);
  return tradeGlobalBudget.enforce();
}

// Opportunistic startup purge (e.g. budgets shrank since last session),
// plus one-time cleanup of pre-IndexedDB localStorage trade entries.
// Legacy entries are deleted rather than imported: they are the very
// records prone to quota truncation and poisoned empty-array writes, and
// a fresh fetch/delta restores them cleanly on next lookup.
try {
  clearLegacyTradeLocalStorage();
} catch {}
void pruneTradeBuckets().catch(() => {});

/** Remove pre-IndexedDB trade entries from localStorage (both prod and beta physical keys). */
export function clearLegacyTradeLocalStorage(storage) {
  try {
    storage ??= globalThis.localStorage;
  } catch {
    return 0;
  }
  if (!storage) return 0;
  let removed = 0;
  try {
    for (const key of Object.keys(storage)) {
      // Object.keys yields physical keys; on beta the patched removeItem
      // prepends beta_ again, so strip one prefix to get the logical key
      // and remove that (see Config.clearLocalStorageKeys).
      const logical = key.startsWith("beta_") ? key.slice(5) : key;
      if (logical.startsWith("unsmurf_cache_")) {
        storage.removeItem(logical);
        removed++;
      }
    }
  } catch {}
  return removed;
}

export async function clearTradeBuckets() {
  clearLegacyTradeLocalStorage();
  await Promise.allSettled([nationTradesBucket.clear(), cardTradesBucket.clear()]);
}
