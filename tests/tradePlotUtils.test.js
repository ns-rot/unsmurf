import test from "node:test";
import assert from "node:assert/strict";
import {
  RANGE_STEPS,
  PERIOD_LADDER,
  normalizeRarity,
  getRarityPalette,
  getDefaultRangePreset,
  isRangePresetEnabled,
  getRangeWindow,
  stepTimeWindow,
  computePinchTimeWindow,
  getTradesTimestampExtent,
  resolveAutoPeriod,
  getPriceBinsPerDecade,
  getVisiblePaidPriceBounds,
  prepareNationTrades,
  getLocalTimeBucket,
  aggregatePanelData,
  computeDotRadius,
  computeGiftDotRadius,
  maxBucketCount,
  dotLegendCounts,
  chordOrderCost,
  optimizeChordOrder,
  computeBankDotRadius,
  computeBankDotAlpha,
  computeDotAlpha,
  smoothVolumeValueSeries,
  buildVolumeValueSeries,
  mapMetricToY,
  findSeriesPointAtTs,
  createXScale,
  createPaidYScale,
  formatCompactPrice,
  niceCeil,
  formatPeriodUnit,
  formatRelativeDuration,
  formatTimeRange,
  formatTimeRangeNumeric,
  timeRangeLabelWidthCh,
  findHoveredBucket,
  getSeasonReleaseMarkers,
  getSeasonReleaseTs,
  getAllRangeWindow,
  pickRandomSeason,
  RANDOM_SEASON_WEIGHTS,
  LATEST_SEASON,
  SEASON_COLORS,
  buildRollingAverage,
  interpolateRollingAverageAt,
  findRollingAverageAt,
  getRollingAverageBounds,
  roundMarketValue,
  roundAvg,
} from "../src/tradePlotUtils.js";

function makeTrade(overrides = {}) {
  return {
    buyer: "alpha",
    seller: "beta",
    card_id: 101,
    card_name: "Test Card",
    season: 3,
    category: "c",
    price: 1.0,
    timestamp: 1700000000,
    ...overrides,
  };
}

test("normalizeRarity maps known codes case-insensitively and defaults unknown to C", () => {
  assert.equal(normalizeRarity("l"), "L");
  assert.equal(normalizeRarity(" UR "), "UR");
  assert.equal(normalizeRarity("unknown"), "C");
  assert.equal(normalizeRarity(null), "C");
});

test("getRarityPalette honors redEpics, rainbowLegs, dark, and midnight modes", () => {
  const light = getRarityPalette(false, false, { redEpics: true, rainbowLegs: true });
  const lightOrange = getRarityPalette(false, false, { redEpics: false, rainbowLegs: false });
  const midnight = getRarityPalette(true, true, { redEpics: true, rainbowLegs: true });

  assert.notEqual(light.colors.E, lightOrange.colors.E);
  assert.equal(light.isRainbowLegendary, true);
  assert.equal(lightOrange.isRainbowLegendary, false);
  assert.equal(midnight.colors.U, "#00E676");
  assert.ok(midnight.rainbowStops.length >= 6);
});

test("getSeasonReleaseMarkers returns subsequent season releases plus the Season 1 regular-cards mark", () => {
  const utcTs = (y, m, d) => Math.floor(Date.UTC(y, m, d) / 1000);
  const labelsAndDates = (markers) =>
    markers.map((m) => {
      const date = new Date(m.ts * 1000);
      return [
        m.label,
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate(),
        date.getUTCHours(),
      ];
    });

  // A Season 2 card gets its own season start (28 Nov 2019) plus Season 3
  // (12 Nov 2022), Season 4 (31 Dec 2024), and Season 5 (12 Dec 2026), all UTC.
  const s2 = getSeasonReleaseMarkers(2);
  assert.deepEqual(labelsAndDates(s2), [
    ["Season 2", 2019, 10, 28, 0],
    ["Season 3", 2022, 10, 12, 0],
    ["Season 4", 2024, 11, 31, 0],
    ["Season 5", 2026, 11, 12, 0],
  ]);
  assert.deepEqual(
    s2.map((m) => m.ts),
    [
      utcTs(2019, 10, 28),
      utcTs(2022, 10, 12),
      utcTs(2024, 11, 31),
      utcTs(2026, 11, 12),
    ]
  );
  assert.deepEqual(getSeasonReleaseMarkers("2"), getSeasonReleaseMarkers(2));

  // Season 1 gets its own start (1 Apr 2018), the 21 Dec 2018 regular-cards
  // mark, and every later season, in chronological order.
  const s1 = getSeasonReleaseMarkers(1);
  assert.deepEqual(s1.map((m) => m.label), ["Season 1", "Cards regular", "Season 2", "Season 3", "Season 4", "Season 5"]);
  assert.deepEqual(labelsAndDates(s1), [
    ["Season 1", 2018, 3, 1, 0],
    ["Cards regular", 2018, 11, 21, 0],
    ["Season 2", 2019, 10, 28, 0],
    ["Season 3", 2022, 10, 12, 0],
    ["Season 4", 2024, 11, 31, 0],
    ["Season 5", 2026, 11, 12, 0],
  ]);
  assert.deepEqual(
    s1.map((m) => m.ts),
    [
      utcTs(2018, 3, 1),
      utcTs(2018, 11, 21),
      utcTs(2019, 10, 28),
      utcTs(2022, 10, 12),
      utcTs(2024, 11, 31),
      utcTs(2026, 11, 12),
    ]
  );

  assert.deepEqual(getSeasonReleaseMarkers(3).map((m) => m.label), ["Season 3", "Season 4", "Season 5"]);
  assert.deepEqual(getSeasonReleaseMarkers(4).map((m) => m.label), ["Season 4", "Season 5"]);
  assert.deepEqual(getSeasonReleaseMarkers(5).map((m) => m.label), ["Season 5"]);

  assert.deepEqual(getSeasonReleaseMarkers(6), []);
  assert.deepEqual(getSeasonReleaseMarkers(""), []);
  assert.deepEqual(getSeasonReleaseMarkers(null), []);
  assert.deepEqual(getSeasonReleaseMarkers("abc"), []);
  assert.deepEqual(getSeasonReleaseMarkers(0), []);
});

test("getSeasonReleaseTs and getAllRangeWindow span from season release to present", () => {
  const utcTs = (y, m, d) => Math.floor(Date.UTC(y, m, d) / 1000);
  assert.equal(getSeasonReleaseTs(1), utcTs(2018, 3, 1));
  assert.equal(getSeasonReleaseTs(2), utcTs(2019, 10, 28));
  assert.equal(getSeasonReleaseTs("3"), utcTs(2022, 10, 12));
  assert.equal(getSeasonReleaseTs(4), utcTs(2024, 11, 31));
  assert.equal(getSeasonReleaseTs(5), utcTs(2026, 11, 12));
  assert.equal(getSeasonReleaseTs("5"), utcTs(2026, 11, 12));
  assert.equal(getSeasonReleaseTs(6), null);
  assert.equal(getSeasonReleaseTs(""), null);
  assert.equal(getSeasonReleaseTs(null), null);

  const now = utcTs(2026, 5, 15);
  assert.deepEqual(getAllRangeWindow(2, now), [utcTs(2019, 10, 28), now]);
  assert.deepEqual(getAllRangeWindow("1", now), [utcTs(2018, 3, 1), now]);
  // Unknown season, or a present at/before the release, falls back to null.
  assert.equal(getAllRangeWindow(9, now), null);
  assert.equal(getAllRangeWindow("", now), null);
  assert.equal(getAllRangeWindow(2, utcTs(2019, 10, 28)), null);
  assert.equal(getAllRangeWindow(2, NaN), null);
});

test("SEASON_COLORS derives from Nagi's --season-* hues, lightened for ≥10:1 black-ink contrast", () => {
  assert.deepEqual(SEASON_COLORS, {
    1: "#DEA5A5",
    2: "#92B8D9",
    3: "#C6B272",
    4: "#6DC67A",
    5: "#C4A9DD",
  });
  // Guard the adjustment: every fill must keep the chip's black numeral
  // at ≥10:1 — Nagi's exact values reach only 5.2–9.0:1, and 7:1 still
  // read muddy behind a small glyph on saturated fills.
  const luminance = (hex) => {
    const rgb = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  };
  for (const hex of Object.values(SEASON_COLORS)) {
    assert.ok((luminance(hex) + 0.05) / 0.05 >= 10, `${hex} vs black ink`);
  }
});

