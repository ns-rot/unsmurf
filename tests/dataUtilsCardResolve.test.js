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
const { resolveCardId, resolveCardSeason, fetchCardSeasons, fetchRandomCardData } = await import("../src/dataUtils.js");

// Nagi payloads are memoized per name/id for the process, so every case
// below uses a distinct nation/id and installs its own fetch handler.
let handler = null;
const requestedUrls = [];
globalThis.fetch = async (url) => {
  requestedUrls.push(String(url));
  return handler(String(url));
};

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

// Seasons 1-4 payload with a distinct cardid per entry, so tests can tell
// whether the matching entry or the newest entry supplied the id.
function payload124(baseId, seasons = [4, 3, 2, 1]) {
  return {
    name: "Whatever",
    seasons: seasons.map((season) => ({ cardid: baseId + season, season, category: "common" })),
    flags: [],
  };
}

test("resolveCardId redirects an unavailable requested season to the newest valid season", async () => {
  handler = () => jsonResponse(200, payload124(924100));
  // Requested S5 is not in this catalog (S1-4): redirect to the newest
  // valid entry (S4, id 924104 with per-entry test ids).
  assert.deepEqual(await resolveCardId("Alpha Five", "5"), { id: "924104", season: "4" });
  // Only the base payload is fetched — no doomed /season/5 round trip.
  assert.deepEqual(requestedUrls, ["https://nagi.rotenaple.com/api/card/alpha_five"]);
  requestedUrls.length = 0;
});

test("resolveCardId redirects a skipped requested season to the newest valid season", async () => {
  handler = () => jsonResponse(200, payload124(3028100, [4, 3, 2]));
  assert.deepEqual(await resolveCardId("Beta Skipped", "1"), { id: "3028104", season: "4" });
});

test("resolveCardId returns the matching entry for a catalogued season", async () => {
  handler = () => jsonResponse(200, payload124(777100));
  assert.deepEqual(await resolveCardId("Gamma Match", "3"), { id: "777103", season: "3" });
});

test("resolveCardId/resolveCardSeason return Season 5 when it is catalogued", async () => {
  handler = () => jsonResponse(200, payload124(606100, [5, 4, 3, 2, 1]));
  assert.deepEqual(await resolveCardId("Eta Five", "5"), { id: "606105", season: "5" });
  assert.deepEqual(await resolveCardSeason("606105", "5"), { id: "606105", season: "5" });
  assert.deepEqual(await resolveCardSeason("606105", ""), { id: "606105", season: "5" });
});

test("resolveCardId with blank season resolves to the newest valid season", async () => {
  handler = () => jsonResponse(200, payload124(555100));
  assert.deepEqual(await resolveCardId("Delta Blank"), { id: "555104", season: "4" });
});

test("resolveCardId tolerates shuffled payload order and 404s to null", async () => {
  handler = () => jsonResponse(200, payload124(888100, [2, 4, 1, 3]));
  assert.deepEqual(await resolveCardId("Epsilon Shuffled", "5"), { id: "888104", season: "4" });

  handler = () => jsonResponse(404, { error: "No such card" });
  assert.equal(await resolveCardId("Zeta Missing", "5"), null);
});

test("resolveCardSeason validates requested and blank seasons against the catalog", async () => {
  handler = () => jsonResponse(200, payload124(424200));
  assert.deepEqual(await resolveCardSeason("4242000", "5"), { id: "424204", season: "4" });
  assert.deepEqual(await resolveCardSeason("4242000", "2"), { id: "424202", season: "2" });
  assert.deepEqual(await resolveCardSeason("4242000", ""), { id: "424204", season: "4" });

  handler = () => jsonResponse(404, { error: "No such card" });
  assert.equal(await resolveCardSeason("9898989", "5"), null);
});

test("fetchCardSeasons only returns Nagi-hosted thumbs, never NS assets", async () => {
  handler = () => jsonResponse(200, {
    name: "Thumbtestia",
    flags: [{ image: "/flags/abc123.png" }, { image: "/flags/xyz789.svg" }],
    seasons: [
      { season: 4, cardid: 555000111, flag: 0, category: "rare" },
      { season: 3, cardid: 555000111, flag: 1, category: "rare" },
      // Flag not linked yet (index out of range): must NOT fall back to the
      // NS-hosted full card image — loading it would burn NationStates'
      // per-client request budget on every switcher render.
      { season: 5, cardid: 555000111, flag: 9, category: "epic", ns_url: "https://www.nationstates.net/images/cards/s5/uploads/thumbtestia__1.png" },
    ],
  });
  const result = await fetchCardSeasons("555000111");
  assert.equal(result.name, "Thumbtestia");
  assert.deepEqual(result.seasons.map((s) => [s.season, s.thumbUrl, s.thumbFallbackUrl]), [
    ["3", "https://nagi.rotenaple.com/flags/xyz789.svg", ""],
    ["4", "https://nagi.rotenaple.com/thumbs/abc123.avif?v=1", "https://nagi.rotenaple.com/flags/abc123.png"],
    ["5", "", ""],
  ]);
  assert.ok(!JSON.stringify(result).includes("nationstates.net"), JSON.stringify(result));

  // S5 entries whose flag already points at a generated thumbnail
  // (/thumbs/s5c-<hash>.png) are used as-is, not rebuilt as /flags/ avifs.
  handler = () => jsonResponse(200, {
    name: "Thumbtestia",
    flags: [{ image: "/thumbs/s5c-zzz999.png" }],
    seasons: [{ season: 5, cardid: 555000222, flag: 0, category: "epic" }],
  });
  const s5 = await fetchCardSeasons("555000222");
  assert.deepEqual(s5.seasons.map((s) => [s.season, s.thumbUrl, s.thumbFallbackUrl]), [
    ["5", "https://nagi.rotenaple.com/thumbs/s5c-zzz999.png", ""],
  ]);
});

test("fetchRandomCardData falls back to Season 4 when the picked season 404s (pre-dump)", async () => {
  const realRandom = Math.random;
  Math.random = () => 0; // pickRandomSeason() → 5 (90% bucket)
  const seasonsTried = [];
  handler = (url) => {
    const season = new URL(url).searchParams.get("season");
    seasonsTried.push(season);
    if (season !== "4") {
      return { ok: false, status: 404, text: async () => "Card not found" };
    }
    const data = {
      card: { cardid: 42, season: 4, name: "Fallbackia" },
      seasons: [{ season: 4, cardid: 42, thumb_url: "/thumbs/fallbackia.avif", rarity: "common" }],
    };
    return {
      ok: true,
      status: 200,
      text: async () => `<html><script id="card-data">${JSON.stringify(data)}</script></html>`,
    };
  };
  try {
    const result = await fetchRandomCardData();
    assert.equal(result.card.name, "Fallbackia");
    assert.deepEqual(result.seasons.map((s) => s.season), ["4"]);
    assert.deepEqual(seasonsTried, ["5", "4"]);
  } finally {
    Math.random = realRandom;
  }
});
