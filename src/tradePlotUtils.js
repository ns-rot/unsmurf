/**
 * Pure aggregation, bank-transfer detection, scaling, palette, series,
 * and hit-testing helpers for TradeActivityPlot.
 * Kept free of Svelte/DOM dependencies so it can be unit-tested directly in Node.
 */

export const RARITY_ORDER = ["C", "U", "R", "UR", "E", "L"];

export const RARITY_INDEX = {
  C: 0,
  U: 1,
  R: 2,
  UR: 3,
  E: 4,
  L: 5,
};

export const RARITY_LABELS = {
  C: "Common",
  U: "Uncommon",
  R: "Rare",
  UR: "Ultra Rare",
  E: "Epic",
  L: "Legendary",
};

// Junk (floor) price per rarity, used to pad the rolling average at the
// start of a card's history where fewer than `windowTrades` trades exist yet.
export const RARITY_JUNK_PRICES = {
  C: 0.01,
  U: 0.05,
  R: 0.1,
  UR: 0.2,
  E: 0.5,
  L: 1,
};

export const RANGE_STEPS = [
  { id: "28d", label: "28D", days: 28 },
  { id: "3m", label: "3M", days: 90 },
  { id: "1y", label: "1Y", days: 365 },
  { id: "all", label: "All", days: null },
];

// Season release dates as local-midnight Unix seconds, matching the plot's
// local-time calendar buckets and axis ticks.
function seasonReleaseTs(year, monthIndex, day) {
  return Math.floor(new Date(year, monthIndex, day).getTime() / 1000);
}

export const SEASON_RELEASES = [
  { season: 1, ts: seasonReleaseTs(2018, 3, 1), label: "Season 1" },
  { season: 2, ts: seasonReleaseTs(2019, 10, 28), label: "Season 2" },
  { season: 3, ts: seasonReleaseTs(2022, 10, 12), label: "Season 3" },
  { season: 4, ts: seasonReleaseTs(2024, 11, 31), label: "Season 4" },
  { season: 5, ts: Math.floor(Date.UTC(2026, 11, 12, 0, 0, 0) / 1000), label: "Season 5" },
];

// Newest released season. Blank-season card lookups resolve to this even
// before upstream catalogs (Nagi) have ingested the season: card ids are
// season-stable, so the known id plus this season resolves correctly and
// the trade API arbitrates whether the nation actually has such a card.
export const LATEST_SEASON = SEASON_RELEASES.reduce((max, e) => Math.max(max, e.season), 0);

// Season accent colours for inline-style consumers (plot tooltip chip),
// derived from Nagi's --season-1..5 hues (nagi.rotenaple.com static CSS)
// lightened so a black numeral reaches ≥10:1 contrast on every fill —
// the same values as the `season` colours in tailwind.config.cjs, which
// serve the table chips. Keep in sync.
export const SEASON_COLORS = {
  1: "#DEA5A5",
  2: "#92B8D9",
  3: "#C6B272",
  4: "#6DC67A",
  5: "#C4A9DD",
};

// Season 1 exception: cards became a regular feature on 21 Dec 2018.
export const SEASON_ONE_REGULAR_MARKER = {
  season: 1,
  ts: seasonReleaseTs(2018, 11, 21),
  label: "Cards regular",
};

/**
 * Release markers to show on a card's trade history: the card's own season
 * release onward (every subsequent season too), plus the Season 1
 * regular-cards mark.
 * @param {number|string} cardSeason
 * @returns {Array<{ season: number, ts: number, label: string }>} chronological
 */
export function getSeasonReleaseMarkers(cardSeason) {
  const season = Number(cardSeason);
  if (!Number.isInteger(season) || season < 1) return [];
  const markers = SEASON_RELEASES.filter((m) => m.season >= season);
  if (season === 1) markers.push(SEASON_ONE_REGULAR_MARKER);
  return markers.sort((a, b) => a.ts - b.ts);
}

/**
 * Release timestamp of the given card season, or null when unknown.
 * @param {number|string} cardSeason
 * @returns {number|null}
 */
export function getSeasonReleaseTs(cardSeason) {
  const season = Number(cardSeason);
  if (!Number.isInteger(season) || season < 1) return null;
  return SEASON_RELEASES.find((m) => m.season === season)?.ts ?? null;
}

/**
 * The `all` zoom window for a card page: from the card's season release
 * date to the present (`nowTs`). Falls back to null (full data extent)
 * when the season or its release date is unknown.
 * @param {number|string} cardSeason
 * @param {number} nowTs
 * @returns {[number, number]|null}
 */
export function getAllRangeWindow(cardSeason, nowTs) {
  const start = getSeasonReleaseTs(cardSeason);
  if (start == null || !Number.isFinite(nowTs) || nowTs <= start) return null;
  return [start, nowTs];
}

// Random-card season draw: the current season (5) carries 90% weight;
// Seasons 1–4 share the remaining 10% evenly. Off-season cards are hard to
// come by, so an even draw would mostly showcase cards viewers cannot
// obtain. fetchRandomCardData falls back through these seasons when Nagi
// has not ingested the picked one yet, so this stays correct pre-dump.
export const RANDOM_SEASON_WEIGHTS = [
  { season: 5, weight: 0.9 },
  { season: 4, weight: 0.1 / 4 },
  { season: 1, weight: 0.1 / 4 },
  { season: 2, weight: 0.1 / 4 },
  { season: 3, weight: 0.1 / 4 },
];

/**
 * Pick a season for the random-card draw from a uniform roll in [0, 1).
 * @param {number} [roll]
 * @returns {number}
 */
export function pickRandomSeason(roll = Math.random()) {
  let cumulative = 0;
  for (const { season, weight } of RANDOM_SEASON_WEIGHTS) {
    cumulative += weight;
    if (roll < cumulative) return season;
  }
  return RANDOM_SEASON_WEIGHTS[RANDOM_SEASON_WEIGHTS.length - 1].season;
}

export const PERIOD_LADDER = [
  { id: "1s", sec: 1 },
  { id: "10s", sec: 10 },
  { id: "1m", sec: 60 },
  { id: "5m", sec: 300 },
  { id: "15m", sec: 900 },
  { id: "30m", sec: 1800 },
  { id: "1h", sec: 3600 },
  { id: "3h", sec: 10800 },
  { id: "6h", sec: 21600 },
  { id: "12h", sec: 43200 },
  { id: "1d", sec: 86400 },
  { id: "2d", sec: 172800 },
  { id: "1w", sec: 604800 },
  { id: "2w", sec: 1209600 },
  { id: "1mo", sec: 2629800 },
];

const VALID_PERIOD_IDS = new Set(PERIOD_LADDER.map((p) => p.id));

const FIXED_STEP_SEC = {
  "1s": 1,
  "10s": 10,
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
};

const HOUR_STEP_HOURS = {
  "1h": 1,
  "3h": 3,
  "6h": 6,
  "12h": 12,
};

const DOT_RADIUS_MIN = 2.0;
const DOT_RADIUS_MAX = 17.5;
const GIFT_DOT_RADIUS_MAX = 13.5;
const BANK_DOT_RADIUS_MIN = 2.0;
const BANK_DOT_RADIUS_MAX = 13.0;
const PRICE_BIN_SLOT_STRIDE = 4096;
const MAX_SERIES_POINTS = 500;
const MAX_BANK_DT_SEC = 7 * 86400;
const EPOCH_MONDAY_SERIAL = 4; // 1970-01-05 (Monday) UTC day serial

/**
 * Normalize a raw API card category into one of the six canonical rarity codes.
 * @param {string} category
 * @returns {"C"|"U"|"R"|"UR"|"E"|"L"}
 */
export function normalizeRarity(category) {
  if (typeof category !== "string") return "C";
  const upper = category.trim().toUpperCase();
  return Object.prototype.hasOwnProperty.call(RARITY_INDEX, upper) ? upper : "C";
}

/**
 * Return high-contrast dot colors and rainbow gradient stops for the active theme.
 * @param {boolean} isDark
 * @param {boolean} isMidnight
 * @param {{ redEpics?: boolean, rainbowLegs?: boolean }} [settings]
 */
export function getRarityPalette(isDark, isMidnight, settings = {}) {
  const redEpics = settings.redEpics !== false;
  const rainbowLegs = settings.rainbowLegs !== false;

  if (isDark && isMidnight) {
    return {
      colors: {
        C: "#D1D5DB",
        U: "#00E676",
        R: "#3399FF",
        UR: "#B366FF",
        E: redEpics ? "#FF4D4D" : "#FF8C1A",
        L: "#FACC15",
      },
      rainbowStops: ["#FF4D4D", "#FF8C1A", "#FACC15", "#00E676", "#3399FF", "#B366FF", "#FF99CC"],
      isRainbowLegendary: rainbowLegs,
      strokeColor: "rgba(0, 0, 0, 0.72)",
    };
  }

  if (isDark) {
    return {
      colors: {
        C: "#9CA3AF",
        U: "#34D399",
        R: "#60A5FA",
        UR: "#A78BFA",
        E: redEpics ? "#F87171" : "#FB923C",
        L: "#FACC15",
      },
      rainbowStops: ["#F87171", "#FB923C", "#FACC15", "#34D399", "#60A5FA", "#C084FC"],
      isRainbowLegendary: rainbowLegs,
      strokeColor: "rgba(17, 24, 39, 0.55)",
    };
  }

  return {
    colors: {
      C: "#6B7280",
      U: "#10B981",
      R: "#3B82F6",
      UR: "#8B5CF6",
      E: redEpics ? "#EF4444" : "#F97316",
      L: "#EAB308",
    },
    rainbowStops: ["#EF4444", "#F97316", "#EAB308", "#10B981", "#3B82F6", "#8B5CF6"],
    isRainbowLegendary: rainbowLegs,
    strokeColor: "rgba(255, 255, 255, 0.85)",
  };
}

/**
 * Default to `"28d"` unless total available span is shorter than 28 days, in which case `"all"`.
 * @param {number|null} minTs
 * @param {number|null} maxTs
 */
export function getDefaultRangePreset(minTs, maxTs) {
  if (minTs == null || maxTs == null || !Number.isFinite(minTs) || !Number.isFinite(maxTs)) {
    return "all";
  }
  return maxTs - minTs < 28 * 86400 ? "all" : "28d";
}

/**
 * Return whether an NS time step is meaningful for the nation's total history span.
 * @param {string} presetId
 * @param {number|null} minTs
 * @param {number|null} maxTs
 */
export function isRangePresetEnabled(presetId, minTs, maxTs) {
  if (presetId === "all") return true;
  const step = RANGE_STEPS.find((s) => s.id === presetId);
  if (!step || !step.days) return true;
  if (minTs == null || maxTs == null || !Number.isFinite(minTs) || !Number.isFinite(maxTs)) {
    return false;
  }
  return maxTs - minTs >= step.days * 86400;
}

/**
 * Compute the `[startTs, endTs]` window for a time step anchored to `anchorEndTs` (default `maxTs`).
 * @param {string} presetId
 * @param {number|null} minTs
 * @param {number|null} maxTs
 * @param {number|null} [anchorEndTs]
 * @returns {[number, number]|null}
 */
export function getRangeWindow(presetId, minTs, maxTs, anchorEndTs = maxTs) {
  if (presetId === "all" || maxTs == null || !Number.isFinite(maxTs)) return null;
  const step = RANGE_STEPS.find((s) => s.id === presetId);
  if (!step || !step.days) return null;
  if (minTs == null || !Number.isFinite(minTs)) return null;
  const span = step.days * 86400;
  const rawEnd = anchorEndTs != null && Number.isFinite(anchorEndTs) ? anchorEndTs : maxTs;
  if (maxTs - minTs <= span) {
    return [maxTs - span, maxTs];
  }
  const end = Math.min(maxTs, Math.max(minTs + span, rawEnd));
  return [end - span, end];
}

