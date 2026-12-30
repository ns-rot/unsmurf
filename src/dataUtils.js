// dataUtil.js

import {
  formatNationName,
  formatPrice,
  formatDate,
  formatLargeNumber,
  normalizeName,
  canonicalizeName,
} from "./settingsUtils.js";
import { useSettings } from "./settingsStore.js";
import { createVersionedStorage } from "./storageUtils.js";
import { fetchMakiWithFailover } from "./makiEndpoint.js";
import { nationTradesBucket, cardTradesBucket, sincetimeForWatermark } from "./tradeCache.js";
import {
  findRollingAverageAt,
  pickRandomSeason,
  RANDOM_SEASON_WEIGHTS,
  LATEST_SEASON,
  roundAvg,
  getSeasonReleaseTs,
} from "./tradePlotUtils.js";
import {
  findPuppetmaster,
  isNationCurrent,
  puppetMasterCache,
  masterToPuppetsCache,
  puppetDataGeneration,
} from "./sheetFetch.js";

// Memoization for the expensive aggregations below. Callers pass derived
// arrays (visibleBuys/visibleTrades) whose identity is stable across
// unrelated settings changes, so keying on array identity + the handful
// of settings fields each computation actually reads (plus the puppet
// data generation, which changes grouping results when sheets reload)
// lets theme/dateFormat/link-template edits skip seconds of recompute on
// giant datasets while never serving stale groupings.
const tallyCache = new WeakMap();
const giftFlowCache = new WeakMap();

function tallyCacheKey(roleKey, isTrade, context, settings) {
  return [
    roleKey,
    isTrade ? 1 : 0,
    context,
    settings.section,
    settings.showCTE ? 1 : 0,
    settings.enableCTELink ? 1 : 0,
    settings.linkTypeCTE,
    settings.linkTypeTallySent,
    settings.linkTypeTallyReceived,
    settings.customLinkTemplate,
    puppetDataGeneration,
  ].join("|");
}

export function tallyCounts(trades, roleKey, isTrade, context) {
  if (Array.isArray(trades)) {
    let byKey = tallyCache.get(trades);
    if (!byKey) {
      byKey = new Map();
      tallyCache.set(trades, byKey);
    }
    const key = tallyCacheKey(roleKey, isTrade, context, useSettings());
    if (byKey.has(key)) return byKey.get(key);
    const result = tallyCountsUncached(trades, roleKey, isTrade, context);
    byKey.set(key, result);
    return result;
  }
  return tallyCountsUncached(trades, roleKey, isTrade, context);
}

function tallyCountsUncached(trades, roleKey, isTrade, context) {
  const tally = {};
  const rawToNormalizedMap = {};
  const settings = useSettings();
  const section = settings.section;

  if (!trades) return [];

  trades
    .filter((t) => (isTrade ? t.price !== 0 : t.price === 0))
    .forEach((t) => {
      const rawName = t[roleKey];
      if (!rawName) return; // Skip invalid entries

      let tallyName;

      if (section === "puppets") {
        tallyName = findPuppetmaster(
          rawName.toLowerCase().replace(/\s+/g, "_")
        ).master; // Normalize and find puppet master
      } else if (section === "similar-name") {
        tallyName = normalizeName(rawName); // Normalize the name
      } else {
        tallyName = rawName;
      }

      // Track raw names associated with the normalized name
      if (!rawToNormalizedMap[tallyName]) {
        rawToNormalizedMap[tallyName] = new Set();
      }
      rawToNormalizedMap[tallyName].add(rawName);

      // Tally counts using the normalized name
      tally[tallyName] = (tally[tallyName] || 0) + 1;
    });

  // Format and return the tally
  return buildTallyContent(tally, rawToNormalizedMap, context, settings);
}

function buildTallyContent(tally, rawToNormalizedMap, context, settings) {
  if (!settings) settings = useSettings();
  const section = settings.section;
  const showCTE = settings.showCTE;

  return Object.entries(tally)
    .map(([normalizedName, count]) => {
      let rawNames = Array.from(rawToNormalizedMap[normalizedName]).sort();
      let aggregatedName;

      if (section === "puppets") {
        aggregatedName = normalizedName;
      } else {
        aggregatedName = rawNames[0];
      }

      let cte = "";
      if (showCTE) {
        cte = isNationCurrent(aggregatedName) ? "" : `<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>`;
      }

      const displayName = `<a href="${getNationLink(aggregatedName, context)}" target="_blank" rel="noopener noreferrer" data-nation="true" data-nation-name="${aggregatedName}">${cte}${formatNationName(
        aggregatedName
      )}</a>`;

      // Only add tally info if there are multiple nations grouped
      let puppetTally = "";
      if (rawNames.length > 1) {
        puppetTally = `<div class="tally-info ml-0.25 inline text-gray-500 select-none">
          <span>[${rawNames.length}]</span>
        </div>`;
      }

      const wrappedDisplay = `${displayName}${puppetTally}`;

      return [wrappedDisplay, count, aggregatedName];
    })
    .sort((a, b) => b[1] - a[1]); // Sort by count in descending order
}

// Utility function to manage URL parameters
export function getQueryParam(name) {
  const params = new URLSearchParams(window.location.search);
  return params.get(name);
}

export function setQueryParam(name, value) {
  const params = new URLSearchParams(window.location.search);
  if (value) {
    params.set(name, value);
  } else {
    params.delete(name);
  }
  const newUrl = `${window.location.pathname}?${params.toString()}`;
  history.replaceState({}, "", newUrl);
}

// Trade history is append-only, so both fetchers below go through the
// IndexedDB trade buckets (see tradeCache.js): compressed persistence with
// per-namespace budgets, stale-while-revalidate serving, and `sincetime`
// delta sync instead of re-downloading full history once stale. Manual
// refresh (`forceRefresh`) is incremental too (wide-overlap delta); pass
// `options.fullRefresh` for an authoritative full fetch. The returned
// shape stays backward compatible ({ trades, cacheTime }) and additionally
// exposes `source`/`stale` and, when a stale entry is served, invokes
// `options.onUpdate(freshResult)` once background revalidation lands.
// `path` is mirror-relative ("/api/trades?..."): makiEndpoint resolves
// it against the currently preferred Maki mirror and fails over to the
// other mirror when the request (or the parse below) throws.
async function fetchTradesArray(path) {
  return fetchMakiWithFailover(path, async (response) => {
    if (!response.ok) {
      // Maki answers zero-result selections on /api/trades with HTTP 500 and
      // this exact body (its handler reads `.count` off an undefined aggregate
      // row) instead of {"trades":[]} — verified live for buyer/seller/card
      // queries matching nothing. That is an empty result, not a failure:
      // treat it as [] so empty nations/cards show their empty state rather
      // than an error banner. Any other 500 still throws (and fails over).
      if (response.status === 500) {
        const bodyText = await response.text().catch(() => "");
        if (bodyText.includes("reading 'count'")) return [];
      }
      throw new Error(`Failed to fetch trades (${response.status})`);
    }
    const data = await response.json();
    if (!Array.isArray(data?.trades)) {
      throw new Error("Unexpected trades response: missing trades array");
    }
    return data.trades;
  });
}