test("pickRandomSeason weights the current season (5) at 90% and Seasons 1-4 evenly", () => {
  assert.equal(LATEST_SEASON, 5);
  assert.ok(Math.abs(RANDOM_SEASON_WEIGHTS.reduce((a, w) => a + w.weight, 0) - 1) < 1e-9);
  assert.equal(RANDOM_SEASON_WEIGHTS[0].season, 5);
  assert.ok(Math.abs(RANDOM_SEASON_WEIGHTS[0].weight - 0.9) < 1e-12);
  assert.deepEqual(RANDOM_SEASON_WEIGHTS.slice(1).map((w) => w.season), [4, 1, 2, 3]);
  assert.ok(RANDOM_SEASON_WEIGHTS.slice(1).every((w) => Math.abs(w.weight - 0.025) < 1e-12));

  assert.equal(pickRandomSeason(0), 5);
  assert.equal(pickRandomSeason(0.899999), 5);
  assert.equal(pickRandomSeason(0.9), 4);
  assert.equal(pickRandomSeason(0.91), 4);
  assert.equal(pickRandomSeason(0.94), 1);
  assert.equal(pickRandomSeason(0.96), 2);
  assert.equal(pickRandomSeason(0.99), 3);
  assert.equal(pickRandomSeason(0.999999), 3);
  // Rolls at/after the total weight fall through to the last season.
  assert.equal(pickRandomSeason(1), 3);
});

test("interpolateRollingAverageAt/findRollingAverageAt are step lookups (NS revalues only at trades)", () => {
  const series = [
    { timeCenter: 100, avgPrice: 1 }, // junk-value segment
    { timeCenter: 200, avgPrice: 1 },
    { timeCenter: 300, avgPrice: 100 }, // first calculable average
    { timeCenter: 400, avgPrice: 100 },
  ];
  // Before the first point and after the last (carried to present), it clamps.
  assert.equal(interpolateRollingAverageAt(series, 0), 1);
  assert.equal(interpolateRollingAverageAt(series, 9999), 100);
  assert.equal(interpolateRollingAverageAt(series, 150), 1);
  assert.equal(interpolateRollingAverageAt(series, 300), 100);
  // Between points the value holds flat until the next trade point: no
  // interpolation on either scale, and no anticipating the jump at 300.
  assert.equal(interpolateRollingAverageAt(series, 250), 1);
  assert.equal(interpolateRollingAverageAt(series, 250, "linear"), 1);
  assert.equal(interpolateRollingAverageAt(series, 299), 1);
  assert.equal(findRollingAverageAt(series, 250), 1);
  assert.equal(findRollingAverageAt(series, 300), 100);
  assert.equal(interpolateRollingAverageAt([], 250), null);
  assert.equal(interpolateRollingAverageAt(series, NaN), null);
  assert.equal(findRollingAverageAt([], 250), null);
});

test("getRollingAverageBounds fits MV inside the visible window, including its starting value", () => {
  const series = [
    { timeCenter: 100, avgPrice: 1 },
    { timeCenter: 200, avgPrice: 36 },
    { timeCenter: 300, avgPrice: 11 },
    { timeCenter: 400, avgPrice: 500 },
  ];
  // Full window: everything counts.
  assert.deepEqual(getRollingAverageBounds(series), { min: 1, max: 500 });
  assert.deepEqual(getRollingAverageBounds(series, null, null), { min: 1, max: 500 });
  // Window 150-350: starting value (1, last point before 150) plus
  // in-window points 36 and 11; the t=400 spike is outside.
  assert.deepEqual(getRollingAverageBounds(series, 150, 350), { min: 1, max: 36 });
  // Window starting after the spike: start value is 11, spike at 400 excluded.
  assert.deepEqual(getRollingAverageBounds(series, 350, 450), { min: 11, max: 500 });
  assert.deepEqual(getRollingAverageBounds(series, 350, 399), { min: 11, max: 11 });
  // Before the first point: first in-window point applies.
  assert.deepEqual(getRollingAverageBounds(series, 0, 150), { min: 1, max: 1 });
  assert.deepEqual(getRollingAverageBounds([], 0, 150), { min: null, max: null });
  assert.deepEqual(getRollingAverageBounds([{ timeCenter: 1, avgPrice: NaN }]), { min: null, max: null });
});

test("roundMarketValue applies NS nice-number rounding", () => {
  assert.equal(roundMarketValue(351.25), 351);
  assert.equal(roundMarketValue(422.5), 423);
  assert.equal(roundMarketValue(73.75), 74);
  assert.equal(roundMarketValue(0.33), 0.35);
  assert.equal(roundMarketValue(0.115), 0.1);
  assert.equal(roundMarketValue(1.15), 1.15);
  assert.equal(roundMarketValue(NaN), null);
});

test("roundAvg rounds averages to tier-dependent steps", () => {
  const close = (a, b) => Math.abs(a - b) < 1e-9;
  assert.ok(close(roundAvg(62.6), 63)); // >= 50: nearest 1
  assert.ok(close(roundAvg(49.6), 49.5)); // >= 10: nearest 0.5
  assert.ok(close(roundAvg(12.34), 12.5));
  assert.ok(close(roundAvg(1.24), 1.2)); // >= 1: nearest 0.1
  assert.ok(close(roundAvg(0.53), 0.55)); // >= 0.5: nearest 0.05
  assert.ok(close(roundAvg(0.126), 0.13)); // < 0.5: nearest 0.01
  assert.ok(close(roundAvg(-62.6), -63));
  assert.equal(roundAvg(0), 0);
  // Junk values are already on their tier steps.
  for (const jv of [0.01, 0.05, 0.1, 0.2, 0.5, 1]) assert.ok(close(roundAvg(jv), jv));
  assert.equal(roundAvg(NaN), null);
  assert.equal(roundAvg(Infinity), null);
  assert.equal(roundAvg("62.6"), null);
});

test("buildRollingAverage carries the last value forward to extendToTs", () => {
  const records = [
    { timestamp: 1000, price: 10 },
    { timestamp: 2000, price: 20 },
    { timestamp: 3000, price: 30 },
    { timestamp: 4000, price: 40 },
  ];
  const plain = buildRollingAverage(records, 2);
  assert.ok(plain.length >= 2);
  assert.equal(plain[plain.length - 1].timeCenter, 4000);

  const extended = buildRollingAverage(records, 2, 240, 9000);
  assert.equal(extended.length, plain.length + 1);
  const last = extended[extended.length - 1];
  assert.equal(last.timeCenter, 9000);
  assert.equal(last.avgPrice, plain[plain.length - 1].avgPrice);
  assert.equal(last.count, plain[plain.length - 1].count);

  // No extension when extendToTs is not after the last trade.
  assert.deepEqual(buildRollingAverage(records, 2, 240, 4000), plain);
  assert.deepEqual(buildRollingAverage(records, 2, 240, 3999), plain);
  assert.deepEqual(buildRollingAverage(records, 2, 240, null), plain);
  assert.deepEqual(buildRollingAverage([], 20, 240, 9000), []);
  // Gifts (price 0) never seed the average.
  assert.deepEqual(buildRollingAverage([{ timestamp: 5000, price: 0 }], 20, 240, 9000), []);
});