/**
 * Shift a zoom/preset `[startTs, endTs]` window backward (`direction < 0`) or forward (`direction > 0`)
 * by its span, clamped within `[minTs, maxTs]`.
 * @param {[number, number]|null} windowRange
 * @param {number} direction
 * @param {number|null} minTs
 * @param {number|null} maxTs
 * @returns {[number, number]|null}
 */
export function stepTimeWindow(windowRange, direction, minTs, maxTs) {
  if (!Array.isArray(windowRange) || windowRange.length < 2) return null;
  const [w0, w1] = windowRange;
  if (
    w0 == null ||
    w1 == null ||
    minTs == null ||
    maxTs == null ||
    !Number.isFinite(w0) ||
    !Number.isFinite(w1) ||
    !Number.isFinite(minTs) ||
    !Number.isFinite(maxTs) ||
    !Number.isFinite(direction) ||
    direction === 0 ||
    maxTs <= minTs
  ) {
    return null;
  }

  const start = Math.min(w0, w1);
  const end = Math.max(w0, w1);
  const span = end - start;
  if (span <= 0 || span >= maxTs - minTs) return null;

  if (direction < 0) {
    if (start <= minTs + 0.5) return null;
    const nextStart = Math.max(minTs, start - span);
    const nextEnd = Math.min(maxTs, nextStart + span);
    return [nextStart, nextEnd];
  }

  if (direction > 0) {
    if (end >= maxTs - 0.5) return null;
    const nextEnd = Math.min(maxTs, end + span);
    const nextStart = Math.max(minTs, nextEnd - span);
    return [nextStart, nextEnd];
  }

  return null;
}

/**
 * Compute the new time window during a two-finger pinch zoom & horizontal pan gesture.
 * @param {{ initStart: number, initEnd: number, minTs: number, maxTs: number, plotLeft: number, plotRight: number, initDist: number, initMidX: number, currDist: number, currMidX: number }} params
 * @returns {{ window: [number, number], isFullExtent: boolean }|null}
 */
export function computePinchTimeWindow(params) {
  if (!params) return null;
  const {
    initStart,
    initEnd,
    minTs,
    maxTs,
    plotLeft,
    plotRight,
    initDist,
    initMidX,
    currDist,
    currMidX,
  } = params;

  const nums = [initStart, initEnd, minTs, maxTs, plotLeft, plotRight, initDist, initMidX, currDist, currMidX];
  for (let i = 0; i < nums.length; i++) {
    if (nums[i] == null || !Number.isFinite(nums[i])) return null;
  }
  if (plotRight <= plotLeft || maxTs <= minTs || initEnd <= initStart) return null;

  const plotWidth = plotRight - plotLeft;
  const fullSpan = maxTs - minTs;
  const initSpan = initEnd - initStart;
  const minSpan = Math.min(fullSpan, 60);
  const scale = Math.max(24, currDist) / Math.max(24, initDist);
  const nextSpan = Math.max(minSpan, Math.min(fullSpan, initSpan / scale));

  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const initFrac = clamp01((initMidX - plotLeft) / plotWidth);
  const currFrac = clamp01((currMidX - plotLeft) / plotWidth);
  const anchorTs = initStart + initFrac * initSpan;

  let nextStart = anchorTs - currFrac * nextSpan;
  let nextEnd = nextStart + nextSpan;
  if (nextStart < minTs) {
    nextStart = minTs;
    nextEnd = Math.min(maxTs, minTs + nextSpan);
  }
  if (nextEnd > maxTs) {
    nextEnd = maxTs;
    nextStart = Math.max(minTs, maxTs - nextSpan);
  }

  const isFullExtent = nextEnd - nextStart >= fullSpan * 0.985;
  return {
    window: isFullExtent ? [minTs, maxTs] : [nextStart, nextEnd],
    isFullExtent,
  };
}

/**
 * Pick the interval in `PERIOD_LADDER` keeping bucket count near `targetBuckets` (~60)
 * across any zoom span from seconds (`1s`) up to multi-year histories (`1mo`).
 * @param {number} spanSeconds
 * @param {number} [targetBuckets]
 */
export function resolveAutoPeriod(spanSeconds, targetBuckets = 60) {
  const safeSpan = Math.max(1, Number.isFinite(spanSeconds) ? spanSeconds : 86400);
  const safeTarget = Math.max(1, targetBuckets);
  let best = PERIOD_LADDER[0];
  let bestErr = Infinity;
  for (let i = 0; i < PERIOD_LADDER.length; i++) {
    const step = PERIOD_LADDER[i];
    const buckets = safeSpan / step.sec;
    const err = Math.abs(Math.log(buckets / safeTarget));
    if (err < bestErr) {
      bestErr = err;
      best = step;
    }
  }
  return best.id;
}

/**
 * Return log10 price quantization bins per decade matched to time resolution.
 * @param {string} period
 */
export function getPriceBinsPerDecade(period) {
  if (period === "1s" || period === "10s" || period === "1m") return 24;
  if (period === "5m" || period === "15m" || period === "30m" || period === "1h") return 12;
  if (period === "3h" || period === "6h" || period === "12h") return 8;
  if (period === "1d" || period === "2d") return 6;
  return 4;
}

function isValidTradeRecord(record) {
  return (
    record &&
    typeof record.timestamp === "number" &&
    Number.isFinite(record.timestamp) &&
    record.timestamp > 0 &&
    typeof record.price === "number" &&
    Number.isFinite(record.price) &&
    record.price >= 0
  );
}

/**
 * Return `{ minTs, maxTs }` across valid trade records in `buys` and `sells`,
 * matching the extent computed by `prepareNationTrades`.
 * @param {Array<object>} buys
 * @param {Array<object>} sells
 * @returns {{ minTs: number|null, maxTs: number|null }}
 */
export function getTradesTimestampExtent(buys, sells) {
  let minTs = Infinity;
  let maxTs = -Infinity;
  const scan = (list) => {
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length; i++) {
      const raw = list[i];
      if (!isValidTradeRecord(raw)) continue;
      if (raw.timestamp < minTs) minTs = raw.timestamp;
      if (raw.timestamp > maxTs) maxTs = raw.timestamp;
    }
  };
  scan(buys);
  scan(sells);
  if (minTs === Infinity || maxTs === -Infinity) {
    return { minTs: null, maxTs: null };
  }
  return { minTs, maxTs };
}

function normalizePartner(name) {
  return name.toLowerCase().replace(/\s+/g, "_");
}

function normalizeSideEntries(rawList, partnerKey) {
  const list = Array.isArray(rawList) ? rawList : [];
  const entries = [];
  let minTs = Infinity;
  let maxTs = -Infinity;

  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (!isValidTradeRecord(raw)) continue;

    const partnerRaw = raw[partnerKey];
    const partner = typeof partnerRaw === "string" ? partnerRaw.trim() : "";
    const partnerNorm = partner ? normalizePartner(partner) : "";
    const cardKey = raw.card_id != null ? `${raw.card_id}|${raw.season ?? ""}` : null;
    const rarityIdx = RARITY_INDEX[normalizeRarity(raw.category)];

    if (raw.timestamp < minTs) minTs = raw.timestamp;
    if (raw.timestamp > maxTs) maxTs = raw.timestamp;

    entries.push({
      ts: raw.timestamp,
      price: raw.price,
      rarityIdx,
      partner,
      partnerNorm,
      cardKey,
      raw,
    });
  }

  return { entries, minTs, maxTs };
}

