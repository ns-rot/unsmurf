import test from "node:test";
import assert from "node:assert/strict";
import {
  MAKI_BASE_URLS,
  MAKI_SELECTION_MAX_AGE_MS,
  createMakiEndpointSelector,
} from "../src/makiEndpoint.js";

const [K, R] = MAKI_BASE_URLS;

function okResponse(body = '{"count":1}') {
  return {
    ok: true,
    status: 200,
    text: async () => body,
    json: async () => JSON.parse(body),
  };
}

function fakeClock(start = 1000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => { t += ms; },
    set: (ms) => { t = ms; },
  };
}

// Deferred probe fetch: each tradestotal request stays pending until
// settleProbes() resolves it with the fake clock positioned at
// roundStart + that mirror's latency, so parallel probes measure
// independent, exact latencies (a shared advancing clock cannot do
// that — the first probe would absorb the second's advance).
function deferredProbeFetch(pending) {
  return (url) =>
    new Promise((resolve, reject) => {
      pending.push({ base: MAKI_BASE_URLS.find((b) => String(url).startsWith(b)), resolve, reject });
    });
}

async function settleProbes(pending, clock, latencies) {
  const round = pending.splice(0);
  const start = clock.now();
  for (const probe of round) {
    if (latencies[probe.base] === "fail") {
      probe.reject(new Error("connection refused"));
    } else {
      clock.set(start + latencies[probe.base]);
      probe.resolve(okResponse());
    }
    // Let probeOne's continuation measure latency before the clock moves.
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// Fetch stub whose /api/tradestotal latency per base is simulated on a
// fake clock (advance synchronously, so probeOne measures the delta).
function latencyProbeFetch(clock, latencies, calls = []) {
  return async (url) => {
    calls.push(String(url));
    const base = MAKI_BASE_URLS.find((b) => String(url).startsWith(b));
    const latency = latencies[base];
    if (latency === "fail") throw new Error("connection refused");
    clock.advance(latency);
    return okResponse();
  };
}

function makeSelector(fetchImpl, { clock = fakeClock(), ...options } = {}) {
  const selector = createMakiEndpointSelector({
    fetchImpl,
    nowMs: clock.now,
    ...options,
  });
  return { selector, clock };
}

test("probeNow picks the faster healthy mirror via /api/tradestotal", async () => {
  const clock = fakeClock();
  const latencies = { [K]: 100, [R]: 20 };
  const pending = [];
  const calls = [];
  const deferred = deferredProbeFetch(pending);
  const { selector } = makeSelector((url, init) => {
    calls.push(String(url));
    return deferred(url, init);
  }, { clock });

  assert.equal(selector.getPreferredBase(), K, "kractero is the pre-probe default");
  const probing = selector.probeNow();
  await settleProbes(pending, clock, latencies);
  await probing;

  assert.equal(selector.getPreferredBase(), R);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((u) => u.endsWith("/api/tradestotal")), calls.join(", "));
  const snapshot = selector.getSnapshot();
  assert.equal(snapshot.bases.find((b) => b.base === K).latencyMs, 100);
  assert.equal(snapshot.bases.find((b) => b.base === R).latencyMs, 20);
});

test("probeNow fails over when the preferred mirror is down", async () => {
  const clock = fakeClock();
  const latencies = { [K]: "fail", [R]: 30 };
  const { selector } = makeSelector(latencyProbeFetch(clock, latencies), { clock });

  await selector.probeNow();

  assert.equal(selector.getPreferredBase(), R);
  const kState = selector.getSnapshot().bases.find((b) => b.base === K);
  assert.equal(kState.healthy, false);
  assert.equal(kState.failures, 1);
});

test("probeNow keeps the default fallback (without throwing) when both mirrors are down", async () => {
  const { selector } = makeSelector(async () => {
    throw new Error("network down");
  });

  await selector.probeNow();

  assert.equal(selector.getPreferredBase(), K);
  assert.ok(selector.getSnapshot().bases.every((b) => !b.healthy));
});

test("selection hysteresis: a marginally faster mirror does not displace the incumbent", async () => {
  const clock = fakeClock();
  const latencies = { [K]: 100, [R]: 90 };
  const pending = [];
  const { selector } = makeSelector(deferredProbeFetch(pending), { clock });

  let probing = selector.probeNow();
  await settleProbes(pending, clock, latencies);
  await probing;
  assert.equal(selector.getPreferredBase(), K, "90ms is not >20% faster than 100ms");

  latencies[R] = 10; // EWMA: 90*0.5 + 10*0.5 = 50, well past the margin
  probing = selector.probeNow();
  await settleProbes(pending, clock, latencies);
  await probing;
  assert.equal(selector.getPreferredBase(), R);
});

test("no background polling: selection is reused until max age, then re-probed at fetch time", async () => {
  const clock = fakeClock();
  let probeCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes("/api/tradestotal")) {
      probeCalls++;
      clock.advance(String(url).startsWith(K) ? 100 : 20);
      return okResponse();
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ trades: [] }),
      text: async () => '{"trades":[]}',
    };
  };
  const { selector } = makeSelector(fetchImpl, { clock, selectionMaxAgeMs: 1000 });
  const parse = async (res) => (await res.json()).trades;

  await selector.fetchWithFailover("/api/trades?x=1", parse);
  assert.equal(probeCalls, 2, "first use probes both mirrors");

  clock.advance(500);
  await selector.fetchWithFailover("/api/trades?x=2", parse);
  assert.equal(probeCalls, 2, "fresh selection is reused without re-pinging");

  clock.advance(600); // selection now older than the max age
  await selector.fetchWithFailover("/api/trades?x=3", parse);
  assert.equal(probeCalls, 4, "stale selection is re-probed on demand, at fetch time");
});