test("buildRollingAverage mirrors NS MV: junk until 12 unique pairs (window 24), then median step series", () => {
  const junk = { c: 0.01, u: 0.05, r: 0.1, ur: 0.2, e: 0.5, l: 1 };
  const trades = (n, price, category, startTs = 100000) =>
    Array.from({ length: n }, (_, i) => ({
      timestamp: startTs + i * 1000,
      price,
      category,
      buyer: `b${i}`,
      seller: `s${i}`,
    }));

  // 30 unique-pair trades at price 100, window 24: flat at junk until the
  // 12th unique pair makes MV calculable, then flat at 100 (step points are
  // emitted only where the value changes).
  for (const [category, junkPrice] of Object.entries(junk)) {
    const out = buildRollingAverage(trades(30, 100, category), 24);
    assert.deepEqual(
      out.map((p) => ({ t: p.timeCenter, v: p.avgPrice, c: p.count })),
      [
        { t: 100000, v: junkPrice, c: 1 },
        { t: 111000, v: 100, c: 12 },
      ],
      category
    );
  }

  // Fewer than 12 unique pairs: never calculable, one junk point throughout.
  const few = buildRollingAverage(trades(4, 100, "l"), 24);
  assert.equal(few.length, 1);
  assert.equal(few[0].avgPrice, 1);

  // Missing/unknown category graphs at the common junk price.
  assert.equal(buildRollingAverage(trades(30, 100, undefined), 24)[0].avgPrice, 0.01);

  // Season launch before the first trade: a junk-value point is prepended
  // there so the flat segment starts at launch.
  const withLaunch = buildRollingAverage(trades(30, 100, "l"), 24, 240, null, 50000);
  assert.deepEqual(
    { t: withLaunch[0].timeCenter, v: withLaunch[0].avgPrice },
    { t: 50000, v: 1 }
  );
  assert.equal(withLaunch[1].timeCenter, 100000);

  // No prepend when launch is not before the first trade (or not given), and
  // none when calculable from the first trade (window of 1, threshold 1).
  assert.equal(buildRollingAverage(trades(30, 100, "l"), 24, 240, null, 100000).length, 2);
  assert.equal(buildRollingAverage(trades(30, 100, "l"), 24, 240, null, 200000).length, 2);
  assert.equal(buildRollingAverage(trades(30, 100, "l"), 1, 240, null, 50000).length, 1);
});

test("buildRollingAverage dedupes by directional pair at its latest price", () => {
  const t = (i, seller, buyer, price) => ({
    timestamp: 100000 + i * 1000,
    price,
    category: "l",
    seller,
    buyer,
  });
  // Window 4 (threshold 2). A repeat in the same direction updates that
  // pair's price without adding a pair; the reverse direction is a new pair.
  const out = buildRollingAverage(
    [
      t(0, "sa", "ba", 100), // 1 unique pair -> junk (l: 1)
      t(1, "sb", "bb", 100), // 2 pairs -> median 100
      t(2, "sa", "ba", 200), // repeat pair, price updates -> median(200,100)=150
      t(3, "ba", "sa", 100), // reverse direction = new pair -> median(100,200,100)=100
      t(4, "sb", "bb", 100), // repeat, median unchanged -> no new point
    ],
    4
  );
  assert.deepEqual(
    out.map((p) => p.avgPrice),
    [1, 100, 150, 100]
  );
  assert.deepEqual(
    out.map((p) => p.count),
    [1, 2, 2, 3]
  );
});

test("buildRollingAverage uses the median (not mean) over the trailing unique-pair window", () => {
  const t = (i, price, category = "c") => ({
    timestamp: 100000 + i * 1000,
    price,
    category,
    seller: `s${i}`,
    buyer: `b${i}`,
  });
  // Window 3 (threshold 2): after the 4th pair the oldest (price 1) is
  // evicted; median of [2,100,100] is 100 (median of all four would be 51).
  const evict = buildRollingAverage([t(0, 1), t(1, 2), t(2, 100), t(3, 100)], 3);
  assert.deepEqual(
    evict.map((p) => p.avgPrice),
    [0.01, 1.5, 2, 100]
  );
  // Outlier-resistant: median of [10,20,30,1000] is 25, not the mean 265.
  const outlier = buildRollingAverage([t(0, 10), t(1, 20), t(2, 30), t(3, 1000)], 4);
  assert.equal(outlier[outlier.length - 1].avgPrice, 25);
  // NS rounding of the median: (10+21)/2 = 15.5 -> 16.
  const rounded = buildRollingAverage([t(0, 10), t(1, 21)], 2);
  assert.equal(rounded[rounded.length - 1].avgPrice, 16);
});

test("buildRollingAverage ignores gifts and self-trades (they never seed MV)", () => {
  const base = { category: "l" };
  const records = [
    { ...base, timestamp: 90000, price: 0, seller: "sg", buyer: "bg" },
    { ...base, timestamp: 95000, price: 500, seller: "self", buyer: "self" },
    ...Array.from({ length: 12 }, (_, i) => ({
      ...base,
      timestamp: 100000 + i * 1000,
      price: 100,
      seller: `s${i}`,
      buyer: `b${i}`,
    })),
  ];
  const out = buildRollingAverage(records, 24);
  assert.equal(out[0].timeCenter, 100000); // first paid, non-self trade
  assert.equal(out[1].timeCenter, 111000);
  assert.equal(out[1].avgPrice, 100);
});

test("NS time range helpers pick default, enforce span enablement, and anchor windows", () => {
  assert.deepEqual(
    RANGE_STEPS.map((s) => s.id),
    ["28d", "3m", "1y", "all"]
  );

  const maxTs = 1750000000;
  const shortMin = maxTs - 10 * 86400;
  assert.equal(getDefaultRangePreset(shortMin, maxTs), "all");
  assert.equal(isRangePresetEnabled("28d", shortMin, maxTs), false);
  assert.equal(isRangePresetEnabled("all", shortMin, maxTs), true);
  assert.equal(getRangeWindow("all", shortMin, maxTs), null);

  const medMin = maxTs - 120 * 86400;
  assert.equal(getDefaultRangePreset(medMin, maxTs), "28d");
  assert.equal(isRangePresetEnabled("28d", medMin, maxTs), true);
  assert.equal(isRangePresetEnabled("3m", medMin, maxTs), true);
  assert.equal(isRangePresetEnabled("1y", medMin, maxTs), false);
  assert.deepEqual(getRangeWindow("28d", medMin, maxTs), [maxTs - 28 * 86400, maxTs]);
  assert.deepEqual(getRangeWindow("3m", medMin, maxTs), [maxTs - 90 * 86400, maxTs]);

  // Explicit anchorEndTs shifts preset window backward and clamps cleanly
  const shiftedEnd = maxTs - 40 * 86400;
  assert.deepEqual(getRangeWindow("28d", medMin, maxTs, shiftedEnd), [shiftedEnd - 28 * 86400, shiftedEnd]);
  assert.deepEqual(getRangeWindow("28d", medMin, maxTs, medMin + 5 * 86400), [medMin, medMin + 28 * 86400]);
  assert.deepEqual(getRangeWindow("28d", medMin, maxTs, maxTs + 10 * 86400), [maxTs - 28 * 86400, maxTs]);
});

test("stepTimeWindow steps preset and custom windows across history and clamps at bounds", () => {
  const minTs = 1700000000;
  const day = 86400;
  const maxTs = minTs + 70 * day;
  const span = 28 * day;

  // Step older from latest 28D window -> exact 28D shift
  const w1 = stepTimeWindow([maxTs - span, maxTs], -1, minTs, maxTs);
  assert.deepEqual(w1, [maxTs - 2 * span, maxTs - span]);

  // Step older again -> clamps at minTs while preserving exact 28D span
  const w2 = stepTimeWindow(w1, -1, minTs, maxTs);
  assert.deepEqual(w2, [minTs, minTs + span]);

  // At oldest bound -> returns null
  assert.equal(stepTimeWindow(w2, -1, minTs, maxTs), null);

  // Step newer back toward maxTs and clamp preserving exact span
  const w3 = stepTimeWindow(w2, 1, minTs, maxTs);
  assert.deepEqual(w3, [minTs + span, minTs + 2 * span]);
  const w4 = stepTimeWindow(w3, 1, minTs, maxTs);
  assert.deepEqual(w4, [maxTs - span, maxTs]);
  assert.equal(stepTimeWindow(w4, 1, minTs, maxTs), null);

  // Custom non-preset window also steps preserving span
  const custom = [minTs + 12 * day, minTs + 22 * day];
  assert.deepEqual(stepTimeWindow(custom, -1, minTs, maxTs), [minTs + 2 * day, minTs + 12 * day]);
  assert.deepEqual(stepTimeWindow(custom, 1, minTs, maxTs), [minTs + 22 * day, minTs + 32 * day]);

  // Full span / invalid inputs return null
  assert.equal(stepTimeWindow([minTs, maxTs], -1, minTs, maxTs), null);
  assert.equal(stepTimeWindow(null, -1, minTs, maxTs), null);
  assert.equal(stepTimeWindow(custom, 0, minTs, maxTs), null);
  assert.equal(stepTimeWindow(custom, -1, minTs, minTs), null);
});