function lowerBoundByTs(arr, targetTs, entries) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (entries[arr[mid]].ts < targetTs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Greedily match paid trades 1-to-1 with opposite-direction same-card gifts within ±7 days.
 * Pass 1 matches exact partner; optional Pass 2 matches same puppetmaster via `resolveMaster`.
 */
function matchBankTransfers(paidEntries, giftEntries, resolveMaster) {
  const matchedPaid = new Uint8Array(paidEntries.length);
  const matchedGift = new Uint8Array(giftEntries.length);

  if (paidEntries.length === 0 || giftEntries.length === 0) {
    return { matchedPaid, matchedGift };
  }

  const masterCache = new Map();
  const getMasterNorm = (partnerNorm) => {
    if (!partnerNorm || typeof resolveMaster !== "function") return partnerNorm;
    let m = masterCache.get(partnerNorm);
    if (m === undefined) {
      const resolved = resolveMaster(partnerNorm);
      m = typeof resolved === "string" && resolved.trim()
        ? normalizePartner(resolved.trim())
        : partnerNorm;
      masterCache.set(partnerNorm, m);
    }
    return m;
  };

  const giftsByExact = new Map();
  const giftsByMaster = typeof resolveMaster === "function" ? new Map() : null;

  for (let i = 0; i < giftEntries.length; i++) {
    const g = giftEntries[i];
    if (g.price !== 0 || !g.cardKey || !g.partnerNorm) continue;

    const exactKey = `${g.partnerNorm}|${g.cardKey}`;
    let exactBucket = giftsByExact.get(exactKey);
    if (!exactBucket) {
      exactBucket = { indices: [], startIdx: 0 };
      giftsByExact.set(exactKey, exactBucket);
    }
    exactBucket.indices.push(i);

    if (giftsByMaster) {
      const masterKey = `${getMasterNorm(g.partnerNorm)}|${g.cardKey}`;
      let masterBucket = giftsByMaster.get(masterKey);
      if (!masterBucket) {
        masterBucket = { indices: [], startIdx: 0 };
        giftsByMaster.set(masterKey, masterBucket);
      }
      masterBucket.indices.push(i);
    }
  }

  if (giftsByExact.size === 0) {
    return { matchedPaid, matchedGift };
  }

  for (const bucket of giftsByExact.values()) {
    if (bucket.indices.length > 1) {
      bucket.indices.sort((a, b) => giftEntries[a].ts - giftEntries[b].ts);
    }
  }
  if (giftsByMaster) {
    for (const bucket of giftsByMaster.values()) {
      if (bucket.indices.length > 1) {
        bucket.indices.sort((a, b) => giftEntries[a].ts - giftEntries[b].ts);
      }
    }
  }

  const paidCandidates = [];
  for (let i = 0; i < paidEntries.length; i++) {
    const p = paidEntries[i];
    if (p.price <= 0 || !p.cardKey || !p.partnerNorm) continue;
    const exactKey = `${p.partnerNorm}|${p.cardKey}`;
    if (giftsByExact.has(exactKey)) {
      paidCandidates.push(i);
    } else if (giftsByMaster && giftsByMaster.has(`${getMasterNorm(p.partnerNorm)}|${p.cardKey}`)) {
      paidCandidates.push(i);
    }
  }

  paidCandidates.sort((a, b) => paidEntries[a].ts - paidEntries[b].ts);

  const pickBestGift = (bucket, targetTs) => {
    if (!bucket) return -1;
    const arr = bucket.indices;
    while (
      bucket.startIdx < arr.length &&
      (matchedGift[arr[bucket.startIdx]] || giftEntries[arr[bucket.startIdx]].ts < targetTs - MAX_BANK_DT_SEC)
    ) {
      bucket.startIdx++;
    }
    if (bucket.startIdx >= arr.length) return -1;

    let split = lowerBoundByTs(arr, targetTs, giftEntries);
    if (split < bucket.startIdx) split = bucket.startIdx;

    let bestGi = -1;
    let bestDt = MAX_BANK_DT_SEC + 1;

    for (let j = split - 1; j >= bucket.startIdx; j--) {
      const gi = arr[j];
      const dt = targetTs - giftEntries[gi].ts;
      if (dt >= bestDt) break;
      if (!matchedGift[gi]) {
        bestDt = dt;
        bestGi = gi;
        break;
      }
    }

    for (let j = split; j < arr.length; j++) {
      const gi = arr[j];
      const dt = giftEntries[gi].ts - targetTs;
      if (dt >= bestDt) break;
      if (!matchedGift[gi]) {
        bestDt = dt;
        bestGi = gi;
        break;
      }
    }

    return bestGi;
  };

  for (let i = 0; i < paidCandidates.length; i++) {
    const pi = paidCandidates[i];
    const p = paidEntries[pi];
    const bucket = giftsByExact.get(`${p.partnerNorm}|${p.cardKey}`);
    const gi = pickBestGift(bucket, p.ts);
    if (gi >= 0) {
      matchedPaid[pi] = 1;
      matchedGift[gi] = 1;
    }
  }

  if (giftsByMaster) {
    for (let i = 0; i < paidCandidates.length; i++) {
      const pi = paidCandidates[i];
      if (matchedPaid[pi]) continue;
      const p = paidEntries[pi];
      const bucket = giftsByMaster.get(`${getMasterNorm(p.partnerNorm)}|${p.cardKey}`);
      const gi = pickBestGift(bucket, p.ts);
      if (gi >= 0) {
        matchedPaid[pi] = 1;
        matchedGift[gi] = 1;
      }
    }
  }

  return { matchedPaid, matchedGift };
}

function summarizeGroup(records) {
  let minTs = Infinity;
  let maxTs = -Infinity;
  for (let i = 0; i < records.length; i++) {
    const ts = records[i].ts;
    if (ts < minTs) minTs = ts;
    if (ts > maxTs) maxTs = ts;
  }
  return {
    records,
    count: records.length,
    minTs: records.length > 0 ? minTs : null,
    maxTs: records.length > 0 ? maxTs : null,
  };
}

/**
 * Prepare `buys` and `sells` for a nation, detecting 1-to-1 bank transfer pairs
 * and separating each panel into `paid`, `gifts`, and `bank` records.
 * @param {Array<object>} buys
 * @param {Array<object>} sells
 * @param {(name: string) => string} [resolveMaster]
 */
export function prepareNationTrades(buys, sells, resolveMaster) {
  const buyNorm = normalizeSideEntries(buys, "seller");
  const sellNorm = normalizeSideEntries(sells, "buyer");

  const incoming = matchBankTransfers(sellNorm.entries, buyNorm.entries, resolveMaster);
  const outgoing = matchBankTransfers(buyNorm.entries, sellNorm.entries, resolveMaster);

  const outboundPaid = [];
  const outboundGifts = [];
  const outboundBank = [];

  for (let i = 0; i < sellNorm.entries.length; i++) {
    const e = sellNorm.entries[i];
    if (e.price > 0) {
      if (!incoming.matchedPaid[i]) outboundPaid.push(e);
    } else if (!outgoing.matchedGift[i]) {
      outboundGifts.push(e);
    }
  }

  const inboundPaid = [];
  const inboundGifts = [];
  const inboundBank = [];

  for (let i = 0; i < buyNorm.entries.length; i++) {
    const e = buyNorm.entries[i];
    if (e.price > 0) {
      if (outgoing.matchedPaid[i]) outboundBank.push(e);
      else inboundPaid.push(e);
    } else if (!incoming.matchedGift[i]) {
      inboundGifts.push(e);
    }
  }

  for (let i = 0; i < sellNorm.entries.length; i++) {
    const e = sellNorm.entries[i];
    if (e.price > 0 && incoming.matchedPaid[i]) {
      inboundBank.push(e);
    }
  }

  const outbound = {
    paid: summarizeGroup(outboundPaid),
    gifts: summarizeGroup(outboundGifts),
    bank: summarizeGroup(outboundBank),
    totalCount: outboundPaid.length + outboundGifts.length + outboundBank.length,
  };

  const inbound = {
    paid: summarizeGroup(inboundPaid),
    gifts: summarizeGroup(inboundGifts),
    bank: summarizeGroup(inboundBank),
    totalCount: inboundPaid.length + inboundGifts.length + inboundBank.length,
  };

  const hasAny = buyNorm.entries.length > 0 || sellNorm.entries.length > 0;
  const minTs = hasAny ? Math.min(buyNorm.minTs, sellNorm.minTs) : null;
  const maxTs = hasAny ? Math.max(buyNorm.maxTs, sellNorm.maxTs) : null;

  return {
    outbound,
    inbound,
    hasAnyOutbound: outbound.totalCount > 0,
    hasAnyInbound: inbound.totalCount > 0,
    minTs,
    maxTs,
  };
}

function localDaySerial(year, month, day) {
  return Math.round(Date.UTC(year, month, day) / 86400000);
}

/**
 * Resolve a Unix-second timestamp into a period bucket across all 15 `PERIOD_LADDER` resolutions.
 * Sub-hour steps use O(1) Unix division; calendar steps cache by 15-minute UTC slots.
 * @param {number} ts
 * @param {string} period
 * @param {Map<number, { index: number, startSec: number, endSec: number, centerSec: number }>} [slotCache]
 */
export function getLocalTimeBucket(ts, period, slotCache) {
  const fixedSec = FIXED_STEP_SEC[period];
  if (fixedSec !== undefined) {
    const index = Math.floor(ts / fixedSec);
    const startSec = index * fixedSec;
    const endSec = startSec + fixedSec;
    return {
      index,
      startSec,
      endSec,
      centerSec: startSec + fixedSec / 2,
    };
  }

  const slot = Math.floor(ts / 900);
  if (slotCache) {
    const cached = slotCache.get(slot);
    if (cached) return cached;
  }

  const d = new Date(ts * 1000);
  const year = d.getFullYear();
  const month = d.getMonth();
  const day = d.getDate();
  const hour = d.getHours();

  let bucket;
  const stepHours = HOUR_STEP_HOURS[period];

  if (stepHours !== undefined) {
    const blocksPerDay = 24 / stepHours;
    const block = Math.floor(hour / stepHours);
    const startHour = block * stepHours;
    const startSec = Math.floor(new Date(year, month, day, startHour, 0, 0, 0).getTime() / 1000);
    const endSec = Math.floor(new Date(year, month, day, startHour + stepHours, 0, 0, 0).getTime() / 1000);
    bucket = {
      index: (year * 512 + month * 32 + day) * blocksPerDay + block,
      startSec,
      endSec,
      centerSec: (startSec + endSec) / 2,
    };
  } else if (period === "1mo") {
    const startSec = Math.floor(new Date(year, month, 1, 0, 0, 0, 0).getTime() / 1000);
    const endSec = Math.floor(new Date(year, month + 1, 1, 0, 0, 0, 0).getTime() / 1000);
    bucket = {
      index: year * 12 + month,
      startSec,
      endSec,
      centerSec: (startSec + endSec) / 2,
    };
  } else if (period === "2w") {
    const dow = (d.getDay() + 6) % 7;
    const mon = new Date(year, month, day - dow, 0, 0, 0, 0);
    const monSerial = localDaySerial(mon.getFullYear(), mon.getMonth(), mon.getDate());
    const weekSerial = Math.floor((monSerial - EPOCH_MONDAY_SERIAL) / 7);
    const pairOffset = ((weekSerial % 2) + 2) % 2;
    const blockMon = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() - pairOffset * 7, 0, 0, 0, 0);
    const startSec = Math.floor(blockMon.getTime() / 1000);
    const endSec = Math.floor(
      new Date(blockMon.getFullYear(), blockMon.getMonth(), blockMon.getDate() + 14, 0, 0, 0, 0).getTime() / 1000
    );
    bucket = {
      index: Math.floor(weekSerial / 2),
      startSec,
      endSec,
      centerSec: (startSec + endSec) / 2,
    };
  } else if (period === "1w") {
    const dow = (d.getDay() + 6) % 7;
    const mon = new Date(year, month, day - dow, 0, 0, 0, 0);
    const monYear = mon.getFullYear();
    const monMonth = mon.getMonth();
    const monDay = mon.getDate();
    const startSec = Math.floor(mon.getTime() / 1000);
    const endSec = Math.floor(new Date(monYear, monMonth, monDay + 7, 0, 0, 0, 0).getTime() / 1000);
    bucket = {
      index: monYear * 512 + monMonth * 32 + monDay,
      startSec,
      endSec,
      centerSec: (startSec + endSec) / 2,
    };
  } else if (period === "2d") {
    const daySerial = localDaySerial(year, month, day);
    const offset = ((daySerial % 2) + 2) % 2;
    const blockStart = new Date(year, month, day - offset, 0, 0, 0, 0);
    const startSec = Math.floor(blockStart.getTime() / 1000);
    const endSec = Math.floor(
      new Date(blockStart.getFullYear(), blockStart.getMonth(), blockStart.getDate() + 2, 0, 0, 0, 0).getTime() / 1000
    );
    bucket = {
      index: Math.floor(daySerial / 2),
      startSec,
      endSec,
      centerSec: (startSec + endSec) / 2,
    };
  } else {
    const startSec = Math.floor(new Date(year, month, day, 0, 0, 0, 0).getTime() / 1000);
    const endSec = Math.floor(new Date(year, month, day + 1, 0, 0, 0, 0).getTime() / 1000);
    bucket = {
      index: year * 512 + month * 32 + day,
      startSec,
      endSec,
      centerSec: (startSec + endSec) / 2,
    };
  }

  if (slotCache) slotCache.set(slot, bucket);
  return bucket;
}

function buildEnabledMask(enabledRarities) {
  if (!enabledRarities) {
    return [true, true, true, true, true, true];
  }
  if (Array.isArray(enabledRarities) && enabledRarities.length === 6 && typeof enabledRarities[0] === "boolean") {
    return enabledRarities;
  }
  const mask = [false, false, false, false, false, false];
  if (enabledRarities instanceof Set) {
    for (let i = 0; i < 6; i++) {
      mask[i] = enabledRarities.has(RARITY_ORDER[i]);
    }
    return mask;
  }
  for (let i = 0; i < 6; i++) {
    mask[i] = Boolean(enabledRarities[RARITY_ORDER[i]]);
  }
  return mask;
}

function topEntriesFromMap(countsMap, limit = 3) {
  const top = [];
  for (const entry of countsMap.values()) {
    let idx = top.length;
    if (idx < limit) {
      top.push(entry);
    } else if (entry.count > top[limit - 1].count) {
      top[limit - 1] = entry;
      idx = limit - 1;
    } else {
      continue;
    }
    while (idx > 0 && top[idx].count > top[idx - 1].count) {
      const tmp = top[idx - 1];
      top[idx - 1] = top[idx];
      top[idx] = tmp;
      idx--;
    }
  }
  return top;
}

function topPartnersFromMap(partnerCounts) {
  const top = topEntriesFromMap(partnerCounts, 3);
  const out = new Array(top.length);
  for (let i = 0; i < top.length; i++) {
    const e = top[i];
    out[i] = { name: e.name, count: e.count, groupedCount: e.groupedCount };
  }
  return out;
}

function topCardsFromMap(cardCounts) {
  const top = topEntriesFromMap(cardCounts, 3);
  const out = new Array(top.length);
  for (let i = 0; i < top.length; i++) {
    const e = top[i];
    out[i] = { name: e.name, season: e.season, cardId: e.cardId, count: e.count };
  }
  return out;
}

function recordPartner(partnerCounts, rawPartner, partnerNorm, resolvePartnerGroup, groupCache) {
  if (!rawPartner) return;

  let key;
  let label;
  if (resolvePartnerGroup) {
    let resolved = groupCache.get(rawPartner);
    if (resolved === undefined) {
      const res = resolvePartnerGroup(rawPartner);
      resolved = {
        key: res?.key || partnerNorm || rawPartner,
        label: res && "label" in res ? res.label : rawPartner,
      };
      groupCache.set(rawPartner, resolved);
    }
    key = resolved.key;
    label = resolved.label;
  } else {
    key = partnerNorm || rawPartner;
    label = rawPartner;
  }

  const rawId = partnerNorm || rawPartner;
  let entry = partnerCounts.get(key);
  if (!entry) {
    partnerCounts.set(key, {
      name: label ?? rawPartner,
      count: 1,
      firstRaw: rawId,
      rawSet: null,
      groupedCount: 1,
      fixedLabel: label != null,
    });
    return;
  }

  entry.count++;
  if (!entry.fixedLabel && rawPartner < entry.name) {
    entry.name = rawPartner;
  }
  if (entry.rawSet) {
    if (!entry.rawSet.has(rawId)) {
      entry.rawSet.add(rawId);
      entry.groupedCount = entry.rawSet.size;
    }
  } else if (rawId !== entry.firstRaw) {
    entry.rawSet = new Set([entry.firstRaw, rawId]);
    entry.groupedCount = 2;
  }
}

