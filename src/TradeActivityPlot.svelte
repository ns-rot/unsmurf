<script>
  import { onMount, onDestroy } from "svelte";
  import LoadingTable from "./LoadingTable.svelte";
  import TradePlotCanvas from "./TradePlotCanvas.svelte";
  import { settingsStore } from "./settingsStore.js";
  import { normalizeName } from "./settingsUtils.js";
  import { findPuppetmaster } from "./sheetFetch.js";
  import {
    getRarityPalette,
    resolveAutoPeriod,
    prepareNationTrades,
    aggregatePanelData,
    computeDotRadius,
    computeDotAlpha,
    niceCeil,
    getSeasonReleaseMarkers,
    getSeasonReleaseTs,
    getRollingAverageBounds,
  } from "./tradePlotUtils.js";

  export let loading = false;
  export let buys = [];
  export let sells = [];
  export let timeWindow = null;
  export let onZoom = null;
  export let onResetZoom = null;
  export let onShowAll = null;
  export let outboundTitle = "Sent / Sold";
  export let inboundTitle = "Received / Purchased";
  export let showHeaders = true;
  export let rollingAverage = null;
  export let showBackgroundSeries = true;
  export let avgPriceMode = false;
  // Season of the card being viewed (card page); its release and subsequent
  // season releases are marked on the plots. Null on the nation page, where
  // every season release is marked instead.
  export let cardSeason = null;
  // Settings key holding this graph's default scale ("plotScaleNation" on
  // the nation page, "plotScaleCard" on the card page).
  export let scaleSettingKey = "plotScaleNation";

  const SIZE_KEY_COUNTS = [1, 10, 100];

  let showVolume = true;
  let showValue = true;
  let scaleMode = "log";
  let lastDefaultPlotScale;

  let systemDark = typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : false;
  let mediaQuery = null;
  let mediaListener = null;

  function pickMin(a, b) {
    if (a == null) return b;
    if (b == null) return a;
    return Math.min(a, b);
  }

  function pickMax(a, b) {
    if (a == null) return b;
    if (b == null) return a;
    return Math.max(a, b);
  }

  function maxSeriesField(points, field) {
    let m = 0;
    for (let i = 0; i < points.length; i++) {
      if (points[i][field] > m) m = points[i][field];
    }
    return m;
  }

  function maxBankField(bankBuckets) {
    let m = 0;
    for (let i = 0; i < bankBuckets.length; i++) {
      if (bankBuckets[i].totalBank > m) m = bankBuckets[i].totalBank;
    }
    return m;
  }

  $: isDark = $settingsStore.theme === "dark" || ($settingsStore.theme === "system" && systemDark);
  $: isMidnight = isDark && $settingsStore.midnightMode;
  $: palette = getRarityPalette(isDark, isMidnight, {
    redEpics: $settingsStore.redEpics,
    rainbowLegs: $settingsStore.rainbowLegs,
  });

  $: resolveMaster = $settingsStore.dataFetched
    ? (name) => findPuppetmaster(name)?.master || name
    : null;

  $: partnerGroupMode = $settingsStore.section || "puppets";
  $: resolvePartnerGroup = (() => {
    if (partnerGroupMode === "puppets" && $settingsStore.dataFetched) {
      return (rawName) => {
        const norm = rawName.toLowerCase().replace(/\s+/g, "_");
        const master = findPuppetmaster(norm)?.master || rawName;
        return { key: master.toLowerCase().replace(/\s+/g, "_"), label: master };
      };
    }
    if (partnerGroupMode === "similar-name") {
      return (rawName) => {
        const normKey = normalizeName(rawName);
        return { key: String(normKey || rawName).toLowerCase(), label: null };
      };
    }
    return null;
  })();

  $: prepared = prepareNationTrades(buys, sells, resolveMaster);
  $: showOutbound = prepared.hasAnyOutbound;
  $: showInbound = prepared.hasAnyInbound;
  $: hasAnyRecords = showOutbound || showInbound;

  $: if ($settingsStore?.[scaleSettingKey] !== lastDefaultPlotScale) {
    lastDefaultPlotScale = $settingsStore?.[scaleSettingKey];
    scaleMode = lastDefaultPlotScale === "linear" ? "linear" : "log";
  }
  $: xMin = timeWindow ? timeWindow[0] : prepared.minTs;
  $: xMax = timeWindow ? timeWindow[1] : prepared.maxTs;
  $: effectivePeriod = resolveAutoPeriod(xMin != null && xMax != null ? xMax - xMin : 0);

  $: outboundAgg = aggregatePanelData(prepared.outbound, {
    period: effectivePeriod,
    timeWindow,
    seriesMinTs: xMin,
    seriesMaxTs: xMax,
    scaleMode,
    resolvePartnerGroup,
  });

  $: inboundAgg = aggregatePanelData(prepared.inbound, {
    period: effectivePeriod,
    timeWindow,
    seriesMinTs: xMin,
    seriesMaxTs: xMax,
    scaleMode,
    resolvePartnerGroup,
  });

  // MV graphs at rarity junk values before it becomes calculable and can
  // sit far above every trade price; the MV values inside the visible
  // window must be inside the paid Y domain or the curve is clipped away
  // at the plot edges.
  $: rollingBounds = getRollingAverageBounds(rollingAverage, xMin, xMax);
  $: rollingMinPaid = rollingBounds.min;
  $: rollingMaxPaid = rollingBounds.max;

  $: sharedLogPaidYConfig = {
    hasPaid: outboundAgg.paidTotal > 0 || inboundAgg.paidTotal > 0,
    minPaid: pickMin(pickMin(outboundAgg.minPaid, inboundAgg.minPaid), rollingMinPaid),
    maxPaid: pickMax(pickMax(outboundAgg.maxPaid, inboundAgg.maxPaid), rollingMaxPaid),
    linearCap: null,
  };

  // In linear mode the trade-price cap would flatten MV above it onto the
  // top edge, so drop the cap whenever MV exceeds it.
  $: outboundPaidYConfig = scaleMode === "linear"
    ? {
        hasPaid: outboundAgg.paidTotal > 0,
        minPaid: pickMin(outboundAgg.minPaid, rollingMinPaid),
        maxPaid: pickMax(outboundAgg.maxPaid, rollingMaxPaid),
        linearCap: rollingMaxPaid != null && outboundAgg.linearCap != null && rollingMaxPaid > outboundAgg.linearCap
          ? null
          : outboundAgg.linearCap,
      }
    : sharedLogPaidYConfig;

  $: inboundPaidYConfig = scaleMode === "linear"
    ? {
        hasPaid: inboundAgg.paidTotal > 0,
        minPaid: pickMin(inboundAgg.minPaid, rollingMinPaid),
        maxPaid: pickMax(inboundAgg.maxPaid, rollingMaxPaid),
        linearCap: rollingMaxPaid != null && inboundAgg.linearCap != null && rollingMaxPaid > inboundAgg.linearCap
          ? null
          : inboundAgg.linearCap,
      }
    : sharedLogPaidYConfig;

  // Card page: the card's season onward. Nation page (no card season):
  // every season release, since nation history spans all seasons.
  $: seasonMarkers = getSeasonReleaseMarkers(cardSeason ?? 1);
  // Pinch bounds may reach back to the season launch, not just the first
  // visible trade, so zooming out to the start of the card includes it.
  $: seasonLaunchTs = getSeasonReleaseTs(cardSeason);
  $: plotDataMinTs = (() => {
    if (prepared.minTs == null) return prepared.minTs;
    return seasonLaunchTs != null && seasonLaunchTs < prepared.minTs
      ? seasonLaunchTs
      : prepared.minTs;
  })();

  $: showGiftsStrip = outboundAgg.giftTotal > 0 || inboundAgg.giftTotal > 0;
  $: showBankStrip = outboundAgg.bankCount > 0 || inboundAgg.bankCount > 0;

  $: sharedMaxVolume = niceCeil(Math.max(
    maxSeriesField(outboundAgg.paidSeries, "smoothVolume"),
    maxSeriesField(inboundAgg.paidSeries, "smoothVolume")
  ));
  $: sharedMaxValue = niceCeil(Math.max(
    maxSeriesField(outboundAgg.paidSeries, "smoothValue"),
    maxSeriesField(inboundAgg.paidSeries, "smoothValue")
  ));
  $: sharedMaxBank = Math.max(
    maxBankField(outboundAgg.bankBuckets),
    maxBankField(inboundAgg.bankBuckets)
  );

  onMount(() => {
    if (typeof window !== "undefined" && window.matchMedia) {
      mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
      systemDark = mediaQuery.matches;
      mediaListener = (e) => { systemDark = e.matches; };
      mediaQuery.addEventListener("change", mediaListener);
    }
  });

  onDestroy(() => {
    if (mediaQuery && mediaListener) {
      mediaQuery.removeEventListener("change", mediaListener);
    }
  });