test("computePinchTimeWindow zooms around anchor midpoint, pans with two fingers, and clamps safely", () => {
  const minTs = 1700000000;
  const maxTs = minTs + 100000;
  const plotLeft = 50;
  const plotRight = 450; // width = 400

  // Zoom in 2x centered at plot midpoint (x = 250) on full window
  const zoomInCenter = computePinchTimeWindow({
    initStart: minTs,
    initEnd: maxTs,
    minTs,
    maxTs,
    plotLeft,
    plotRight,
    initDist: 100,
    initMidX: 250,
    currDist: 200,
    currMidX: 250,
  });
  assert.ok(zoomInCenter);
  assert.equal(zoomInCenter.isFullExtent, false);
  assert.deepEqual(zoomInCenter.window, [minTs + 25000, minTs + 75000]);

  // Zoom in 2x anchored at 25% of plot width (x = 150 -> anchorTs = minTs + 25000)
  const zoomInOffCenter = computePinchTimeWindow({
    initStart: minTs,
    initEnd: maxTs,
    minTs,
    maxTs,
    plotLeft,
    plotRight,
    initDist: 100,
    initMidX: 150,
    currDist: 200,
    currMidX: 150,
  });
  assert.deepEqual(zoomInOffCenter.window, [minTs + 12500, minTs + 62500]);

  // Zoom out wider than current 28% sub-window -> reaches full [minTs, maxTs] and flags isFullExtent
  const zoomOutToFull = computePinchTimeWindow({
    initStart: minTs + 30000,
    initEnd: minTs + 58000,
    minTs,
    maxTs,
    plotLeft,
    plotRight,
    initDist: 200,
    initMidX: 250,
    currDist: 50,
    currMidX: 250,
  });
  assert.equal(zoomOutToFull.isFullExtent, true);
  assert.deepEqual(zoomOutToFull.window, [minTs, maxTs]);

  // Two-finger horizontal pan right (currMidX > initMidX) shifts window earlier (natural map drag)
  const panRight = computePinchTimeWindow({
    initStart: minTs + 40000,
    initEnd: minTs + 60000,
    minTs,
    maxTs,
    plotLeft,
    plotRight,
    initDist: 120,
    initMidX: 200,
    currDist: 120,
    currMidX: 240, // +40px = +10% of 20000s span = 2000s earlier
  });
  assert.deepEqual(panRight.window, [minTs + 38000, minTs + 58000]);

  // Clamp pan at lower bound while keeping window span intact
  const panClampLeft = computePinchTimeWindow({
    initStart: minTs + 1000,
    initEnd: minTs + 21000,
    minTs,
    maxTs,
    plotLeft,
    plotRight,
    initDist: 120,
    initMidX: 200,
    currDist: 120,
    currMidX: 360,
  });
  assert.deepEqual(panClampLeft.window, [minTs, minTs + 20000]);

  // Minimum 60-second floor + safe tiny initDist floor
  const minFloor = computePinchTimeWindow({
    initStart: minTs + 5000,
    initEnd: minTs + 5500,
    minTs,
    maxTs,
    plotLeft,
    plotRight,
    initDist: 2,
    initMidX: 250,
    currDist: 500,
    currMidX: 250,
  });
  assert.equal(Math.round(minFloor.window[1] - minFloor.window[0]), 60);

  // Invalid inputs return null
  assert.equal(computePinchTimeWindow(null), null);
  assert.equal(
    computePinchTimeWindow({
      initStart: minTs,
      initEnd: minTs,
      minTs,
      maxTs,
      plotLeft,
      plotRight,
      initDist: 100,
      initMidX: 250,
      currDist: 200,
      currMidX: 250,
    }),
    null
  );
  assert.equal(
    computePinchTimeWindow({
      initStart: minTs,
      initEnd: maxTs,
      minTs,
      maxTs,
      plotLeft: 200,
      plotRight: 200,
      initDist: 100,
      initMidX: 200,
      currDist: 200,
      currMidX: 200,
    }),
    null
  );
});

test("getTradesTimestampExtent handles empty, invalid, single-sided inputs and matches prepareNationTrades", () => {
  assert.deepEqual(getTradesTimestampExtent([], []), { minTs: null, maxTs: null });
  assert.deepEqual(getTradesTimestampExtent(null, undefined), { minTs: null, maxTs: null });
  assert.deepEqual(
    getTradesTimestampExtent(
      [
        { timestamp: 0, price: 1 },
        { timestamp: -10, price: 1 },
        { timestamp: 1700000000, price: -1 },
        { timestamp: "1700000000", price: 1 },
        null,
      ],
      []
    ),
    { minTs: null, maxTs: null }
  );

  const singleBuy = [makeTrade({ timestamp: 1700000100, price: 0 })];
  assert.deepEqual(getTradesTimestampExtent(singleBuy, []), { minTs: 1700000100, maxTs: 1700000100 });

  const singleSell = [makeTrade({ timestamp: 1700000500, price: 5 })];
  assert.deepEqual(getTradesTimestampExtent([], singleSell), { minTs: 1700000500, maxTs: 1700000500 });

  const buys = [
    makeTrade({ timestamp: 1700000200, price: 1 }),
    { timestamp: 1600000000, price: -5 },
    makeTrade({ timestamp: 1700000900, price: 0 }),
  ];
  const sells = [
    makeTrade({ timestamp: 1700000050, price: 2 }),
    { timestamp: NaN, price: 1 },
  ];
  const extent = getTradesTimestampExtent(buys, sells);
  const prepared = prepareNationTrades(buys, sells);
  assert.deepEqual(extent, { minTs: 1700000050, maxTs: 1700000900 });
  assert.equal(extent.minTs, prepared.minTs);
  assert.equal(extent.maxTs, prepared.maxTs);
});

test("resolveAutoPeriod scales smoothly across 15 intervals keeping ~30-120 buckets", () => {
  assert.equal(PERIOD_LADDER.length, 15);

  const spans = [
    [60, "1s"],
    [300, "10s"],
    [1800, "1m"],
    [8 * 3600, "5m"],
    [24 * 3600, "30m"],
    [3 * 86400, "1h"],
    [7 * 86400, "3h"],
    [14 * 86400, "6h"],
    [28 * 86400, "12h"],
    [60 * 86400, "1d"],
    [90 * 86400, "2d"],
    [365 * 86400, "1w"],
    [730 * 86400, "2w"],
    [6 * 365 * 86400, "1mo"],
  ];

  const secById = Object.fromEntries(PERIOD_LADDER.map((p) => [p.id, p.sec]));
  for (const [spanSec, expectedId] of spans) {
    const id = resolveAutoPeriod(spanSec);
    assert.equal(id, expectedId, `span=${spanSec}s`);
    const estBuckets = spanSec / secById[id];
    assert.ok(estBuckets >= 25 && estBuckets <= 125, `span=${spanSec}s -> ${estBuckets} buckets`);
  }

  assert.equal(getPriceBinsPerDecade("1s"), 24);
  assert.equal(getPriceBinsPerDecade("10s"), 24);
  assert.equal(getPriceBinsPerDecade("1m"), 24);
  assert.equal(getPriceBinsPerDecade("15m"), 12);
  assert.equal(getPriceBinsPerDecade("1h"), 12);
  assert.equal(getPriceBinsPerDecade("12h"), 8);
  assert.equal(getPriceBinsPerDecade("1d"), 6);
  assert.equal(getPriceBinsPerDecade("2d"), 6);
  assert.equal(getPriceBinsPerDecade("1w"), 4);
  assert.equal(getPriceBinsPerDecade("1mo"), 4);
});