function recordCard(cardCounts, r) {
  const key = r.cardKey || (r.raw?.card_name ? `name|${r.raw.card_name}|${r.raw.season ?? ""}` : null);
  if (!key) return;
  let entry = cardCounts.get(key);
  if (!entry) {
    cardCounts.set(key, {
      name: r.raw?.card_name || String(r.raw?.card_id ?? ""),
      season: r.raw?.season,
      cardId: r.raw?.card_id,
      count: 1,
    });
  } else {
    entry.count++;
  }
}

/**
 * Compute `{ hasPaid, minPaid, maxPaid }` across all panels' visible paid records.
 * Used in linear scale mode so both panels share consistent linear price bins.
 */
export function getVisiblePaidPriceBounds(sidePreparedList, timeWindow = null, enabledRarities = null) {
  const list = Array.isArray(sidePreparedList) ? sidePreparedList : [];
  const win = Array.isArray(timeWindow) && timeWindow.length === 2 ? timeWindow : null;
  const winMin = win ? win[0] : -Infinity;
  const winMax = win ? win[1] : Infinity;
  const enabledMask = buildEnabledMask(enabledRarities);

  let minPaid = Infinity;
  let maxPaid = -Infinity;
  let hasPaid = false;

  for (let s = 0; s < list.length; s++) {
    const paidList = list[s]?.paid?.records || [];
    for (let i = 0; i < paidList.length; i++) {
      const r = paidList[i];
      if (r.ts < winMin || r.ts > winMax || !enabledMask[r.rarityIdx]) continue;
      hasPaid = true;
      if (r.price < minPaid) minPaid = r.price;
      if (r.price > maxPaid) maxPaid = r.price;
    }
  }

  return {
    hasPaid,
    minPaid: hasPaid ? minPaid : null,
    maxPaid: hasPaid ? maxPaid : null,
  };
}

function computeLinearPaidCap(paidList, winMin, winMax, enabledMask, period, slotCache) {
  let minPaid = Infinity;
  let maxPaid = -Infinity;
  const visualPointMax = new Map();

  for (let i = 0; i < paidList.length; i++) {
    const r = paidList[i];
    if (r.ts < winMin || r.ts > winMax || !enabledMask[r.rarityIdx]) continue;
    if (r.price < minPaid) minPaid = r.price;
    if (r.price > maxPaid) maxPaid = r.price;

    const tb = getLocalTimeBucket(r.ts, period, slotCache);
    const roughBin = Math.max(
      1,
      Math.min(1023, Math.round(Math.log10(r.price) * 4) + 100)
    );
    const vKey = (tb.index * 6 + r.rarityIdx) * 1024 + roughBin;
    const prev = visualPointMax.get(vKey);
    if (prev === undefined || r.price > prev) {
      visualPointMax.set(vKey, r.price);
    }
  }

  if (minPaid === Infinity) {
    return { minPaid: null, maxPaid: null, linearCap: null };
  }

  if (visualPointMax.size >= 6) {
    const vals = Array.from(visualPointMax.values()).sort((a, b) => a - b);
    const p95 = vals[Math.min(vals.length - 1, Math.floor((vals.length - 1) * 0.95))];
    if (p95 > 0 && maxPaid > p95 * 1.4) {
      const capCeiling = niceCeil(p95 * 1.15);
      if (capCeiling > 0 && capCeiling < maxPaid) {
        return { minPaid, maxPaid, linearCap: capCeiling };
      }
    }
  }

  return { minPaid, maxPaid, linearCap: null };
}

/**
 * Aggregate one panel's separated `paid`, `gifts`, and `bank` records into
 * distinct bubble arrays plus a paid-only zero-filled Volume/Value background series.
 */
export function aggregatePanelData(sidePrepared, options = {}) {
  const period = VALID_PERIOD_IDS.has(options.period) ? options.period : "1d";
  const scaleMode = options.scaleMode === "linear" ? "linear" : "log";
  const timeWindow = Array.isArray(options.timeWindow) && options.timeWindow.length === 2
    ? options.timeWindow
    : null;
  const winMin = timeWindow ? timeWindow[0] : -Infinity;
  const winMax = timeWindow ? timeWindow[1] : Infinity;
  const enabledMask = buildEnabledMask(options.enabledRarities);

  const slotCache = new Map();
  const binsPerDecade = getPriceBinsPerDecade(period);
  const resolvePartnerGroup = typeof options.resolvePartnerGroup === "function"
    ? options.resolvePartnerGroup
    : null;
  const partnerGroupCache = resolvePartnerGroup ? new Map() : null;

  // 1. Real paid trades
  const paidMap = new Map();
  const paidList = sidePrepared?.paid?.records || [];
  const hasExplicitLinearMax = Number.isFinite(options.linearMaxPrice);
  let linMin = Number.isFinite(options.linearMinPrice) ? options.linearMinPrice : Infinity;
  let linMax = hasExplicitLinearMax ? options.linearMaxPrice : -Infinity;
  let linearCap = null;
  if (scaleMode === "linear" && !hasExplicitLinearMax) {
    const capInfo = computeLinearPaidCap(paidList, winMin, winMax, enabledMask, period, slotCache);
    if (capInfo.minPaid != null) {
      linearCap = capInfo.linearCap;
      linMin = linearCap != null ? 0 : capInfo.minPaid;
      linMax = linearCap != null ? linearCap : capInfo.maxPaid;
    }
  }
  const linearBins = Math.min(80, binsPerDecade * 4);
  const linSpan = linMax - linMin;

  let paidTotal = 0;
  let paidValue = 0;
  let minPaid = Infinity;
  let maxPaid = -Infinity;
  let paidMinTs = Infinity;
  let paidMaxTs = -Infinity;

  for (let i = 0; i < paidList.length; i++) {
    const r = paidList[i];
    if (r.ts < winMin || r.ts > winMax || !enabledMask[r.rarityIdx]) continue;

    paidTotal++;
    paidValue += r.price;
    if (r.price < minPaid) minPaid = r.price;
    if (r.price > maxPaid) maxPaid = r.price;
    if (r.ts < paidMinTs) paidMinTs = r.ts;
    if (r.ts > paidMaxTs) paidMaxTs = r.ts;

    const tb = getLocalTimeBucket(r.ts, period, slotCache);
    const isCappedRecord = scaleMode === "linear" && linearCap != null && r.price > linearCap;
    const pBin = scaleMode === "linear"
      ? (isCappedRecord
        ? PRICE_BIN_SLOT_STRIDE - 1
        : (linSpan > 1e-9
          ? Math.max(1, Math.min(PRICE_BIN_SLOT_STRIDE - 2, Math.round(((r.price - linMin) / linSpan) * linearBins) + 1))
          : 1))
      : Math.max(1, Math.min(PRICE_BIN_SLOT_STRIDE - 1, Math.round(Math.log10(r.price) * binsPerDecade) + 100));
    const key = (tb.index * 6 + r.rarityIdx) * PRICE_BIN_SLOT_STRIDE + pBin;
    let b = paidMap.get(key);

    if (!b) {
      const partnerCounts = new Map();
      const cardCounts = new Map();
      recordPartner(partnerCounts, r.partner, r.partnerNorm, resolvePartnerGroup, partnerGroupCache);
      recordCard(cardCounts, r);
      b = {
        key,
        kind: "paid",
        timeIndex: tb.index,
        timeStart: tb.startSec,
        timeEnd: tb.endSec,
        timeCenter: tb.centerSec,
        period,
        rarityIdx: r.rarityIdx,
        rarity: RARITY_ORDER[r.rarityIdx],
        count: 1,
        minPrice: r.price,
        maxPrice: r.price,
        sumPrice: r.price,
        sumLogPrice: Math.log10(r.price),
        isCapped: isCappedRecord,
        partnerCounts,
        cardCounts,
      };
      paidMap.set(key, b);
    } else {
      b.count++;
      if (r.price < b.minPrice) b.minPrice = r.price;
      if (r.price > b.maxPrice) b.maxPrice = r.price;
      b.sumPrice += r.price;
      b.sumLogPrice += Math.log10(r.price);
      recordPartner(b.partnerCounts, r.partner, r.partnerNorm, resolvePartnerGroup, partnerGroupCache);
      recordCard(b.cardCounts, r);
    }
  }

  const paidBuckets = new Array(paidMap.size);
  let pIdx = 0;
  for (const b of paidMap.values()) {
    const plotPrice = b.minPrice === b.maxPrice
      ? b.minPrice
      : scaleMode === "linear"
        ? b.sumPrice / b.count
        : Math.max(b.minPrice, Math.min(b.maxPrice, Math.pow(10, b.sumLogPrice / b.count)));

    paidBuckets[pIdx++] = {
      key: b.key,
      kind: "paid",
      timeIndex: b.timeIndex,
      timeStart: b.timeStart,
      timeEnd: b.timeEnd,
      timeCenter: b.timeCenter,
      period: b.period,
      rarityIdx: b.rarityIdx,
      rarity: b.rarity,
      count: b.count,
      minPrice: b.minPrice,
      maxPrice: b.maxPrice,
      sumPrice: b.sumPrice,
      avgPrice: b.sumPrice / b.count,
      plotPrice,
      isCapped: Boolean(b.isCapped),
      topPartners: topPartnersFromMap(b.partnerCounts),
      uniquePartners: b.partnerCounts.size,
      topCards: topCardsFromMap(b.cardCounts),
      uniqueCards: b.cardCounts.size,
      sx: 0,
      sy: 0,
      sr: DOT_RADIUS_MIN,
    };
  }
  paidBuckets.sort((a, b) => b.count - a.count || a.rarityIdx - b.rarityIdx || a.timeCenter - b.timeCenter);

  // 2. Real gifts (separated strip)
  const giftMap = new Map();
  const giftList = sidePrepared?.gifts?.records || [];
  let giftTotal = 0;

  for (let i = 0; i < giftList.length; i++) {
    const r = giftList[i];
    if (r.ts < winMin || r.ts > winMax || !enabledMask[r.rarityIdx]) continue;
    giftTotal++;

    const tb = getLocalTimeBucket(r.ts, period, slotCache);
    const key = tb.index * 6 + r.rarityIdx;
    let b = giftMap.get(key);

    if (!b) {
      const partnerCounts = new Map();
      const cardCounts = new Map();
      recordPartner(partnerCounts, r.partner, r.partnerNorm, resolvePartnerGroup, partnerGroupCache);
      recordCard(cardCounts, r);
      b = {
        key,
        kind: "gift",
        timeIndex: tb.index,
        timeStart: tb.startSec,
        timeEnd: tb.endSec,
        timeCenter: tb.centerSec,
        period,
        rarityIdx: r.rarityIdx,
        rarity: RARITY_ORDER[r.rarityIdx],
        count: 1,
        partnerCounts,
        cardCounts,
      };
      giftMap.set(key, b);
    } else {
      b.count++;
      recordPartner(b.partnerCounts, r.partner, r.partnerNorm, resolvePartnerGroup, partnerGroupCache);
      recordCard(b.cardCounts, r);
    }
  }

  const giftBuckets = new Array(giftMap.size);
  let gIdx = 0;
  for (const b of giftMap.values()) {
    giftBuckets[gIdx++] = {
      key: b.key,
      kind: "gift",
      timeIndex: b.timeIndex,
      timeStart: b.timeStart,
      timeEnd: b.timeEnd,
      timeCenter: b.timeCenter,
      period: b.period,
      rarityIdx: b.rarityIdx,
      rarity: b.rarity,
      count: b.count,
      topPartners: topPartnersFromMap(b.partnerCounts),
      uniquePartners: b.partnerCounts.size,
      topCards: topCardsFromMap(b.cardCounts),
      uniqueCards: b.cardCounts.size,
      sx: 0,
      sy: 0,
      sr: DOT_RADIUS_MIN,
    };
  }
  giftBuckets.sort((a, b) => b.count - a.count || a.rarityIdx - b.rarityIdx || a.timeCenter - b.timeCenter);

  // 3. Bank transfers (separated strip)
  const bankMap = new Map();
  const bankList = sidePrepared?.bank?.records || [];
  let bankCount = 0;
  let bankValue = 0;

  for (let i = 0; i < bankList.length; i++) {
    const r = bankList[i];
    if (r.ts < winMin || r.ts > winMax) continue;
    bankCount++;
    bankValue += r.price;

    const tb = getLocalTimeBucket(r.ts, period, slotCache);
    let b = bankMap.get(tb.index);
    if (!b) {
      const partnerCounts = new Map();
      const cardCounts = new Map();
      recordPartner(partnerCounts, r.partner, r.partnerNorm, resolvePartnerGroup, partnerGroupCache);
      recordCard(cardCounts, r);
      b = {
        key: tb.index,
        kind: "bank",
        timeIndex: tb.index,
        timeStart: tb.startSec,
        timeEnd: tb.endSec,
        timeCenter: tb.centerSec,
        period,
        count: 1,
        totalBank: r.price,
        minChunk: r.price,
        maxChunk: r.price,
        partnerCounts,
        cardCounts,
      };
      bankMap.set(tb.index, b);
    } else {
      b.count++;
      b.totalBank += r.price;
      if (r.price < b.minChunk) b.minChunk = r.price;
      if (r.price > b.maxChunk) b.maxChunk = r.price;
      recordPartner(b.partnerCounts, r.partner, r.partnerNorm, resolvePartnerGroup, partnerGroupCache);
      recordCard(b.cardCounts, r);
    }
  }

  const bankBuckets = new Array(bankMap.size);
  let kIdx = 0;
  for (const b of bankMap.values()) {
    bankBuckets[kIdx++] = {
      key: b.key,
      kind: "bank",
      timeIndex: b.timeIndex,
      timeStart: b.timeStart,
      timeEnd: b.timeEnd,
      timeCenter: b.timeCenter,
      period: b.period,
      count: b.count,
      totalBank: b.totalBank,
      minChunk: b.minChunk,
      maxChunk: b.maxChunk,
      topPartners: topPartnersFromMap(b.partnerCounts),
      uniquePartners: b.partnerCounts.size,
      topCards: topCardsFromMap(b.cardCounts),
      uniqueCards: b.cardCounts.size,
      sx: 0,
      sy: 0,
      sr: BANK_DOT_RADIUS_MIN,
    };
  }
  bankBuckets.sort((a, b) => b.totalBank - a.totalBank || a.timeCenter - b.timeCenter);

  const sMin = options.seriesMinTs ?? (paidTotal > 0 ? paidMinTs : null);
  const sMax = options.seriesMaxTs ?? (paidTotal > 0 ? paidMaxTs : null);
  const paidSeries = buildVolumeValueSeries(paidBuckets, period, sMin, sMax);

  return {
    paidBuckets,
    giftBuckets,
    bankBuckets,
    paidSeries,
    paidTotal,
    paidValue,
    giftTotal,
    bankCount,
    bankValue,
    minPaid: paidTotal > 0 ? minPaid : null,
    maxPaid: paidTotal > 0 ? maxPaid : null,
    linearCap: scaleMode === "linear" ? linearCap : null,
  };
}

