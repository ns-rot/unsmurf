// makiEndpoint.js
//
// Chooses between the two Maki mirrors (maki.kractero.com and
// maki.rotenaple.com, verified to serve identical /api/trades data) by
// pinging the tiny /api/tradestotal endpoint on both and preferring the
// faster healthy one. The ranking is mostly geography and changes
// rarely, so there is no background polling, and probes never block
// requests: main.js kicks a probe round on page load, requests go out
// immediately on the current preference, and a background re-probe is
// kicked once the selection is older than MAKI_SELECTION_MAX_AGE_MS.
// Outages don't wait for any of that — fetchWithFailover() retries a
// failed request on the other mirror and switches preference at once.
//
// Probes are bounded by a timeout; real trade fetches are not — a large
// nation's full history legitimately takes up to a minute (see
// tradeCache.js), so a hung-but-alive mirror is demoted by the probe
// timeout or by failover, not by aborting downloads.

export const MAKI_BASE_URLS = Object.freeze([
  "https://maki.kractero.com",
  "https://maki.rotenaple.com",
]);
export const MAKI_PROBE_PATH = "/api/tradestotal";
// How long a probe-based selection is trusted before the next real
// request re-pings both mirrors. Only bounds how long a slower (but
// healthy) mirror may be kept after a routing/geography change;
// mirrors the trade cache's 15-minute freshness window.
export const MAKI_SELECTION_MAX_AGE_MS = 15 * 60 * 1000;
export const MAKI_PROBE_TIMEOUT_MS = 4000;
// Latency smoothing and anti-flap hysteresis for probe-based selection.
export const MAKI_LATENCY_ALPHA = 0.5;
export const MAKI_SWITCH_MARGIN = 0.2;

const defaultFetch = (...args) => globalThis.fetch(...args);
const defaultNow = () =>
  typeof performance !== "undefined" ? performance.now() : Date.now();

