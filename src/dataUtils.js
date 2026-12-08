// dataUtil.js

import {
  formatNationName,
  formatPrice,
  formatDate,
  formatLargeNumber,
  normalizeName,
  canonicalizeName,
} from "./settingsUtils";
import { useSettings } from "./settingsStore";
import { createVersionedStorage } from "./storageUtils";
import { findRollingAverageAt, pickRandomSeason, roundAvg } from "./tradePlotUtils.js";
import {
  findPuppetmaster,
  isNationCurrent,
  puppetMasterCache,
  masterToPuppetsCache,
} from "./sheetFetch";

export function tallyCounts(trades, roleKey, isTrade, context) {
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

// Fetch data from the API
export async function fetchData(role, nationId, forceRefresh = false) {
  const canonicalNationId = canonicalizeName(nationId);
  const cacheKey = `unsmurf_cache_${role}_${canonicalNationId}`;
  const CACHE_DURATION = 6 * 60 * 60 * 1000; // 6 hours

  if (!forceRefresh) {
    const cached = localStorage.getItem(cacheKey);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (Date.now() - parsed.timestamp < CACHE_DURATION) {
          return { trades: parsed.data, cacheTime: parsed.timestamp };
        }
      } catch (e) {
        console.error("Error parsing cache", e);
      }
    }
  }

  const url = `https://maki.kractero.com/api/trades?limit=-1&${role}=${canonicalNationId}&category=All&sortval=Timestamp&sortorder=Desc`;
  try {
    const response = await fetch(url);
    if (!response.ok) {
      console.error(`Failed to fetch ${role} data:`, response.status);
      return { trades: [], cacheTime: null };
    }
    const data = await response.json();
    const trades = data.trades || [];

    try {
      localStorage.setItem(
        cacheKey,
        JSON.stringify({ timestamp: Date.now(), data: trades })
      );
    } catch (e) {
      console.error("Failed to save to localStorage", e);
    }

    return { trades, cacheTime: Date.now() };
  } catch (err) {
    console.error(`Error fetching ${role} data:`, err);
    return { trades: [], cacheTime: null };
  }
}

// Fetch all trades for a single card (card_id + season) from the Maki API.
export async function fetchCardData(cardId, season, forceRefresh = false) {
  const cacheKey = `unsmurf_cache_card_${cardId}_${season}`;
  const CACHE_DURATION = 6 * 60 * 60 * 1000; // 6 hours

  if (!forceRefresh) {
    const cached = localStorage.getItem(cacheKey);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (Date.now() - parsed.timestamp < CACHE_DURATION) {
          return { trades: parsed.data, cacheTime: parsed.timestamp };
        }
      } catch (e) {
        console.error("Error parsing card cache", e);
      }
    }
  }

  const url = `https://maki.kractero.com/api/trades?limit=-1&cardid=${encodeURIComponent(cardId)}&season=${encodeURIComponent(season)}&category=All&sortval=Timestamp&sortorder=Desc`;
  try {
    const response = await fetch(url);
    if (!response.ok) {
      console.error(`Failed to fetch card data:`, response.status);
      return { trades: [], cacheTime: null };
    }
    const data = await response.json();
    const trades = data.trades || [];

    try {
      localStorage.setItem(
        cacheKey,
        JSON.stringify({ timestamp: Date.now(), data: trades })
      );
    } catch (e) {
      console.error("Failed to save card data to localStorage", e);
    }

    return { trades, cacheTime: Date.now() };
  } catch (err) {
    console.error(`Error fetching card data:`, err);
    return { trades: [], cacheTime: null };
  }
}

// Resolve a card (nation name + optional season) to its numeric card id and the
// concrete season via the Nagi card API (CORS-friendly JSON). If the requested
// season is unavailable, fall back to the newest season in which it has a card.
// Returns { id, season } or null when the nation has no card.
export async function resolveCardId(name, season) {
  if (!name) return null;
  const canonical = canonicalizeName(name);
  const s = String(season ?? "").trim();
  const baseUrl = `https://nagi.rotenaple.com/api/card/${encodeURIComponent(canonical)}`;
  const cardFrom = async (url) => {
    const response = await fetch(url);
    if (!response.ok) return null;
    const data = await response.json();
    return data?.card || (Array.isArray(data?.seasons) ? data.seasons[0] : null);
  };
  try {
    // If Nagi has no card for the requested season, its name lookup returns
    // the newest season that is available for that nation.
    const card = (s
      ? await cardFrom(`${baseUrl}/season/${encodeURIComponent(s)}`)
      : null) || await cardFrom(baseUrl);
    const cardid = card?.cardid;
    if (cardid == null) return null;
    return {
      id: String(cardid),
      season: card?.season != null ? String(card.season) : (s || ""),
    };
  } catch (err) {
    console.error("Error resolving card id:", err);
    return null;
  }
}