// Bucket counts at which the absolute radius curves below saturate. For
// giant traders most buckets exceed these, so every dot pinned at max
// radius and the plot dissolved into an overlapping blob. Passing a
// reference count (the largest bucket in view) rescales the curve so the
// biggest bucket still reaches max radius but typical buckets shrink
// proportionally — small traders (ref <= cap) are completely unchanged.
const DOT_CAP_COUNT = Math.pow((DOT_RADIUS_MAX - DOT_RADIUS_MIN) / 2.1 + 1, 1 / 0.36);
const GIFT_DOT_CAP_COUNT = Math.pow((GIFT_DOT_RADIUS_MAX - DOT_RADIUS_MIN) / 1.8 + 1, 1 / 0.36);

function dotRadiusScale(refCount, capCount) {
  const ref = Number.isFinite(refCount) ? refCount : 0;
  return ref > capCount ? ref / capCount : 1;
}

/** Largest bucket count across the given bucket lists (0 when none). */
export function maxBucketCount(...lists) {
  let max = 0;
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const b of list) {
      const c = b?.count;
      if (Number.isFinite(c) && c > max) max = c;
    }
  }
  return max;
}

/** Legend sample counts that track the dynamic dot scale. */
export function dotLegendCounts(refCount) {
  const ref = Number.isFinite(refCount) ? Math.floor(refCount) : 0;
  if (ref <= 100) return [1, 10, 100];
  return [...new Set([1, Math.max(10, Math.round(ref / 10)), ref])];
}

/**
 * Perceptual radius curve `[2.0, 17.5]` px (`r = 2 + 2.1 * (n^0.36 - 1)`),
 * optionally rescaled by `refCount` (largest bucket in view) so giant
 * traders don't saturate every dot at max radius.
 * @param {number} count
 * @param {number} [refCount]
 */
export function computeDotRadius(count, refCount = 0) {
  if (!Number.isFinite(count) || count <= 1) return DOT_RADIUS_MIN;
  if (Number.isFinite(refCount) && refCount > DOT_CAP_COUNT && count >= refCount) return DOT_RADIUS_MAX;
  const scaled = count / dotRadiusScale(refCount, DOT_CAP_COUNT);
  return Math.min(DOT_RADIUS_MAX, DOT_RADIUS_MIN + 2.1 * (Math.pow(scaled, 0.36) - 1));
}

/**
 * Gift strip radius `[2.0, 13.5]` px so bubbles remain compact inside the Gifts strip.
 * @param {number} count
 * @param {number} [refCount]
 */
export function computeGiftDotRadius(count, refCount = 0) {
  if (!Number.isFinite(count) || count <= 1) return DOT_RADIUS_MIN;
  if (Number.isFinite(refCount) && refCount > GIFT_DOT_CAP_COUNT && count >= refCount) return GIFT_DOT_RADIUS_MAX;
  const scaled = count / dotRadiusScale(refCount, GIFT_DOT_CAP_COUNT);
  return Math.min(GIFT_DOT_RADIUS_MAX, DOT_RADIUS_MIN + 1.8 * (Math.pow(scaled, 0.36) - 1));
}

/**
 * Bank transfer radius `[2.0, 13.0]` px scaled by `sqrt` of bank currency moved.
 * @param {number} bankValue
 * @param {number} [maxBank]
 */
export function computeBankDotRadius(bankValue, maxBank = 0) {
  if (!Number.isFinite(bankValue) || bankValue <= 0) return BANK_DOT_RADIUS_MIN;
  const refMax = Math.max(Number.isFinite(maxBank) ? maxBank : 0, 100);
  const ratio = Math.min(1, bankValue / refMax);
  return BANK_DOT_RADIUS_MIN + (BANK_DOT_RADIUS_MAX - BANK_DOT_RADIUS_MIN) * Math.sqrt(ratio);
}

/**
 * Bank transfer opacity `[0.42, 0.94]` scaled by `sqrt` of bank currency moved.
 * @param {number} bankValue
 * @param {number} [maxBank]
 */
export function computeBankDotAlpha(bankValue, maxBank = 0) {
  if (!Number.isFinite(bankValue) || bankValue <= 0) return 0.42;
  const refMax = Math.max(Number.isFinite(maxBank) ? maxBank : 0, 100);
  const ratio = Math.min(1, bankValue / refMax);
  return 0.42 + (0.94 - 0.42) * Math.sqrt(ratio);
}

/**
 * Opacity ramp that keeps single trades quiet (`0.36–0.44`) while high-count clusters
 * become solid (`0.92–0.96`).
 * @param {number} count
 * @param {boolean} isDark
 * @param {boolean} isMidnight
 */
export function computeDotAlpha(count, isDark, isMidnight, refCount = 0) {
  const base = isMidnight ? 0.44 : isDark ? 0.4 : 0.36;
  const maxA = isMidnight ? 0.96 : 0.92;
  if (!Number.isFinite(count) || count <= 1) return base;
  // Denominator tracks the largest bucket in view (floor 10^2.5 ≈ 316 keeps
  // the historical curve for small traders) so giant plots don't saturate
  // every dot to full opacity either.
  const denom = Math.max(2.5, Number.isFinite(refCount) && refCount > 0 ? Math.log10(refCount) : 0);
  const t = Number.isFinite(refCount) && refCount > 10 ** 2.5 && count >= refCount ? 1 : Math.min(1, Math.log10(count) / denom);
  return base + (maxA - base) * t;
}

/**
 * Weighted circular-arrangement cost of a chord node order: sum over pairs
 * of flow weight × circular index distance. Minimising this clusters
 * strongly-connected nodes adjacently, which reduces ribbon length and
 * crossings (exact circular-arrangement is NP-hard, but diagrams here cap
 * at 10 buckets, so hill-climbing from the ranked order is ample).
 * `weightOf(a, b)` returns the symmetric external flow between nodes.
 */
export function chordOrderCost(order, weightOf) {
  const n = order.length;
  if (n < 2) return 0;
  let cost = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const w = weightOf(order[i], order[j]) || 0;
      if (!w) continue;
      const d = Math.min(j - i, n - (j - i));
      cost += w * d;
    }
  }
  return cost;
}

/**
 * Reorder chord nodes (best swap, then best relocation, repeated) to
 * minimise `chordOrderCost`. The first node stays anchored (keeps the
 * largest node at the top with palette slot 0 by default).
 */
export function optimizeChordOrder(order, weightOf, { anchorFirst = true } = {}) {
  const n = order.length;
  if (n < 3) return [...order];
  let best = [...order];
  let bestCost = chordOrderCost(best, weightOf);
  const movable = [];
  for (let i = anchorFirst ? 1 : 0; i < n; i++) movable.push(i);

  let improved = true;
  let passes = 0;
  while (improved && passes++ < 24) {
    improved = false;
    // Best pairwise swap.
    let bestCand = null;
    let bestCandCost = bestCost;
    for (const i of movable) {
      for (const j of movable) {
        if (j <= i) continue;
        const cand = [...best];
        [cand[i], cand[j]] = [cand[j], cand[i]];
        const c = chordOrderCost(cand, weightOf);
        if (c < bestCandCost - 1e-9) {
          bestCand = cand;
          bestCandCost = c;
        }
      }
    }
    if (bestCand) {
      best = bestCand;
      bestCost = bestCandCost;
      improved = true;
      continue;
    }
    // Best single relocation (remove at i, insert at j).
    for (const i of movable) {
      for (const j of movable) {
        if (j === i) continue;
        const cand = [...best];
        const [moved] = cand.splice(i, 1);
        cand.splice(j, 0, moved);
        const c = chordOrderCost(cand, weightOf);
        if (c < bestCandCost - 1e-9) {
          bestCand = cand;
          bestCandCost = c;
        }
      }
    }
    if (bestCand) {
      best = bestCand;
      bestCost = bestCandCost;
      improved = true;
    }
  }
  return best;
}

/**
 * Apply boundary-preserving adaptive Gaussian smoothing to a contiguous series,
 * attaching `smoothVolume` and `smoothValue` while preserving raw `volume`/`value`.
 */
