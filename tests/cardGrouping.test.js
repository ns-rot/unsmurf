import test from "node:test";
import assert from "node:assert/strict";
import { groupTradesByCard, cardKeyOf, analyzeCardUsage } from "../src/cardGrouping.js";

const DAY = 86400;
const T0 = 1700000000;

function trade(overrides = {}) {
  return {
    buyer: "alpha",
    seller: "beta",
    card_id: 101,
    card_name: "Test Card",
    season: 3,
    category: "c",
    price: 1,
    timestamp: T0,
    ...overrides,
  };
}

// Nation "alpha" buys `card` from `seller` then gifts the same card back to
// that seller within a day: the plot's bank-transfer pattern (outbound leg).
function bankBuyPair(card, seller, price, ts) {
  return {
    buy: trade({ ...card, buyer: "alpha", seller, price, timestamp: ts }),
    giftSell: trade({ ...card, buyer: seller, seller: "alpha", price: 0, timestamp: ts + 3600 }),
  };
}

test("cardKeyOf uses card_id|season and falls back to card name", () => {
  assert.equal(cardKeyOf({ card_id: 42, season: 4 }), "42|4");
  assert.equal(cardKeyOf({ card_name: "Some Card", season: 2 }), "Some Card|2");
  assert.equal(cardKeyOf(null), "unknown|");
});

test("groups buys, sells, and gifts per card, most frequent first", () => {
  const buys = [
    trade({ price: 2, timestamp: T0 }),
    trade({ price: 3, timestamp: T0 + DAY }),
    trade({ card_id: 202, card_name: "Other", price: 5, timestamp: T0 }),
  ];
  const sells = [
    trade({ buyer: "gamma", price: 4, timestamp: T0 + 2 * DAY }),
    trade({ buyer: "gamma", price: 0, timestamp: T0 + 3 * DAY }),
  ];
  const { groups, totals } = groupTradesByCard(buys, sells);

  assert.equal(groups.length, 2);
  assert.equal(totals.groups, 2);
  assert.equal(totals.records, 5);

  const [first, second] = groups;
  assert.equal(first.cardId, "101");
  assert.equal(first.buys.length, 2);
  assert.equal(first.sells.length, 1);
  assert.equal(first.giftsSent.length, 1);
  assert.equal(first.giftCount, 1);
  assert.equal(first.totalCount, 4);
  assert.equal(first.spend, 5);
  assert.equal(first.proceeds, 4);
  assert.deepEqual(first.sellers, ["beta"]);
  assert.deepEqual(first.buyers, ["gamma"]);
  assert.equal(first.counterpartyCount, 2);
  // Newest records surface first within a group.
  assert.equal(first.paidEntries[0].record.price, 4);
  assert.equal(second.cardId, "202");
  assert.equal(second.totalCount, 1);
});

test("backed card: repeated buys concentrated at one fixed price", () => {
  const buys = [0, 1, 2, 3].map((i) =>
    trade({ seller: `seller${i}`, price: 10, timestamp: T0 + i * DAY })
  );
  const { groups, backedGroups } = groupTradesByCard(buys, []);
  assert.equal(groups[0].isBacked, true);
  assert.equal(groups[0].kind, "backed");
  assert.equal(groups[0].backedPrice, 10);
  assert.equal(groups[0].buyPrices.modeShare, 1);
  assert.equal(groups[0].sellerCount, 4);
  assert.equal(backedGroups.length, 1);
});

test("not backed: too few buys, or prices not concentrated at one price", () => {
  const fewBuys = groupTradesByCard(
    [trade({ price: 10 }), trade({ price: 10, timestamp: T0 + DAY })],
    []
  );
  assert.equal(fewBuys.groups[0].isBacked, false);

  const varied = groupTradesByCard(
    [10, 10, 11, 12].map((price, i) => trade({ price, timestamp: T0 + i * DAY })),
    []
  );
  assert.equal(varied.groups[0].buyPrices.modeShare, 0.5);
  assert.equal(varied.groups[0].isBacked, false);
});

