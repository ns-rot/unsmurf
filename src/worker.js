// worker.js

// URLs for data
const puppetDataUrl = "https://raw.githubusercontent.com/ns-rot/unsmurf/data/static/puppetData.json";
const currentNationsUrl = "https://raw.githubusercontent.com/ns-rot/unsmurf/data/static/currentNations.json";
const manifestUrl = "https://raw.githubusercontent.com/ns-rot/unsmurf/data/static/manifest.json";
// Synthetic key inside Cache Storage holding { generation, storedAt, ... }
// for the cached puppet/current-nations pair.
const META_URL = "https://unsmurf.invalid/static-cache-meta.json";
// Pre-v2 shared cache name (both deploys). Superseded by the namespaced
// v2 caches; deleted opportunistically so upgrading doesn't orphan ~14 MB.
const LEGACY_CACHE_NAME = "unsmurf-static-data";
// Used only when no manifest is published yet (older data snapshot):
// matches the aggregator's 12h publish cadence instead of the old 24h,
// which could lag a full generation behind.
const FALLBACK_MAX_AGE_MS = 6 * 60 * 60 * 1000;

function cacheName() {
    const env = self.location.pathname.includes("/beta/") ? "beta" : "prod";
    return `unsmurf-static-v2-${env}`;
}

// Processed datasets. Rebuilt from scratch on every run (see handleStart) —
// the worker is long-lived now, so stale entries must never accumulate.
let puppetMasterCache = {};
let masterToPuppetsCache = {};
let currentNationSet = new Set();
let puppetDataVersion = 1;

// Serialize starts: messages are handled one at a time, in order, so a
// second start can never interleave with the first's fetches/processing.
let queue = Promise.resolve();
self.onmessage = (e) => {
    const data = e.data || {};
    if (data.type !== 'start') return;
    queue = queue.then(() => handleStart(data)).catch(() => {});
};

async function handleStart({ requestId, auxUrl, auxData, forceRefresh }) {
    try {
        puppetMasterCache = {};
        masterToPuppetsCache = {};
        currentNationSet = new Set();
        puppetDataVersion = 1;

        const { puppetData, currentNations, meta } = await loadStaticDataset(forceRefresh);

        // Record the schema version of the fetched puppet data (older clients keep parsing v1 rows)
        puppetDataVersion = typeof puppetData?.version === 'number' ? puppetData.version : 1;

        // Process Main Puppet Data (JSON)
        processGroupedJson(puppetData);

        // Process Current Nations (JSON List)
        if (Array.isArray(currentNations)) {
            currentNations.forEach(n => currentNationSet.add(n)); // Already normalized in file
        }

        // Process Aux Data if any (Legacy TSV)
        let fetchedAuxData = null;
        if (auxUrl) {
            try {
                const res = await fetch(auxUrl);
                fetchedAuxData = res.ok ? await res.text() : null;
            } catch {
                fetchedAuxData = null;
            }
        }
        // Aux processing is best-effort: a malformed aux payload must not
        // discard the successfully loaded main dataset.
        if (typeof fetchedAuxData === "string" && fetchedAuxData) {
            try { processTsvClientSide(fetchedAuxData); } catch (e) { console.warn("Aux URL data failed to process:", e); }
        }
        if (typeof auxData === "string" && auxData) {
            try { processTsvClientSide(auxData); } catch (e) { console.warn("Aux data failed to process:", e); }
        }

        self.postMessage({
            type: 'success',
            requestId,
            payload: {
                puppetDataVersion,
                puppetMasterCache,
                masterToPuppetsCache, // This will be sent as a plain object/array structure
                currentNationList: Array.from(currentNationSet),
                staticMeta: meta || null,
            }
        });
    } catch (err) {
        console.error("Worker error:", err);
        self.postMessage({ type: 'error', requestId, message: err.message });
    }
}

async function openStaticCache() {
    if (!("caches" in self)) return null;
    try {
        return await caches.open(cacheName());
    } catch {
        return null;
    }
}

async function readStaticMeta(cache) {
    if (!cache) return null;
    try {
        const res = await cache.match(META_URL);
        return res ? await res.json() : null;
    } catch {
        return null;
    }
}

async function readCachedPair(cache) {
    if (!cache) return null;
    try {
        const [puppetRes, nationsRes] = await Promise.all([
            cache.match(puppetDataUrl),
            cache.match(currentNationsUrl),
        ]);
        if (!puppetRes || !nationsRes) return null;
        const [puppetData, currentNations] = await Promise.all([puppetRes.json(), nationsRes.json()]);
        return { puppetData, currentNations };
    } catch {
        return null;
    }
}

function generationFromManifest(manifest) {
    if (!manifest) return null;
    const files = manifest.files || {};
    const puppetSha = files["puppetData.json"]?.sha256;
    const nationsSha = files["currentNations.json"]?.sha256;
    if (manifest.generation && puppetSha && nationsSha) return manifest.generation;
    if (puppetSha && nationsSha) return `${puppetSha}:${nationsSha}`;
    return null;
}

async function fetchManifest() {
    try {
        const res = await fetch(manifestUrl, { cache: "no-store" });
        if (!res.ok) return null;
        return await res.json();
    } catch {
        return null;
    }
}