</script>

<div class={showHeaders ? "mt-6" : ""}>
  {#if loading}
    <LoadingTable title="Trade Activity" content="Loading data..." />
  {:else if hasAnyRecords}
    {#if showHeaders}
      <h2 class="text-xl font-semibold font-sans mt-2 mb-2 text-gray-800 dark:text-gray-200">
        Trade Activity
      </h2>
    {/if}

    <!-- Separate Sent/Sold and Received/Purchased Plots -->
    <div class="grid grid-cols-1 {showOutbound && showInbound ? 'lg:grid-cols-2' : ''} gap-2.5 md:gap-4">
      {#if showOutbound}
        <TradePlotCanvas
          title="{outboundTitle}"
          side="outbound"
          paidBuckets={outboundAgg.paidBuckets}
          giftBuckets={outboundAgg.giftBuckets}
          bankBuckets={outboundAgg.bankBuckets}
          paidSeries={outboundAgg.paidSeries}
          paidTotal={outboundAgg.paidTotal}
          paidValue={outboundAgg.paidValue}
          giftTotal={outboundAgg.giftTotal}
          bankValue={outboundAgg.bankValue}
          dataMinTs={plotDataMinTs}
          dataMaxTs={prepared.maxTs}
          {xMin}
          {xMax}
          paidYConfig={outboundPaidYConfig}
          {showGiftsStrip}
          {showBankStrip}
          {sharedMaxVolume}
          {sharedMaxValue}
          {sharedMaxBank}
          {palette}
          {isDark}
          {isMidnight}
          {showVolume}
          {showValue}
          {scaleMode}
          period={effectivePeriod}
          {onZoom}
          {onResetZoom}
          {onShowAll}
          {showHeaders}
          {rollingAverage}
          {showBackgroundSeries}
          {avgPriceMode}
          {seasonMarkers}
        />
      {/if}

      {#if showInbound}
        <TradePlotCanvas
          title="{inboundTitle}"
          side="inbound"
          paidBuckets={inboundAgg.paidBuckets}
          giftBuckets={inboundAgg.giftBuckets}
          bankBuckets={inboundAgg.bankBuckets}
          paidSeries={inboundAgg.paidSeries}
          paidTotal={inboundAgg.paidTotal}
          paidValue={inboundAgg.paidValue}
          giftTotal={inboundAgg.giftTotal}
          bankValue={inboundAgg.bankValue}
          dataMinTs={plotDataMinTs}
          dataMaxTs={prepared.maxTs}
          {xMin}
          {xMax}
          paidYConfig={inboundPaidYConfig}
          {showGiftsStrip}
          {showBankStrip}
          {sharedMaxVolume}
          {sharedMaxValue}
          {sharedMaxBank}
          {palette}
          {isDark}
          {isMidnight}
          {showVolume}
          {showValue}
          {scaleMode}
          period={effectivePeriod}
          {onZoom}
          {onResetZoom}
          {onShowAll}
          {showHeaders}
          {rollingAverage}
          {showBackgroundSeries}
          {avgPriceMode}
          {seasonMarkers}
        />
      {/if}
    </div>

    <!-- Minimal Inline Controls (Log/Linear + Volume/Value + Dot Size Key) -->
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 mt-2 px-1 text-xs text-gray-500 dark:text-gray-400">
      <div class="flex items-center gap-1.5">
        <span class="text-[11px] text-gray-400 dark:text-gray-500">Scale</span>
        <div class="toggle-track inline-flex items-center gap-0.5 p-0.5 bg-gray-200 dark:bg-gray-800 rounded-full">
          {#each [["log", "Log"], ["linear", "Linear"]] as [id, label]}
            {@const active = scaleMode === id}
            <button
              type="button"
              on:click={() => { scaleMode = id; }}
              class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold transition-all {active
                ? 'bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow-sm'
                : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'}"
            >
              {label}
            </button>
          {/each}
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
        {#if showBackgroundSeries}
          <div class="flex items-center gap-3">
            <button
              type="button"
              on:click={() => { showVolume = !showVolume; }}
              class="inline-flex items-center gap-1.5 transition focus:outline-none {showVolume
                ? 'text-gray-600 dark:text-gray-300'
                : 'opacity-40 line-through'}"
            >
              <span class="w-3 h-2 inline-block rounded-[2px] bg-slate-400/30 border-t border-slate-500/60"></span>
              <span>Volume</span>
            </button>

            <button
              type="button"
              on:click={() => { showValue = !showValue; }}
              class="inline-flex items-center gap-1.5 transition focus:outline-none {showValue
                ? 'text-gray-600 dark:text-gray-300'
                : 'opacity-40 line-through'}"
            >
              <svg class="w-3.5 h-2" viewBox="0 0 14 8" aria-hidden="true">
                <line
                  x1="0"
                  y1="4"
                  x2="14"
                  y2="4"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-dasharray="3 2"
                />
              </svg>
              <span>Value</span>
            </button>
          </div>
        {/if}

        <div class="flex items-center gap-2 text-[11px] text-gray-400 dark:text-gray-500 tabular-nums">
          {#each SIZE_KEY_COUNTS as sampleCount}
            {@const r = computeDotRadius(sampleCount)}
            {@const a = computeDotAlpha(sampleCount, isDark, isMidnight)}
            <span class="inline-flex items-center gap-1">
              <span
                class="rounded-full inline-block shrink-0"
                style="width: {r * 2}px; height: {r * 2}px; background-color: {isDark ? 'rgb(156,163,175)' : 'rgb(107,114,128)'}; opacity: {a};"
              ></span>
              <span>{sampleCount}</span>
            </span>
          {/each}
        </div>
      </div>
    </div>
  {/if}
</div>