function tradeFetchResult(result) {
  return {
    trades: result.value,
    cacheTime: result.fetchedAt,
    source: result.source,
    stale: result.stale,
    error: result.error || null,
    revalidated: result.revalidated,
  };
}

function adaptTradeOnUpdate(options) {
  if (!options?.onUpdate) return undefined;
  return (res) =>
    options.onUpdate({
      trades: res.value,
      cacheTime: res.fetchedAt,
      source: res.mode === "delta" ? "cache-delta" : "network",
      stale: false,
      error: null,
    });
}

// Fetch data from the API
export async function fetchData(role, nationId, forceRefresh = false, options = {}) {
  const canonicalNationId = canonicalizeName(nationId);
  const basePath = `/api/trades?limit=-1&${role}=${canonicalNationId}&category=All&sortval=Timestamp&sortorder=Desc`;
  try {
    const result = await nationTradesBucket.fetchThrough(`${role}:${canonicalNationId}`, {
      forceRefresh,
      fullRefresh: !!options.fullRefresh,
      onUpdate: adaptTradeOnUpdate(options),
      loadFull: () => fetchTradesArray(basePath),
      loadDelta: (since) => fetchTradesArray(`${basePath}&sincetime=${encodeURIComponent(since)}`),
    });
    return tradeFetchResult(result);
  } catch (err) {
    console.error(`Error fetching ${role} data:`, err);
    return { trades: [], cacheTime: null, source: "error", stale: false, error: err, revalidated: Promise.resolve(null) };
  }
}

// Fetch all trades for a single card (card_id + season) from the Maki API.
export async function fetchCardData(cardId, season, forceRefresh = false, options = {}) {
  const basePath = `/api/trades?limit=-1&cardid=${encodeURIComponent(cardId)}&season=${encodeURIComponent(season)}&category=All&sortval=Timestamp&sortorder=Desc`;
  // Card queries are Maki's slow path (~3-4s even for tiny results, vs ~1s
  // for nation queries). Bounding full fetches by season start (minus a
  // 7-day buffer, covering any release-timestamp discrepancy) measured
  // 27-51% faster with identical counts — every trade of a season is
  // necessarily after its release. Delta syncs keep their own sincetime.
  const seasonReleaseTs = getSeasonReleaseTs(season);
  const seasonSince = seasonReleaseTs == null ? null : sincetimeForWatermark(seasonReleaseTs, 7);
  const fullPath = seasonSince ? `${basePath}&sincetime=${encodeURIComponent(seasonSince)}` : basePath;
  try {
    const result = await cardTradesBucket.fetchThrough(`${cardId}_${season}`, {
      forceRefresh,
      fullRefresh: !!options.fullRefresh,
      onUpdate: adaptTradeOnUpdate(options),
      loadFull: () => fetchTradesArray(fullPath),
      loadDelta: (since) => fetchTradesArray(`${basePath}&sincetime=${encodeURIComponent(since)}`),
    });
    return tradeFetchResult(result);
  } catch (err) {
    console.error("Error fetching card data:", err);
    return { trades: [], cacheTime: null, source: "error", stale: false, error: err, revalidated: Promise.resolve(null) };
  }
}

// Session memo for Nagi card-metadata lookups: the same card is resolved
// repeatedly across views/season switches, and metadata is effectively
// immutable within a session (5-minute TTL bounds staleness when a new
// season launches mid-session). Rejections evict immediately.
const nagiMemo = new Map();
function memoNagi(key, loader) {
  const hit = nagiMemo.get(key);
  if (hit && hit.expires > Date.now()) return hit.promise;
  const promise = loader();
  nagiMemo.set(key, { promise, expires: Date.now() + 5 * 60 * 1000 });
  promise.catch(() => {
    if (nagiMemo.get(key)?.promise === promise) nagiMemo.delete(key);
  });
  return promise;
}

// Pick the concrete { cardid, season } for a card from a Nagi season list,
// validating the requested season against the catalog: an available
// requested season wins; anything else (blank, invalid, or a season this
// nation has no card in) redirects to the newest catalogued season. Card
// ids are season-stable, but the matched entry's own cardid is used when
// present. (Pre-dump this honored uncatalogued seasons via the stable id +
// Maki; with Season 5 ingested, Nagi's catalog is authoritative again.)
function resolveSeasonEntry(entries, requested) {
  const sorted = [...entries].sort((a, b) => Number(b.season) - Number(a.season));
  const newest = sorted[0];
  const s = Number(String(requested ?? "").trim());
  const match =
    Number.isInteger(s) && s >= 1 ? sorted.find((entry) => Number(entry.season) === s) : null;
  const entry = match || newest;
  return { cardid: entry.cardid, season: Number(entry.season) };
}

function seasonEntriesOf(data) {
  return (Array.isArray(data?.seasons) ? data.seasons : data?.card ? [data.card] : []).filter(
    (entry) => entry?.season != null && entry?.cardid != null
  );
}

// Resolve a card (nation name + optional season) to its numeric card id and the
// concrete season via the Nagi card API (CORS-friendly JSON). Only the base
// payload is fetched: it lists every catalogued season, and resolveSeasonEntry
// validates the requested season against it (unavailable → newest valid).
// Returns { id, season } or null when the nation has no catalogued card (404).
// Network/parse failures throw so callers can show an error state instead
// of conflating them with "no such card".
export async function resolveCardId(name, season) {
  if (!name) return null;
  const canonical = canonicalizeName(name);
  const s = String(season ?? "").trim();
  return memoNagi(`name:${canonical}|${s}`, async () => {
    const response = await fetch(`https://nagi.rotenaple.com/api/card/${encodeURIComponent(canonical)}`);
    if (!response.ok) {
      if (response.status === 404) return null;
      throw new Error(`Card lookup failed (${response.status})`);
    }
    const entries = seasonEntriesOf(await response.json());
    if (!entries.length) return null;
    const { cardid, season: resolvedSeason } = resolveSeasonEntry(entries, s);
    return { id: String(cardid), season: String(resolvedSeason) };
  });
}

// Shared fetch for the card-by-id payload (seasons + flags), used by both
// resolveCardSeason and fetchCardSeasons — previously the same URL was
// fetched twice back-to-back per ID-only lookup.
function fetchCardIdMetadata(id) {
  return memoNagi(`id:${id}`, async () => {
    const response = await fetch(`https://nagi.rotenaple.com/api/card/id/${encodeURIComponent(id)}`);
    if (!response.ok) {
      if (response.status === 404) return null;
      throw new Error(`Card lookup failed (${response.status})`);
    }
    return response.json();
  });
}

