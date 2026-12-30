<script>
  import { onMount, onDestroy } from "svelte";
  import { settingsStore } from "./settingsStore";
  import TallyTables from "./TallyTables.svelte";
  import CacheRefresh from "./CacheRefresh.svelte";
  import Spinner from "./Spinner.svelte";
  import CardDetailedTables from "./CardDetailedTables.svelte";
  import CardUsageTables from "./CardUsageTables.svelte";
  import { analyzeCardUsage } from "./cardGrouping.js";
  import { findPuppetmaster } from "./sheetFetch.js";
  import GiftFlow from "./GiftFlow.svelte";
  import TradeActivityPlot from "./TradeActivityPlot.svelte";
  import CardLoadingPlaceholder from "./CardLoadingPlaceholder.svelte";
  import { formatLargeNumber, canonicalizeName, uncanonicalizeName } from "./settingsUtils.js";
  import {
    fetchCardData,
    fetchCardSeasons,
    fetchRandomCardData,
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
    formatTimeRangeNumeric,
    timeRangeLabelWidthCh,
    buildRollingAverage,
    getAllRangeWindow,
    getSeasonReleaseTs,
    SEASON_COLORS,
  } from "./tradePlotUtils.js";

  // Rarity pip colours for the season-tab previews, mirroring Nagi's
  // .season-tab__rarity (values = rarityMidnight palette in
  // tailwind.config.cjs). Keyed by Nagi's rarity word for the season.
  const RARITY_PIP_COLORS = {
    legendary: "#FACC15",
    epic: "#FF8C1A",
    "ultra-rare": "#B366FF",
    rare: "#3399FF",
    uncommon: "#00E676",
    common: "#D1D5DB",
  };

  // Requested card identity (owned by the parent + URL). When it changes we load it.
  export let cardId = "";
  export let season = "";
  export let cardName = "";
  export let onSearch = null;

  let activeCardId = "";
  let activeSeason = "";
  let seasonChoices = [];
  let seasonChoicesCardId = "";
  let cardLoadSequence = 0;
  let randomLoading = false;
  let activeName = "";
  let inputName = cardName ? uncanonicalizeName(cardName) : "";
  let inputSeason = season || "";
  let loadedKey = "";

  let trades = [];
  let loading = false;
  let lastCacheTime = null;
  let hasLookup = false;
  let loadError = "";
  let revalidating = false;
  let notice = "";
  let noticeTimer = null;
  let cardFaceLoaded = false;
  let resultsSearchQuery = "";

  function showNotice(message) {
    notice = message;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice = ""; }, 5000);
  }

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
    const loadSequence = ++cardLoadSequence;
    loading = true;
    loadError = "";
    const incomingKey = `${activeName || activeCardId}|${activeSeason}`;
    const hadPreviousCard = !!loadedKey;
    const identityChanged = hadPreviousCard && incomingKey !== loadedKey;
    if (identityChanged) {
      // Identity changed (link click / season switch): don't let the old
      // card's counts, chips and range state linger over the new load.
      trades = [];
      lastCacheTime = null;
      rangePreset = "all";
      customZoom = null;
      presetAnchorEnd = null;
      seasonChoices = [];
      seasonChoicesCardId = "";
      resultsSearchQuery = "";
    }
    const requestedSeason = activeSeason;
    try {
      // Resolve the valid card season before asking Maki for its trade history.
      let id = activeCardId;
      let seasonValue = activeSeason;
      let resolved = activeName
        ? await resolveCardId(activeName, activeSeason || undefined)
        : null;
      if (loadSequence !== cardLoadSequence) return;
      if (!resolved && id) {
        resolved = await resolveCardSeason(id, seasonValue || undefined);
        if (loadSequence !== cardLoadSequence) return;
      }
      if (resolved) {
        id = resolved.id;
        seasonValue = resolved.season || seasonValue;
      } else if (!id) {
        id = "";
      }
      activeCardId = id;
      activeSeason = seasonValue;
      // Keep the season text field showing the validated season: blank,
      // invalid, and skipped requests redirect to the newest valid season
      // during resolution, and the field must match what is displayed
      // (the reactive prop sync misses this self-redirect via onSearch).
      inputSeason = String(seasonValue || "");
      if (id && seasonChoicesCardId !== id) {
        seasonChoices = [];
        const metadata = await fetchCardSeasons(id);
        if (loadSequence !== cardLoadSequence) return;
        if (metadata) {
          seasonChoicesCardId = id;
          seasonChoices = metadata.seasons;
          if (!activeName && metadata.name) activeName = canonicalizeName(metadata.name);
        }
      }
      loadedKey = `${activeName || activeCardId}|${activeSeason}`;
      if (onSearch && (String(seasonValue || "") !== String(requestedSeason || "") || (id && String(id) !== String(cardId || "")) || !cardName && activeName)) {
        onSearch(activeName, seasonValue, id);
      }
      let fetched = [];
      let cacheTime = null;
      let fetchError = null;
      let refreshedFresh = false;
      if (id && seasonValue) {
        const fetchResult = await fetchCardData(id, seasonValue, forceRefresh, {
          onUpdate: (fresh) => {
            if (loadSequence !== cardLoadSequence) return;
            refreshedFresh = true;
            trades = fresh.trades;
            lastCacheTime = fresh.cacheTime;
            loadError = "";
          },
        });
        ({ trades: fetched, cacheTime, error: fetchError } = fetchResult);
        if (fetchResult.source === "cache-stale") {
          revalidating = true;
          fetchResult.revalidated?.then(() => {
            if (loadSequence === cardLoadSequence) revalidating = false;
          });
        }
      }
      if (loadSequence !== cardLoadSequence) return;
      if (!refreshedFresh) trades = fetched;
      if (!hadPreviousCard || identityChanged) {
        // New card/season defaults to the full history rather than a
        // rolling window. Same-card refresh preserves the current zoom.
        rangePreset = "all";
        customZoom = null;
        presetAnchorEnd = null;
      }
      lastCacheTime = cacheTime;
      hasLookup = true;
      if (fetchError) {
        const label = activeName ? uncanonicalizeName(activeName) : "this card";
        loadError = cacheTime
          ? `Couldn't refresh trades — showing cached data from ${new Date(cacheTime).toLocaleString()}.`
          : `Couldn't load trades for ${label}${seasonValue ? ` (Season ${seasonValue})` : ""}. Check your connection and try again.`;
      } else if (!id || !seasonValue) {
        loadError = `Couldn't find a card for ${activeName ? uncanonicalizeName(activeName) : "that id"}${requestedSeason ? ` in Season ${requestedSeason}` : ""}. Check the name and season, then try again.`;
      }
    } catch (err) {
      if (loadSequence !== cardLoadSequence) return;
      console.error("Failed to load card:", err);
      hasLookup = true;
      loadError = "Couldn't reach the card lookup service. Check your connection and try again.";
    } finally {
      if (loadSequence === cardLoadSequence) loading = false;
    }
  }

  async function handleLookup() {
    if (loading || randomLoading) return;
    const rawName = inputName.trim();
    const s = inputSeason.trim();
    if (!rawName) {
      showNotice("Please enter a nation name — card lookup needs a nation name.");
      return;
    }
    if (s && !/^\d+$/.test(s)) {
      showNotice("Season should be a number (or blank for the latest season).");
      return;
    }
    showNotice("");
    loadError = "";
    const canonical = canonicalizeName(rawName);
    // Drop the previous card face/data immediately so the old one never lingers,
    // and show the new card face right away from the name we already know.
    // Resolution happens exactly once, inside loadCard (previously this
    // handler resolved, then loadCard resolved the same card again).
    trades = [];
    lastCacheTime = null;
    loadedKey = "";
    loading = true;
    seasonChoices = [];
    seasonChoicesCardId = "";
    cardLoadSequence++;
    activeName = canonical;
    activeCardId = "";
    activeSeason = s;
    if (onSearch) {
      onSearch(canonical, s, "");
    } else {
      loadCard();
    }
  }

  function handleEnter(e) {
    if (e.key === "Enter") handleLookup();
  }

  function selectSeason(value) {
    const selected = String(value);
    if (!selected || selected === activeSeason || loading) return;
    inputSeason = selected;
    const option = seasonChoices.find((o) => String(o.season) === selected);
    const sid = option?.cardId || "";
    if (onSearch) {
      onSearch(activeName, selected, sid);
    } else {
      activeSeason = selected;
      if (sid) activeCardId = sid;
      loadedKey = "";
      loadCard(false);
    }
  }

  async function handleRandomCard() {
    if (loading || randomLoading) return;
    randomLoading = true;
    const loadSequence = ++cardLoadSequence;
    try {
      const result = await fetchRandomCardData();
      if (loadSequence !== cardLoadSequence) return;
      if (!result?.card) {
        showNotice("Could not load a random card. Please try again.");
        return;
      }
      const name = canonicalizeName(result.card.name || "");
      const id = String(result.card.cardid);
      const selectedSeason = String(result.card.season);
      if (!name || !id || !selectedSeason) {
        showNotice("The random card response was incomplete.");
        return;
      }
      loadError = "";
      trades = [];
      lastCacheTime = null;
      seasonChoices = result.seasons;
      seasonChoicesCardId = id;
      activeName = name;
      activeCardId = id;
      activeSeason = selectedSeason;
      inputName = uncanonicalizeName(name);
      inputSeason = selectedSeason;
      loadedKey = "";
      loading = true;
      if (onSearch) onSearch(name, selectedSeason, id);
      else loadCard(false);
    } finally {
      randomLoading = false;
    }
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
  // Only embed seasons present in Nagi's catalog: it 404s for nations it
  // doesn't know and silently serves the newest catalogued season for an
  // uncatalogued one, so an unvalidated requested season must not reach
  // the embed. Validation (dataUtils) guarantees activeSeason is
  // catalogued; the face appears once seasonChoices load to confirm it.
  $: activeSeasonKnownToNagi = seasonChoices.some(
    (o) => String(o.season) === String(activeSeason)
  );
  $: cardEmbedUrl =
    cardNationName && activeSeason && activeSeasonKnownToNagi
      ? `https://nagi.rotenaple.com/embed/card/${cardNationName}/season/${activeSeason}?theme=${isDarkTheme ? "dark" : "light"}`
      : "";
  // Remount the iframe whenever the identity changes so the previous card face
  // cannot linger while the new embed loads.
  $: cardEmbedKey = `${cardNationName}|${activeSeason}|${isDarkTheme ? "dark" : "light"}`;
  $: if (cardEmbedKey) cardFaceLoaded = false;

  // Zoom/step bounds start at the card's season launch rather than its
  // first trade (which can be ~2 weeks later): windows anchored to the
  // earliest trades then still include the launch, instead of losing the
  // season-start marker just outside the padded domain.
  $: tsExtent = (() => {
    const extent = getTradesTimestampExtent(trades, []);
    const launch = getSeasonReleaseTs(activeSeason);
    if (launch == null) return extent;
    return {
      ...extent,
      minTs: extent.minTs == null || launch < extent.minTs ? launch : extent.minTs,
    };
  })();
  // Captured once on load: "present" for the `all` window and the rolling
  // average carry-forward below.
  $: nowTs = Math.floor(Date.now() / 1000);
  // `all` zooms from the card's season release date to the present (falling
  // back to the full data extent for unknown seasons).
  $: allTimeWindow = getAllRangeWindow(activeSeason, nowTs);
  $: activeTimeWindow =
    customZoom ||
    (rangePreset === "all"
      ? allTimeWindow
      : getRangeWindow(
          rangePreset,
          tsExtent.minTs,
          tsExtent.maxTs,
          presetAnchorEnd ?? tsExtent.maxTs
        ));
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
  $: filterWidthCh = activeTimeWindow
    ? timeRangeLabelWidthCh(activeTimeWindow[0], activeTimeWindow[1])
    : 0;
  $: filterRangeLabel = activeTimeWindow
    ? formatTimeRangeNumeric(activeTimeWindow[0], activeTimeWindow[1])
    : "";

  $: visibleTrades = activeTimeWindow
    ? trades.filter(
        (t) =>
          t.timestamp >= activeTimeWindow[0] && t.timestamp <= activeTimeWindow[1]
      )
    : trades;

  // NationStates market-value history: median of the last 24 directional
  // buyer/seller pairs (see buildRollingAverage), computed over the card's
  // full history (not the zoom-filtered trades) so values never depend on
  // the current zoom level; the last value is carried forward to the present.
  $: rollingAverage = buildRollingAverage(trades, 24, 2000, nowTs, getSeasonReleaseTs(activeSeason));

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
  // Same puppetmaster resolver the plot uses, so transfer-usage detection on
  // this page matches the plot's bank-transfer detection.
  let cachedCardResolveMaster = null;
  $: resolveCardMaster = (() => {
    if (!$settingsStore.dataFetched) {
      cachedCardResolveMaster = null;
      return null;
    }
    if (!cachedCardResolveMaster) {
      cachedCardResolveMaster = (name) => findPuppetmaster(name)?.master || name;
    }
    return cachedCardResolveMaster;
  })();

  // Backing/transfer usage for the visible range, shared between the usage
  // tables and the per-trade row markers in the detail tables below.
  $: cardUsage = analyzeCardUsage(visibleTrades, resolveCardMaster);
  $: cardRowMarkers = (() => {
    const map = new Map();
    for (const r of cardUsage.bankPaidRecords) map.set(r, "bank");
    for (const r of cardUsage.bankGiftRecords) map.set(r, "bank");
    for (const r of cardUsage.backedBuyRecords) map.set(r, "backed");
    return map.size > 0 ? map : null;
  })();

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
        placeholder="Testlandia"
        aria-label="Nation"
        class="flex-1 min-w-0 bg-transparent py-2 text-gray-900 dark:text-gray-100 placeholder-gray-400 text-left focus:outline-none"
      />
      <span class="mx-2 h-5 w-px bg-gray-300 dark:bg-gray-600 shrink-0" aria-hidden="true"></span>
      <input
        type="text"
        inputmode="numeric"
        bind:value={inputSeason}
        on:keydown={handleEnter}
        placeholder="5"
        aria-label="Season"
        class="w-9 shrink-0 bg-transparent py-2 text-gray-900 dark:text-gray-100 placeholder-gray-400 text-left focus:outline-none"
      />
      <span class="mx-2 h-5 w-px bg-gray-300 dark:bg-gray-600 shrink-0" aria-hidden="true"></span>
      <button
        type="button"
        on:click={handleRandomCard}
        disabled={loading || randomLoading}
        aria-label="Random card"
        title="Random card"
        class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-gray-400 transition hover:bg-gray-100 hover:text-gray-700 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-gray-700 dark:hover:text-gray-200"
      >
        {#if randomLoading}
          <Spinner size="h-4 w-4" />
        {:else}
          <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="3" />
            <circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" />
            <circle cx="16" cy="8" r="1.5" fill="currentColor" stroke="none" />
            <circle cx="8" cy="16" r="1.5" fill="currentColor" stroke="none" />
            <circle cx="16" cy="16" r="1.5" fill="currentColor" stroke="none" />
            <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
          </svg>
        {/if}
      </button>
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
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 ml-auto min-h-[34px] max-sm:w-full">
      {#if isFiltered && filterTitle}
        <div class="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 tabular-nums max-sm:w-full">
          <button
            type="button"
            disabled={loading || !canStepOlder}
            on:click={() => handleStepWindow(-1)}
            aria-label="Older period"
            class="w-6 h-6 inline-flex items-center justify-center rounded-full border transition shrink-0 {canStepOlder ? 'border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700' : 'border-gray-200 dark:border-gray-700/70 text-gray-300 dark:text-gray-600 opacity-45 cursor-not-allowed'}"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
          </button>
          <span class="range-stepper-label max-sm:flex-1" style={filterWidthCh ? `min-width:${filterWidthCh}ch` : undefined}>{filterRangeLabel || filterTitle}</span>
          <button
            type="button"
            disabled={loading || !canStepNewer}
            on:click={() => handleStepWindow(1)}
            aria-label="Newer period"
            class="w-6 h-6 inline-flex items-center justify-center rounded-full border transition shrink-0 {canStepNewer ? 'border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700' : 'border-gray-200 dark:border-gray-700/70 text-gray-300 dark:text-gray-600 opacity-45 cursor-not-allowed'}"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
          </button>
        </div>
      {/if}
      <div class="toggle-track flex items-center gap-1 p-1 bg-gray-200 dark:bg-gray-800 rounded-full w-fit max-w-full max-sm:order-first max-sm:w-full">
        {#if customZoom}
          <span
            aria-current="true"
            class="shrink-0 px-3 py-1 rounded-full text-[11px] font-bold uppercase transition-all bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow"
          >
            Custom
          </span>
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
            disabled={loading || !enabled}
            aria-pressed={active}
            on:click={() => handleSelectRange(step.id)}
            class="px-3 py-1 max-sm:flex-1 rounded-full text-[11px] font-bold uppercase transition-all {active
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

{#if notice}
  <p role="alert" class="mt-1.5 text-xs text-red-600 dark:text-red-400">{notice}</p>
{/if}

{#if loadError}
  <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-700 dark:text-red-300" role="alert">
    <span>{loadError}</span>
    <button
      type="button"
      disabled={loading}
      on:click={() => loadCard(true)}
      class="font-semibold underline decoration-dotted underline-offset-2 hover:no-underline focus:outline-none disabled:opacity-60 disabled:cursor-wait"
    >
      Retry
    </button>
  </div>
{/if}

{#if lastCacheTime || loading || hasLookup}
  <div class="mt-1.5 flex min-h-[18px] items-center justify-end max-sm:justify-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
    {#if lastCacheTime}
      <CacheRefresh cacheTime={lastCacheTime} onRefresh={() => loadCard(true)} loading={loading || revalidating} />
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
            {#if !cardFaceLoaded}
              <div class="absolute inset-0">
                <CardLoadingPlaceholder label="Loading card…" aspect="h-full" />
              </div>
            {/if}
            <iframe
              src={cardEmbedUrl}
              title="Card"
              scrolling="no"
              on:load={() => (cardFaceLoaded = true)}
              class="block w-full border-0 bg-transparent pointer-events-none transition-opacity duration-300 {cardFaceLoaded ? 'opacity-100' : 'opacity-0'}"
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
      {:else if activeCardId && activeSeason}
        <a
          href={`https://www.nationstates.net/page=deck/card=${activeCardId}/season=${activeSeason}`}
          target="_blank"
          rel="noopener noreferrer"
          title="Card face not available yet — view on NationStates"
          aria-label="View card on NationStates"
          class="aspect-[280/400] w-full rounded-lg border border-dashed border-gray-300 dark:border-gray-700 bg-gray-100 dark:bg-gray-800/60 flex items-center justify-center text-center px-3 transition-colors hover:border-gray-400 dark:hover:border-gray-500"
        >
          <span class="text-xs font-medium uppercase tracking-wide text-gray-400 dark:text-gray-500">
            Card face coming soon<br />View on NationStates
          </span>
        </a>
      {:else}
        <div
          class="aspect-[280/400] w-full rounded-lg border border-dashed border-gray-300 dark:border-gray-700 bg-gray-100 dark:bg-gray-800/60 flex items-center justify-center text-center px-3"
        >
          <span class="text-xs font-medium uppercase tracking-wide text-gray-400 dark:text-gray-500">
            Card image coming soon
          </span>
        </div>
      {/if}
      {#if seasonChoices.length > 1}
        <!-- Season tabs, modelled on Nagi's .season-tab: one equal-width
             row for however many seasons exist, flag preview fully
             uncovered, season label as a coloured strip below the thumb
             (black text on the adjusted season fills is ≥10:1). -->
        <div class="mt-2 flex gap-1.5" aria-label="Available card seasons">
          {#each seasonChoices as option (option.season)}
            <button
              type="button"
              on:click={() => selectSeason(option.season)}
              disabled={loading}
              aria-pressed={String(option.season) === String(activeSeason)}
              aria-label={`Season ${option.season}`}
              title={`Season ${option.season}${option.rarity ? ` · ${option.rarity}` : ""}`}
              class="flex min-w-0 flex-1 flex-col rounded-md border-2 transition-opacity disabled:opacity-60 {String(option.season) === String(activeSeason) ? 'border-blue-500 ring-1 ring-blue-500' : 'border-transparent opacity-70 hover:opacity-100'}"
            >
              <span class="relative block aspect-[3/2] w-full rounded-t-[4px] bg-gray-200 dark:bg-gray-700">
                {#if option.thumbUrl}
                  <img
                    src={option.thumbUrl}
                    alt=""
                    loading="lazy"
                    data-fallback-src={option.thumbFallbackUrl || undefined}
                    class="absolute inset-0 h-full w-full rounded-t-[4px] object-cover transition-opacity duration-300"
                    style="opacity: 0"
                    on:load={(e) => (e.currentTarget.style.opacity = "1")}
                    on:error={(e) => {
                      const img = e.currentTarget;
                      // Missing avif thumb (e.g. .gif flags were never
                      // thumbnailed): retry once with the flag file itself
                      // (still Nagi-hosted), then give up and show the
                      // placeholder box.
                      if (img.dataset.fallbackSrc && !img.dataset.fallbackTried) {
                        img.dataset.fallbackTried = "1";
                        img.src = img.dataset.fallbackSrc;
                      } else {
                        img.style.display = "none";
                      }
                    }}
                  />
                {/if}
                {#if RARITY_PIP_COLORS[option.rarity]}
                  <span
                    aria-hidden="true"
                    class="absolute -bottom-1 -right-1 block h-2.5 w-2.5 rounded-[3px] border-[1.5px] border-black/55 shadow-[0_1px_2px_rgba(0,0,0,0.45)]"
                    style="background-color: {RARITY_PIP_COLORS[option.rarity]}"
                  ></span>
                {/if}
              </span>
              <span class={`block w-full rounded-b-[4px] py-0.5 text-center text-[10px] leading-none font-bold ${SEASON_COLORS[option.season] ? 'bg-season-' + option.season + ' text-black' : 'bg-gray-200 dark:bg-gray-700'}`}>S{option.season}</span>
            </button>
          {/each}
        </div>
      {/if}
      {#if lastCacheTime}
        <div class="mt-3 text-xs text-gray-500 dark:text-gray-400 tabular-nums text-center xl:text-left leading-relaxed">
          {formatLargeNumber(allCounts.paid)} paid · {formatLargeNumber(allCounts.gifts)} gifts · {formatLargeNumber(traderCount)} traders
        </div>
      {/if}
    </div>

    <!-- History column -->
    <div class="min-w-0" aria-busy={loading || revalidating}>
      {#if loading && !trades.length}
        <div class="space-y-4" aria-busy="true">
          <CardLoadingPlaceholder label="Loading trade history…" aspect="min-h-[380px]" />
          <CardLoadingPlaceholder label="" aspect="min-h-[280px]" />
          <CardLoadingPlaceholder label="" aspect="min-h-[420px]" />
        </div>
      {:else if trades.length === 0 && !loadError}
        <p class="text-gray-500 dark:text-gray-400 text-sm">
          No trades found for {activeName ? uncanonicalizeName(activeName) : "this card"}{activeSeason ? ` (Season ${activeSeason})` : ""}.
        </p>
      {:else if !$settingsStore.dataFetched}
        <!-- Intentional gate: don't render grouped results until the puppet
             sheet and current-nations (CTE) set have loaded, so nations
             never flash ungrouped on init. -->
        <CardLoadingPlaceholder label="Preparing nation data…" aspect="min-h-[320px]" />
      {:else if trades.length > 0}
        <TradeActivityPlot
          loading={false}
          buys={trades}
          sells={[]}
          timeWindow={activeTimeWindow}
          onZoom={handleZoom}
          onResetZoom={handleResetZoom}
          onShowAll={handleShowAll}
          inboundTitle="All Trades"
          showHeaders={false}
          showBackgroundSeries={false}
          avgPriceMode={true}
          cardSeason={activeSeason}
          scaleSettingKey="plotScaleCard"
          {rollingAverage}
        />

        {#if allCounts.gifts > 0 || allCounts.paid > 0}
          <div class={`mb-5 grid grid-cols-1 gap-4 xl:gap-6 items-start ${allCounts.gifts > 0 && allCounts.paid > 0 ? 'xl:grid-cols-2' : 'xl:grid-cols-1'}`}>
            {#if allCounts.gifts > 0}
              <GiftFlow
                flow={giftFlow}
                globalSearch={resultsSearchQuery}
                title="Gift Flows"
              />
            {/if}
            {#if allCounts.paid > 0}
              <GiftFlow
                flow={tradeFlow}
                globalSearch={resultsSearchQuery}
                title="Trade Flows"
                mode="trades"
              />
            {/if}
          </div>
        {/if}

        <div class="mt-1 mb-4 flex flex-col gap-1.5 sm:flex-row sm:items-center">
          <input
            type="search"
            bind:value={resultsSearchQuery}
            placeholder="Filter all results: nations, masters, cards"
            aria-label="Filter all results"
            class="w-full sm:max-w-md h-[42px] rounded-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-4 py-2 text-base text-gray-900 dark:text-gray-100 placeholder-gray-400 text-left shadow-sm transition-colors focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500"
          />
        </div>

        <CardUsageTables
          trades={visibleTrades}
          usage={cardUsage}
          resolveMaster={resolveCardMaster}
          {filterLabel}
          {filterTitle}
          onShowAll={handleShowAll}
          globalSearch={resultsSearchQuery}
        />

        <TallyTables
          loading={false}
          {sellTallyGifts}
          {buyTallyGifts}
          {sellTallyTrades}
          {buyTallyTrades}
          {makeTallyColumns}
          {makeTallyRows}
          {filterLabel}
          {filterTitle}
          {allTimeCounts}
          showGifts={loading || allCounts.gifts > 0}
          showTrades={loading || allCounts.paid > 0}
          onShowAll={handleShowAll}
          globalSearch={resultsSearchQuery}
        />

        <CardDetailedTables
          loading={false}
          trades={visibleTrades}
          rowMarkers={cardRowMarkers}
          avgSeries={rollingAverage}
          {filterLabel}
          {filterTitle}
          {allTimeCounts}
          showGifts={loading || allCounts.gifts > 0}
          showTrades={loading || allCounts.paid > 0}
          onShowAll={handleShowAll}
          globalSearch={resultsSearchQuery}
        />
      {/if}
    </div>
  </div>
{/if}