test("default selection max age is minutes-scale (geography is stable; failover covers outages)", () => {
  assert.equal(MAKI_SELECTION_MAX_AGE_MS, 15 * 60 * 1000);
});

test("concurrent probeNow() calls share one round", async () => {
  const resolvers = [];
  const fetchImpl = () =>
    new Promise((resolve) => {
      resolvers.push(resolve);
    });
  const { selector } = makeSelector(fetchImpl);

  const p1 = selector.probeNow();
  const p2 = selector.probeNow();
  assert.equal(p1, p2);
  assert.equal(resolvers.length, 2, "exactly one probe per mirror");

  for (const resolve of resolvers) resolve(okResponse());
  await p1;
});

test("a probe that hangs past the timeout counts as a failure", async () => {
  const fetchImpl = (url, init) => {
    if (String(url).startsWith(R)) return Promise.resolve(okResponse());
    return new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
  };
  const { selector } = makeSelector(fetchImpl, { probeTimeoutMs: 20 });

  await selector.probeNow();

  assert.equal(selector.getPreferredBase(), R);
  assert.equal(selector.getSnapshot().bases.find((b) => b.base === K).failures, 1);
});

// Fetch stub handling both probes (by fake-clock latency) and trades
// (via the supplied handler, which decides the response per base).
function probeAndTradesFetch(clock, latencies, onTrades, tradesUrls) {
  return async (url, init) => {
    const base = MAKI_BASE_URLS.find((b) => String(url).startsWith(b));
    if (String(url).includes("/api/tradestotal")) {
      clock.advance(latencies[base]);
      return okResponse();
    }
    tradesUrls.push(String(url));
    return onTrades(base, url, init);
  };
}

const parseTrades = async (response) => {
  if (!response.ok) throw new Error(`Failed to fetch trades (${response.status})`);
  return (await response.json()).trades;
};

test("fetchWithFailover uses the faster mirror and does not retry on success", async () => {
  const clock = fakeClock();
  const latencies = { [K]: 100, [R]: 20 };
  const tradesUrls = [];
  const fetchImpl = probeAndTradesFetch(clock, latencies, () => ({
    ok: true,
    status: 200,
    json: async () => ({ trades: [{ id: 1 }] }),
    text: async () => '{"trades":[{"id":1}]}',
  }), tradesUrls);
  const { selector } = makeSelector(fetchImpl, { clock });

  await selector.probeNow(); // page-load probe, settled before the request
  const trades = await selector.fetchWithFailover("/api/trades?seller=x", parseTrades);

  assert.deepEqual(trades, [{ id: 1 }]);
  assert.deepEqual(tradesUrls, [`${R}/api/trades?seller=x`]);
  assert.equal(selector.getPreferredBase(), R);
});

test("fetchWithFailover retries on the other mirror when the preferred one errors, and switches preference", async () => {
  const clock = fakeClock();
  const latencies = { [K]: 100, [R]: 20 };
  const tradesUrls = [];
  const fetchImpl = probeAndTradesFetch(clock, latencies, (base) =>
    base === R
      ? { ok: false, status: 503, json: async () => ({}), text: async () => "down" }
      : { ok: true, status: 200, json: async () => ({ trades: ["via-kractero"] }), text: async () => "{}" },
    tradesUrls);
  const { selector } = makeSelector(fetchImpl, { clock });

  await selector.probeNow(); // page-load probe, settled before the request
  const trades = await selector.fetchWithFailover("/api/trades?seller=x", parseTrades);

  assert.deepEqual(trades, ["via-kractero"]);
  assert.deepEqual(tradesUrls, [`${R}/api/trades?seller=x`, `${K}/api/trades?seller=x`]);
  assert.equal(selector.getPreferredBase(), K, "failed mirror is demoted immediately");
  assert.equal(selector.getSnapshot().bases.find((b) => b.base === R).healthy, false);
});