// Resolve an ID-only card URL to a concrete season. Nagi's card-ID endpoint
// returns every catalogued season; resolveSeasonEntry validates the requested
// season against that list, redirecting unavailable seasons to the newest
// valid one.
export async function resolveCardSeason(cardId, season) {
  const id = String(cardId ?? "").trim();
  if (!id) return null;
  const data = await fetchCardIdMetadata(id);
  if (!data) return null;
  const entries = seasonEntriesOf(data);
  if (!entries.length) return null;
  const { cardid, season: resolvedSeason } = resolveSeasonEntry(entries, season);
  return { id: String(cardid), season: String(resolvedSeason) };
}

// Fetch Nagi's season list for a card. The API exposes all seasons and each
// season's flag index; its embed thumbnail URL can be reconstructed from the
// matching flag image (SVG flags and already-thumbnail paths served
// directly; raster /flags/ images via Nagi's avif thumbs, with the flag
// file itself as the on-error fallback for flags Nagi never thumbnailed —
// .gif flags 404 there). Thumbnails are Nagi-hosted ONLY: when no flag
// image is linked yet (e.g. a season Nagi has catalogued but not
// flag-linked), the entry gets no thumbnail rather than falling back to
// the NS-hosted card image in entry.ns_url — loading those automatically
// would burn NationStates' per-client request budget (and they are full
// card images, not thumbnails).
export async function fetchCardSeasons(cardId) {
  const id = String(cardId ?? "").trim();
  if (!id) return null;
  try {
    const data = await fetchCardIdMetadata(id);
    if (!data) return { name: "", seasons: [] };
    const flags = Array.isArray(data?.flags) ? data.flags : [];
    const seasons = (Array.isArray(data?.seasons) ? data.seasons : [])
      .filter((entry) => entry?.season != null)
      .map((entry) => {
        const flagImage = flags[Number(entry.flag)]?.image || "";
        let thumbUrl = "";
        let thumbFallbackUrl = "";
        if (flagImage.endsWith(".svg") || flagImage.startsWith("/thumbs/")) {
          // SVG flags served directly; S5 entries may already point at a
          // generated thumbnail (e.g. /thumbs/s5c-<hash>.png) — use as-is.
          thumbUrl = `https://nagi.rotenaple.com${flagImage}`;
        } else {
          const match = flagImage.match(/\/([^/]+?)(?:\.[^/.]+)?$/);
          if (match) {
            thumbUrl = `https://nagi.rotenaple.com/thumbs/${match[1]}.avif?v=1`;
            thumbFallbackUrl = `https://nagi.rotenaple.com${flagImage}`;
          }
        }
        return {
          season: String(entry.season),
          cardId: String(entry.cardid ?? id),
          thumbUrl,
          thumbFallbackUrl,
          rarity: entry.category || "",
        };
      })
      .sort((a, b) => Number(a.season) - Number(b.season));
    return { name: data?.name || "", seasons };
  } catch (err) {
    console.error("Error fetching card seasons:", err);
    return null;
  }
}

