<script>
  import { onMount, onDestroy } from "svelte";
  import { settingsStore } from "./settingsStore";
  import TallyTables from "./TallyTables.svelte";
  import CardDetailedTables from "./CardDetailedTables.svelte";
  import GiftFlow from "./GiftFlow.svelte";
  import TradeActivityPlot from "./TradeActivityPlot.svelte";
  import CardLoadingPlaceholder from "./CardLoadingPlaceholder.svelte";
  import { formatLargeNumber, canonicalizeName, uncanonicalizeName } from "./settingsUtils.js";
  import {
    fetchCardData,
    resolveCardId,
    resolveCardSeason,
    tallyCounts,
    makeTallyColumns,
    makeTallyRows,
    buildGiftFlow,
  } from "./dataUtils.js";
  import {
    RANGE_STEPS,
    getTradesTimestampExtent,
    isRangePresetEnabled,
    getRangeWindow,
    stepTimeWindow,
    formatTimeRange,
    buildRollingAverage,
  } from "./tradePlotUtils.js";

  // Requested card identity (owned by the parent + URL). When it changes we load it.
  export let cardId = "";
  export let season = "";
  export let cardName = "";
  export let onSearch = null;

  let activeCardId = "";
  let activeSeason = "";
  let activeName = "";
  let inputName = cardName ? uncanonicalizeName(cardName) : "";
  let inputSeason = season || "";
  let loadedKey = "";

  let trades = [];
  let loading = false;
  let lastCacheTime = null;
  let hasLookup = false;
  let resultsSearchQuery = "";

  let rangePreset = "all";
  let customZoom = null;
  let presetAnchorEnd = null;

  let systemDark =
    typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false;
  let mediaQuery = null;
  let mediaListener = null;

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

  $: requestedKey = (cardName || cardId) ? `${cardName || cardId}|${season}` : "";
  $: if (requestedKey && requestedKey !== loadedKey) {
    activeName = cardName ? canonicalizeName(cardName) : "";
    activeCardId = cardId ? String(cardId) : "";
    activeSeason = String(season || "");
    inputName = cardName ? uncanonicalizeName(cardName) : "";
    inputSeason = String(season || "");
    loadCard(false);
  }

  async function loadCard(forceRefresh = false) {
    if (!activeName && !activeCardId) return;
    loading = true;
    const requestedSeason = activeSeason;
    // Resolve the valid card season before asking Maki for its trade history.
    let id = activeCardId;
    let seasonValue = activeSeason;
    let resolved = activeName
      ? await resolveCardId(activeName, activeSeason || undefined)
      : null;
    if (!resolved && id) {
      resolved = await resolveCardSeason(id, seasonValue || undefined);
    }
    if (resolved) {
      id = resolved.id;
      seasonValue = resolved.season || seasonValue;
    } else if (!id) {
      id = "";
    }
    activeCardId = id;
    activeSeason = seasonValue;
    loadedKey = `${activeName || activeCardId}|${activeSeason}`;
    if (onSearch && String(seasonValue || "") !== String(requestedSeason || "")) {
      onSearch(activeName, seasonValue, id);
    }
    let fetched = [];
    let cacheTime = null;
    if (id && seasonValue) {
      ({ trades: fetched, cacheTime } = await fetchCardData(id, seasonValue, forceRefresh));
    }
    trades = fetched;
    // Card views default to the full history rather than a rolling window.
    rangePreset = "all";
    customZoom = null;
    presetAnchorEnd = null;
    lastCacheTime = cacheTime;
    hasLookup = true;
    loading = false;
  }

  async function handleLookup() {
    const rawName = inputName.trim();
    const s = inputSeason.trim();
    if (!rawName) {
      alert("Please enter a nation name.");
      return;
    }
    const canonical = canonicalizeName(rawName);
    // Drop the previous card face/data immediately so the old one never lingers,
    // and show the new card face right away from the name we already know.
    trades = [];
    lastCacheTime = null;
    loadedKey = "";
    loading = true;
    activeName = canonical;
    activeCardId = "";
    activeSeason = s;
    const resolved = await resolveCardId(canonical, s || undefined);
    const id = resolved?.id || "";
    const resolvedSeason = resolved?.season || s;
    if (onSearch) {
      onSearch(canonical, resolvedSeason, id);
    } else {
      activeCardId = id;
      activeSeason = resolvedSeason;
      loadCard();
    }
  }

  function handleEnter(e) {
    if (e.key === "Enter") handleLookup();
  }

  // Card fields (name/rarity/season) are intentionally not drawn in the UI:
  // they will be part of the card face once the image integration lands.

  // Nagi renders the full card face (name, rarity, season, region, motto) for a
  // 280-wide embed. Prefer the name we already searched by so the face shows
  // immediately while the trade data loads, falling back to the loaded trades.
  $: cardNationName = activeName || (trades[0]?.card_name ? canonicalizeName(trades[0].card_name) : "");
  $: isDarkTheme =
    $settingsStore.theme === "dark" ||
    ($settingsStore.theme === "system" && systemDark);
  // Nagi serves the newest season when /season/<n> is omitted.
  $: cardEmbedUrl = cardNationName
    ? `https://nagi.rotenaple.com/embed/card/${cardNationName}${activeSeason ? `/season/${activeSeason}` : ""}?theme=${isDarkTheme ? "dark" : "light"}`
    : "";
  // Remount the iframe whenever the identity changes so the previous card face
  // cannot linger while the new embed loads.
  $: cardEmbedKey = `${cardNationName}|${activeSeason}|${isDarkTheme ? "dark" : "light"}`;

  $: tsExtent = getTradesTimestampExtent(trades, []);
  $: activeTimeWindow =
    customZoom ||
    getRangeWindow(
      rangePreset,
      tsExtent.minTs,
      tsExtent.maxTs,
      presetAnchorEnd ?? tsExtent.maxTs
    );
  $: isFiltered = activeTimeWindow !== null;
  $: canStepOlder = Boolean(
    activeTimeWindow &&
      tsExtent.minTs != null &&
      activeTimeWindow[0] > tsExtent.minTs + 0.5
  );
  $: canStepNewer = Boolean(
    activeTimeWindow &&
      tsExtent.maxTs != null &&
      activeTimeWindow[1] < tsExtent.maxTs - 0.5
  );
  $: activeStepLabel = RANGE_STEPS.find((s) => s.id === rangePreset)?.label || "";
  $: filterLabel = customZoom ? "Custom" : isFiltered ? activeStepLabel : "";
  $: filterTitle = activeTimeWindow
    ? formatTimeRange(activeTimeWindow[0], activeTimeWindow[1])
    : "";

  $: visibleTrades = activeTimeWindow
    ? trades.filter(
        (t) =>
          t.timestamp >= activeTimeWindow[0] && t.timestamp <= activeTimeWindow[1]
      )
    : trades;

  // Rolling average of paid selling price over a fixed 20-trade window.
  $: rollingAverage = buildRollingAverage(visibleTrades, 20);

  function countByKind(records) {
    let gifts = 0;
    let paid = 0;
    if (Array.isArray(records)) {
      for (let i = 0; i < records.length; i++) {
        if (records[i].price === 0) gifts++;
        else paid++;
      }
    }
    return { gifts, paid };
  }

  $: allCounts = countByKind(trades);
  $: fullCacheTime = lastCacheTime ? new Date(lastCacheTime).toLocaleString() : "";
  $: traderCount = (() => {
    const seen = new Set();
    for (const t of trades) {
      if (t.buyer) seen.add(t.buyer.toLowerCase());
      if (t.seller) seen.add(t.seller.toLowerCase());
    }
    return seen.size;
  })();
  $: allTimeCounts = {
    sellGifts: allCounts.gifts,
    buyGifts: allCounts.gifts,
    sellTrades: allCounts.paid,
    buyTrades: allCounts.paid,
    paid: allCounts.paid,
    gifts: allCounts.gifts,
  };

  $: sellTallyGifts =
    $settingsStore && tallyCounts(visibleTrades, "seller", false, "tallySent");
  $: sellTallyTrades =
    $settingsStore && tallyCounts(visibleTrades, "seller", true, "tallySent");
  $: buyTallyGifts =
    $settingsStore && tallyCounts(visibleTrades, "buyer", false, "tallyReceived");
  $: buyTallyTrades =
    $settingsStore && tallyCounts(visibleTrades, "buyer", true, "tallyReceived");
  $: giftFlow = $settingsStore && buildGiftFlow(visibleTrades, "gifts");
  $: tradeFlow = $settingsStore && buildGiftFlow(visibleTrades, "trades");

  function handleSelectRange(stepId) {
    if (!isRangePresetEnabled(stepId, tsExtent.minTs, tsExtent.maxTs)) return;
    rangePreset = stepId;
    customZoom = null;
    presetAnchorEnd = null;
  }

  function handleShowAll() {
    rangePreset = "all";
    customZoom = null;
    presetAnchorEnd = null;
  }

  function handleZoom(range) {
    if (!Array.isArray(range) || range.length < 2) return;
    let t0 = Math.min(range[0], range[1]);
    let t1 = Math.max(range[0], range[1]);
    if (
      tsExtent.minTs != null &&
      tsExtent.maxTs != null &&
      tsExtent.maxTs > tsExtent.minTs
    ) {
      const fullSpan = tsExtent.maxTs - tsExtent.minTs;
      const minSpan = Math.min(fullSpan, 60);
      t0 = Math.max(tsExtent.minTs, t0);
      t1 = Math.min(tsExtent.maxTs, t1);
      if (t1 - t0 < minSpan) {
        const mid = (t0 + t1) / 2;
        t0 = Math.max(tsExtent.minTs, mid - minSpan / 2);
        t1 = Math.min(tsExtent.maxTs, t0 + minSpan);
        t0 = Math.max(tsExtent.minTs, t1 - minSpan);
      }
      if (t1 - t0 >= fullSpan * 0.985) {
        handleShowAll();
        return;
      }
    }
    customZoom = [t0, t1];
    presetAnchorEnd = null;
  }

  function handleStepWindow(direction) {
    if (!activeTimeWindow) return;
    const next = stepTimeWindow(
      activeTimeWindow,
      direction,
      tsExtent.minTs,
      tsExtent.maxTs
    );
    if (!next) return;
    if (customZoom) {
      customZoom = next;
    } else {
      presetAnchorEnd = next[1] >= tsExtent.maxTs - 0.5 ? null : next[1];
    }
  }

  function handleResetZoom() {
    if (customZoom) customZoom = null;
  }