test("getLocalTimeBucket and buildVolumeValueSeries stay contiguous across all 15 step types", () => {
  const ts = 1715515205;
  for (const step of PERIOD_LADDER) {
    const cache = new Map();
    const b1 = getLocalTimeBucket(ts, step.id, cache);
    const b2 = getLocalTimeBucket(ts, step.id, cache);
    assert.equal(b1.index, b2.index, `cache mismatch for ${step.id}`);
    assert.ok(ts >= b1.startSec && ts < b1.endSec, `bounds mismatch for ${step.id}`);

    const series = buildVolumeValueSeries([], step.id, ts, ts + step.sec * 4);
    assert.ok(series.length >= 4 && series.length <= 6, `series len=${series.length} for ${step.id}`);
    for (let i = 1; i < series.length; i++) {
      assert.equal(series[i].timeStart, series[i - 1].timeEnd, `gap in ${step.id}`);
    }
  }
});

test("createXScale formats sub-minute and sub-hour clock ticks cleanly", () => {
  const t0 = 1715515200;
  const xSec = createXScale(t0, t0 + 120, 44, 500);
  assert.ok(xSec.ticks.length >= 2);
  assert.match(xSec.ticks[0].label, /^\d{2}:\d{2}:\d{2}$/);

  const xMin = createXScale(t0, t0 + 3600, 44, 500);
  assert.ok(xMin.ticks.length >= 2);
  assert.match(xMin.ticks[0].label, /^\d{2}:\d{2}$/);
});

test("prepareNationTrades separates incoming and outgoing bank transfers cleanly", () => {
  const t0 = 1700000000;
  const masterMap = {
    puppet_a: "master_one",
    puppet_b: "master_one",
  };
  const resolveMaster = (name) => masterMap[name] || name;

  const buys = [
    makeTrade({ buyer: "me", seller: "banker_1", card_id: 500, season: 3, category: "c", price: 0, timestamp: t0 + 60 }),
    makeTrade({ buyer: "me", seller: "puppet_b", card_id: 501, season: 3, category: "c", price: 0, timestamp: t0 + 120 }),
    makeTrade({ buyer: "me", seller: "receiver_1", card_id: 600, season: 3, category: "c", price: 10, timestamp: t0 + 300 }),
    makeTrade({ buyer: "me", seller: "market_seller", card_id: 700, season: 3, category: "l", price: 25, timestamp: t0 + 500 }),
    makeTrade({ buyer: "me", seller: "friend_1", card_id: 701, season: 3, category: "u", price: 0, timestamp: t0 + 510 }),
    makeTrade({ buyer: "me", seller: "late_partner", card_id: 800, season: 3, category: "c", price: 0, timestamp: t0 + 9 * 86400 }),
  ];

  const sells = [
    makeTrade({ buyer: "banker_1", seller: "me", card_id: 500, season: 3, category: "c", price: 10, timestamp: t0 }),
    makeTrade({ buyer: "puppet_a", seller: "me", card_id: 501, season: 3, category: "c", price: 10, timestamp: t0 + 100 }),
    makeTrade({ buyer: "receiver_1", seller: "me", card_id: 600, season: 3, category: "c", price: 0, timestamp: t0 + 340 }),
    makeTrade({ buyer: "late_partner", seller: "me", card_id: 800, season: 3, category: "c", price: 10, timestamp: t0 }),
    makeTrade({ buyer: "pal", seller: "me", card_id: 900, season: 3, category: "r", price: 0, timestamp: t0 + 600 }),
  ];

  const prepared = prepareNationTrades(buys, sells, resolveMaster);

  assert.equal(prepared.outbound.paid.count, 1);
  assert.equal(prepared.outbound.paid.records[0].raw.card_id, 800);
  assert.equal(prepared.outbound.gifts.count, 1);
  assert.equal(prepared.outbound.gifts.records[0].raw.card_id, 900);
  assert.equal(prepared.outbound.bank.count, 1);
  assert.equal(prepared.outbound.bank.records[0].raw.card_id, 600);
  assert.equal(prepared.outbound.bank.records[0].price, 10);

  assert.equal(prepared.inbound.paid.count, 1);
  assert.equal(prepared.inbound.paid.records[0].raw.card_id, 700);
  assert.equal(prepared.inbound.gifts.count, 2);
  assert.equal(prepared.inbound.bank.count, 2);
});

test("aggregatePanelData separates paid, gift, and bank strips and excludes gifts from paidSeries", () => {
  const day0 = 1700000000;
  const day2 = day0 + 2 * 86400;
  const prepared = prepareNationTrades(
    [
      makeTrade({ buyer: "me", seller: "s1", card_id: 1, price: 2.5, category: "u", timestamp: day0 }),
      makeTrade({ buyer: "me", seller: "s2", card_id: 2, price: 7.5, category: "r", timestamp: day0 + 30 }),
      ...Array.from({ length: 10 }, (_, idx) =>
        makeTrade({ buyer: "me", seller: "g1", card_id: 50 + idx, price: 0, category: "l", timestamp: day0 + 86400 + idx })
      ),
      makeTrade({ buyer: "me", seller: "bank", card_id: 99, price: 0, category: "c", timestamp: day2 + 10 }),
    ],
    [
      makeTrade({ buyer: "bank", seller: "me", card_id: 99, price: 10, category: "c", timestamp: day2 }),
    ]
  );

  const inboundAgg = aggregatePanelData(prepared.inbound, {
    period: "1d",
    seriesMinTs: day0,
    seriesMaxTs: day2,
  });

  assert.equal(inboundAgg.paidTotal, 2);
  assert.equal(inboundAgg.paidValue, 10);
  assert.equal(inboundAgg.giftTotal, 10);
  assert.equal(inboundAgg.bankCount, 1);
  assert.equal(inboundAgg.bankValue, 10);
  assert.equal(inboundAgg.paidBuckets.length, 2);
  assert.equal(inboundAgg.giftBuckets.length, 1);
  assert.equal(inboundAgg.bankBuckets.length, 1);

  assert.equal(inboundAgg.paidSeries.length, 3);
  assert.equal(inboundAgg.paidSeries[0].volume, 2);
  assert.equal(inboundAgg.paidSeries[0].value, 10);
  assert.equal(inboundAgg.paidSeries[1].volume, 0);
  assert.equal(inboundAgg.paidSeries[2].volume, 0);

  const hit = findSeriesPointAtTs(inboundAgg.paidSeries, day0 + 10);
  assert.equal(hit?.volume, 2);
  assert.equal(mapMetricToY(0, 100, 10, 200), 200);
  assert.equal(mapMetricToY(100, 100, 10, 200), 10);
  assert.equal(mapMetricToY(25, 100, 10, 200, "linear"), 152.5);
  assert.equal(mapMetricToY(50, 100, 10, 200, "linear"), 105);
  assert.ok(mapMetricToY(25, 100, 10, 200, "log") < 105);
});

test("smoothVolumeValueSeries damps isolated spikes, preserves raw totals, and leaves distant gaps at zero", () => {
  const pts = Array.from({ length: 20 }, (_, i) => ({
    volume: i === 2 ? 10 : 0,
    value: i === 2 ? 100 : 0,
  }));
  smoothVolumeValueSeries(pts);

  // Raw values stay intact for tooltips
  assert.equal(pts[2].volume, 10);
  assert.equal(pts[3].volume, 0);
  assert.equal(pts[2].value, 100);

  // Isolated spike is smoothed smoothly into neighbors without overflowing
  assert.ok(pts[2].smoothVolume > 0 && pts[2].smoothVolume < 10);
  assert.ok(pts[3].smoothVolume > 0 && pts[3].smoothVolume < pts[2].smoothVolume);
  assert.ok(pts[2].smoothValue > 0 && pts[2].smoothValue < 100);

  // Distant empty periods farther than kernel radius stay exact 0
  assert.equal(pts[18].smoothVolume, 0);
  assert.equal(pts[18].smoothValue, 0);
});