// Nagi's random embed exposes the chosen card and its season thumbnails in a
// card-data JSON script. This endpoint requires Nagi to allow CORS for fetch.
// The draw is weighted towards the current season (see
// RANDOM_SEASON_WEIGHTS): roll a season first, then ask the endpoint for a
// random card from that season. Nagi's catalog lags a season release until
// its seasonal dump lands (the picked season then 404s), so on failure the
// draw falls back through the remaining seasons instead of failing — once
// the season is ingested the primary draw succeeds with no client change.
async function fetchRandomCardForSeason(season) {
  try {
    const response = await fetch(`https://nagi.rotenaple.com/embed/random?season=${season}&data=1`);
    if (!response.ok) return null;
    const html = await response.text();
    const payload = html.match(/<script\s+id=["']card-data["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
    if (!payload) return null;
    const data = JSON.parse(payload);
    if (!data?.card?.cardid || data?.card?.season == null) return null;
    return {
      card: data.card,
      // The payload lists every season this nation has a card in, regardless
      // of the season filter used for the draw, so the switcher stays complete.
      seasons: (Array.isArray(data.seasons) ? data.seasons : [])
        .filter((entry) => entry?.season != null)
        .map((entry) => {
          // Nagi-hosted thumbnails only (see fetchCardSeasons): a relative
          // thumb_url resolves onto nagi.rotenaple.com; anything resolving
          // elsewhere (e.g. an NS-hosted image) is dropped, never loaded.
          let thumbUrl = "";
          if (entry.thumb_url) {
            try {
              const resolved = new URL(entry.thumb_url, "https://nagi.rotenaple.com");
              if (resolved.origin === "https://nagi.rotenaple.com") thumbUrl = resolved.href;
            } catch {
              thumbUrl = "";
            }
          }
          return {
            season: String(entry.season),
            cardId: entry.cardid != null ? String(entry.cardid) : "",
            thumbUrl,
            rarity: entry.rarity || "",
          };
        })
        .sort((a, b) => Number(a.season) - Number(b.season)),
    };
  } catch {
    return null;
  }
}

export async function fetchRandomCardData() {
  const order = [];
  for (const s of [
    pickRandomSeason(),
    ...RANDOM_SEASON_WEIGHTS.map((w) => w.season),
    LATEST_SEASON,
    LATEST_SEASON - 1,
  ]) {
    if (Number.isInteger(s) && s >= 1 && !order.includes(s)) order.push(s);
  }
  for (const season of order) {
    const result = await fetchRandomCardForSeason(season);
    if (result) return result;
  }
  console.error("Error fetching random card: no season yielded a card");
  return null;
}

// Build columns and rows
export function makeTallyColumns(tally) {
  const totalCount = tally.reduce((sum, [_n, c]) => sum + c, 0);
  return [
    { label: "Nation", alignment: "left", weight: 78 },
    { label: formatLargeNumber(totalCount), alignment: "right", weight: 22, nowrap: true },
  ];
}

export function makeTallyRows(tally) {
  return tally.map(([n, c]) => {
    // Format the count using the formatLargeNumber function
    const formattedCount = formatLargeNumber(c);

    // Return the formatted row
    return [n, formattedCount];
  });
}

export function makeTradeColumns(role) {
  return [
    {
      label: role === "buyer" ? "Buyer" : "Seller",
      alignment: "left",
      styles: ["min-w-[6ch]", "max-w-[12ch]"],
      weight: 28,
    },
    {
      label: "Card",
      alignment: "left",
      styles: ["min-w-[6ch]", "max-w-[12ch]"],
      weight: 28,
    },
    { label: "Price", alignment: "center", styles: ["min-w-[3ch]"], weight: 22, nowrap: true },
    { label: "Date", alignment: "right", styles: ["min-w-[5ch]"], weight: 22, nowrap: true },
  ];
}

export function makeGiftColumns(role) {
  return [
    {
      label: role === "buyer" ? "Buyer" : "Seller",
      alignment: "left",
      styles: ["min-w-[6ch]", "max-w-[12ch]"],
      weight: 34,
    },
    {
      label: "Card",
      alignment: "left",
      styles: ["min-w-[6ch]", "max-w-[12ch]"],
      weight: 34,
    },
    { label: "Date", alignment: "right", styles: ["min-w-[5ch]"], weight: 32, nowrap: true },
  ];
}

// Season chip (see .season-chip in input.css): the numeral inside the
// season-coloured square replaces the separate "S<n>" text so the prefix
// stays ~20px wide in dense card columns (a swatch + label pair cost
// ~39px). The digit keeps the encoding non-colour-only; role="img" +
// aria-label give assistive tech "Season <n>". Colours are the tailwind
// `season` palette (mirrors Nagi's --season-*); seasons outside it fall
// back to the plain "S<n>" text rather than a wrong colour.
function seasonChipHtml(season) {
  const s = Number(season);
  if (!Number.isInteger(s) || s < 1 || s > 5) return "";
  return `<span role="img" aria-label="Season ${s}" title="Season ${s}" class="season-chip bg-season-${s}"><span aria-hidden="true">${s}</span></span>`;
}

/**
 * Builds data rows for trades or gifts.
 * @param {Array} records - The array of records (trades or gifts).
 * @param {string} role - The role key ('buyer' or 'seller').
 * @param {function} filterCondition - A function to filter records (e.g., price !== 0 for trades, price === 0 for gifts).
 * @param {boolean} includePrice - Whether to include the price column (only applies to trades).
 * @returns {Array} - An array of processed rows for the table.
 */
function buildTradeRow(r, role, includePrice, context, includeCard = true, snapshot = null) {
    const settings = snapshot?.settings ?? useSettings();
    let cte = "";
    if (settings.showCTE) {
      cte = isNationCurrent(r[role]) ? "" : `<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>`;
    }
    let nationDisplay = cte + formatNationName(r[role] || "N/A");
    const nationLink = `<a href="${getNationLink(r[role] || "N/A", context)}"
        target="_blank" rel="noopener noreferrer" data-nation="true" data-nation-name="${r[role] || "N/A"}">${nationDisplay}</a>`;
    const seasonText = `S${r.season}`;
    const cardNameDisplay = formatNationName(r.card_name || r.card_id);
    const openInLookup = settings.cardLinkTarget !== "nationstates";
    const cardNsUrl = `https://www.nationstates.net/page=deck/card=${r.card_id}/season=${r.season}`;
    const cardUrl = openInLookup
      ? (r.card_name
        ? `?v=c&card=${r.card_id}&s=${r.season}&name=${encodeURIComponent(canonicalizeName(r.card_name))}`
        : `?v=c&card=${r.card_id}&s=${r.season}`)
      : cardNsUrl;
    const rarityCategory = r.category || "C";

    // Conditionally cast "E" to "E1" based on the `redEpics` setting
    // Conditionally cast "L" to "L1" based on the `rainbowLegs` setting
    const normalizedRarity =
      settings.redEpics && rarityCategory.toUpperCase() === "E"
        ? "E1"
        : settings.rainbowLegs && rarityCategory.toUpperCase() === "L"
          ? "L1"
          : rarityCategory.toUpperCase();

    let rarityClass = "";
    let displayCardLinkContent = "";

    const isDark = snapshot?.isDark ?? (settings.theme === 'dark' || (settings.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches));
    if (settings.midnightMode && isDark) {
      // Midnight mode: rarity is a round dot (cell wash is forced off by
      // the midnight table overrides); the season chip carries the numeral.
      // Square always means season, round always means rarity. The dot is
      // 12px against the chip's ~15-18px so rarity stays readable at a
      // glance rather than being overwhelmed by the numeral badge.
      // Seasons outside the chip palette keep the legacy rarity pill + S<n> text.
      const chip = seasonChipHtml(r.season);
      if (chip) {
        const dotClass = `inline-block w-3 h-3 rounded-full bg-rarityMidnight-${normalizedRarity} mr-1.5 align-middle`;
        displayCardLinkContent = `${chip}<span aria-hidden="true" class="${dotClass}"></span>${cardNameDisplay}`;
      } else {
        const pillClass = `inline-block px-1.5 py-0.5 rounded-full text-[10px] leading-none font-semibold bg-rarityMidnight-${normalizedRarity} text-black mr-1 align-middle relative -top-[1px]`;
        displayCardLinkContent = `<span class="${pillClass}">${seasonText}</span>${cardNameDisplay}`;
      }
    } else {
      // Standard mode: full rarity background color on the cell; the
      // season chip (numeral inside) replaces the "S<n>" text.
      const chip = seasonChipHtml(r.season);
      displayCardLinkContent = chip ? `${chip}${cardNameDisplay}` : `${seasonText} ${cardNameDisplay}`;
      rarityClass = `bg-rarity-${normalizedRarity} dark:bg-rarityDark-${normalizedRarity}`;
    }

    const displayCardLink = openInLookup
      ? `<a href="${cardUrl}" data-card="true">${displayCardLinkContent}</a>`
      : `<a href="${cardUrl}" target="_blank" rel="noopener noreferrer">${displayCardLinkContent}</a>`;

    const { formatted, relative } = formatDate(r.timestamp);

    // Get puppet master information if the setting is enabled
    let puppetMasterText = "";
    let puppetMasterName = "";
    if (settings.showPuppetmasters) {
      const puppetMaster = findPuppetmaster(r[role] || "N/A"); // Resolve puppet master
      if (puppetMaster.master !== r[role]) {
        puppetMasterName = puppetMaster.master;
        // Only show if the puppet master is different
        if (settings.showCTE) {
          cte = isNationCurrent(puppetMaster.master) ? "" : `<span class="select-none text-red-400 dark:text-red-400 opacity-60">&#xe000;&#x2009;</span>`;
        }
        puppetMasterText += `<span class="text-gray-500 text-[13px]"><a href="${getNationLink(puppetMaster.master, context)}"
        target="_blank" rel="noopener noreferrer" data-nation="true" data-nation-name="${puppetMaster.master}">${cte}${formatNationName(
          puppetMaster.master
        )}</a></span>`;
      }
    }

    // Build the base row with nation, puppet master (if enabled), and card links
    const row = [
      {
        value: `${nationLink}${puppetMasterText ? `<br>${puppetMasterText}` : ""}`, // Add puppet master info below nation name
        copy: `${r[role] || "N/A"}${puppetMasterName ? `\n${puppetMasterName}` : ""}`,
      },
    ];

    if (includeCard) {
      row.push({
        value: displayCardLink,
        class: rarityClass,
        copy: `${seasonText} ${r.card_name || r.card_id}`,
      });
    }

    // Conditionally add the price column only if `includePrice` is true
    if (includePrice) {
      row.push({ value: formatPrice(r.price), class: "", copy: String(r.price) });
    }

    // Add the date column. Both formats stay in the DOM; a `.show-relative`
    // class on the table switches between them without per-cell DOM writes.
    row.push({
      value: `<span class="date-formatted block">${formatted}</span><span class="date-relative">${relative}</span>`,
      class: "date-cell",
      onClick: toggleDateFormat, // Attach click handler for toggling
      copy: formatted.replace(/<wbr\s*\/?>/gi, ""),
    });

  return row;
}

export function makeRows(
  records,
  role,
  filterCondition,
  includePrice,
  context,
  includeCard = true
) {
  const snapSettings = useSettings();
  const snapshot = {
    settings: snapSettings,
    isDark: snapSettings.theme === 'dark' || (snapSettings.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches),
  };
  return records.filter(filterCondition).map((r) => buildTradeRow(r, role, includePrice, context, includeCard, snapshot));
}

// Row markers for detail tables: a small coloured dot prefixed to the first
// cell flagging bank-transfer legs (slate) and backing buys (emerald), so
// marking costs no extra column width in narrow tables.
export function prependMarker(row, kind) {
  if (!kind || !row || row.length === 0) return row;
  const dot =
    kind === "bank"
      ? `<span class="inline-block w-2 h-2 rounded-full bg-slate-500 mr-1 align-middle" role="img" aria-label="Bank transfer" title="Bank transfer"></span>`
      : kind === "backed"
        ? `<span class="inline-block w-2 h-2 rounded-full bg-emerald-500 mr-1 align-middle" role="img" aria-label="Backed buy" title="Backed buy"></span>`
        : "";
  if (!dot) return row;
  const label = kind === "bank" ? "Bank transfer " : "Backed buy ";
  const first = row[0];
  const markedFirst =
    typeof first === "object" && first !== null
      ? { ...first, value: `${dot}${first.value ?? ""}`, copy: `${label}${first.copy ?? ""}` }
      : { value: `${dot}${first ?? ""}`, copy: label };
  return [markedFirst, ...row.slice(1)];
}

// Single-record builders for lazy row materialization in the detailed
// tables (CollapsibleTable only builds rows it actually renders).
export function makeTradeRow(record, role, context) {
  return buildTradeRow(record, role, true, context, true);
}

export function makeGiftRow(record, role, context) {
  return buildTradeRow(record, role, false, context, true);
}

function stripHtmlTags(html) {
  return String(html ?? "").replace(/<[^>]*>/g, "");
}

// Per-record search-document cache: trade objects are stable for a page's
// lifetime (from the trade cache), so documents are computed once per
// record/settings-generation instead of on every filter keystroke.
const searchTextCache = new WeakMap();
const searchTextObjectIds = new WeakMap();
let nextSearchTextObjectId = 1;
function getCachedSearchText(record, key) {
  return searchTextCache.get(record)?.get(key);
}
function setCachedSearchText(record, key, value) {
  let byKey = searchTextCache.get(record);
  if (!byKey) {
    byKey = new Map();
    searchTextCache.set(record, byKey);
  }
  byKey.set(key, value);
}
function searchTextObjectId(obj) {
  if (!obj || typeof obj !== "object") return "null";
  let id = searchTextObjectIds.get(obj);
  if (!id) {
    id = nextSearchTextObjectId++;
    searchTextObjectIds.set(obj, id);
  }
  return String(id);
}

/**
 * Plain-text search document for a nation-view trade record, mirroring what
 * the rendered row's text contained (partner, puppetmaster, card, price,
 * formatted date) without building any HTML.
 */
export function tradeSearchText(record, role) {
  if (!record) return "";
  const settings = useSettings();
  const cacheKey = `n:${role}:${settings.showPuppetmasters ? 1 : 0}:${puppetDataGeneration}`;
  const cached = getCachedSearchText(record, cacheKey);
  if (cached !== undefined) return cached;
  const partner = record[role] || "";
  const master = settings.showPuppetmasters ? findPuppetmaster(partner || "N/A").master : "";
  const { formatted } = formatDate(record.timestamp);
  const text = [
    partner,
    master && master !== partner ? master : "",
    record.card_name,
    record.card_id,
    record.season != null ? `S${record.season}` : "",
    record.category,
    record.price,
    stripHtmlTags(formatPrice(record.price)),
    formatted.replace(/<wbr\s*\/?>/gi, ""),
  ]
    .filter((part) => part !== "" && part != null)
    .join(" ");
  setCachedSearchText(record, cacheKey, text);
  return text;
}

/**
 * Builds rows for trades (price !== 0).
 * @param {Array} records - The array of trade records.
 * @param {string} role - The role key ('buyer' or 'seller').
 * @returns {Array} - The processed rows for the trade table.
 */
export function makeTradeRows(records, role, context) {
  return makeRows(
    records,
    role,
    (r) => r.price !== 0,
    true,
    context
  ); // Include price
}

/**
 * Builds rows for gifts (price === 0).
 * @param {Array} records - The array of gift records.
 * @param {string} role - The role key ('buyer' or 'seller').
 * @returns {Array} - The processed rows for the gift table.
 */
export function makeGiftRows(records, role, context) {
  return makeRows(
    records,
    role,
    (r) => r.price === 0,
    false,
    context
  ); // Exclude price
}

// Card view: each trade involves both a buyer and a seller, so the two are
// shown together in one table instead of being split into separate sides.

// Build a nation cell (with CTE marker + optional puppetmaster line) used for
// both the buyer and seller columns of the card tables.
function buildNationCell(rawName, context, settingsSnapshot = null) {
  const settings = settingsSnapshot ?? useSettings();
  const name = rawName || "N/A";
  let cte = "";
  if (settings.showCTE) {
    cte = isNationCurrent(name) ? "" : `<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>`;
  }
  const nationDisplay = cte + formatNationName(name);
  const nationLink = `<a href="${getNationLink(name, context)}"
      target="_blank" rel="noopener noreferrer" data-nation="true" data-nation-name="${name}">${nationDisplay}</a>`;

  let puppetMasterText = "";
  let puppetMasterName = "";
  if (settings.showPuppetmasters) {
    const puppetMaster = findPuppetmaster(name);
    if (puppetMaster.master !== rawName) {
      puppetMasterName = puppetMaster.master;
      let pmCte = "";
      if (settings.showCTE) {
        pmCte = isNationCurrent(puppetMaster.master) ? "" : `<span class="select-none text-red-400 dark:text-red-400 opacity-60">&#xe000;&#x2009;</span>`;
      }
      puppetMasterText = `<span class="text-gray-500 text-[13px]"><a href="${getNationLink(puppetMaster.master, context)}"
      target="_blank" rel="noopener noreferrer" data-nation="true" data-nation-name="${puppetMaster.master}">${pmCte}${formatNationName(puppetMaster.master)}</a></span>`;
    }
  }

  return {
    value: `${nationLink}${puppetMasterText ? `<br>${puppetMasterText}` : ""}`,
    copy: `${name}${puppetMasterName ? `\n${puppetMasterName}` : ""}`,
  };
}

// Public wrapper so other tables (e.g. card usage) render nation cells with
// the same CTE/puppetmaster formatting as the card pair tables.
export function makeNationCell(rawName, context, settingsSnapshot = null) {
  return buildNationCell(rawName, context, settingsSnapshot);
}

/**
 * Card-name cell with the rarity background used by the detailed tables
 * (`bg-rarity-*` / dark variant, season chip + rarity dot in midnight
 * mode), linking to Card Lookup. `extraHtml` is appended inside the cell
 * (e.g. a price suffix).
 */
export function makeCardCell(card, extraHtml = "", extraCopy = "") {
  const settings = useSettings();
  const cardId = card.cardId ?? card.card_id;
  const cardName = card.cardName ?? card.card_name;
  const season = card.season;
  const seasonText = `S${season}`;
  const cardNameDisplay = formatNationName(cardName || cardId);
  const nameParam = cardName ? `&name=${encodeURIComponent(canonicalizeName(cardName))}` : "";
  const cardUrl = `?v=c&card=${cardId}&s=${season}${nameParam}`;
  const rarityCategory = card.category || "C";
  const normalizedRarity =
    settings.redEpics && rarityCategory.toUpperCase() === "E"
      ? "E1"
      : settings.rainbowLegs && rarityCategory.toUpperCase() === "L"
        ? "L1"
        : rarityCategory.toUpperCase();

  let rarityClass = "";
  let displayContent = "";
  const isDark = settings.theme === "dark" || (settings.theme === "system" && typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  if (settings.midnightMode && isDark) {
    const chip = seasonChipHtml(season);
    if (chip) {
      const dotClass = `inline-block w-3 h-3 rounded-full bg-rarityMidnight-${normalizedRarity} mr-1.5 align-middle`;
      displayContent = `${chip}<span aria-hidden="true" class="${dotClass}"></span>${cardNameDisplay}`;
    } else {
      const pillClass = `inline-block px-1.5 py-0.5 rounded-full text-[10px] leading-none font-semibold bg-rarityMidnight-${normalizedRarity} text-black mr-1 align-middle relative -top-[1px]`;
      displayContent = `<span class="${pillClass}">${seasonText}</span>${cardNameDisplay}`;
    }
  } else {
    const chip = seasonChipHtml(season);
    displayContent = chip ? `${chip}${cardNameDisplay}` : `${seasonText} ${cardNameDisplay}`;
    rarityClass = `bg-rarity-${normalizedRarity} dark:bg-rarityDark-${normalizedRarity}`;
  }

  return {
    value: `<a href="${cardUrl}" data-card="true">${displayContent}</a>${extraHtml}`,
    class: rarityClass,
    copy: `${seasonText} ${cardName || cardId}${extraCopy}`,
  };
}

export function makeCardPairColumns(includePrice, includeAvg = false, compact = false) {
  const columns = [
    { label: "Buyer", alignment: "left", styles: ["min-w-[6ch]", "max-w-[12ch]"], weight: 30 },
    { label: "Seller", alignment: "left", styles: ["min-w-[6ch]", "max-w-[12ch]"], weight: 30 },
  ];
  if (includePrice && includeAvg && compact) {
    // Narrow tables cannot fit Price, MV and Date side by side. Stack the
    // MV under the price so both stay visible without horizontal scroll.
    columns.push({ label: "Price / MV", alignment: "right", styles: ["min-w-[5ch]"], weight: 36 });
  } else {
    if (includePrice) {
      columns.push({ label: "Price", alignment: "right", styles: ["min-w-[6ch]"], weight: 18, nowrap: true });
    }
    if (includeAvg) {
      columns.push({ label: "MV", alignment: "right", styles: ["min-w-[4ch]"], weight: 18, nowrap: true });
    }
  }
  columns.push({ label: "Date", alignment: "right", styles: ["min-w-[5ch]"], weight: includePrice ? 22 : 40, nowrap: true });
  return columns;
}

// Plain-text form of a tier-rounded average for copy text (e.g. 350.0 -> "350").
function formatAvgPrice(value) {
  const rounded = roundAvg(value);
  if (rounded == null) return "";
  return String(Number(rounded.toFixed(2)));
}

function buildCardPairRow(r, includePrice, context, includeAvg = false, avgSeries = null, compact = false) {
    const settings = useSettings();
    const row = [buildNationCell(r.buyer, context, settings), buildNationCell(r.seller, context, settings)];
    const stackPriceAvg = includePrice && includeAvg && compact;
    const avg = includeAvg && includePrice ? findRollingAverageAt(avgSeries, r.timestamp) : null;

    if (includePrice) {
      if (stackPriceAvg) {
        const avgValue = avg != null
          ? formatPrice(roundAvg(avg))
          : '<span class="text-gray-400 dark:text-gray-600">—</span>';
        row.push({
          value: `${formatPrice(r.price)}<br><span class="text-gray-500 dark:text-gray-400">${avgValue}</span>`,
          class: "tabular-nums",
          copy: avg != null ? `${r.price} ${formatAvgPrice(avg)}` : String(r.price),
        });
      } else {
        row.push({ value: formatPrice(r.price), class: "tabular-nums", copy: String(r.price) });
      }
    }
    if (includeAvg && !stackPriceAvg) {
      row.push({
        value: avg != null ? formatPrice(roundAvg(avg)) : '<span class="text-gray-400 dark:text-gray-600">—</span>',
        class: "tabular-nums",
        copy: avg != null ? formatAvgPrice(avg) : "",
      });
    }
    const { formatted, relative } = formatDate(r.timestamp);
    row.push({
      value: `<span class="date-formatted block">${formatted}</span><span class="date-relative">${relative}</span>`,
      class: "date-cell",
      onClick: toggleDateFormat,
      copy: formatted.replace(/<wbr\s*\/?>/gi, ""),
    });
  return row;
}

export function makeCardPairRows(records, filterCondition, includePrice, context, includeAvg = false, avgSeries = null, compact = false) {
  return records.filter(filterCondition).map((r) => buildCardPairRow(r, includePrice, context, includeAvg, avgSeries, compact));
}

// Single-record builders for lazy row materialization.
export function makeCardPaidRow(record, context, avgSeries = null, compact = false) {
  return buildCardPairRow(record, true, context, true, avgSeries, compact);
}

export function makeCardGiftPairRow(record, context, avgSeries = null) {
  return buildCardPairRow(record, false, context, false, avgSeries);
}

/** Plain-text search document for a card-view trade record (no HTML built). */
export function cardTradeSearchText(record, avgSeries = null) {
  if (!record) return "";
  const settings = useSettings();
  const cacheKey = `c:${settings.showPuppetmasters ? 1 : 0}:${puppetDataGeneration}:${searchTextObjectId(avgSeries)}`;
  const cached = getCachedSearchText(record, cacheKey);
  if (cached !== undefined) return cached;
  const masterOf = (name) =>
    settings.showPuppetmasters ? findPuppetmaster(name || "N/A").master : "";
  const { formatted } = formatDate(record.timestamp);
  const avg =
    avgSeries != null && record.price !== 0 ? findRollingAverageAt(avgSeries, record.timestamp) : null;
  const text = [
    record.buyer,
    masterOf(record.buyer),
    record.seller,
    masterOf(record.seller),
    record.price,
    stripHtmlTags(formatPrice(record.price)),
    avg != null ? formatAvgPrice(avg) : "",
    avg != null ? stripHtmlTags(formatPrice(roundAvg(avg))) : "",
    formatted.replace(/<wbr\s*\/?>/gi, ""),
  ]
    .filter((part) => part !== "" && part != null)
    .join(" ");
  setCachedSearchText(record, cacheKey, text);
  return text;
}

export function makeCardPaidRows(records, context, avgSeries = null, compact = false) {
  return makeCardPairRows(records, (r) => r.price !== 0, true, context, true, avgSeries, compact);
}

export function makeCardGiftPairRows(records, context, avgSeries = null) {
  return makeCardPairRows(records, (r) => r.price === 0, false, context, false, avgSeries);
}

// Resolve a raw nation name to its grouping key based on the chosen section mode.
function resolveGroupKey(rawName) {
  if (!rawName) return "";
  const settings = useSettings();
  const section = settings.section;
  if (section === "puppets") {
    const master = findPuppetmaster(rawName.toLowerCase().replace(/\s+/g, "_")).master;
    return master || rawName;
  }
  if (section === "similar-name") return normalizeName(rawName);
  return rawName;
}

/**
 * Correlate card transfers between players at a high level.
 * Each record is directed seller → buyer. Grouping both sides by the same key
 * (puppetmaster by default) yields a sender × receiver matrix where the
 * diagonal is intra-group (own-puppet) transfers and off-diagonal cells reveal
 * who else traded with a group.
 *
 * @param {Array<object>} records - raw trade records
 * @param {"gifts"|"trades"} [mode] - "gifts" correlates price === 0 transfers,
 *   "trades" correlates paid trades (price !== 0)
 * @returns {{
 *   groups: string[],            // sorted display groups (row/col order)
 *   matrix: null,                // dense matrix intentionally omitted: with
 *                                // tens of thousands of distinct partners it
 *                                // would be billions of cells — edges are the
 *                                // sparse source of truth (see GiftFlow)
 *   totals: { sent: number[], received: number[], total: number },
 *   edges: Array<{ from: string, to: string, count: number, external: boolean }>
 * }}
 */
export function buildGiftFlow(records, mode = "gifts") {
  if (Array.isArray(records)) {
    let byKey = giftFlowCache.get(records);
    if (!byKey) {
      byKey = new Map();
      giftFlowCache.set(records, byKey);
    }
    const key = `${mode}|${useSettings().section}|${puppetDataGeneration}`;
    if (byKey.has(key)) return byKey.get(key);
    const result = buildGiftFlowUncached(records, mode);
    byKey.set(key, result);
    return result;
  }
  return buildGiftFlowUncached(records, mode);
}

function buildGiftFlowUncached(records, mode = "gifts") {
  const list = Array.isArray(records) ? records : [];
  const groupSet = new Set();
  const countByEdge = new Map();
  let total = 0;
  const wantGift = mode !== "trades";

  for (const r of list) {
    if (!r || (wantGift ? r.price !== 0 : r.price === 0)) continue;
    const from = resolveGroupKey(r.seller);
    const to = resolveGroupKey(r.buyer);
    if (!from || !to) continue;
    groupSet.add(from);
    groupSet.add(to);
    const key = `${from}\u0000${to}`;
    countByEdge.set(key, (countByEdge.get(key) || 0) + 1);
    total++;
  }

  const groups = Array.from(groupSet).sort((a, b) => a.localeCompare(b));
  const index = new Map(groups.map((g, i) => [g, i]));
  const sent = new Array(groups.length).fill(0);
  const received = new Array(groups.length).fill(0);
  const edges = [];
  let intraTotal = 0;

  for (const [key, count] of countByEdge) {
    const [from, to] = key.split("\u0000");
    const i = index.get(from);
    const j = index.get(to);
    sent[i] += count;
    received[j] += count;
    if (from === to) intraTotal += count;
    edges.push({ from, to, count, external: from !== to });
  }

  edges.sort((a, b) => b.count - a.count);
  return { groups, matrix: null, totals: { sent, received, total }, edges, intraTotal };
}

/**
 * Toggles the date format across all detailed tables in sync.
 * Each table component owns its state; this asks all tables to switch to the next state.
 * @param {Event} [event]
 */
export function toggleDateFormat(event) {
  const table = event?.currentTarget?.closest?.(".data-table");
  const nextRelative = table ? !table.classList.contains("show-relative") : null;
  const detail = nextRelative === null ? null : { relative: nextRelative };
  document
    .querySelectorAll(".data-table")
    .forEach((t) => t.dispatchEvent(new CustomEvent("toggle-date-format", { bubbles: true, detail })));
}

// Unsmurf links stay on the same deployment (prod vs /beta/) instead of
// always bouncing beta users to prod.
function unsmurfBaseUrl() {
  try {
    if (location.hostname.endsWith("github.io")) {
      return `${location.origin}${location.pathname.includes("/beta/") ? "/unsmurf/beta/" : "/unsmurf/"}`;
    }
  } catch {}
  return "https://ns-rot.github.io/unsmurf/";
}

export function getNationLink(nationName, context) {
  const settings = useSettings();
  const encodedName = encodeURIComponent(nationName);

  let linkType = "nation";

  // Check for CTE override first
  if (settings.enableCTELink && !isNationCurrent(nationName)) {
    linkType = settings.linkTypeCTE;
  } else {
    // Determine link type based on context
    switch (context) {
      case "tallySent":
        linkType = settings.linkTypeTallySent;
        break;
      case "tallyReceived":
        linkType = settings.linkTypeTallyReceived;
        break;
      case "detailedSent":
        linkType = settings.linkTypeDetailedSent;
        break;
      case "detailedReceived":
        linkType = settings.linkTypeDetailedReceived;
        break;
      case "puppetPopup":
        linkType = settings.linkTypePuppet;
        break;
      default:
        linkType = "nation";
    }
  }

  switch (linkType) {
    case "trades":
      return `https://www.nationstates.net/nation=${encodedName}/page=deck/show_trades`;
    case "buys":
      return `https://www.nationstates.net/nation=${encodedName}/page=deck/show_trades=buys`;
    case "sells":
      return `https://www.nationstates.net/nation=${encodedName}/page=deck/show_trades=sales`;
    case "unsmurf":
      return `${unsmurfBaseUrl()}?q=${encodedName}`;
    case "boneyard":
      return `https://www.nationstates.net/page=boneyard?nation=${encodedName}`;
    case "custom":
      return settings.customLinkTemplate
        ? settings.customLinkTemplate.replace(/{nation}/g, encodedName).replace(/\[nation\]/g, encodedName)
        : `https://www.nationstates.net/nation=${encodedName}`;
    case "nation":
    default:
      return `https://www.nationstates.net/nation=${encodedName}`;
  }
}

export function getAllNationLinks(nationName) {
  const settings = useSettings();
  const encodedName = encodeURIComponent(nationName);

  const links = [
    { value: "unsmurf", label: "Unsmurf", url: `${unsmurfBaseUrl()}?q=${encodedName}` },
    { value: "nation", label: "NationStates", url: `https://www.nationstates.net/nation=${encodedName}` },
    { value: "trades", label: "NS Deck", url: `https://www.nationstates.net/nation=${encodedName}/page=deck/show_trades` },
    { value: "buys", label: "NS Card Buys", url: `https://www.nationstates.net/nation=${encodedName}/page=deck/show_trades=buys` },
    { value: "sells", label: "NS Card Sales", url: `https://www.nationstates.net/nation=${encodedName}/page=deck/show_trades=sales` },
    { value: "boneyard", label: "NS Boneyard", url: `https://www.nationstates.net/page=boneyard?nation=${encodedName}` },
    { value: "custom", label: settings.customLinkLabel || "Custom URL", url: null },
  ];

  const custom = links.find((l) => l.value === "custom");
  if (custom) {
    if (settings.customLinkTemplate && settings.customLinkTemplate !== "https://www.nationstates.net/nation={nation}") {
      custom.url = settings.customLinkTemplate
        .replace(/{nation}/g, encodedName)
        .replace(/\[nation\]/g, encodedName);
    }
    if (!custom.url) {
      return links.filter((l) => l.value !== "custom");
    }
  }

  return links;
}

const RANDOM_STATE_VERSION = 1;

// Random state schema v1 — single source of truth for shape, types, and defaults
const randomStateSchema = {
  candidates:         { type: "array:string", default: [] },
  blacklist:          { type: "array:string", default: [] },
  completedDays:      { type: "array:string", default: [] },
  dayPageMap:         { type: "map:number", default: {} },
  lastBlacklistReset: { type: "number", default: "Date.now()" },
  createdAt:          { type: "number", default: "Date.now()" },
};

function fmtDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const randomStateMigrations = {
  1: (s) => {
    if (!Array.isArray(s.candidates)) s.candidates = [];
    if (!Array.isArray(s.blacklist)) s.blacklist = [];
    if (!Array.isArray(s.completedDays)) s.completedDays = [];
    if (!s.dayPageMap || typeof s.dayPageMap !== "object" || Array.isArray(s.dayPageMap)) {
      s.dayPageMap = {};
    } else {
      for (const [k, v] of Object.entries(s.dayPageMap)) {
        if (typeof v !== "number" || !Number.isFinite(v) || v < 1) {
          delete s.dayPageMap[k];
        }
      }
    }
    if (typeof s.lastBlacklistReset !== "number" || !Number.isFinite(s.lastBlacklistReset)) {
      s.lastBlacklistReset = Date.now();
    }
    if (typeof s.createdAt !== "number" || !Number.isFinite(s.createdAt)) {
      s.createdAt = Date.now();
    }
    s.version = 1;
    return s;
  },
};

function repairRandomState(s) {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 28);
  const cutoffStr = fmtDate(cutoff);
  s.completedDays = (s.completedDays || []).filter((d) => d >= cutoffStr);
  s.dayPageMap = s.dayPageMap || {};
  for (const d of Object.keys(s.dayPageMap)) {
    if (d < cutoffStr) delete s.dayPageMap[d];
  }
  if (Date.now() - (s.lastBlacklistReset || 0) > 24 * 60 * 60 * 1000) {
    s.candidates = [];
    s.blacklist = [];
    s.lastBlacklistReset = Date.now();
  }
  s.candidates = s.candidates || [];
  s.blacklist = s.blacklist || [];
  return s;
}

const randomDefaults = Object.fromEntries(
  Object.entries(randomStateSchema).map(([k, v]) => [
    k,
    v.default === "Date.now()" ? Date.now() : v.default,
  ])
);

const randomStorage = createVersionedStorage("unsmurf_random_state", {
  defaults: randomDefaults,
  migrations: randomStateMigrations,
  currentVersion: RANDOM_STATE_VERSION,
  repair: repairRandomState,
});

function readRandomState() {
  return randomStorage.read();
}

function saveRandomState(state) {
  randomStorage.save(state);
}

export function pickRandomCandidate() {
  const state = readRandomState();
  if (state.candidates.length === 0) return null;
  const idx = Math.floor(Math.random() * state.candidates.length);
  const pick = state.candidates[idx];
  state.candidates.splice(idx, 1);
  const norm = pick.toLowerCase().replace(/\s+/g, "_");
  if (!state.blacklist.includes(norm)) {
    state.blacklist.push(norm);
  }
  saveRandomState(state);
  return pick;
}

export function randomCandidateCount() {
  return readRandomState().candidates.length;
}

// Returns "ok" (a page was fetched and merged — progress even if it added
// no candidates), "exhausted" (no unvisited days remain), or "error"
// (network/HTTP/parse failure). Callers loop on "ok" while no candidate
// has materialized yet.
export async function refillRandomCandidates() {
  const stateAtFetch = readRandomState();

  const now = new Date();
  const available = [];
  for (let i = 1; i <= 28; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const ds = fmtDate(d);
    if (!stateAtFetch.completedDays.includes(ds)) {
      available.push(ds);
    }
  }
  if (available.length === 0) return "exhausted";

  const day = available[Math.floor(Math.random() * available.length)];
  const page = stateAtFetch.dayPageMap[day] || 1;
  const d = new Date(day);
  d.setDate(d.getDate() + 1);
  const beforetime = fmtDate(d);
  const path = `/api/trades-paginated?page=${page}&maxprice=0&sincetime=${day}&beforetime=${beforetime}&limit=50`;

  let trades;
  try {
    trades = await fetchMakiWithFailover(path, async (response) => {
      if (!response.ok) throw new Error(`Failed to fetch trades-paginated (${response.status})`);
      const data = await response.json();
      const result = data?.trades || data || [];
      if (!Array.isArray(result)) throw new Error("Unexpected trades-paginated response");
      return result;
    });
  } catch (e) {
    console.error("Random candidate refill failed:", e);
    return "error";
  }

  const addedCandidates = [];
  const addedBlacklist = [];
  for (const trade of trades) {
    const seller = trade.seller;
    if (!seller) continue;
    const norm = seller.toLowerCase().replace(/\s+/g, "_");
    if (stateAtFetch.blacklist.includes(norm) || addedBlacklist.includes(norm)) continue;
    const isKnownPuppet = puppetMasterCache && puppetMasterCache[norm];
    const isKnownMaster = masterToPuppetsCache && masterToPuppetsCache[norm];
    if (!isKnownPuppet && !isKnownMaster) {
      addedCandidates.push(seller);
      addedBlacklist.push(norm);
    }
  }

  // Merge into the freshest state: a pick (or another refill) may have
  // mutated candidates/blacklist/page progress while the fetch was out,
  // and blindly saving the pre-fetch snapshot would resurrect picks and
  // lose that progress.
  const state = readRandomState();
  for (const c of addedCandidates) {
    if (!state.candidates.includes(c)) state.candidates.push(c);
  }
  for (const b of addedBlacklist) {
    if (!state.blacklist.includes(b)) state.blacklist.push(b);
  }
  if (trades.length < 50) {
    if (!state.completedDays.includes(day)) {
      state.completedDays.push(day);
    }
    delete state.dayPageMap[day];
  } else {
    state.dayPageMap[day] = Math.max(page + 1, state.dayPageMap[day] || 0);
  }

  saveRandomState(state);
  return "ok";
}
