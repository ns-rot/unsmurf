/**
 * Pure grouping of one nation's buys/sells by card, with classification of
 * "backed" cards (consistent buys at a fixed price) and "transfer" cards
 * (used as a bank-transfer vehicle). Kept free of Svelte/DOM dependencies so
 * it can be unit-tested directly in Node, like tradePlotUtils.js.
 *
 * Transfer detection reuses the plot's existing bank-transfer logic
 * (`prepareNationTrades`): a paid trade matched 1-to-1 with an opposite-
 * direction same-card gift within ±7 days (same partner, or same
 * puppetmaster when a `resolveMaster` is supplied). Only the paid leg of
 * such a pair lands in the plot's `bank` groups, so those raw records are
 * exactly the paid legs of detected bank transfers.
 */

import { prepareNationTrades, normalizeRarity, RARITY_JUNK_PRICES } from "./tradePlotUtils.js";

const MAX_DT_SEC = 7 * 86400;

function normalizePartnerName(name) {
  return String(name || "").trim().toLowerCase().replace(/\s+/g, "_");
}

/** Minimum non-bank paid buys for a card to count as backed. */
export const BACKED_MIN_BUYS = 3;
/** Share of non-bank paid buys that must sit at the modal (fixed) price. */
export const BACKED_MIN_MODE_SHARE = 0.8;
/** Hard price gate: buys below this price can never count as backing. */
export const BACKED_MIN_PRICE = 1;
/** Minimum detected bank-transfer paid legs for a card to count as transfer. */
export const TRANSFER_MIN_BANK_COUNT = 1;
/** Share of a card's paid trades that must be bank legs to be a transfer card. */
export const TRANSFER_MIN_SHARE = 0.5;

