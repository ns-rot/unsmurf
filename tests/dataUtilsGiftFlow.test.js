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
  fetchData,
  fetchCardData,
  makeTradeRow,
  makeGiftRow,
  makeTradeRows,
  makeGiftRows,
  makeCardPaidRow,
  makeCardGiftPairRow,
  makeCardCell,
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

test("card cells prefix the name with a season chip carrying the numeral (known seasons only)", () => {
  const base = {
    buyer: "buyer_nation",
    seller: "seller_nation",
    card_id: 12345,
    season: 4,
    category: "L",
    price: 250,
    timestamp: 1700000000,
    card_name: "testlandia",
  };
  const row = makeTradeRow(base, "seller", "detailedReceived");
  const cardCellValue = row[1].value;
  assert.ok(cardCellValue.includes('class="season-chip bg-season-4"'), cardCellValue);
  assert.ok(cardCellValue.includes('aria-label="Season 4"'), cardCellValue);
  assert.ok(cardCellValue.includes('<span aria-hidden="true">4</span>'), cardCellValue);
  assert.ok(cardCellValue.includes("Testlandia"), cardCellValue);
  // Chip replaces the visible "S4" text; copy text stays plain "S4 ...".
  assert.ok(!cardCellValue.includes(">S4"), cardCellValue);
  assert.equal(row[1].copy, "S4 testlandia");

  const cell = makeCardCell({ cardId: 12345, cardName: "testlandia", season: 5, category: "UR" });
  assert.ok(cell.value.includes('class="season-chip bg-season-5"'), cell.value);
  assert.ok(cell.value.includes('aria-label="Season 5"'), cell.value);
  assert.equal(cell.copy, "S5 testlandia");

  // Seasons outside the palette fall back to plain "S<n>" text, not a wrong colour.
  const future = makeTradeRow({ ...base, season: 6 }, "seller", "detailedReceived");
  assert.ok(!future[1].value.includes("season-chip"), future[1].value);
  assert.ok(future[1].value.includes(">S6") && future[1].value.includes("Testlandia"), future[1].value);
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

test("fetchData/fetchCardData: Maki zero-result 500 is an empty result, other 500s are errors", async () => {
  const originalFetch = globalThis.fetch;
  const emptyBody = JSON.stringify({ error: "Cannot read properties of undefined (reading 'count')" });
  try {
    let calls = 0;
    globalThis.fetch = async (url) => {
      // Count only /api/trades calls; /api/tradestotal probes (endpoint
      // selection in makiEndpoint.js) also go through fetch now.
      if (String(url).includes("/api/trades?")) calls++;
      return { ok: false, status: 500, text: async () => emptyBody };
    };
    const empty = await fetchData("buyer", "empty_nation_alpha");
    assert.deepEqual(empty.trades, []);
    assert.equal(empty.error, null);
    assert.equal(typeof empty.cacheTime, "number");

    const again = await fetchData("buyer", "empty_nation_alpha");
    assert.equal(again.source, "cache-fresh", "empty result is persisted, not refetched every time");
    assert.equal(calls, 1);

    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      text: async () => JSON.stringify({ error: "database exploded" }),
    });
    const failed = await fetchData("buyer", "empty_nation_beta");
    assert.deepEqual(failed.trades, []);
    assert.equal(failed.cacheTime, null);
    assert.ok(failed.error instanceof Error, "unrelated 500 still surfaces as an error");

    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      text: async () => emptyBody,
    });
    const cardEmpty = await fetchCardData("999999998", "4");
    assert.deepEqual(cardEmpty.trades, []);
    assert.equal(cardEmpty.error, null);
    assert.equal(typeof cardEmpty.cacheTime, "number");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("fetchCardData: full fetch bounds sincetime to season start (minus buffer); unknown seasons unbound", async () => {
  const originalFetch = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return { ok: true, status: 200, json: async () => ({ trades: [] }), text: async () => '{"trades":[]}' };
  };
  try {
    await fetchCardData("777000001", "4");
    // Filter out /api/tradestotal probes (endpoint selection), which may
    // or may not fire depending on probe freshness.
    const season4Urls = urls.filter((u) => u.includes("/api/trades?"));
    assert.equal(season4Urls.length, 1);
    // Season 4 release 2024-12-30 minus 7d buffer = 2024-12-23.
    assert.ok(season4Urls[0].includes("sincetime=2024-12-23"), season4Urls[0]);

    urls.length = 0;
    await fetchCardData("777000002", "99");
    const unknownUrls = urls.filter((u) => u.includes("/api/trades?"));
    assert.equal(unknownUrls.length, 1);
    assert.ok(!unknownUrls[0].includes("sincetime="), `unknown season must not be bounded: ${unknownUrls[0]}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