test("dot radius and alpha helpers stay within bounds and scale monotonically", () => {
  assert.equal(computeDotRadius(1), 2.0);
  assert.ok(computeDotRadius(100) > computeDotRadius(10));
  assert.equal(computeDotRadius(5000), 17.5);
  assert.ok(computeGiftDotRadius(5000) <= 13.5);
  assert.equal(computeBankDotRadius(0, 2500), 2.0);
  assert.ok(computeBankDotRadius(30, 2500) < 4.0);
  assert.equal(computeBankDotRadius(2500, 2500), 13.0);
  assert.ok(computeBankDotRadius(100000, 2500) <= 13.0);
  assert.ok(computeBankDotAlpha(30, 2500) < computeBankDotAlpha(2500, 2500));
  assert.equal(computeBankDotAlpha(2500, 2500), 0.94);
  assert.ok(computeDotAlpha(1, false, false) < computeDotAlpha(100, false, false));
});

test("dot radius scales down on giant traders relative to the largest bucket", () => {
  // Unscaled (small trader) behavior is unchanged.
  assert.equal(computeDotRadius(5000), 17.5);
  assert.equal(computeDotRadius(100, 100), computeDotRadius(100));
  // With a 5000-trade largest bucket, mid-size buckets shrink well below cap.
  assert.equal(computeDotRadius(5000, 5000), 17.5);
  assert.ok(computeDotRadius(370, 5000) < computeDotRadius(370), "370-count bucket must shrink under giant scaling");
  assert.ok(computeDotRadius(370, 5000) < 17.5);
  assert.ok(computeGiftDotRadius(5000, 5000) <= 13.5);
  assert.ok(computeGiftDotRadius(260, 5000) < computeGiftDotRadius(260));
  // Alpha also desaturates for mid buckets on giants.
  assert.ok(computeDotAlpha(100, false, false, 5000) < computeDotAlpha(100, false, false));
  assert.equal(computeDotAlpha(5000, false, false, 5000), computeDotAlpha(5000, false, false));
  // Helpers.
  assert.equal(maxBucketCount([{ count: 3 }, { count: 9 }], null, [{ count: 5 }]), 9);
  assert.equal(maxBucketCount(), 0);
  assert.deepEqual(dotLegendCounts(50), [1, 10, 100]);
  assert.deepEqual(dotLegendCounts(200000), [1, 20000, 200000]);
  assert.deepEqual(dotLegendCounts(120), [1, 12, 120]);
});

test("optimizeChordOrder clusters connected nodes and anchors the first", () => {
  // Two heavy clusters {0,1} and {2,3}, light cross-links of 1.
  const W = {
    "0-1": 50, "2-3": 50,
    "0-2": 1, "0-3": 1, "1-2": 1, "1-3": 1,
  };
  const weightOf = (a, b) => W[`${Math.min(a, b)}-${Math.max(a, b)}`] || 0;
  const interleaved = [0, 2, 1, 3];
  const before = chordOrderCost(interleaved, weightOf);
  const optimized = optimizeChordOrder(interleaved, weightOf);
  assert.equal(optimized[0], 0, "largest node stays anchored at top");
  assert.ok(chordOrderCost(optimized, weightOf) < before, `cost ${before} -> ${chordOrderCost(optimized, weightOf)}`);
  const pos = Object.fromEntries(optimized.map((g, i) => [g, i]));
  assert.equal(Math.abs(pos[0] - pos[1]), 1, "cluster {0,1} adjacent");
  assert.equal(Math.abs(pos[2] - pos[3]), 1, "cluster {2,3} adjacent");
  // Already-optimal order is stable; tiny inputs pass through.
  assert.deepEqual(optimizeChordOrder([0, 1, 2, 3], weightOf), [0, 1, 2, 3]);
  assert.deepEqual(optimizeChordOrder([7, 9], weightOf), [7, 9]);
  assert.equal(chordOrderCost([], weightOf), 0);
});

test("createPaidYScale and findHoveredBucket handle edge cases and largest-first overlap", () => {
  const yScale = createPaidYScale({
    hasPaid: true,
    minPaid: 0.01,
    maxPaid: 1000,
    plotTop: 12,
    plotBottom: 196,
  });
  assert.ok(yScale.toY(1000) < yScale.toY(10));
  assert.ok(yScale.toY(10) < yScale.toY(0.01));

  // Junk values (e.g. Legendary JV = 1) must fall inside the plot when the
  // domain minimum includes them; with a real-trades-only minimum they fall
  // below the plot and would be clipped away.
  const yJunk = createPaidYScale({ hasPaid: true, minPaid: 1, maxPaid: 1000, plotTop: 12, plotBottom: 196 });
  assert.ok(yJunk.toY(1) > 12 && yJunk.toY(1) < 196);
  assert.ok(yJunk.ticks.some((t) => t.value === 1));
  const yNoJunk = createPaidYScale({ hasPaid: true, minPaid: 50, maxPaid: 1000, plotTop: 12, plotBottom: 196 });
  assert.ok(yNoJunk.toY(1) > 196);

  const yEmpty = createPaidYScale({ hasPaid: false, minPaid: null, maxPaid: null, plotTop: 12, plotBottom: 196 });
  assert.equal(yEmpty.ticks.length, 0);
  assert.ok(Number.isFinite(yEmpty.toY(10)));

  const xEmpty = createXScale(null, null, 44, 500);
  assert.ok(Number.isFinite(xEmpty.toX(1700000000)));
  assert.equal(formatCompactPrice(0), "0");
  assert.equal(formatCompactPrice(1000), "1k");

  const big = { id: "big", sx: 100, sy: 100, sr: 14 };
  const small = { id: "small", sx: 100, sy: 100, sr: 4 };
  assert.equal(findHoveredBucket([big, small], 100, 100)?.id, "small");
  assert.equal(findHoveredBucket([big, small], 110, 100)?.id, "big");
});

test("niceCeil, formatPeriodUnit, getVisiblePaidPriceBounds, and linear scaling work cleanly", () => {
  assert.equal(niceCeil(0), 0);
  assert.equal(niceCeil(0.25), 0.25);
  assert.equal(niceCeil(1), 1);
  assert.equal(niceCeil(17.38), 20);
  assert.equal(niceCeil(52), 60);
  assert.equal(niceCeil(1420), 1500);

  assert.equal(formatPeriodUnit("1s"), "/s");
  assert.equal(formatPeriodUnit("1m"), "/min");
  assert.equal(formatPeriodUnit("12h"), "/12h");
  assert.equal(formatPeriodUnit("1d"), "/day");
  assert.equal(formatPeriodUnit("1w"), "/wk");
  assert.equal(formatPeriodUnit("1mo"), "/mo");

  const t0 = 1700000000;
  const prepared = prepareNationTrades(
    [
      makeTrade({ buyer: "me", seller: "s1", card_id: 1, price: 100, category: "c", timestamp: t0 }),
      makeTrade({ buyer: "me", seller: "s2", card_id: 2, price: 102, category: "c", timestamp: t0 + 60 }),
      makeTrade({ buyer: "me", seller: "s3", card_id: 3, price: 200, category: "c", timestamp: t0 + 86400 }),
    ],
    [
      makeTrade({ buyer: "b1", seller: "me", card_id: 4, price: 0.5, category: "c", timestamp: t0 + 120 }),
    ]
  );

  assert.deepEqual(getVisiblePaidPriceBounds([], null), { hasPaid: false, minPaid: null, maxPaid: null });
  assert.deepEqual(getVisiblePaidPriceBounds([prepared.inbound, prepared.outbound], null), {
    hasPaid: true,
    minPaid: 0.5,
    maxPaid: 200,
  });
  assert.deepEqual(getVisiblePaidPriceBounds([prepared.inbound, prepared.outbound], [t0, t0 + 100]), {
    hasPaid: true,
    minPaid: 100,
    maxPaid: 102,
  });

  const wideLinScale = createPaidYScale({
    hasPaid: true,
    minPaid: 2,
    maxPaid: 95,
    plotTop: 12,
    plotBottom: 196,
    scaleMode: "linear",
  });
  assert.equal(wideLinScale.ticks[0].value, 0);
  assert.ok(wideLinScale.toY(95) < wideLinScale.toY(50));
  assert.ok(wideLinScale.toY(50) < wideLinScale.toY(0));

  const tightLinScale = createPaidYScale({
    hasPaid: true,
    minPaid: 90,
    maxPaid: 100,
    plotTop: 12,
    plotBottom: 196,
    scaleMode: "linear",
  });
  assert.ok(tightLinScale.ticks[0].value > 0);
  assert.ok(tightLinScale.toY(100) < tightLinScale.toY(90));

  const flatLinScale = createPaidYScale({
    hasPaid: true,
    minPaid: 100,
    maxPaid: 100,
    plotTop: 12,
    plotBottom: 196,
    scaleMode: "linear",
  });
  assert.ok(flatLinScale.ticks.length >= 2);
  assert.ok(Number.isFinite(flatLinScale.toY(100)));

  const linAgg = aggregatePanelData(prepared.inbound, {
    period: "1mo",
    scaleMode: "linear",
    linearMinPrice: 0,
    linearMaxPrice: 200,
  });
  assert.equal(linAgg.paidBuckets.length, 2);
  const merged = linAgg.paidBuckets.find((b) => b.count === 2);
  assert.equal(merged?.plotPrice, 101);
});