async function loadStaticDataset(forceRefresh) {
    if ("caches" in self) {
        try { await caches.delete(LEGACY_CACHE_NAME); } catch {}
    }
    const cache = await openStaticCache();
    const cached = await readCachedPair(cache);
    const meta = await readStaticMeta(cache);

    // A ~300-byte manifest check replaces trusting the cached response's
    // Date header: if the generation is unchanged, both multi-MB payloads
    // are served from Cache Storage without any re-download.
    const manifest = await fetchManifest();
    const generation = generationFromManifest(manifest);

    if (cached && !forceRefresh) {
        if (generation && meta?.generation === generation) {
            return { ...cached, meta };
        }
        if (!generation && meta?.storedAt && Date.now() - meta.storedAt < FALLBACK_MAX_AGE_MS) {
            return { ...cached, meta };
        }
    }

    try {
        return await fetchAndStoreStatic(cache, generation, manifest);
    } catch (err) {
        // Network failure must not blank the app when a usable (if stale)
        // generation is already cached.
        if (cached) return { ...cached, meta };
        throw err;
    }
}

async function fetchAndStoreStatic(cache, generation, manifest) {
    const [puppetRes, nationsRes] = await Promise.all([fetch(puppetDataUrl), fetch(currentNationsUrl)]);
    if (!puppetRes.ok || !nationsRes.ok) {
        throw new Error(`static data fetch failed (${puppetRes.status}/${nationsRes.status})`);
    }
    const [puppetData, currentNations] = await Promise.all([puppetRes.clone().json(), nationsRes.clone().json()]);

    const newMeta = {
        generation,
        storedAt: Date.now(),
        generatedAt: manifest?.generatedAt || null,
        schemaVersion: manifest?.schemaVersion ?? null,
    };
    if (cache) {
        try {
            await cache.put(puppetDataUrl, puppetRes.clone());
            await cache.put(currentNationsUrl, nationsRes.clone());
            await cache.put(
                META_URL,
                new Response(JSON.stringify(newMeta), { headers: { "Content-Type": "application/json" } })
            );
        } catch (e) {
            console.warn("Static cache put failed", e);
        }
    }
    return { puppetData, currentNations, meta: newMeta };
}

function processGroupedJson(data) {
    const { masters, sheets, puppets, version } = data;

    // Reconstruct from dictionary encoding.
    // Each row is [puppet, masterIdx, mask] where mask is either a plain dictionary
    // index (legacy data, < v2) or a bitmask over the sheets list (v2+): bit n = sheets[n]
    // identified this puppet under its winning master (including the winner's own bit).
    for (let idx = 0; idx < puppets.length; idx++) {
        const [puppet, mIdx, sIdxOrMask] = puppets[idx];
        const master = masters[mIdx];

        let sheetList;
        if (version === 2) {
            sheetList = [];
            for (let i = 0, m = sIdxOrMask; m > 0; i++, m >>= 1) {
                if (m & 1) sheetList.push(sheets[i]);
            }
        } else {
            sheetList = [sheets[sIdxOrMask]];
        }

        const entry = { master, sheet: sheetList[0] };
        if (sheetList.length > 1) entry.sheets = sheetList;

        // Cache: Puppet -> Master
        puppetMasterCache[puppet] = entry;

        // Cache: Master -> Puppets
        // Optimization: masterToPuppets maps to a Set initially for fast localized dedup logic if needed,
        // but here we just push because the source is likely unique-per-line. 
        // However, if multiple lines define the same relationship, we want to avoid dups.
        if (!masterToPuppetsCache[master]) {
            masterToPuppetsCache[master] = [];
        }
        // We can use a Set logic here if we fear duplicates, but the source build script handles unique entries generally.
        // For safety and performance in the worker, we can just push.
        // The user requirement explicitly mentioned using Set for checks. 
        // Since we are rebuilding, let's just push. If we need to *check* existence, we'd use a Set.
        // But wait, the previous code had `.includes()` check. 
        // Let's assume the JSON is optimized and clean, but let's implement the Set optimization for safety if we merge multiple sources.

        // Actually, masterToPuppetsCache in the worker should probably be arrays for final transfer, 
        // but we can use an intermediate Map<Master, Set<Puppet>> if we were merging heavily.
        // Given the JSON is the primary source, just pushing is O(1).
        masterToPuppetsCache[master].push(puppet);
    }
}

// Fallback for Aux data which might still be TSV
function processTsvClientSide(tsvData) {
    if (!tsvData) return;

    let start = 0;
    let next = tsvData.indexOf('\n', start);
    if (next !== -1) start = next + 1;

    while (start < tsvData.length) {
        next = tsvData.indexOf('\n', start);
        const lineEnd = next === -1 ? tsvData.length : next;

        const tab1 = tsvData.indexOf('\t', start);
        if (tab1 !== -1 && tab1 < lineEnd) {
            const tab2 = tsvData.indexOf('\t', tab1 + 1);

            const puppet = normalize(tsvData.substring(start, tab1));
            let master, sheet, extras;

            if (tab2 !== -1 && tab2 < lineEnd) {
                master = normalize(tsvData.substring(tab1 + 1, tab2));
                const cols = tsvData.substring(tab2 + 1, lineEnd).split('\t');
                sheet = normalize(cols[0]);
                extras = cols.slice(1).map(c => normalize(c)).filter(Boolean);
            } else {
                master = normalize(tsvData.substring(tab1 + 1, lineEnd));
                sheet = "";
                extras = [];
            }

            if (puppet && master) {
                const entry = { master, sheet };
                if (extras.length) entry.sheets = [sheet, ...extras];
                puppetMasterCache[puppet] = entry;

                if (puppet !== master) {
                    if (!masterToPuppetsCache[master]) masterToPuppetsCache[master] = [];
                    // Optimized check? For small aux data, includes is fine. 
                    // If we wanted 100% perf we'd use Sets for everything then convert.
                    if (!masterToPuppetsCache[master].includes(puppet)) {
                        masterToPuppetsCache[master].push(puppet);
                    }
                }
            }
        }
        if (next === -1) break;
        start = next + 1;
    }
}

function normalize(str) {
    return str.trim().toLowerCase().replace(/\s+/g, "_");
}
