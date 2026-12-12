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