export function smoothVolumeValueSeries(points) {
  if (!Array.isArray(points) || points.length === 0) return points || [];

  let nonZeroCount = 0;
  for (let i = 0; i < points.length; i++) {
    if (points[i].volume > 0 || points[i].value > 0) nonZeroCount++;
  }

  const nonZeroFrac = nonZeroCount / points.length;
  const sigma = Math.min(2.2, Math.max(1.2, 2.3 - nonZeroFrac * 1.8));
  const radius = Math.ceil(sigma * 2.5);
  const weights = new Array(radius + 1);
  for (let d = 0; d <= radius; d++) {
    weights[d] = Math.exp(-0.5 * (d / sigma) ** 2);
  }

  const smoothVols = new Array(points.length);
  const smoothVals = new Array(points.length);

  for (let i = 0; i < points.length; i++) {
    let wSum = 0;
    let vSum = 0;
    let valSum = 0;
    const lo = Math.max(0, i - radius);
    const hi = Math.min(points.length - 1, i + radius);
    for (let j = lo; j <= hi; j++) {
      const w = weights[Math.abs(j - i)];
      wSum += w;
      vSum += points[j].volume * w;
      valSum += points[j].value * w;
    }
    smoothVols[i] = wSum > 0 ? vSum / wSum : 0;
    smoothVals[i] = wSum > 0 ? valSum / wSum : 0;
  }

  for (let i = 0; i < points.length; i++) {
    points[i].smoothVolume = smoothVols[i];
    points[i].smoothValue = smoothVals[i];
  }
  return points;
}

/**
 * Build a contiguous zero-filled time series of per-period paid trade volume and value
 * across `[domainMin, domainMax]` for background trend lines.
 */
export function buildVolumeValueSeries(buckets, period, domainMin, domainMax) {
  if (
    domainMin == null ||
    domainMax == null ||
    !Number.isFinite(domainMin) ||
    !Number.isFinite(domainMax) ||
    domainMax < domainMin
  ) {
    return [];
  }

  const totalsByIndex = new Map();
  if (Array.isArray(buckets)) {
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      const existing = totalsByIndex.get(b.timeIndex);
      if (existing) {
        existing.volume += b.count;
        existing.value += b.sumPrice;
      } else {
        totalsByIndex.set(b.timeIndex, { volume: b.count, value: b.sumPrice });
      }
    }
  }

  const fixedSec = FIXED_STEP_SEC[period];
  if (fixedSec !== undefined) {
    const firstIdx = Math.floor(domainMin / fixedSec);
    const lastIdx = Math.floor(domainMax / fixedSec);
    const points = [];
    for (let i = 0, idx = firstIdx; i < MAX_SERIES_POINTS && idx <= lastIdx; i++, idx++) {
      const startSec = idx * fixedSec;
      const endSec = startSec + fixedSec;
      const agg = totalsByIndex.get(idx);
      points.push({
        index: idx,
        timeStart: startSec,
        timeEnd: endSec,
        timeCenter: startSec + fixedSec / 2,
        period,
        volume: agg ? agg.volume : 0,
        value: agg ? agg.value : 0,
      });
    }
    return smoothVolumeValueSeries(points);
  }

  const first = getLocalTimeBucket(domainMin, period);
  const last = getLocalTimeBucket(domainMax, period);
  const startDate = new Date(first.startSec * 1000);

  let curYear = startDate.getFullYear();
  let curMonth = startDate.getMonth();
  let curDay = startDate.getDate();
  let curHour = startDate.getHours();

  const stepHours = HOUR_STEP_HOURS[period];
  const points = [];

  for (let i = 0; i < MAX_SERIES_POINTS; i++) {
    const curStart = stepHours !== undefined
      ? new Date(curYear, curMonth, curDay, curHour, 0, 0, 0)
      : new Date(curYear, curMonth, curDay, 0, 0, 0, 0);

    const y = curStart.getFullYear();
    const m = curStart.getMonth();
    const d = curStart.getDate();
    const h = curStart.getHours();

    let nextDate;
    let index;
    if (stepHours !== undefined) {
      const blocksPerDay = 24 / stepHours;
      const block = Math.floor(h / stepHours);
      nextDate = new Date(y, m, d, block * stepHours + stepHours, 0, 0, 0);
      index = (y * 512 + m * 32 + d) * blocksPerDay + block;
    } else if (period === "1mo") {
      nextDate = new Date(y, m + 1, 1, 0, 0, 0, 0);
      index = y * 12 + m;
    } else if (period === "2w") {
      const weekSerial = Math.floor((localDaySerial(y, m, d) - EPOCH_MONDAY_SERIAL) / 7);
      nextDate = new Date(y, m, d + 14, 0, 0, 0, 0);
      index = Math.floor(weekSerial / 2);
    } else if (period === "1w") {
      nextDate = new Date(y, m, d + 7, 0, 0, 0, 0);
      index = y * 512 + m * 32 + d;
    } else if (period === "2d") {
      nextDate = new Date(y, m, d + 2, 0, 0, 0, 0);
      index = Math.floor(localDaySerial(y, m, d) / 2);
    } else {
      nextDate = new Date(y, m, d + 1, 0, 0, 0, 0);
      index = y * 512 + m * 32 + d;
    }

    const startSec = Math.floor(curStart.getTime() / 1000);
    const endSec = Math.floor(nextDate.getTime() / 1000);
    const agg = totalsByIndex.get(index);

    points.push({
      index,
      timeStart: startSec,
      timeEnd: endSec,
      timeCenter: (startSec + endSec) / 2,
      period,
      volume: agg ? agg.volume : 0,
      value: agg ? agg.value : 0,
    });

    if (index >= last.index) break;
    curYear = nextDate.getFullYear();
    curMonth = nextDate.getMonth();
    curDay = nextDate.getDate();
    curHour = nextDate.getHours();
  }

  return smoothVolumeValueSeries(points);
}

function medianOf(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Build the card's NationStates market-value (MV) history as a step series.
 *
 * Mirrors how NS calculates its displayed Market Value (reverse-engineered
 * from live MVs, exact on every tested card): paid trades only, deduplicated
 * by directional (seller, buyer) pair with each pair contributing its most
 * recent price; the sample is the most recent `windowTrades` pairs (NS: 24).
 * Until at least half the window (`ceil(windowTrades / 2)` pairs; NS: 12)
 * exists the value sits at the rarity junk price (see RARITY_JUNK_PRICES);
 * below a full window the median is over however many pairs exist. The
 * median is rounded to NS "nice numbers" (see `roundMarketValue`) and
 * revalued immediately after each trade, so points are emitted only where
 * the value changes and the value is flat between points.
 * @param {Array<object>} records - raw trade records (`timestamp`, `price`, `category`, `buyer`, `seller`)
 * @param {number} [windowTrades] - unique-pair sample size (NS uses 24)
 * @param {number} [maxPoints] - cap on emitted step points (keeps redraws cheap)
 * @param {number|null} [extendToTs] - when after the last trade, append a final
 *   point carrying the last value forward to this timestamp (e.g. present)
 * @param {number|null} [seasonLaunchTs] - season release timestamp; when it
 *   precedes the first trade and the value starts out at junk, a junk-value
 *   point is prepended there so the flat segment begins at launch
 * @returns {Array<{ timeCenter: number, avgPrice: number, count: number }>}
 */
function computeRollingAverage(records, windowTrades = 24, maxPoints = 240, extendToTs = null, seasonLaunchTs = null) {
  if (!Array.isArray(records) || records.length === 0) return [];
  const pts = [];
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const ts = r ? (typeof r.timestamp === "number" ? r.timestamp : r.ts) : NaN;
    if (r && typeof ts === "number" && Number.isFinite(ts) && r.price > 0) {
      const buyer = r.buyer == null ? "" : String(r.buyer).trim().toLowerCase();
      const seller = r.seller == null ? "" : String(r.seller).trim().toLowerCase();
      if (buyer && seller && buyer === seller) continue;
      pts.push({
        ts,
        price: r.price,
        rarity: normalizeRarity(r.category ?? r.rarity),
        // Directional pair; records without nations count each trade separately.
        pairKey: buyer && seller ? `${seller}>${buyer}` : `__trade_${i}`,
      });
    }
  }
  if (pts.length === 0) return [];
  pts.sort((a, b) => a.ts - b.ts);

  const win = Math.max(1, windowTrades);
  const minPairs = Math.ceil(win / 2);

  // Unique directional pairs as a recency-ordered linked list (tail = most
  // recently traded pair), so each trade touches O(win) work, not all pairs.
  const nodes = new Map();
  let tail = null;
  let out = [];
  let firstWasJunk = false;
  let firstJunkPrice = null;

  for (const p of pts) {
    let node = nodes.get(p.pairKey);
    if (node) {
      if (node.prev) node.prev.next = node.next;
      if (node.next) node.next.prev = node.prev;
      if (tail === node) tail = node.prev;
    } else {
      node = { price: p.price, prev: null, next: null };
      nodes.set(p.pairKey, node);
    }
    node.price = p.price;
    node.prev = tail;
    node.next = null;
    if (tail) tail.next = node;
    tail = node;

    const uniquePairs = nodes.size;
    let avgPrice;
    if (uniquePairs < minPairs) {
      avgPrice = RARITY_JUNK_PRICES[p.rarity] ?? RARITY_JUNK_PRICES.C;
      if (out.length === 0) {
        firstWasJunk = true;
        firstJunkPrice = avgPrice;
      }
    } else {
      const sample = [];
      for (let n = tail; n && sample.length < win; n = n.prev) sample.push(n.price);
      avgPrice = roundMarketValue(medianOf(sample));
    }
    // Step series: emit only where the revalued MV actually changes.
    if (out.length === 0 || out[out.length - 1].avgPrice !== avgPrice) {
      out.push({ timeCenter: p.ts, avgPrice, count: Math.min(uniquePairs, win) });
    }
  }

  if (maxPoints > 0 && out.length > maxPoints) {
    const thinned = [];
    for (let i = 0; i < maxPoints; i++) {
      const idx = maxPoints === 1 ? 0 : Math.round((i * (out.length - 1)) / (maxPoints - 1));
      if (thinned.length === 0 || thinned[thinned.length - 1].timeCenter !== out[idx].timeCenter) {
        thinned.push(out[idx]);
      }
    }
    out = thinned;
  }
  if (
    out.length > 0 &&
    firstWasJunk &&
    Number.isFinite(seasonLaunchTs) &&
    seasonLaunchTs < out[0].timeCenter
  ) {
    out.unshift({
      timeCenter: seasonLaunchTs,
      avgPrice: firstJunkPrice ?? RARITY_JUNK_PRICES.C,
      count: win,
    });
  }
  if (out.length > 0 && Number.isFinite(extendToTs)) {
    const last = out[out.length - 1];
    if (extendToTs > last.timeCenter) {
      out.push({ timeCenter: extendToTs, avgPrice: last.avgPrice, count: last.count });
    }
  }
  return out;
}

// Memoized by records-array identity + params: CardView recomputes this on
// every reactive flush that touches `trades`, and the sort+median work is
// the expensive part at giant scale. Returned arrays are treated read-only
// by consumers.
const rollingAverageCache = new WeakMap();
export function buildRollingAverage(records, windowTrades = 24, maxPoints = 240, extendToTs = null, seasonLaunchTs = null) {
  if (!Array.isArray(records) || records.length === 0) return [];
  let byKey = rollingAverageCache.get(records);
  if (!byKey) {
    byKey = new Map();
    rollingAverageCache.set(records, byKey);
  }
  const key = `${windowTrades}|${maxPoints}|${extendToTs}|${seasonLaunchTs}`;
  if (byKey.has(key)) return byKey.get(key);
  const result = computeRollingAverage(records, windowTrades, maxPoints, extendToTs, seasonLaunchTs);
  byKey.set(key, result);
  return result;
}

/**
 * Round a market value to NS's "nice numbers": whole bank at/above 10,
 * nearest 0.05 below 10. NS stores MV pre-rounded like this (e.g. a median
 * of 351.25 displays/stores as 351; 0.33 as 0.35).
 * @param {number} value
 * @returns {number|null}
 */