test("fetchWithFailover: a parse-level success (zero-result 500) does not fail over", async () => {
  const clock = fakeClock();
  const latencies = { [K]: 100, [R]: 20 };
  const tradesUrls = [];
  const fetchImpl = probeAndTradesFetch(clock, latencies, () => ({
    ok: false,
    status: 500,
    json: async () => ({}),
    text: async () => "Cannot read properties of undefined (reading 'count')",
  }), tradesUrls);
  const { selector } = makeSelector(fetchImpl, { clock });

  await selector.probeNow(); // page-load probe, settled before the request
  // Mirrors fetchTradesArray in dataUtils.js: the zero-result 500 is [].
  const trades = await selector.fetchWithFailover("/api/trades?seller=empty", async (response) => {
    if (!response.ok && response.status === 500) {
      const body = await response.text().catch(() => "");
      if (body.includes("reading 'count'")) return [];
    }
    throw new Error(`Failed to fetch trades (${response.status})`);
  });

  assert.deepEqual(trades, []);
  assert.equal(tradesUrls.length, 1, "no failover retry for an empty result");
  assert.equal(selector.getPreferredBase(), R);
});

test("fetchWithFailover throws the last error (tagged with its base) when every mirror fails", async () => {
  const clock = fakeClock();
  const latencies = { [K]: 100, [R]: 20 };
  const fetchImpl = probeAndTradesFetch(clock, latencies, () => {
    throw new Error("socket hang up");
  }, []);
  const { selector } = makeSelector(fetchImpl, { clock });

  await selector.probeNow(); // page-load probe, settled before the request
  await assert.rejects(
    selector.fetchWithFailover("/api/trades?seller=x", parseTrades),
    (err) => {
      assert.equal(err.message, "socket hang up");
      assert.equal(err.makiBase, K, "R is tried first (faster), K last");
      return true;
    }
  );
});

test("fetchWithFailover never waits for probes: page-load and stale probes race in the background", async () => {
  const clock = fakeClock();
  const latencies = { [K]: 100, [R]: 20 };
  const tradesUrls = [];
  const pending = [];
  const fetchImpl = (url) => {
    if (String(url).includes("/api/tradestotal")) return deferredProbeFetch(pending)(url);
    tradesUrls.push(String(url));
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({ trades: [] }),
      text: async () => '{"trades":[]}',
    });
  };
  const { selector } = makeSelector(fetchImpl, { clock, selectionMaxAgeMs: 1000 });

  // First request kicks a probe round but does not wait for it: it goes
  // out on the default mirror and completes while probes are pending.
  const first = selector.fetchWithFailover("/api/trades?a=1", parseTrades);
  assert.equal(pending.length, 2, "probe round kicked off");
  assert.deepEqual(tradesUrls, [`${K}/api/trades?a=1`], "request sent immediately, on the default");
  await first;
  assert.equal(pending.length, 2, "request completed with probes still in flight");

  await settleProbes(pending, clock, latencies);
  assert.equal(selector.getPreferredBase(), R);

  await selector.fetchWithFailover("/api/trades?a=2", parseTrades);
  assert.equal(tradesUrls.at(-1), `${R}/api/trades?a=2`, "probed mirror used once the probe lands");
  assert.equal(pending.length, 0, "fresh selection: no re-probe");

  // Mirrors swap speed and the selection goes stale: the next request
  // kicks a background re-probe but still goes out on the old pick.
  latencies[K] = 1;
  latencies[R] = 1000;
  clock.advance(1001);
  const third = selector.fetchWithFailover("/api/trades?a=3", parseTrades);
  assert.equal(pending.length, 2, "stale selection triggers a background re-probe");
  assert.equal(tradesUrls.at(-1), `${R}/api/trades?a=3`, "sent immediately on the stale pick");
  await third;
  assert.equal(pending.length, 2, "request completed without waiting for the re-probe");

  await settleProbes(pending, clock, latencies);
  assert.equal(selector.getPreferredBase(), K);
  await selector.fetchWithFailover("/api/trades?a=4", parseTrades);
  assert.deepEqual(tradesUrls, [
    `${K}/api/trades?a=1`,
    `${R}/api/trades?a=2`,
    `${R}/api/trades?a=3`,
    `${K}/api/trades?a=4`,
  ]);
});