test("aggregatePanelData groups partners via resolvePartnerGroup and builds top-3 card tallies across Paid, Gift, and Bank", () => {
  const t0 = 1700000000;
  const masterMap = {
    puppet_a: "master_one",
    puppet_b: "master_one",
  };
  const resolveMaster = (name) => masterMap[name] || name;

  const buys = [
    // Paid trades on same day/price/rarity: 2 puppets of master_one + 3 distinct solo traders
    makeTrade({ buyer: "me", seller: "puppet_a", card_id: 10, card_name: "Alpha Card", season: 3, price: 10, timestamp: t0 }),
    makeTrade({ buyer: "me", seller: "puppet_a", card_id: 10, card_name: "Alpha Card", season: 3, price: 10, timestamp: t0 + 10 }),
    makeTrade({ buyer: "me", seller: "puppet_b", card_id: 10, card_name: "Alpha Card", season: 3, price: 10, timestamp: t0 + 20 }),
    makeTrade({ buyer: "me", seller: "solo_1", card_id: 20, card_name: "Beta Card", season: 2, price: 10, timestamp: t0 + 30 }),
    makeTrade({ buyer: "me", seller: "solo_1", card_id: 20, card_name: "Beta Card", season: 2, price: 10, timestamp: t0 + 40 }),
    makeTrade({ buyer: "me", seller: "solo_2", card_id: 30, card_name: "Gamma Card", season: 1, price: 10, timestamp: t0 + 50 }),
    makeTrade({ buyer: "me", seller: "solo_3", card_id: 40, card_name: "Delta Card", season: 4, price: 10, timestamp: t0 + 60 }),
    // Gift trades
    makeTrade({ buyer: "me", seller: "gift_pal", card_id: 50, card_name: "Gift Card", season: 3, price: 0, timestamp: t0 + 70 }),
    makeTrade({ buyer: "me", seller: "gift_pal", card_id: 50, card_name: "Gift Card", season: 3, price: 0, timestamp: t0 + 80 }),
    // Bank gift leg (matched against sell)
    makeTrade({ buyer: "me", seller: "puppet_b", card_id: 99, card_name: "Bounce Card", season: 3, price: 0, timestamp: t0 + 120 }),
  ];

  const sells = [
    makeTrade({ buyer: "puppet_a", seller: "me", card_id: 99, card_name: "Bounce Card", season: 3, price: 50, timestamp: t0 + 100 }),
  ];

  const prepared = prepareNationTrades(buys, sells, resolveMaster);

  // 1. Puppetmaster grouping
  const puppetAgg = aggregatePanelData(prepared.inbound, {
    period: "1d",
    resolvePartnerGroup: (rawName) => {
      const m = resolveMaster(rawName.toLowerCase());
      return { key: m, label: m };
    },
  });

  const paidB = puppetAgg.paidBuckets[0];
  assert.equal(paidB.uniquePartners, 4);
  assert.equal(paidB.topPartners.length, 3);
  assert.deepEqual(paidB.topPartners[0], { name: "master_one", count: 3, groupedCount: 2 });
  assert.deepEqual(paidB.topPartners[1], { name: "solo_1", count: 2, groupedCount: 1 });

  assert.equal(paidB.uniqueCards, 4);
  assert.equal(paidB.topCards.length, 3);
  assert.deepEqual(paidB.topCards[0], { name: "Alpha Card", season: 3, cardId: 10, count: 3 });
  assert.deepEqual(paidB.topCards[1], { name: "Beta Card", season: 2, cardId: 20, count: 2 });

  const giftB = puppetAgg.giftBuckets[0];
  assert.equal(giftB.uniqueCards, 1);
  assert.deepEqual(giftB.topCards[0], { name: "Gift Card", season: 3, cardId: 50, count: 2 });

  const bankB = puppetAgg.bankBuckets[0];
  assert.equal(bankB.uniquePartners, 1);
  assert.deepEqual(bankB.topPartners[0], { name: "master_one", count: 1, groupedCount: 1 });
  assert.equal(bankB.uniqueCards, 1);
  assert.deepEqual(bankB.topCards[0], { name: "Bounce Card", season: 3, cardId: 99, count: 1 });

  // 2. Similar-name grouping (label: null picks lexicographically earliest raw name)
  const simPrepared = prepareNationTrades(
    [
      makeTrade({ buyer: "me", seller: "farm_03", card_id: 1, card_name: "Card A", season: 1, price: 5, timestamp: t0 }),
      makeTrade({ buyer: "me", seller: "farm_01", card_id: 1, card_name: "Card A", season: 1, price: 5, timestamp: t0 + 10 }),
      makeTrade({ buyer: "me", seller: "farm_02", card_id: 2, card_name: "Card B", season: 1, price: 5, timestamp: t0 + 20 }),
    ],
    []
  );
  const simAgg = aggregatePanelData(simPrepared.inbound, {
    period: "1d",
    resolvePartnerGroup: (rawName) => ({
      key: rawName.replace(/\d+$/, "@@"),
      label: null,
    }),
  });
  assert.equal(simAgg.paidBuckets[0].uniquePartners, 1);
  assert.deepEqual(simAgg.paidBuckets[0].topPartners[0], {
    name: "farm_01",
    count: 3,
    groupedCount: 3,
  });
});

test("formatRelativeDuration formats minutes up to 120, hours, days+hours < 4d, days, and years", () => {
  const nowSec = 1800000000;
  const nowMs = nowSec * 1000;

  assert.equal(formatRelativeDuration(nowSec, nowMs), "0 min");
  assert.equal(formatRelativeDuration(nowSec - 45 * 60, nowMs), "45 min");
  assert.equal(formatRelativeDuration(nowSec - 120 * 60, nowMs), "120 min");
  assert.equal(formatRelativeDuration(nowSec - 121 * 60, nowMs), "2hr");
  assert.equal(formatRelativeDuration(nowSec - (23 * 3600 + 59 * 60), nowMs), "23hr");
  assert.equal(formatRelativeDuration(nowSec - 24 * 3600, nowMs), "1d 0hr");
  assert.equal(formatRelativeDuration(nowSec - (3 * 86400 + 23 * 3600 + 59 * 60), nowMs), "3d 23hr");
  assert.equal(formatRelativeDuration(nowSec - 4 * 86400, nowMs), "4d");
  assert.equal(formatRelativeDuration(nowSec - 365 * 86400, nowMs), "1y 0d");
  assert.equal(formatRelativeDuration(nowSec + 300, nowMs), "0 min");
  assert.equal(formatRelativeDuration(0, nowMs), "");
  assert.equal(formatRelativeDuration(NaN, nowMs), "");
});