export function roundMarketValue(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value >= 10 ? Math.round(value) : Math.round(value * 20) / 20;
}

/**
 * Round an average price to a tier-dependent step so displayed averages
 * stay compact: whole units at/above 50, then 0.5 / 0.1 / 0.05 / 0.01
 * steps for smaller magnitudes.
 * @param {number} value
 * @returns {number|null}
 */
export function roundAvg(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const abs = Math.abs(value);
  let step;
  if (abs >= 50) step = 1;
  else if (abs >= 10) step = 0.5;
  else if (abs >= 1) step = 0.1;
  else if (abs >= 0.5) step = 0.05;
  else step = 0.01;
  return Math.round(value / step) * step;
}

/**
 * Look up the market value in effect at a given timestamp: the last point
 * at or before `ts` (the series is a step function, revalued only at trades).
 * Before the first point, the first point's value applies.
 * @param {Array<{ timeCenter: number, avgPrice: number }>} series
 * @param {number} ts
 * @returns {number|null}
 */
export function findRollingAverageAt(series, ts) {
  if (!Array.isArray(series) || series.length === 0 || !Number.isFinite(ts)) return null;
  let lo = 0;
  let hi = series.length - 1;
  let best = series[0];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].timeCenter <= ts) {
      best = series[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best && Number.isFinite(best.avgPrice) ? best.avgPrice : null;
}

/**
 * Min/max MV over the visible window, for fitting the paid Y domain to the
 * MV curve. Includes the value in effect at `xMin` (last point at/before it)
 * since the step segment starting the window carries that value.
 * @param {Array<{ timeCenter: number, avgPrice: number }>} series
 * @param {number|null} [xMin]
 * @param {number|null} [xMax]
 * @returns {{ min: number|null, max: number|null }}
 */
export function getRollingAverageBounds(series, xMin = null, xMax = null) {
  if (!Array.isArray(series) || series.length === 0) return { min: null, max: null };
  let min = null;
  let max = null;
  let startValue = null;
  for (let i = 0; i < series.length; i++) {
    const p = series[i];
    const v = p?.avgPrice;
    if (!p || !Number.isFinite(v)) continue;
    if (xMin != null && p.timeCenter < xMin) {
      startValue = v;
      continue;
    }
    if (xMax != null && p.timeCenter > xMax) continue;
    if (min == null || v < min) min = v;
    if (max == null || v > max) max = v;
  }
  if (startValue != null) {
    if (min == null || startValue < min) min = startValue;
    if (max == null || startValue > max) max = startValue;
  }
  return { min, max };
}

/**
 * Market value at `ts`. NS revalues MV only at trades and holds it flat in
 * between, so there is no interpolation: the value is the last point at or
 * before `ts` (see `findRollingAverageAt`). `scaleMode` is accepted for
 * call-site compatibility and ignored.
 * @param {Array<{ timeCenter: number, avgPrice: number }>} series
 * @param {number} ts
 * @param {string} [scaleMode]
 * @returns {number|null}
 */
export function interpolateRollingAverageAt(series, ts, scaleMode = "log") {
  void scaleMode;
  return findRollingAverageAt(series, ts);
}

/**
 * Map a background metric (`volume` or `value`) onto Y coordinates using `log1p` or `linear` scaling.
 */
export function mapMetricToY(val, maxVal, topY, bottomY, scaleMode = "log") {
  if (!Number.isFinite(val) || val <= 0 || !Number.isFinite(maxVal) || maxVal <= 0) {
    return bottomY;
  }
  const clamped = Math.min(val, maxVal);
  const ratio = scaleMode === "linear"
    ? clamped / maxVal
    : Math.log1p(clamped) / Math.log1p(maxVal);
  return bottomY - ratio * Math.max(0, bottomY - topY);
}

/**
 * Find the series point enclosing timestamp `ts` via binary search.
 */
export function findSeriesPointAtTs(points, ts) {
  if (!Array.isArray(points) || points.length === 0 || !Number.isFinite(ts)) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const p = points[mid];
    if (ts < p.timeStart) hi = mid - 1;
    else if (ts >= p.timeEnd) lo = mid + 1;
    else return p;
  }
  return null;
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function pad2(n) {
  return String(n).padStart(2, "0");
}

/**
 * Format a `[minTs, maxTs]` Unix-second window concisely for zoom indicators.
 * @param {number|null} minTs
 * @param {number|null} maxTs
 */
export function formatTimeRange(minTs, maxTs) {
  if (minTs == null || maxTs == null || !Number.isFinite(minTs) || !Number.isFinite(maxTs)) {
    return "";
  }
  const s = new Date(Math.min(minTs, maxTs) * 1000);
  const e = new Date(Math.max(minTs, maxTs) * 1000);
  const sMon = MONTH_SHORT[s.getMonth()];
  const eMon = MONTH_SHORT[e.getMonth()];

  if (
    s.getFullYear() === e.getFullYear() &&
    s.getMonth() === e.getMonth() &&
    s.getDate() === e.getDate()
  ) {
    return `${s.getDate()} ${sMon} ${s.getFullYear()}, ${pad2(s.getHours())}:${pad2(s.getMinutes())}–${pad2(e.getHours())}:${pad2(e.getMinutes())}`;
  }
  if (s.getFullYear() === e.getFullYear()) {
    if (s.getMonth() === e.getMonth()) {
      return `${s.getDate()}–${e.getDate()} ${sMon} ${s.getFullYear()}`;
    }
    return `${s.getDate()} ${sMon} – ${e.getDate()} ${eMon} ${s.getFullYear()}`;
  }
  return `${s.getDate()} ${sMon} ${s.getFullYear()} – ${e.getDate()} ${eMon} ${e.getFullYear()}`;
}

/**
 * Numeric (ISO) variant of `formatTimeRange` for the range-stepper labels:
 * every component is zero-padded, so the string length is predictable
 * (23 chars for both branches below) instead of varying with month names
 * and digit counts. Multi-day: `2024-06-05 – 2024-10-08`; same-day keeps
 * the times: `2024-06-05, 14:05–15:30`.
 * @param {number|null} minTs
 * @param {number|null} maxTs
 */
export function formatTimeRangeNumeric(minTs, maxTs) {
  if (minTs == null || maxTs == null || !Number.isFinite(minTs) || !Number.isFinite(maxTs)) {
    return "";
  }
  const s = new Date(Math.min(minTs, maxTs) * 1000);
  const e = new Date(Math.max(minTs, maxTs) * 1000);
  const iso = (d) =>
    `${String(d.getFullYear()).padStart(4, "0")}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  if (
    s.getFullYear() === e.getFullYear() &&
    s.getMonth() === e.getMonth() &&
    s.getDate() === e.getDate()
  ) {
    return `${iso(s)}, ${pad2(s.getHours())}:${pad2(s.getMinutes())}–${pad2(e.getHours())}:${pad2(e.getMinutes())}`;
  }
  return `${iso(s)} – ${iso(e)}`;
}

/**
 * Label width (in `ch`) that keeps a range stepper's date label stable at
 * one zoom scale: the longest `formatTimeRangeNumeric` rendering of any
 * window with the same span as `[minTs, maxTs]`, found by trying candidate
 * starts on the 31st of every month around the window. The width therefore
 * depends only on the span (zoom scale), not on the actual dates being
 * stepped through. Numeric rendering is fixed-length (23 chars), and the
 * remaining punctuation is narrower than a digit, so the char-count `ch`
 * width is a tight bound with no extra buffer needed.
 * @param {number|null} minTs
 * @param {number|null} maxTs
 * @returns {number}
 */
export function timeRangeLabelWidthCh(minTs, maxTs) {
  if (minTs == null || maxTs == null || !Number.isFinite(minTs) || !Number.isFinite(maxTs)) {
    return 0;
  }
  const lo = Math.min(minTs, maxTs);
  const hi = Math.max(minTs, maxTs);
  const span = hi - lo;
  let longest = formatTimeRangeNumeric(lo, hi).length;
  const startYear = new Date(lo * 1000).getFullYear();
  for (let year = startYear - 1; year <= startYear + 1; year++) {
    for (let month = 0; month < 12; month++) {
      // Noon on the 31st (rolls into the next month for shorter ones) keeps
      // two-digit days and avoids DST edge effects.
      const candStart = Math.floor(new Date(year, month, 31, 12).getTime() / 1000);
      const len = formatTimeRangeNumeric(candStart, candStart + span).length;
      if (len > longest) longest = len;
    }
  }
  return longest;
}

function formatXTickLabel(ts, mode) {
  const d = new Date(ts * 1000);
  if (mode === "year") return String(d.getFullYear());
  if (mode === "month") return `${MONTH_SHORT[d.getMonth()]} '${String(d.getFullYear()).slice(-2)}`;
  if (mode === "second") return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  if (mode === "minute") return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (mode === "hour") return `${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${pad2(d.getHours())}:00`;
  return `${d.getDate()} ${MONTH_SHORT[d.getMonth()]}`;
}

/**
 * Create a linear time-to-pixel X scale and clean calendar/clock ticks across all zoom spans.
 */
export function createXScale(minTs, maxTs, plotLeft, plotRight) {
  const width = Math.max(1, plotRight - plotLeft);

  if (minTs == null || maxTs == null || !Number.isFinite(minTs) || !Number.isFinite(maxTs)) {
    return {
      domainMin: 0,
      domainMax: 1,
      toX: () => plotLeft + width / 2,
      fromX: () => 0,
      ticks: [],
    };
  }

  let domainMin;
  let domainMax;
  if (maxTs <= minTs) {
    domainMin = minTs - 86400;
    domainMax = maxTs + 86400;
  } else {
    const pad = (maxTs - minTs) * 0.02;
    domainMin = minTs - pad;
    domainMax = maxTs + pad;
  }

  const domainSpan = Math.max(1, domainMax - domainMin);
  const toX = (ts) => plotLeft + ((ts - domainMin) / domainSpan) * width;
  const fromX = (px) => domainMin + ((px - plotLeft) / width) * domainSpan;

  const spanDays = domainSpan / 86400;
  const minGapPx = domainSpan <= 21600 ? 54 : spanDays <= 2.5 ? 74 : 56;
  const targetTicks = Math.max(2, Math.floor(width / (spanDays <= 2.5 ? 110 : 105)));
  const startDate = new Date(domainMin * 1000);
  const ticks = [];

  const pushTick = (ts, labelMode) => {
    if (ts < domainMin || ts > domainMax) return;
    const x = toX(ts);
    if (ticks.length > 0 && Math.abs(x - ticks[ticks.length - 1].x) < minGapPx) return;
    ticks.push({ ts, x, label: formatXTickLabel(ts, labelMode) });
  };

  if (domainSpan <= 300) {
    const secSteps = [1, 2, 5, 10, 15, 30, 60];
    const rawStep = Math.max(1, domainSpan / targetTicks);
    const secStep = secSteps.find((s) => s >= rawStep) || 60;
    const first = Math.ceil(domainMin / secStep) * secStep;
    for (let ts = first; ts <= domainMax; ts += secStep) {
      pushTick(ts, "second");
    }
  } else if (domainSpan <= 21600) {
    const minSteps = [1, 2, 5, 10, 15, 30, 60];
    const approxMins = domainSpan / 60;
    const rawStep = Math.max(1, approxMins / targetTicks);
    const minStep = minSteps.find((s) => s >= rawStep) || 60;
    const y = startDate.getFullYear();
    const m = startDate.getMonth();
    const d = startDate.getDate();
    const h = startDate.getHours();
    let min = Math.floor(startDate.getMinutes() / minStep) * minStep;
    for (let guard = 0; guard < 200; guard++) {
      const ts = Math.floor(new Date(y, m, d, h, min, 0, 0).getTime() / 1000);
      if (ts > domainMax) break;
      pushTick(ts, "minute");
      min += minStep;
    }
  } else if (spanDays <= 2.5) {
    const hourSteps = [1, 2, 3, 6, 12, 24];
    const approxHours = domainSpan / 3600;
    const rawHourStep = Math.max(1, approxHours / targetTicks);
    const hourStep = hourSteps.find((s) => s >= rawHourStep) || 24;
    const y = startDate.getFullYear();
    const m = startDate.getMonth();
    const d = startDate.getDate();
    let h = Math.floor(startDate.getHours() / hourStep) * hourStep;
    for (let guard = 0; guard < 200; guard++) {
      const ts = Math.floor(new Date(y, m, d, h, 0, 0, 0).getTime() / 1000);
      if (ts > domainMax) break;
      pushTick(ts, hourStep >= 24 ? "day" : "hour");
      h += hourStep;
    }
  } else if (spanDays <= 60) {
    const rawStep = Math.max(1, Math.ceil(spanDays / targetTicks));
    const niceSteps = [1, 2, 3, 5, 7, 14];
    const dayStep = niceSteps.find((s) => s >= rawStep) || Math.ceil(rawStep / 7) * 7;
    const y = startDate.getFullYear();
    const m = startDate.getMonth();
    let d = startDate.getDate();
    for (let guard = 0; guard < 200; guard++) {
      const ts = Math.floor(new Date(y, m, d, 0, 0, 0, 0).getTime() / 1000);
      if (ts > domainMax) break;
      pushTick(ts, "day");
      d += dayStep;
    }
  } else if (spanDays <= 420) {
    const approxMonths = spanDays / 30.4;
    const monthStep = Math.max(1, Math.ceil(approxMonths / targetTicks));
    const y = startDate.getFullYear();
    let m = startDate.getMonth();
    for (let guard = 0; guard < 200; guard++) {
      const ts = Math.floor(new Date(y, m, 1, 0, 0, 0, 0).getTime() / 1000);
      if (ts > domainMax) break;
      pushTick(ts, "month");
      m += monthStep;
    }
  } else {
    const approxYears = spanDays / 365.25;
    if (approxYears / targetTicks >= 0.75) {
      const yearStep = Math.max(1, Math.ceil(approxYears / targetTicks));
      const firstYear = startDate.getFullYear();
      for (let y = firstYear; ; y += yearStep) {
        const ts = Math.floor(new Date(y, 0, 1, 0, 0, 0, 0).getTime() / 1000);
        if (ts > domainMax) break;
        pushTick(ts, "year");
      }
    } else {
      const monthStep = spanDays > 730 ? 6 : 3;
      const y = startDate.getFullYear();
      let m = Math.floor(startDate.getMonth() / monthStep) * monthStep;
      for (let guard = 0; guard < 200; guard++) {
        const ts = Math.floor(new Date(y, m, 1, 0, 0, 0, 0).getTime() / 1000);
        if (ts > domainMax) break;
        pushTick(ts, m === 0 ? "year" : "month");
        m += monthStep;
      }
    }
  }

  return { domainMin, domainMax, toX, fromX, ticks };
}

/**
 * Format prices compactly for axis ticks and panel summaries.
 * @param {number} value
 */
export function formatCompactPrice(value) {
  if (!Number.isFinite(value) || value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1000000) {
    const m = value / 1000000;
    return `${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (abs >= 1000) {
    const k = value / 1000;
    return `${Number.isInteger(k) ? k : k.toFixed(1).replace(/\.0$/, "")}k`;
  }
  if (abs >= 1) {
    return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
  }
  return value.toFixed(4).replace(/\.?0+$/, "");
}

/**
 * Snap a positive value upward to a clean axis ceiling (`1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10 × 10^k`).
 * @param {number} value
 */
export function niceCeil(value) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const exp = Math.floor(Math.log10(value));
  const base = Math.pow(10, exp);
  const norm = value / base;
  const mults = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const mult = mults.find((m) => m >= norm - 1e-9) || 10;
  return Number((mult * base).toPrecision(10));
}

const PERIOD_UNITS = {
  "1s": "/s",
  "10s": "/10s",
  "1m": "/min",
  "5m": "/5m",
  "15m": "/15m",
  "30m": "/30m",
  "1h": "/hr",
  "3h": "/3h",
  "6h": "/6h",
  "12h": "/12h",
  "1d": "/day",
  "2d": "/2d",
  "1w": "/wk",
  "2w": "/2w",
  "1mo": "/mo",
};

/**
 * Return a compact per-period unit suffix for background series axis labels.
 * @param {string} period
 */
export function formatPeriodUnit(period) {
  return PERIOD_UNITS[period] || "/day";
}

/**
 * Format elapsed time since `ts` (Unix seconds):
 * - <= 120 min: `<M> min`
 * - < 24 hr: `<H>hr`
 * - < 4 days: `<D>d <H>hr`
 * - < 365 days: `<D>d`
 * - >= 365 days: `<Y>y <D>d`
 */
export function formatRelativeDuration(ts, nowMs = Date.now()) {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ts * 1000) / 1000));
  const diffMins = Math.floor(diffSec / 60);
  if (diffMins <= 120) return `${diffMins} min`;
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 0) return `${diffHours}hr`;
  if (diffDays < 4) return `${diffDays}d ${diffHours % 24}hr`;
  if (diffDays < 365) return `${diffDays}d`;
  const years = Math.floor(diffDays / 365);
  const remDays = diffDays % 365;
  return `${years}y ${remDays}d`;
}

/**
 * `log10` or `linear` Y-scale for paid trades only (Gifts and Bank transfers live in separate strips).
 */
export function createPaidYScale({
  hasPaid = true,
  minPaid,
  maxPaid,
  plotTop,
  plotBottom,
  scaleMode = "log",
  linearCap = null,
}) {
  const height = Math.max(1, plotBottom - plotTop);
  if (!hasPaid || minPaid == null || maxPaid == null) {
    return {
      toY: () => plotTop + height / 2,
      ticks: [],
    };
  }

  if (scaleMode === "linear") {
    const safeMin = Number.isFinite(minPaid) && minPaid >= 0 ? minPaid : 0;
    const safeMax = Math.max(safeMin, Number.isFinite(maxPaid) && maxPaid > 0 ? maxPaid : 1);
    const hasCap = Number.isFinite(linearCap) && linearCap > 0;

    let domainMin;
    let domainMax;
    if (hasCap) {
      domainMin = 0;
      domainMax = linearCap;
    } else if (safeMin <= safeMax * 0.5) {
      domainMin = 0;
      domainMax = Math.max(1e-4, niceCeil(safeMax * 1.04));
    } else if (safeMax - safeMin < 1e-6) {
      const pad = Math.max(safeMax * 0.15, 0.5);
      domainMin = Math.max(0, safeMin - pad);
      domainMax = safeMax + pad;
    } else {
      const pad = (safeMax - safeMin) * 0.12;
      domainMin = Math.max(0, safeMin - pad);
      domainMax = safeMax + pad;
    }

    const span = Math.max(1e-6, domainMax - domainMin);
    const toY = (price) => {
      const rawP = Number.isFinite(price) ? Math.max(0, price) : domainMin;
      const safeP = hasCap ? Math.min(domainMax, rawP) : rawP;
      return plotBottom - ((safeP - domainMin) / span) * height;
    };

    const maxTicks = Math.max(2, Math.floor(height / 32));
    const rawStep = span / maxTicks;
    const stepExp = Math.floor(Math.log10(rawStep));
    const stepBase = Math.pow(10, stepExp);
    const stepNorm = rawStep / stepBase;
    const stepMult = [1, 2, 5, 10].find((m) => m >= stepNorm - 1e-9) || 10;
    const step = Number((stepMult * stepBase).toPrecision(10));

    const ticks = [];
    const firstTick = Math.ceil((domainMin - 1e-9) / step) * step;
    for (let i = 0; i < 60; i++) {
      const val = Number((firstTick + i * step).toPrecision(10));
      if (val > domainMax + 1e-9) break;
      const y = toY(val);
      if (y < plotTop - 2 || y > plotBottom + 2) continue;
      if (ticks.length === 0 || Math.abs(ticks[ticks.length - 1].y - y) >= 20) {
        ticks.push({ value: val, y, label: formatCompactPrice(val) });
      }
    }

    if (hasCap) {
      const capLabel = `${formatCompactPrice(domainMax)}+`;
      const last = ticks[ticks.length - 1];
      if (last && Math.abs(last.value - domainMax) <= domainMax * 1e-6 + 1e-9) {
        last.label = capLabel;
      } else {
        if (last && Math.abs(last.y - plotTop) < 18) {
          ticks.pop();
        }
        ticks.push({ value: domainMax, y: plotTop, label: capLabel });
      }
    }

    ticks.sort((a, b) => b.y - a.y);

    return { toY, ticks };
  }

  const safeMin = Math.max(1e-4, Number.isFinite(minPaid) && minPaid > 0 ? minPaid : 0.01);
  const safeMax = Math.max(safeMin, Number.isFinite(maxPaid) && maxPaid > 0 ? maxPaid : safeMin);

  const rawLogMin = Math.log10(safeMin);
  const rawLogMax = Math.log10(safeMax);
  let padLogMin;
  let padLogMax;
  if (rawLogMax - rawLogMin < 0.4) {
    padLogMin = rawLogMin - 0.5;
    padLogMax = rawLogMax + 0.5;
  } else {
    const pad = (rawLogMax - rawLogMin) * 0.06;
    padLogMin = rawLogMin - pad;
    padLogMax = rawLogMax + pad;
  }

  const logSpan = Math.max(0.1, padLogMax - padLogMin);
  const toY = (price) => {
    const safeP = Math.max(1e-4, price);
    const t = (Math.log10(safeP) - padLogMin) / logSpan;
    return plotBottom - t * height;
  };

  const minExp = Math.floor(padLogMin);
  const maxExp = Math.ceil(padLogMax);
  const includeSubTicks = logSpan <= 2.2;
  const candidates = [];

  for (let exp = minExp; exp <= maxExp; exp++) {
    const base = Math.pow(10, exp);
    const mults = includeSubTicks ? [1, 2, 5] : [1];
    for (const m of mults) {
      const val = Number((base * m).toPrecision(10));
      const lv = Math.log10(val);
      if (lv >= padLogMin - 1e-6 && lv <= padLogMax + 1e-6) {
        candidates.push({ value: val, priority: m === 1 ? 0 : 1 });
      }
    }
  }

  candidates.sort((a, b) => a.priority - b.priority || a.value - b.value);
  const ticks = [];
  for (const c of candidates) {
    const y = toY(c.value);
    if (ticks.every((t) => Math.abs(t.y - y) >= 20)) {
      ticks.push({ value: c.value, y, label: formatCompactPrice(c.value) });
    }
  }
  ticks.sort((a, b) => b.y - a.y);

  return { toY, ticks };
}

/**
 * Find the topmost rendered bubble under `(px, py)`.
 * Reverse draw-order guarantees smaller/rarer dots drawn on top win exact ties over large bubbles.
 */
export function findHoveredBucket(buckets, px, py, hitPadding = 6) {
  if (!Array.isArray(buckets) || buckets.length === 0) return null;

  let bestInside = null;
  let bestInsideDist = Infinity;
  let bestPadded = null;
  let bestPaddedDist = Infinity;

  for (let i = buckets.length - 1; i >= 0; i--) {
    const b = buckets[i];
    const dx = px - b.sx;
    const dy = py - b.sy;
    const distSq = dx * dx + dy * dy;

    if (distSq <= b.sr * b.sr) {
      if (distSq < bestInsideDist) {
        bestInsideDist = distSq;
        bestInside = b;
      }
    } else if (distSq <= (b.sr + hitPadding) * (b.sr + hitPadding)) {
      if (distSq < bestPaddedDist) {
        bestPaddedDist = distSq;
        bestPadded = b;
      }
    }
  }

  return bestInside || bestPadded;
}
