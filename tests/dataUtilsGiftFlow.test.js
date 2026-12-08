import test from "node:test";
import assert from "node:assert/strict";

// dataUtils' module chain touches localStorage at import time (settings
// store); stub it before importing.
const backing = new Map();
globalThis.localStorage = {
  getItem: (k) => (backing.has(k) ? backing.get(k) : null),
  setItem: (k, v) => backing.set(k, String(v)),
  removeItem: (k) => backing.delete(k),
};
globalThis.window = { matchMedia: () => ({ matches: false }) };
const {
  buildGiftFlow,
  makeTradeRow,
  makeGiftRow,
  makeTradeRows,
  makeGiftRows,
  makeCardPaidRow,
  makeCardGiftPairRow,
  makeCardPaidRows,
  makeCardGiftPairRows,
  tradeSearchText,
  cardTradeSearchText,
} = await import("../src/dataUtils.js");

function rec(seller, buyer, price, timestamp = 100) {
  return { seller, buyer, price, timestamp, card_id: 1, season: 4, category: "c", card_name: "card" };
}

test("buildGiftFlow: small case groups, totals, edges, intraTotal; matrix omitted", () => {
  const records = [
    rec("alice", "bob", 0, 300),
    rec("alice", "bob", 0, 200),
    rec("bob", "alice", 0, 100),
    rec("alice", "alice", 50, 400), // paid: excluded in gifts mode
    rec("carol", "carol", 0, 500), // intra-group gift
  ];
  const flow = buildGiftFlow(records, "gifts");
  assert.equal(flow.matrix, null);
  assert.deepEqual(flow.groups, ["alice", "bob", "carol"]);
  assert.equal(flow.totals.total, 4);
  assert.equal(flow.intraTotal, 1);
  const byEdge = Object.fromEntries(flow.edges.map((e) => [`${e.from}->${e.to}`, e.count]));
  assert.deepEqual(byEdge, { "alice->bob": 2, "bob->alice": 1, "carol->carol": 1 });
  const ai = flow.groups.indexOf("alice");
  assert.equal(flow.totals.sent[ai], 2);
  assert.equal(flow.totals.received[ai], 1);

  const trades = buildGiftFlow(records, "trades");
  assert.equal(trades.totals.total, 1);
  assert.equal(trades.intraTotal, 1);
});

test("single-row builders match plural builders exactly", () => {
  const paid = {
    buyer: "buyer_nation",
    seller: "seller_nation",
    card_id: 12345,
    season: 4,
    category: "L",
    price: 250,
    timestamp: 1700000000,
    card_name: "testlandia",
  };
  const gift = { ...paid, price: 0, timestamp: 1700001000 };
  assert.deepEqual(makeTradeRows([paid, gift], "seller", "detailedReceived"), [makeTradeRow(paid, "seller", "detailedReceived")]);
  assert.deepEqual(makeGiftRows([paid, gift], "buyer", "detailedSent"), [makeGiftRow(gift, "buyer", "detailedSent")]);
  assert.deepEqual(makeCardPaidRows([paid, gift], "detailedReceived", null, false), [
    makeCardPaidRow(paid, "detailedReceived", null, false),
  ]);
  assert.deepEqual(makeCardGiftPairRows([paid, gift], "detailedReceived", null), [
    makeCardGiftPairRow(gift, "detailedReceived", null),
  ]);
  assert.deepEqual(makeCardPaidRows([paid], "detailedReceived", null, true), [
    makeCardPaidRow(paid, "detailedReceived", null, true),
  ]);
});

test("search text helpers include partner, card, price and date without HTML", () => {
  const record = {
    buyer: "buyer_nation",
    seller: "seller_nation",
    card_id: 12345,
    season: 4,
    category: "L",
    price: 250,
    timestamp: 1700000000,
    card_name: "testlandia",
  };
  const nationDoc = tradeSearchText(record, "seller");
  assert.ok(nationDoc.includes("seller_nation"), nationDoc);
  assert.ok(nationDoc.includes("testlandia"), nationDoc);
  assert.ok(nationDoc.includes("S4"), nationDoc);
  assert.ok(!nationDoc.includes("<"), nationDoc);
  const cardDoc = cardTradeSearchText(record, null);
  assert.ok(cardDoc.includes("buyer_nation") && cardDoc.includes("seller_nation"), cardDoc);
  assert.ok(!cardDoc.includes("<"), cardDoc);
});

test("buildGiftFlow: giant distinct-partner set stays sparse and fast (regression)", () => {
  // The previous implementation allocated a dense groups x groups matrix;
  // at 60k distinct partners that is 3.6B cells and OOM-crashes the tab.
  const N = 60000;
  const records = new Array(N);
  for (let i = 0; i < N; i++) records[i] = rec(`seller_${i}`, "giant_nation", 0, 1000 + i);
  const start = performance.now();
  const flow = buildGiftFlow(records, "gifts");
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 3000, `buildGiftFlow took ${Math.round(elapsed)}ms`);
  assert.equal(flow.matrix, null);
  assert.equal(flow.groups.length, N + 1);
  assert.equal(flow.edges.length, N);
  assert.equal(flow.totals.total, N);
  assert.equal(flow.intraTotal, 0);
});