test("not backed: repeated buys at the rarity junk/floor price", () => {
  // Commons (category "c") have a 0.01 junk price: scooping copies at the
  // floor is ordinary market buying, not backing at a set price.
  const buys = [0, 1, 2, 3].map((i) =>
    trade({ price: 0.01, timestamp: T0 + i * DAY })
  );
  const { groups } = groupTradesByCard(buys, []);
  assert.equal(groups[0].buyPrices.modePrice, 0.01);
  assert.equal(groups[0].isBacked, false);
});

test("not backed: fixed price below 1 is gated out even above the junk price", () => {
  // Epics junk at 0.5, so 0.75 is above the floor — but below the ₢1 gate.
  const buys = [0, 1, 2, 3].map((i) =>
    trade({ category: "e", price: 0.75, timestamp: T0 + i * DAY })
  );
  assert.equal(groupTradesByCard(buys, []).groups[0].isBacked, false);
  assert.equal(analyzeCardUsage(buys).backedBuyers.length, 0);
  assert.equal(analyzeCardUsage(buys).backedBuyRecords.length, 0);

  // Exactly ₢1 passes the gate (common junk is 0.01).
  const atGate = [0, 1, 2].map((i) =>
    trade({ price: 1, timestamp: T0 + i * DAY })
  );
  assert.equal(groupTradesByCard(atGate, []).groups[0].isBacked, true);
});

test("transfer card: paid legs matched 1-to-1 with opposite same-card gifts", () => {
  const card = { card_id: 301, card_name: "Bank Vehicle", season: 4, category: "U" };
  const buys = [];
  const sells = [];
  for (let i = 0; i < 3; i++) {
    const pair = bankBuyPair(card, "puppet1", 500, T0 + i * 30 * DAY);
    buys.push(pair.buy);
    sells.push(pair.giftSell);
  }
  const { groups, transferGroups } = groupTradesByCard(buys, sells);

  assert.equal(groups.length, 1);
  const [group] = groups;
  assert.equal(group.isTransfer, true);
  assert.equal(group.kind, "transfer");
  assert.equal(group.bankPaidCount, 3);
  assert.equal(group.bankValue, 1500);
  assert.equal(group.transferShare, 1);
  // Bank legs are excluded from genuine buys, so this is not also "backed"
  // even though every transfer buy was at the same 500 price.
  assert.equal(group.buys.length, 0);
  assert.equal(group.isBacked, false);
  assert.equal(transferGroups.length, 1);
});

test("transfer classification is not triggered by a single coincidental pair among many paid trades", () => {
  const card = { card_id: 401, card_name: "Mostly Genuine", season: 4, category: "R" };
  const pair = bankBuyPair(card, "puppet1", 500, T0);
  const buys = [
    pair.buy,
    trade({ ...card, seller: "beta", price: 7, timestamp: T0 + 40 * DAY }),
    trade({ ...card, seller: "gamma", price: 8, timestamp: T0 + 41 * DAY }),
    trade({ ...card, seller: "delta", price: 9, timestamp: T0 + 42 * DAY }),
  ];
  const { groups } = groupTradesByCard(buys, [pair.giftSell]);
  const [group] = groups;
  assert.equal(group.bankPaidCount, 1);
  // 1 of 4 paid trades is a bank leg: below the transfer share threshold.
  assert.equal(group.isTransfer, false);
  assert.equal(group.kind, "card");
});

test("transfer wins over backed when a card is both", () => {
  const card = { card_id: 501, card_name: "Both Patterns", season: 2, category: "E" };
  const buys = [];
  const sells = [];
  // Genuine backed buys at a fixed price, far from any gift.
  for (let i = 0; i < 3; i++) {
    buys.push(trade({ ...card, seller: `seller${i}`, price: 10, timestamp: T0 + i * DAY }));
  }
  // Bank buys at a round amount, each paired with a gift back.
  for (let i = 0; i < 3; i++) {
    const pair = bankBuyPair(card, "puppet1", 500, T0 + 30 * DAY + i * DAY);
    buys.push(pair.buy);
    sells.push(pair.giftSell);
  }
  const { groups } = groupTradesByCard(buys, sells);
  const [group] = groups;
  assert.equal(group.isBacked, true);
  assert.equal(group.isTransfer, true);
  assert.equal(group.kind, "transfer");
});