test("linear scale caps extreme outliers per panel/zoom without collapsing on repeated floor trades", () => {
  const t0 = 1700000000;
  const normalPlusOutlier = Array.from({ length: 20 }, (_, i) =>
    makeTrade({ buyer: "me", seller: `s${i}`, card_id: i + 1, price: i + 1, timestamp: t0 + i * 86400 })
  );
  normalPlusOutlier.push(
    makeTrade({ buyer: "me", seller: "whale", card_id: 999, price: 500, timestamp: t0 + 20 * 86400 })
  );

  const prep1 = prepareNationTrades(normalPlusOutlier, []);
  const agg1 = aggregatePanelData(prep1.inbound, { period: "1d", scaleMode: "linear" });
  assert.ok(agg1.linearCap != null && agg1.linearCap > 15 && agg1.linearCap < 500);

  const cappedBucket = agg1.paidBuckets.find((b) => b.isCapped);
  assert.ok(cappedBucket);
  assert.equal(cappedBucket.minPrice, 500);
  assert.equal(cappedBucket.maxPrice, 500);
  assert.ok(agg1.paidBuckets.some((b) => !b.isCapped && b.minPrice <= 20));

  const yScale = createPaidYScale({
    hasPaid: true,
    minPaid: agg1.minPaid,
    maxPaid: agg1.maxPaid,
    plotTop: 12,
    plotBottom: 196,
    scaleMode: "linear",
    linearCap: agg1.linearCap,
  });
  assert.equal(yScale.toY(500), 12);
  assert.ok(yScale.ticks[yScale.ticks.length - 1].label.endsWith("+"));

  // Zooming out the outlier leaves no cap and scopes linear ceiling to zoomed trades
  const zoomedAgg = aggregatePanelData(prep1.inbound, {
    period: "1d",
    scaleMode: "linear",
    timeWindow: [t0, t0 + 19 * 86400],
  });
  assert.equal(zoomedAgg.linearCap, null);
  assert.equal(zoomedAgg.maxPaid, 20);

  // Uniform distribution does not trigger artificial capping
  const uniform = Array.from({ length: 10 }, (_, i) =>
    makeTrade({ buyer: "me", seller: `u${i}`, card_id: i + 1, price: (i + 1) * 10, timestamp: t0 + i * 86400 })
  );
  const prepUniform = prepareNationTrades(uniform, []);
  const aggUniform = aggregatePanelData(prepUniform.inbound, { period: "1d", scaleMode: "linear" });
  assert.equal(aggUniform.linearCap, null);

  // Farmer dataset: 100 repeated 0.01 trades + 20 mid trades (5..50) + 1 outlier 800
  const farmerTrades = [
    ...Array.from({ length: 100 }, (_, i) =>
      makeTrade({ buyer: "me", seller: "farmer", card_id: i + 1, price: 0.01, timestamp: t0 + (i % 2) * 86400 })
    ),
    ...Array.from({ length: 20 }, (_, i) =>
      makeTrade({ buyer: "me", seller: `m${i}`, card_id: 200 + i, price: 5 + i * 2.25, timestamp: t0 + (i + 2) * 86400 })
    ),
    makeTrade({ buyer: "me", seller: "whale2", card_id: 999, price: 800, timestamp: t0 + 25 * 86400 }),
  ];
  const prepFarmer = prepareNationTrades(farmerTrades, []);
  const aggFarmer = aggregatePanelData(prepFarmer.inbound, { period: "1d", scaleMode: "linear" });
  assert.ok(aggFarmer.linearCap != null && aggFarmer.linearCap >= 20 && aggFarmer.linearCap < 800);
});

test("300k synthetic trades detect bank transfers and aggregate well under 500ms", () => {
  const N = 150000;
  const buys = new Array(N);
  const sells = new Array(N);
  const cats = ["c", "u", "r", "ur", "e", "l"];
  for (let i = 0; i < N; i++) {
    const ts = 1546300800 + (i % 1500) * 86400 + (i % 86400);
    const isBankPair = i % 50 === 0;
    buys[i] = {
      buyer: "big_trader",
      seller: `puppet_${i % 200}`,
      card_id: isBankPair ? 999999 : i % 5000,
      card_name: "Card",
      season: (i % 4) + 1,
      category: cats[i % 10 === 0 ? (i % 6) : 0],
      price: isBankPair ? 0 : (i % 5 === 0 ? Math.pow(10, (i % 50) / 10 - 2) : 0.01),
      timestamp: ts,
    };
    sells[i] = {
      buyer: `puppet_${i % 200}`,
      seller: "big_trader",
      card_id: isBankPair ? 999999 : (i + 1000) % 5000,
      card_name: "Card",
      season: (i % 4) + 1,
      category: "c",
      price: isBankPair ? 10 : 0.05,
      timestamp: ts - 10,
    };
  }

  const t0 = performance.now();
  const prepared = prepareNationTrades(buys, sells);
  const period = resolveAutoPeriod(prepared.maxTs - prepared.minTs);
  const inAgg = aggregatePanelData(prepared.inbound, {
    period,
    seriesMinTs: prepared.minTs,
    seriesMaxTs: prepared.maxTs,
  });
  const outAgg = aggregatePanelData(prepared.outbound, {
    period,
    seriesMinTs: prepared.minTs,
    seriesMaxTs: prepared.maxTs,
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(inAgg.bankCount, 3000);
  assert.ok(outAgg.paidBuckets.length > 0);
  assert.ok(elapsedMs < 500, `Expected < 500ms, got ${elapsedMs.toFixed(1)}ms`);
});

test("timeRangeLabelWidthCh is constant per zoom scale and covers every rendering of that span", () => {
  const day = 86400;
  const at = (y, m, d) => Math.floor(new Date(y, m, d, 12).getTime() / 1000);

  // Same 28-day span, different actual dates (same-month, cross-month,
  // cross-year): identical width, and at least the longest rendering.
  const widths28 = [
    timeRangeLabelWidthCh(at(2026, 0, 3), at(2026, 0, 3) + 28 * day),
    timeRangeLabelWidthCh(at(2026, 10, 14), at(2026, 10, 14) + 28 * day),
    timeRangeLabelWidthCh(at(2025, 11, 20), at(2025, 11, 20) + 28 * day),
  ];
  assert.equal(widths28[0], widths28[1]);
  assert.equal(widths28[1], widths28[2]);
  for (const start of [at(2026, 0, 3), at(2026, 10, 14), at(2025, 11, 20)]) {
    assert.ok(widths28[0] >= formatTimeRangeNumeric(start, start + 28 * day).length);
  }

  // Numeric rendering is fixed-length, so shorter spans need no less room
  // than longer ones — the width is exact, not provisioned slack.
  const width7d = timeRangeLabelWidthCh(at(2026, 0, 3), at(2026, 0, 3) + 7 * day);
  assert.equal(width7d, widths28[0]);
  assert.ok(width7d >= formatTimeRangeNumeric(at(2026, 0, 3), at(2026, 0, 3) + 7 * day).length);

  assert.equal(timeRangeLabelWidthCh(null, at(2026, 0, 3)), 0);
  assert.equal(timeRangeLabelWidthCh(at(2026, 0, 3), null), 0);
});

test("formatTimeRangeNumeric is zero-padded ISO with fixed length in both branches", () => {
  const at = (y, m, d, h = 12, min = 0) => Math.floor(new Date(y, m, d, h, min).getTime() / 1000);

  const multi = formatTimeRangeNumeric(at(2024, 5, 5), at(2024, 9, 8));
  assert.equal(multi, "2024-06-05 – 2024-10-08");
  assert.equal(multi.length, 23);

  const sameMonth = formatTimeRangeNumeric(at(2026, 11, 3), at(2026, 11, 12));
  assert.equal(sameMonth, "2026-12-03 – 2026-12-12");
  assert.equal(sameMonth.length, 23);

  const sameDay = formatTimeRangeNumeric(at(2026, 11, 3, 9, 5), at(2026, 11, 3, 15, 30));
  assert.equal(sameDay, "2026-12-03, 09:05–15:30");
  assert.equal(sameDay.length, 23);

  assert.equal(formatTimeRangeNumeric(null, at(2026, 11, 3)), "");
  // The friendly formatter is unchanged for tooltips/table footers.
  assert.equal(formatTimeRange(at(2024, 5, 5), at(2024, 9, 8)), "5 Jun – 8 Oct 2024");
});