function isValidRecord(record) {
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
 * Identity of a card, matching the `card_id|season` key the bank-transfer
 * matcher uses. Falls back to the card name when no id is present so trades
 * still group instead of collapsing into one "unknown" bucket.
 */
export function cardKeyOf(record) {
  if (!record) return "unknown|";
  if (record.card_id != null && record.card_id !== "") {
    return `${record.card_id}|${record.season ?? ""}`;
  }
  return `${record.card_name || "unknown"}|${record.season ?? ""}`;
}

function normalizeOptions(resolveMasterOrOptions) {
  if (typeof resolveMasterOrOptions === "function") {
    return { resolveMaster: resolveMasterOrOptions };
  }
  return resolveMasterOrOptions || {};
}

function summarizePrices(records) {
  if (records.length === 0) {
    return { count: 0, total: 0, min: null, max: null, mean: null, modePrice: null, modeCount: 0, modeShare: 0 };
  }
  let total = 0;
  let min = Infinity;
  let max = -Infinity;
  const byPrice = new Map();
  for (const r of records) {
    total += r.price;
    if (r.price < min) min = r.price;
    if (r.price > max) max = r.price;
    byPrice.set(r.price, (byPrice.get(r.price) || 0) + 1);
  }
  let modePrice = null;
  let modeCount = 0;
  for (const [price, count] of byPrice) {
    if (count > modeCount) {
      modePrice = price;
      modeCount = count;
    }
  }
  return {
    count: records.length,
    total,
    min,
    max,
    mean: total / records.length,
    modePrice,
    modeCount,
    modeShare: modeCount / records.length,
  };
}

/**
 * Group a nation's buys and sells by card.
 *
 * @param {Array<object>} buys - records where the nation is the buyer
 * @param {Array<object>} sells - records where the nation is the seller
 * @param {Function|object} [resolveMasterOrOptions] - master resolver passed
 *   through to the bank-transfer matcher `(name) => masterName`, or an options
 *   object `{ resolveMaster, backedMinBuys, backedMinModeShare,
 *   transferMinBankCount, transferMinShare }`.
 * @returns {{
 *   groups: Array<object>,
 *   backedGroups: Array<object>,
 *   transferGroups: Array<object>,
 *   totals: { groups: number, records: number, backed: number, transfer: number }
 * }} Groups are sorted by total activity descending (then most recent), so
 * frequently traded cards surface first. Each group carries its raw records
 * split by direction/kind, price summaries, counterparties, and the
 * `isBacked` / `isTransfer` classifications (`kind` resolves precedence:
 * transfer wins, since a bank vehicle bought repeatedly at one price is a
 * transfer, not backing).
 */
export function groupTradesByCard(buys, sells, resolveMasterOrOptions) {
  const options = normalizeOptions(resolveMasterOrOptions);
  const resolveMaster = typeof options.resolveMaster === "function" ? options.resolveMaster : null;
  const backedMinBuys = options.backedMinBuys ?? BACKED_MIN_BUYS;
  const backedMinModeShare = options.backedMinModeShare ?? BACKED_MIN_MODE_SHARE;
  const transferMinBankCount = options.transferMinBankCount ?? TRANSFER_MIN_BANK_COUNT;
  const transferMinShare = options.transferMinShare ?? TRANSFER_MIN_SHARE;

  const buyList = Array.isArray(buys) ? buys : [];
  const sellList = Array.isArray(sells) ? sells : [];

  // Paid legs of detected bank transfers, by raw-record identity.
  const prepared = prepareNationTrades(buyList, sellList, resolveMaster);
  const bankPaidRaws = new Set();
  for (const entry of [...prepared.outbound.bank.records, ...prepared.inbound.bank.records]) {
    bankPaidRaws.add(entry.raw);
  }

  const byKey = new Map();
  const ensureGroup = (record) => {
    const key = cardKeyOf(record);
    let g = byKey.get(key);
    if (!g) {
      g = {
        key,
        cardId: record.card_id != null ? String(record.card_id) : "",
        cardName: record.card_name || "",
        season: record.season != null ? String(record.season) : "",
        category: record.category || "",
        buys: [],
        sells: [],
        giftsReceived: [],
        giftsSent: [],
        bankBuys: [],
        bankSells: [],
        bankPaid: [],
        paidEntries: [],
        giftEntries: [],
        sellers: new Set(),
        buyers: new Set(),
        firstTs: Infinity,
        lastTs: -Infinity,
      };
      byKey.set(key, g);
    }
    return g;
  };

  const visit = (list, side) => {
    for (const record of list) {
      if (!isValidRecord(record)) continue;
      const g = ensureGroup(record);
      if (record.timestamp < g.firstTs) g.firstTs = record.timestamp;
      if (record.timestamp > g.lastTs) g.lastTs = record.timestamp;
      const isBankPaid = record.price > 0 && bankPaidRaws.has(record);
      if (side === "buy") {
        if (record.seller) g.sellers.add(record.seller);
        if (record.price === 0) {
          g.giftsReceived.push(record);
          g.giftEntries.push({ record, side: "received" });
        } else {
          (isBankPaid ? g.bankBuys : g.buys).push(record);
          if (isBankPaid) g.bankPaid.push(record);
          g.paidEntries.push({ record, side: "bought" });
        }
      } else {
        if (record.buyer) g.buyers.add(record.buyer);
        if (record.price === 0) {
          g.giftsSent.push(record);
          g.giftEntries.push({ record, side: "sent" });
        } else {
          (isBankPaid ? g.bankSells : g.sells).push(record);
          if (isBankPaid) g.bankPaid.push(record);
          g.paidEntries.push({ record, side: "sold" });
        }
      }
    }
  };
  visit(buyList, "buy");
  visit(sellList, "sell");

  const descByTs = (a, b) => b.timestamp - a.timestamp;

  const groups = [...byKey.values()].map((g) => {
    g.buys.sort(descByTs);
    g.sells.sort(descByTs);
    g.bankBuys.sort(descByTs);
    g.bankSells.sort(descByTs);
    g.giftsReceived.sort(descByTs);
    g.giftsSent.sort(descByTs);
    g.paidEntries.sort((a, b) => b.record.timestamp - a.record.timestamp);
    g.giftEntries.sort((a, b) => b.record.timestamp - a.record.timestamp);

    const paidCount = g.paidEntries.length;
    const bankPaidCount = g.bankPaid.length;
    const bankValue = g.bankPaid.reduce((sum, r) => sum + r.price, 0);
    const transferShare = paidCount > 0 ? bankPaidCount / paidCount : 0;
    const buyPrices = summarizePrices(g.buys);
    const sellPrices = summarizePrices(g.sells);

    const isTransfer =
      bankPaidCount >= transferMinBankCount && bankPaidCount > 0 && transferShare >= transferMinShare;
    // Backed: repeated genuine (non-bank) buys concentrated at one fixed
    // price — the modal price. Bank legs are excluded so a transfer vehicle
    // bought at a round transfer amount is not misread as backing. Buys at
    // the rarity's junk/floor price are excluded too: scooping floor-priced
    // copies is ordinary market buying, not backing a card at a set price.
    // A hard gate also blocks any fixed price below ₢1 (BACKED_MIN_PRICE).
    const junkPrice = RARITY_JUNK_PRICES[normalizeRarity(g.category)] ?? 0;
    const isBacked =
      g.buys.length >= backedMinBuys &&
      buyPrices.modeShare >= backedMinModeShare &&
      buyPrices.modePrice >= BACKED_MIN_PRICE &&
      buyPrices.modePrice > junkPrice;

    const sellers = [...g.sellers].sort();
    const buyers = [...g.buyers].sort();

    return {
      key: g.key,
      cardId: g.cardId,
      cardName: g.cardName,
      season: g.season,
      category: g.category,
      buys: g.buys,
      sells: g.sells,
      giftsReceived: g.giftsReceived,
      giftsSent: g.giftsSent,
      bankBuys: g.bankBuys,
      bankSells: g.bankSells,
      bankPaid: g.bankPaid,
      paidEntries: g.paidEntries,
      giftEntries: g.giftEntries,
      buyPrices,
      sellPrices,
      bankPaidCount,
      bankValue,
      transferShare,
      isBacked,
      isTransfer,
      backedPrice: isBacked ? buyPrices.modePrice : null,
      kind: isTransfer ? "transfer" : isBacked ? "backed" : "card",
      sellers,
      buyers,
      sellerCount: sellers.length,
      buyerCount: buyers.length,
      counterpartyCount: new Set([...sellers, ...buyers]).size,
      spend: buyPrices.total,
      proceeds: sellPrices.total,
      totalCount: g.paidEntries.length + g.giftEntries.length,
      paidCount,
      giftCount: g.giftEntries.length,
      firstTs: g.firstTs === Infinity ? null : g.firstTs,
      lastTs: g.lastTs === -Infinity ? null : g.lastTs,
    };
  });

  groups.sort((a, b) => b.totalCount - a.totalCount || (b.lastTs || 0) - (a.lastTs || 0));

  const backedGroups = groups.filter((g) => g.kind === "backed");
  const transferGroups = groups.filter((g) => g.kind === "transfer");
  return {
    groups,
    backedGroups,
    transferGroups,
    totals: {
      groups: groups.length,
      records: groups.reduce((sum, g) => sum + g.totalCount, 0),
      backed: backedGroups.length,
      transfer: transferGroups.length,
    },
  };
}

/**
 * Analyze one card's full trade history (Card Lookup) for backing and
 * transfer usage, from the card's point of view:
 *
 * - Backing: buyers who repeatedly buy this card at one fixed price
 *   (same thresholds as `groupTradesByCard`). Bank-transfer paid legs are
 *   excluded, as are buys at the rarity's junk/floor price.
 * - Transfer usage: paid trades matched 1-to-1 with an opposite-direction
 *   gift between the same pair of nations (or puppetmaster groups, when a
 *   resolver is given) within ±7 days — the same pairing rule the plot's
 *   bank detection uses, generalized to a single card's history.
 *
 * @param {Array<object>} trades - all trades for one card (buyer + seller set)
 * @param {Function|object} [resolveMasterOrOptions]
 * @returns {{
 *   backedBuyers: Array<{buyer: string, buys: number, modeCount: number, modePrice: number, sellers: number, spend: number}>,
 *   transferPairs: number,
 *   transferMoved: number,
 *   transferByPair: Array<{from: string, to: string, pairs: number, moved: number}>
 * }}
 *   `transferByPair` follows the money: the paid leg's buyer pays the seller.
 */
export function analyzeCardUsage(trades, resolveMasterOrOptions) {
  const options = normalizeOptions(resolveMasterOrOptions);
  const resolveMaster = typeof options.resolveMaster === "function" ? options.resolveMaster : null;
  const backedMinBuys = options.backedMinBuys ?? BACKED_MIN_BUYS;
  const backedMinModeShare = options.backedMinModeShare ?? BACKED_MIN_MODE_SHARE;

  const list = (Array.isArray(trades) ? trades : []).filter(isValidRecord);

  const masterCache = new Map();
  const masterNorm = (name) => {
    const norm = normalizePartnerName(name);
    if (!norm) return "";
    if (!resolveMaster) return norm;
    let m = masterCache.get(norm);
    if (m === undefined) {
      const resolved = resolveMaster(norm);
      m = typeof resolved === "string" && resolved.trim() ? normalizePartnerName(resolved) : norm;
      masterCache.set(norm, m);
    }
    return m;
  };

  const paid = list.filter((t) => t.price > 0);
  const gifts = list.filter((t) => t.price === 0);

  // Bucket gifts by seller-master|buyer-master so a paid leg (buyer A pays
  // seller B) looks up the gifts A sent to B: seller-of-gift ~ A, buyer ~ B.
  const giftsByPair = new Map();
  gifts.forEach((g, idx) => {
    const key = `${masterNorm(g.seller)}|${masterNorm(g.buyer)}`;
    let bucket = giftsByPair.get(key);
    if (!bucket) {
      bucket = [];
      giftsByPair.set(key, bucket);
    }
    bucket.push(idx);
  });
  for (const bucket of giftsByPair.values()) {
    bucket.sort((a, b) => gifts[a].timestamp - gifts[b].timestamp);
  }

  const matchedGift = new Uint8Array(gifts.length);
  const bankPaidRecords = new Set();
  const transferByPairMap = new Map();

  const paidSorted = paid.slice().sort((a, b) => a.timestamp - b.timestamp);
  for (const p of paidSorted) {
    const bucket = giftsByPair.get(`${masterNorm(p.buyer)}|${masterNorm(p.seller)}`);
    if (!bucket || bucket.length === 0) continue;
    // Binary search for the insertion point, then expand to the nearest
    // unmatched gift within ±7 days.
    let lo = 0;
    let hi = bucket.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (gifts[bucket[mid]].timestamp < p.timestamp) lo = mid + 1;
      else hi = mid;
    }
    let best = -1;
    let bestDt = MAX_DT_SEC + 1;
    for (let j = lo - 1; j >= 0 && p.timestamp - gifts[bucket[j]].timestamp < bestDt; j--) {
      const gi = bucket[j];
      if (!matchedGift[gi]) {
        best = gi;
        bestDt = p.timestamp - gifts[gi].timestamp;
        break;
      }
    }
    for (let j = lo; j < bucket.length && gifts[bucket[j]].timestamp - p.timestamp < bestDt; j++) {
      const gi = bucket[j];
      if (!matchedGift[gi]) {
        best = gi;
        bestDt = gifts[gi].timestamp - p.timestamp;
        break;
      }
    }
    if (best < 0) continue;
    matchedGift[best] = 1;
    bankPaidRecords.add(p);
    const key = `${p.buyer}\u0000${p.seller}`;
    let agg = transferByPairMap.get(key);
    if (!agg) {
      agg = { from: p.buyer, to: p.seller, pairs: 0, moved: 0 };
      transferByPairMap.set(key, agg);
    }
    agg.pairs++;
    agg.moved += p.price;
  }

  const transferByPair = [...transferByPairMap.values()].sort((a, b) => b.moved - a.moved);
  const transferPairs = transferByPair.reduce((sum, r) => sum + r.pairs, 0);
  const transferMoved = transferByPair.reduce((sum, r) => sum + r.moved, 0);

  // Rarity junk price from the card's modal category.
  const categoryCounts = new Map();
  for (const t of list) {
    const c = normalizeRarity(t.category);
    categoryCounts.set(c, (categoryCounts.get(c) || 0) + 1);
  }
  let modalCategory = "C";
  let modalCount = -1;
  for (const [c, n] of categoryCounts) {
    if (n > modalCount) {
      modalCategory = c;
      modalCount = n;
    }
  }
  const junkPrice = RARITY_JUNK_PRICES[modalCategory] ?? 0;

  const buysByBuyer = new Map();
  for (const t of paid) {
    if (bankPaidRecords.has(t) || !t.buyer) continue;
    let arr = buysByBuyer.get(t.buyer);
    if (!arr) {
      arr = [];
      buysByBuyer.set(t.buyer, arr);
    }
    arr.push(t);
  }

  const backedBuyers = [];
  const backedBuyRecords = [];
  for (const [buyer, buyerBuys] of buysByBuyer) {
    if (buyerBuys.length < backedMinBuys) continue;
    const prices = summarizePrices(buyerBuys);
    if (
      prices.modeShare < backedMinModeShare ||
      prices.modePrice < BACKED_MIN_PRICE ||
      !(prices.modePrice > junkPrice)
    ) continue;
    backedBuyers.push({
      buyer,
      buys: buyerBuys.length,
      modeCount: prices.modeCount,
      modePrice: prices.modePrice,
      sellers: new Set(buyerBuys.map((t) => t.seller).filter(Boolean)).size,
      spend: prices.total,
    });
    for (const t of buyerBuys) {
      if (t.price === prices.modePrice) backedBuyRecords.push(t);
    }
  }
  backedBuyers.sort((a, b) => b.buys - a.buys || b.modeCount - a.modeCount);

  const bankGiftRecords = [];
  for (let i = 0; i < gifts.length; i++) {
    if (matchedGift[i]) bankGiftRecords.push(gifts[i]);
  }

  return {
    backedBuyers,
    transferPairs,
    transferMoved,
    transferByPair,
    // Records (by identity) making up the transfer pairs and backing buys,
    // so detail tables can mark the exact rows where they happen.
    bankPaidRecords: [...bankPaidRecords],
    bankGiftRecords,
    backedBuyRecords,
  };
}