test("analyzeCardUsage: buyer repeatedly buying at a fixed price backs the card", () => {
  const trades = [0, 1, 2, 3].map((i) =>
    trade({ buyer: "backer", seller: `s${i}`, price: 25, timestamp: T0 + i * DAY })
  );
  // A varied-price buyer does not qualify.
  trades.push(
    trade({ buyer: "casual", seller: "s0", price: 9, timestamp: T0 }),
    trade({ buyer: "casual", seller: "s1", price: 12, timestamp: T0 + DAY }),
    trade({ buyer: "casual", seller: "s2", price: 40, timestamp: T0 + 2 * DAY }),
    trade({ buyer: "casual", seller: "s3", price: 7, timestamp: T0 + 3 * DAY })
  );
  const usage = analyzeCardUsage(trades);
  const { backedBuyers } = usage;
  assert.equal(backedBuyers.length, 1);
  assert.equal(backedBuyers[0].buyer, "backer");
  assert.equal(backedBuyers[0].buys, 4);
  assert.equal(backedBuyers[0].modePrice, 25);
  assert.equal(backedBuyers[0].sellers, 4);
  // Exact records at the fixed price are returned for detail-row marking.
  assert.equal(usage.backedBuyRecords.length, 4);
  assert.ok(usage.backedBuyRecords.every((r) => r.buyer === "backer" && r.price === 25));
  assert.equal(usage.bankPaidRecords.length, 0);
});

test("analyzeCardUsage: transfer pairs are paid + opposite gift within 7 days, aggregated by direction", () => {
  const trades = [];
  for (let i = 0; i < 2; i++) {
    const pair = bankBuyPair({ card_id: 301, card_name: "Vehicle", season: 4, category: "U" }, "puppet1", 500, T0 + i * 30 * DAY);
    trades.push(pair.buy, pair.giftSell);
  }
  // Same pair shape but 8 days apart: outside the window, not a transfer.
  trades.push(
    trade({ buyer: "alpha", seller: "puppet1", price: 500, timestamp: T0 + 90 * DAY }),
    trade({ buyer: "puppet1", seller: "alpha", price: 0, timestamp: T0 + 98 * DAY })
  );
  const usage = analyzeCardUsage(trades);
  assert.equal(usage.transferPairs, 2);
  assert.equal(usage.transferMoved, 1000);
  assert.equal(usage.transferByPair.length, 1);
  assert.equal(usage.transferByPair[0].from, "alpha");
  assert.equal(usage.transferByPair[0].to, "puppet1");
  // The alpha/puppet bank buys are at a fixed price but are bank legs, so
  // alpha is not reported as backing the card.
  assert.equal(usage.backedBuyers.length, 0);
  // Both legs of each detected pair are returned for detail-row marking.
  assert.equal(usage.bankPaidRecords.length, 2);
  assert.equal(usage.bankGiftRecords.length, 2);
  assert.ok(usage.bankGiftRecords.every((r) => r.price === 0));
});

test("analyzeCardUsage: transfer matching follows puppetmaster groups", () => {
  const card = { card_id: 301, card_name: "Vehicle", season: 4, category: "U" };
  const trades = [
    trade({ ...card, buyer: "puppet_a", seller: "puppet_b", price: 300, timestamp: T0 }),
    // Gift from a different puppet of the same master, back the other way.
    trade({ ...card, buyer: "puppet_b2", seller: "puppet_a2", price: 0, timestamp: T0 + 3600 }),
  ];
  const masterOf = { puppet_a: "master", puppet_a2: "master", puppet_b: "bank", puppet_b2: "bank" };
  const usage = analyzeCardUsage(trades, (name) => masterOf[name] || name);
  assert.equal(usage.transferPairs, 1);
  assert.equal(usage.transferMoved, 300);
  // Without the resolver the names differ, so no pair is detected.
  assert.equal(analyzeCardUsage(trades).transferPairs, 0);
});

test("empty and invalid input yields no groups", () => {
  assert.deepEqual(groupTradesByCard([], []).groups, []);
  assert.deepEqual(groupTradesByCard([trade({ price: -1 })], [null]).groups, []);
  assert.equal(groupTradesByCard(null, undefined).totals.groups, 0);
});