export function createMakiEndpointSelector({
  bases = MAKI_BASE_URLS,
  fetchImpl = defaultFetch,
  nowMs = defaultNow,
  probePath = MAKI_PROBE_PATH,
  selectionMaxAgeMs = MAKI_SELECTION_MAX_AGE_MS,
  probeTimeoutMs = MAKI_PROBE_TIMEOUT_MS,
  latencyAlpha = MAKI_LATENCY_ALPHA,
  switchMargin = MAKI_SWITCH_MARGIN,
} = {}) {
  const states = new Map(
    bases.map((base) => [
      base,
      { base, latencyMs: null, healthy: false, failures: 0, lastOkAt: null, lastAttemptAt: null },
    ])
  );
  let preferredBase = bases[0];
  let lastProbeAt = null;
  let probePromise = null;

  function getPreferredBase() {
    return preferredBase;
  }

  function recordSuccess(base) {
    const state = states.get(base);
    if (!state) return;
    state.healthy = true;
    state.failures = 0;
    state.lastOkAt = nowMs();
  }

  function recordFailure(base) {
    const state = states.get(base);
    if (!state) return;
    state.healthy = false;
    state.failures++;
    state.latencyMs = null;
    if (preferredBase === base) {
      // Demote immediately: the next caller must not wait for the next
      // probe round to learn this base is down.
      const fallback = orderedBases().find((b) => b !== base);
      if (fallback) preferredBase = fallback;
    }
  }

  function orderedBases() {
    const score = (base) => {
      const s = states.get(base);
      return s?.healthy && s.latencyMs != null ? s.latencyMs : Infinity;
    };
    const others = bases
      .filter((b) => b !== preferredBase)
      .sort((a, b) => score(a) - score(b));
    return [preferredBase, ...others];
  }

  function pickPreferred() {
    const healthy = [...states.values()].filter((s) => s.healthy && s.latencyMs != null);
    if (healthy.length === 0) return; // both down: keep current fallback
    const best = healthy.reduce((a, b) => (b.latencyMs < a.latencyMs ? b : a));
    const incumbent = states.get(preferredBase);
    if (!incumbent?.healthy || incumbent.latencyMs == null) {
      preferredBase = best.base;
    } else if (
      best.base !== incumbent.base &&
      best.latencyMs < incumbent.latencyMs * (1 - switchMargin)
    ) {
      preferredBase = best.base;
    }
  }

  async function probeOne(base) {
    const state = states.get(base);
    const startedAt = nowMs();
    state.lastAttemptAt = startedAt;
    let controller = null;
    let timeoutId = null;
    try {
      if (typeof AbortController === "function") {
        controller = new AbortController();
        timeoutId = setTimeout(() => controller.abort(), probeTimeoutMs);
      }
      const response = await fetchImpl(`${base}${probePath}`, {
        cache: "no-store",
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!response?.ok) {
        throw new Error(`Maki probe failed (${response?.status ?? "no response"})`);
      }
      // Consume the (tiny) body so latency covers the full round trip
      // and the connection is released for reuse.
      if (typeof response.text === "function") await response.text();
      const latencyMs = Math.max(0, nowMs() - startedAt);
      state.latencyMs =
        state.latencyMs == null
          ? latencyMs
          : state.latencyMs * (1 - latencyAlpha) + latencyMs * latencyAlpha;
      state.healthy = true;
      state.failures = 0;
      state.lastOkAt = nowMs();
    } catch {
      state.healthy = false;
      state.failures++;
      state.latencyMs = null;
    } finally {
      if (timeoutId != null) clearTimeout(timeoutId);
    }
    // Update the selection as soon as this result lands, rather than
    // waiting for the slowest mirror: a hung mirror then can't delay
    // switching to a healthy fast one while its probe is still pending.
    pickPreferred();
  }

  function probeNow() {
    if (probePromise) return probePromise;
    const promise = (async () => {
      await Promise.all(bases.map((base) => probeOne(base)));
      lastProbeAt = nowMs();
      pickPreferred();
      return getPreferredBase();
    })();
    probePromise = promise;
    const settle = () => {
      if (probePromise === promise) probePromise = null;
    };
    promise.then(settle, settle);
    return promise;
  }

  // Kick a background probe round when none has run yet or the
  // selection is older than selectionMaxAgeMs (e.g. a tab that sat
  // idle), but never wait for it: the request goes out immediately on
  // the current preference. Page load normally primes the first round
  // via probeMakiEndpoints() in main.js, so the faster mirror is
  // usually known before the first user-triggered request.
  function ensureFresh() {
    if (!probePromise && (lastProbeAt == null || nowMs() - lastProbeAt >= selectionMaxAgeMs)) {
      void probeNow();
    }
    return getPreferredBase();
  }

  // Fetch `path` from the preferred mirror, failing over to the others
  // (in latency order) when the request or `parseResponse` throws.
  // `parseResponse(response, base)` decides what counts as failure for
  // the endpoint — e.g. Maki's zero-result HTTP 500 is a successful
  // empty result for /api/trades and must not trigger failover.
  async function fetchWithFailover(path, parseResponse, options = {}) {
    ensureFresh();
    let lastError = null;
    for (const base of orderedBases()) {
      try {
        const response = await fetchImpl(`${base}${path}`, options);
        const value =
          typeof parseResponse === "function"
            ? await parseResponse(response, base)
            : response;
        recordSuccess(base);
        preferredBase = base;
        return value;
      } catch (err) {
        lastError = err;
        if (err && typeof err === "object") {
          try {
            err.makiBase ??= base;
          } catch {}
        }
        recordFailure(base);
      }
    }
    throw lastError ?? new Error(`Maki request failed: ${path}`);
  }

  function getSnapshot() {
    return {
      preferredBase,
      lastProbeAt,
      probing: probePromise != null,
      bases: bases.map((base) => ({ ...states.get(base) })),
    };
  }

  return {
    getPreferredBase,
    probeNow,
    ensureFresh,
    fetchWithFailover,
    recordFailure,
    recordSuccess,
    getSnapshot,
  };
}

export const makiEndpoint = createMakiEndpointSelector();

export function fetchMakiWithFailover(path, parseResponse, options) {
  return makiEndpoint.fetchWithFailover(path, parseResponse, options);
}

// Page-load prime: probe both mirrors in the background so the faster
// one is preferred by the time the user asks for anything. Never
// rejects (probe failures just demote that mirror), so callers may
// fire-and-forget it.
export function probeMakiEndpoints() {
  return makiEndpoint.probeNow();
}