</script>

<div class="w-full flex flex-wrap items-center gap-2 gap-y-3">
  <!-- Search bar -->
  <div class="flex items-center gap-2 w-full max-w-xl">
    <div
      class="flex items-center flex-1 min-w-0 h-[42px] rounded-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-sm px-4 transition-colors focus-within:ring-2 focus-within:ring-gray-500 focus-within:border-gray-500"
    >
      <input
        type="text"
        bind:value={inputName}
        on:keydown={handleEnter}
        placeholder="Nation name"
        aria-label="Nation name"
        class="flex-1 min-w-0 bg-transparent py-2 text-gray-900 dark:text-gray-100 placeholder-gray-400 text-left focus:outline-none"
      />
      <span class="mx-2 h-5 w-px bg-gray-300 dark:bg-gray-600 shrink-0" aria-hidden="true"></span>
      <input
        type="text"
        inputmode="numeric"
        bind:value={inputSeason}
        on:keydown={handleEnter}
        placeholder="Season"
        aria-label="Season (optional)"
        class="w-14 shrink-0 bg-transparent py-2 text-gray-900 dark:text-gray-100 placeholder-gray-400 text-left focus:outline-none"
      />
    </div>
    <button
      on:click={handleLookup}
      disabled={loading}
      class="bg-gray-800 hover:bg-gray-900 dark:bg-gray-200 dark:hover:bg-gray-100 text-white dark:text-gray-900 font-bold py-2 px-6 rounded-full focus:outline-none transition shadow-md shrink-0 disabled:opacity-50 disabled:cursor-not-allowed min-w-[7.5rem]"
    >
      {loading ? "Loading..." : "Lookup"}
    </button>
  </div>

  <!-- Range selector + cache/refresh, inline right. Kept mounted while a new
       lookup is loading so the grid below does not jump up and back. -->
  {#if (lastCacheTime && trades.length > 0) || loading}
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 ml-auto min-h-[34px]">
      {#if isFiltered && filterTitle}
        <div class="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
          <button
            type="button"
            disabled={!canStepOlder}
            on:click={() => handleStepWindow(-1)}
            aria-label="Older period"
            class="w-6 h-6 inline-flex items-center justify-center rounded-full border transition shrink-0 {canStepOlder ? 'border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700' : 'border-gray-200 dark:border-gray-700/70 text-gray-300 dark:text-gray-600 opacity-45 cursor-not-allowed'}"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
          </button>
          <span class="whitespace-nowrap">{filterTitle}</span>
          <button
            type="button"
            disabled={!canStepNewer}
            on:click={() => handleStepWindow(1)}
            aria-label="Newer period"
            class="w-6 h-6 inline-flex items-center justify-center rounded-full border transition shrink-0 {canStepNewer ? 'border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700' : 'border-gray-200 dark:border-gray-700/70 text-gray-300 dark:text-gray-600 opacity-45 cursor-not-allowed'}"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
          </button>
        </div>
      {/if}
      <div class="toggle-track flex items-center gap-1 p-1 bg-gray-200 dark:bg-gray-800 rounded-full w-fit max-w-full">
        {#if customZoom}
          <button
            type="button"
            class="px-3 py-1 rounded-full text-[11px] font-bold uppercase transition-all bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow"
          >
            Custom
          </button>
          <span
            class="w-px h-3.5 bg-gray-300 dark:bg-gray-600 mx-0.5 shrink-0"
            aria-hidden="true"
          ></span>
        {/if}
        {#each RANGE_STEPS as step}
          {@const enabled = isRangePresetEnabled(step.id, tsExtent.minTs, tsExtent.maxTs)}
          {@const active = !customZoom && rangePreset === step.id}
          <button
            type="button"
            disabled={!enabled}
            on:click={() => handleSelectRange(step.id)}
            class="px-3 py-1 rounded-full text-[11px] font-bold uppercase transition-all {active
              ? 'bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow'
              : enabled
                ? 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                : 'text-gray-400 dark:text-gray-600 opacity-35 cursor-not-allowed'}"
          >
            {step.label}
          </button>
        {/each}
      </div>
    </div>
  {/if}
</div>

{#if lastCacheTime || loading || hasLookup}
  <div class="mt-1.5 flex min-h-[18px] items-center justify-end gap-1.5 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
    {#if lastCacheTime && trades.length > 0}
      <span>Cached {fullCacheTime}</span>
      <span class="text-gray-300 dark:text-gray-600 select-none" aria-hidden="true">·</span>
      <button
        type="button"
        on:click={() => loadCard(true)}
        class="inline-flex items-center gap-1 hover:text-gray-800 dark:hover:text-gray-200 transition"
        title="Refresh cached data"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
        Refresh
      </button>
    {:else if loading}
      <span class="opacity-60">Loading…</span>
    {/if}
  </div>

  <div class="mt-3 grid grid-cols-1 xl:grid-cols-[280px_minmax(0,1fr)] gap-6 xl:gap-10 items-start">
    <!-- Card column: card face + summary stats -->
    <div class="w-full max-w-[280px] mx-auto xl:mx-0 xl:sticky xl:top-6">
      {#if loading && !cardEmbedUrl}
        <CardLoadingPlaceholder label="Loading card…" aspect="aspect-[280/400]" />
      {:else if cardEmbedUrl}
        {#key cardEmbedKey}
          <div class="relative w-full rounded-lg overflow-hidden bg-white dark:bg-gray-800 shadow-sm">
            <iframe
              src={cardEmbedUrl}
              title="Card"
              scrolling="no"
              loading="lazy"
              class="block w-full border-0 bg-transparent pointer-events-none"
              style="aspect-ratio: 280 / 400;"
            ></iframe>
            <a
              href={`https://www.nationstates.net/page=deck/card=${activeCardId}/season=${activeSeason}`}
              target="_blank"
              rel="noopener noreferrer"
              class="absolute inset-0 z-10 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-500"
              aria-label="View card on NationStates"
              title="View card on NationStates"
            ></a>
          </div>
        {/key}
      {:else}
        <div
          class="aspect-[280/400] w-full rounded-lg border border-dashed border-gray-300 dark:border-gray-700 bg-gray-100 dark:bg-gray-800/60 flex items-center justify-center text-center px-3"
        >
          <span class="text-xs font-medium uppercase tracking-wide text-gray-400 dark:text-gray-500">
            Card image coming soon
          </span>
        </div>
      {/if}
      {#if lastCacheTime}
        <div class="mt-3 text-xs text-gray-500 dark:text-gray-400 tabular-nums text-center xl:text-left leading-relaxed">
          {formatLargeNumber(allCounts.paid)} paid · {formatLargeNumber(allCounts.gifts)} gifts · {formatLargeNumber(traderCount)} traders
        </div>
      {/if}
    </div>

    <!-- History column -->
    <div class="min-w-0">
      {#if loading}
        <CardLoadingPlaceholder label="Loading trade history…" aspect="min-h-[320px]" />
      {:else if trades.length === 0}
        <p class="text-gray-500 dark:text-gray-400 text-sm">
          No trades found for this card.
        </p>
      {:else if !$settingsStore.dataFetched}
        <CardLoadingPlaceholder label="Preparing nation data…" aspect="min-h-[320px]" />
      {:else}
        <TradeActivityPlot
          {loading}
          buys={visibleTrades}
          sells={[]}
          timeWindow={activeTimeWindow}
          onZoom={handleZoom}
          onResetZoom={handleResetZoom}
          onShowAll={handleShowAll}
          inboundTitle="All Trades"
          showHeaders={false}
          showBackgroundSeries={false}
          avgPriceMode={true}
          {rollingAverage}
        />

        <div class="mb-5 grid grid-cols-1 xl:grid-cols-2 gap-4 xl:gap-6 items-start">
          <GiftFlow
            flow={giftFlow}
            globalSearch={resultsSearchQuery}
            title="Gift Flows"
          />
          <GiftFlow
            flow={tradeFlow}
            globalSearch={resultsSearchQuery}
            title="Trade Flows"
            mode="trades"
          />
        </div>

        <div class="mt-1 mb-4 flex flex-col gap-1.5 sm:flex-row sm:items-center">
          <input
            type="search"
            bind:value={resultsSearchQuery}
            placeholder="Filter all results: nations, masters, cards"
            aria-label="Filter all results"
            class="w-full sm:max-w-md h-[42px] rounded-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-4 py-2 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 text-left shadow-sm transition-colors focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500"
          />
        </div>

        <TallyTables
          {loading}
          {sellTallyGifts}
          {buyTallyGifts}
          {sellTallyTrades}
          {buyTallyTrades}
          {makeTallyColumns}
          {makeTallyRows}
          {filterLabel}
          {filterTitle}
          {allTimeCounts}
          onShowAll={handleShowAll}
          globalSearch={resultsSearchQuery}
        />

        <CardDetailedTables
          {loading}
          trades={visibleTrades}
          avgSeries={rollingAverage}
          {filterLabel}
          {filterTitle}
          {allTimeCounts}
          onShowAll={handleShowAll}
          globalSearch={resultsSearchQuery}
        />
      {/if}
    </div>
  </div>
{/if}