// Resolve an ID-only card URL to an available season. Nagi's card-ID endpoint
// returns seasons newest-first; prefer the requested season if it exists.
export async function resolveCardSeason(cardId, season) {
  const id = String(cardId ?? "").trim();
  if (!id) return null;
  try {
    const response = await fetch(`https://nagi.rotenaple.com/api/card/id/${encodeURIComponent(id)}`);
    if (!response.ok) return null;
    const data = await response.json();
    const seasons = Array.isArray(data?.seasons) ? data.seasons : (data?.card ? [data.card] : []);
    const requestedSeason = String(season ?? "").trim();
    const card = seasons.find((entry) => String(entry?.season ?? "") === requestedSeason) || seasons[0];
    if (card?.cardid == null || card?.season == null) return null;
    return { id: String(card.cardid), season: String(card.season) };
  } catch (err) {
    console.error("Error resolving card season:", err);
    return null;
  }
}

// Fetch Nagi's season list for a card. The API exposes all seasons and each
// season's flag index; its embed thumbnail URL can be reconstructed from the
// matching flag image (SVG flags are served directly).
export async function fetchCardSeasons(cardId) {
  const id = String(cardId ?? "").trim();
  if (!id) return null;
  try {
    const response = await fetch(`https://nagi.rotenaple.com/api/card/id/${encodeURIComponent(id)}`);
    if (!response.ok) return null;
    const data = await response.json();
    const flags = Array.isArray(data?.flags) ? data.flags : [];
    const seasons = (Array.isArray(data?.seasons) ? data.seasons : [])
      .filter((entry) => entry?.season != null)
      .map((entry) => {
        const flagImage = flags[Number(entry.flag)]?.image || "";
        const match = flagImage.match(/^\/flags\/([^/]+?)(?:\.[^/.]+)?$/);
        const thumbUrl = flagImage.endsWith(".svg")
          ? `https://nagi.rotenaple.com${flagImage}`
          : match
            ? `https://nagi.rotenaple.com/thumbs/${match[1]}.avif?v=1`
            : entry.ns_url || "";
        return {
          season: String(entry.season),
          cardId: String(entry.cardid ?? id),
          thumbUrl,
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
// The draw is weighted towards Season 4 (see RANDOM_SEASON_WEIGHTS): roll a
// season first, then ask the endpoint for a random card from that season.
export async function fetchRandomCardData() {
  try {
    const season = pickRandomSeason();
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
        .map((entry) => ({
          season: String(entry.season),
          cardId: String(data.card.cardid),
          thumbUrl: entry.thumb_url
            ? new URL(entry.thumb_url, "https://nagi.rotenaple.com").href
            : "",
          rarity: entry.rarity || "",
        }))
        .sort((a, b) => Number(a.season) - Number(b.season)),
    };
  } catch (err) {
    console.error("Error fetching random card:", err);
    return null;
  }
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

/**
 * Builds data rows for trades or gifts.
 * @param {Array} records - The array of records (trades or gifts).
 * @param {string} role - The role key ('buyer' or 'seller').
 * @param {function} filterCondition - A function to filter records (e.g., price !== 0 for trades, price === 0 for gifts).
 * @param {boolean} includePrice - Whether to include the price column (only applies to trades).
 * @returns {Array} - An array of processed rows for the table.
 */
export function makeRows(
  records,
  role,
  filterCondition,
  includePrice,
  context,
  includeCard = true
) {
  return records.filter(filterCondition).map((r) => {
    let cte = "";
    if (useSettings().showCTE) {
      cte = isNationCurrent(r[role]) ? "" : `<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>`;
    }
    let nationDisplay = cte + formatNationName(r[role] || "N/A");
    const nationLink = `<a href="${getNationLink(r[role] || "N/A", context)}"
        target="_blank" rel="noopener noreferrer" data-nation="true" data-nation-name="${r[role] || "N/A"}">${nationDisplay}</a>`;
    const seasonText = `S${r.season}`;
    const cardNameDisplay = formatNationName(r.card_name || r.card_id);
    const settings = useSettings();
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

    const isDark = settings.theme === 'dark' || (settings.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (settings.midnightMode && isDark) {
      // In midnight mode, use a pill for the season number instead of a swatch
      const pillClass = `inline-block px-1.5 py-0.5 rounded-full text-[10px] leading-none font-semibold bg-rarityMidnight-${normalizedRarity} text-black mr-1 align-middle relative -top-[1px]`;
      displayCardLinkContent = `<span class="${pillClass}">${seasonText}</span>${cardNameDisplay}`;
    } else {
      // Standard mode: full background color on the cell
      displayCardLinkContent = `${seasonText} ${cardNameDisplay}`;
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
        if (useSettings().showCTE) {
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
  });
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
function buildNationCell(rawName, context) {
  const settings = useSettings();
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

export function makeCardPairColumns(includePrice, includeAvg = false, compact = false) {
  const columns = [
    { label: "Buyer", alignment: "left", styles: ["min-w-[6ch]", "max-w-[12ch]"], weight: 30 },
    { label: "Seller", alignment: "left", styles: ["min-w-[6ch]", "max-w-[12ch]"], weight: 30 },
  ];
  if (includePrice && includeAvg && compact) {
    // Narrow tables cannot fit Price, Avg and Date side by side. Stack the
    // average under the price so both stay visible without horizontal scroll.
    columns.push({ label: "Price / Avg", alignment: "right", styles: ["min-w-[5ch]"], weight: 36 });
  } else {
    if (includePrice) {
      columns.push({ label: "Price", alignment: "right", styles: ["min-w-[6ch]"], weight: 18, nowrap: true });
    }
    if (includeAvg) {
      columns.push({ label: "Avg", alignment: "right", styles: ["min-w-[4ch]"], weight: 18, nowrap: true });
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

export function makeCardPairRows(records, filterCondition, includePrice, context, includeAvg = false, avgSeries = null, compact = false) {
  return records.filter(filterCondition).map((r) => {
    const row = [buildNationCell(r.buyer, context), buildNationCell(r.seller, context)];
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
  });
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
 *   matrix: number[][],          // matrix[rowSender][colReceiver] = count
 *   totals: { sent: number[], received: number[], total: number },
 *   edges: Array<{ from: string, to: string, count: number, external: boolean }>
 * }}
 */
export function buildGiftFlow(records, mode = "gifts") {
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
  const matrix = groups.map(() => new Array(groups.length).fill(0));
  const sent = new Array(groups.length).fill(0);
  const received = new Array(groups.length).fill(0);
  const edges = [];
  let intraTotal = 0;

  for (const [key, count] of countByEdge) {
    const [from, to] = key.split("\u0000");
    const i = index.get(from);
    const j = index.get(to);
    matrix[i][j] += count;
    sent[i] += count;
    received[j] += count;
    if (from === to) intraTotal += count;
    edges.push({ from, to, count, external: from !== to });
  }

  edges.sort((a, b) => b.count - a.count);
  return { groups, matrix, totals: { sent, received, total }, edges, intraTotal };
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
      return `https://ns-rot.github.io/unsmurf/?q=${encodedName}`;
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
    { value: "unsmurf", label: "Unsmurf", url: `https://ns-rot.github.io/unsmurf/?q=${encodedName}` },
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

export async function refillRandomCandidates() {
  const state = readRandomState();

  const now = new Date();
  const available = [];
  for (let i = 1; i <= 28; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const ds = fmtDate(d);
    if (!state.completedDays.includes(ds)) {
      available.push(ds);
    }
  }
  if (available.length === 0) return false;

  const day = available[Math.floor(Math.random() * available.length)];
  const page = state.dayPageMap[day] || 1;
  const d = new Date(day);
  d.setDate(d.getDate() + 1);
  const beforetime = fmtDate(d);
  const url = `https://maki.kractero.com/api/trades-paginated?page=${page}&maxprice=0&sincetime=${day}&beforetime=${beforetime}&limit=50`;

  let response;
  try {
    response = await fetch(url);
  } catch (e) {
    return false;
  }
  if (!response.ok) return false;

  const data = await response.json();
  const trades = data.trades || data || [];

  for (const trade of trades) {
    const seller = trade.seller;
    if (!seller) continue;
    const norm = seller.toLowerCase().replace(/\s+/g, "_");
    if (state.blacklist.includes(norm)) continue;
    const isKnownPuppet = puppetMasterCache && puppetMasterCache[norm];
    const isKnownMaster = masterToPuppetsCache && masterToPuppetsCache[norm];
    if (!isKnownPuppet && !isKnownMaster) {
      state.candidates.push(seller);
      state.blacklist.push(norm);
    }
  }

  if (trades.length < 50) {
    if (!state.completedDays.includes(day)) {
      state.completedDays.push(day);
    }
    delete state.dayPageMap[day];
  } else {
    state.dayPageMap[day] = page + 1;
  }

  saveRandomState(state);
  return state.candidates.length > 0;
}
