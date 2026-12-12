<script>
  import { onMount, onDestroy } from "svelte";
  import Header from "./Header.svelte";
  import UnsmurfTrades from "./UnsmurfTrades.svelte";
  import { settingsStore, useSettings } from "./settingsStore.js";
  import Config from "./Config.svelte";
  import { fetchSheets } from "./sheetFetch";
  import { getQueryParam, setQueryParam, getAllNationLinks } from "./dataUtils";

  import TradeActivityPlot from "./TradeActivityPlot.svelte";
  import TallyTables from "./TallyTables.svelte";
  import DetailedTables from "./DetailedTables.svelte";
  import CardGroupTables from "./CardGroupTables.svelte";
  import { groupTradesByCard } from "./cardGrouping.js";
  import {
    RANGE_STEPS,
    getTradesTimestampExtent,
    getDefaultRangePreset,
    isRangePresetEnabled,
    getRangeWindow,
    stepTimeWindow,
    formatTimeRange,
    formatTimeRangeNumeric,
    timeRangeLabelWidthCh,
  } from "./tradePlotUtils.js";

  import { canonicalizeName, uncanonicalizeName } from "./settingsUtils.js";
  import {
    isNationCurrent,
    findPuppetmaster,
    listPuppets,
    tallyPuppets,
    masterToPuppetsCache,
  } from "./sheetFetch.js";

  import Sidebar from "./Sidebar.svelte";
  import NationAlert from "./NationAlert.svelte";
  import Puppetmasters from "./Puppetmasters.svelte";
  import PuppetPopup from "./PuppetPopup.svelte";
  import ReportPuppetPopup from "./ReportPuppetPopup.svelte";
  import QnA from "./QnA.svelte";
  import CardView from "./CardView.svelte";

import {
  fetchData,
  tallyCounts,
  makeTallyColumns,
  makeTallyRows,
  makeTradeColumns,
  makeGiftColumns,
  pickRandomCandidate,
  refillRandomCandidates,
  randomCandidateCount,
} from "./dataUtils";

  let mode = "cards";

  let currentView = "trades"; // 'trades' | 'masters' | 'qna' | 'card'
  let selectedMaster = "";

  let cardId = "";
  let cardName = "";
  let cardSeason = "";

  let nationId = "";
  let loading = false;
  let loadingNationId = "";
  let tradeLoadRequest = 0;
  let randomLoading = false;
  let resultsSearchQuery = "";
  let groupView = "nation"; // 'nation' | 'card'
  let buys = [];
  let sells = [];
  let rangePreset = "all";
  let customZoom = null;
  let presetAnchorEnd = null;
  let buyTallyTrades = [];
  let buyTallyGifts = [];
  let sellTallyTrades = [];
  let sellTallyGifts = [];
  let showConfig = false;

  let canonicalizedName = "";
  let canonicalizedMasterName = "";
  let isCTE = false;
  let isPuppet = false;
  let isMasterCte = false;
  let lastCacheTime = null;
  let loadedNationId = "";
  let hasSearched = false;
  let loadError = "";
  let revalidating = false;
  let notice = "";
  let noticeTimer = null;

  function showNotice(message) {
    notice = message;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice = ""; }, 5000);
  }
  let keyboardOpen = false;
  let cleanupViewportListener = null;
  let showReportPopup = false;
  let reportNationName = "";
  let showNationPopup = false;
  let popupNations = [];
  let popupX = 0;
  let popupY = 0;

  let longPressTimer = null;
  let longPressTarget = null;
  let popupCloseHandler = null;
  let auxDataReadyHandler = null;

  $: canonicalizedName = canonicalizeName(nationId);
  $: canonicalizedMasterName =
    canonicalizeName(findPuppetmaster(canonicalizedName)?.master) || "";
  $: isCTE = !isNationCurrent(canonicalizedName);
  $: isPuppet =
    canonicalizedMasterName && canonicalizedName !== canonicalizedMasterName;
  $: isMasterCte = !isNationCurrent(canonicalizedMasterName);

  $: defaultSearchView = currentView === 'trades' && !hasSearched;
  $: centerContent = defaultSearchView && !keyboardOpen;
  $: compactSearchContent = defaultSearchView && keyboardOpen;
  $: loadingResults = loading && (!lastCacheTime || loadingNationId !== loadedNationId);

  function countByKind(records) {
    let gifts = 0;
    let trades = 0;
    if (Array.isArray(records)) {
      for (let i = 0; i < records.length; i++) {
        if (records[i].price === 0) gifts++;
        else trades++;
      }
    }
    return { gifts, trades };
  }

  $: tsExtent = getTradesTimestampExtent(buys, sells);
  $: activeTimeWindow = customZoom || getRangeWindow(rangePreset, tsExtent.minTs, tsExtent.maxTs, presetAnchorEnd ?? tsExtent.maxTs);
  $: isFiltered = activeTimeWindow !== null;
  $: canStepOlder = Boolean(activeTimeWindow && tsExtent.minTs != null && activeTimeWindow[0] > tsExtent.minTs + 0.5);
  $: canStepNewer = Boolean(activeTimeWindow && tsExtent.maxTs != null && activeTimeWindow[1] < tsExtent.maxTs - 0.5);
  $: activeStepLabel = RANGE_STEPS.find((s) => s.id === rangePreset)?.label || "";
  $: filterLabel = customZoom ? "Custom" : (isFiltered ? activeStepLabel : "");
  $: filterTitle = activeTimeWindow ? formatTimeRange(activeTimeWindow[0], activeTimeWindow[1]) : "";
  $: filterWidthCh = activeTimeWindow ? timeRangeLabelWidthCh(activeTimeWindow[0], activeTimeWindow[1]) : 0;
  $: filterRangeLabel = activeTimeWindow ? formatTimeRangeNumeric(activeTimeWindow[0], activeTimeWindow[1]) : "";
  $: allTimeCounts = (() => {
    const sellCounts = countByKind(sells);
    const buyCounts = countByKind(buys);
    return {
      sellGifts: sellCounts.gifts,
      buyGifts: buyCounts.gifts,
      sellTrades: sellCounts.trades,
      buyTrades: buyCounts.trades,
    };
  })();

  $: visibleBuys = activeTimeWindow
    ? buys.filter((t) => t.timestamp >= activeTimeWindow[0] && t.timestamp <= activeTimeWindow[1])
    : buys;
  $: visibleSells = activeTimeWindow
    ? sells.filter((t) => t.timestamp >= activeTimeWindow[0] && t.timestamp <= activeTimeWindow[1])
    : sells;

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
    if (tsExtent.minTs != null && tsExtent.maxTs != null && tsExtent.maxTs > tsExtent.minTs) {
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
    const next = stepTimeWindow(activeTimeWindow, direction, tsExtent.minTs, tsExtent.maxTs);
    if (!next) return;
    if (customZoom) {
      customZoom = next;
    } else {
      presetAnchorEnd = next[1] >= tsExtent.maxTs - 0.5 ? null : next[1];
    }
  }

  function handleResetZoom() {
    if (customZoom) {
      customZoom = null;
    }
  }

  // Reactive tallies that update when buys/sells, zoom window, OR settings change
  // Same puppetmaster resolver the plot uses for bank-transfer matching, so
  // the by-card view's transfer classification agrees with the plot's strip.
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

  function handleGroupViewChange(view) {
    groupView = view;
    setQueryParam("group", view === "card" ? "card" : null);
  }

  // Per-trade row markers for the by-card view's detail tables: bank-transfer
  // paid legs (slate "Bank") and backing buys at a backed card's fixed price
  // (emerald "Backed"), keyed by raw record identity.
  $: cardRowMarkers = (() => {
    if (groupView !== "card") return null;
    const grouped = groupTradesByCard(visibleBuys, visibleSells, resolveCardMaster);
    const map = new Map();
    for (const g of grouped.groups) {
      for (const r of g.bankPaid) map.set(r, "bank");
    }
    for (const g of grouped.backedGroups) {
      for (const r of g.buys) {
        if (r.price === g.backedPrice) map.set(r, "backed");
      }
    }
    return map.size > 0 ? map : null;
  })();

  $: buyTallyTrades =
    $settingsStore && tallyCounts(visibleBuys, "seller", true, "tallyReceived");
  $: buyTallyGifts =
    $settingsStore && tallyCounts(visibleBuys, "seller", false, "tallyReceived");
  $: sellTallyTrades =
    $settingsStore && tallyCounts(visibleSells, "buyer", true, "tallySent");
  $: sellTallyGifts =
    $settingsStore && tallyCounts(visibleSells, "buyer", false, "tallySent");

  async function loadTradeData(forceRefresh = false) {
    if (!nationId.trim()) {
      return;
    }

    hasSearched = true;
    const requestId = ++tradeLoadRequest;
    loading = true;
    loadError = "";
    const safeNation = nationId.trim();
    const requestedNationId = canonicalizeName(safeNation);
    const previousLoadedId = loadedNationId;
    const isNewNation = requestedNationId !== previousLoadedId;
    loadingNationId = requestedNationId;
    setQueryParam("q", safeNation);
    document.title = `Unsmurf | ${uncanonicalizeName(safeNation)}`;
    // Reset per-lookup UI state up front only for a *different* nation, so
    // the previous nation's filter and zoom cannot style the incoming
    // results. Same-nation refresh (the Refresh button) must preserve the
    // current zoom/filter throughout the load — resetting here made the
    // range flash to "All" until the fetch completed and re-applied a
    // preset. A different nation's results are also cleared (skeletons
    // show instead of stale tables).
    if (isNewNation) {
      resultsSearchQuery = "";
      rangePreset = "all";
      customZoom = null;
      presetAnchorEnd = null;
      buys = [];
      sells = [];
      lastCacheTime = null;
      loadedNationId = "";
    }

    try {
      // A stale-while-revalidate update can land before the awaited initial
      // results are assigned; remember which sides already refreshed so the
      // stale snapshot cannot overwrite fresher data.
      const refreshed = { buyer: false, seller: false };
      const fetches = [
        fetchData("buyer", safeNation, forceRefresh, {
          onUpdate: (fresh) => {
            if (requestId !== tradeLoadRequest) return;
            refreshed.buyer = true;
            buys = fresh.trades;
            if (fresh.cacheTime) lastCacheTime = fresh.cacheTime;
          },
        }),
        fetchData("seller", safeNation, forceRefresh, {
          onUpdate: (fresh) => {
            if (requestId !== tradeLoadRequest) return;
            refreshed.seller = true;
            sells = fresh.trades;
            if (fresh.cacheTime) lastCacheTime = fresh.cacheTime;
          },
        }),
      ];
      const [fetchedBuys, fetchedSells] = await Promise.all(fetches);

      // A later lookup owns the view if requests complete out of order.
      if (requestId !== tradeLoadRequest) return;

      const buyOk = !fetchedBuys.error;
      const sellOk = !fetchedSells.error;
      const eitherCached = fetchedBuys.cacheTime || fetchedSells.cacheTime;
      const label = uncanonicalizeName(requestedNationId);
      if (buyOk && sellOk) {
        loadError = "";
      } else if (!buyOk && !sellOk) {
        loadError = eitherCached
          ? `Couldn't refresh trades for ${label} — showing cached data.`
          : `Couldn't load trades for ${label}. Check your connection and try again.`;
      } else {
        const missing = !buyOk && !sellOk ? "" : !buyOk ? "buys" : "sells";
        loadError = `Couldn't load ${missing} for ${label} — showing what's available.`;
      }
      // A side is usable when it succeeded or fell back to cached trades.
      // On failure with nothing cached: keep last-good data for a
      // same-nation refresh, empty for a new nation.
      if (!refreshed.buyer) buys = buyOk || fetchedBuys.cacheTime ? fetchedBuys.trades : isNewNation ? [] : buys;
      if (!refreshed.seller) sells = sellOk || fetchedSells.cacheTime ? fetchedSells.trades : isNewNation ? [] : sells;
      if (isNewNation) {
        const nextExtent = getTradesTimestampExtent(buys, sells);
        rangePreset = getDefaultRangePreset(nextExtent.minTs, nextExtent.maxTs);
        customZoom = null;
        presetAnchorEnd = null;
      }
      lastCacheTime = Math.max(lastCacheTime || 0, fetchedBuys.cacheTime || 0, fetchedSells.cacheTime || 0) || null;
      if (buyOk || sellOk || eitherCached) loadedNationId = requestedNationId;
      if (fetchedBuys.source === "cache-stale" || fetchedSells.source === "cache-stale") {
        revalidating = true;
        Promise.allSettled([fetchedBuys.revalidated, fetchedSells.revalidated]).then(() => {
          if (requestId === tradeLoadRequest) revalidating = false;
        });
      }
    } catch (err) {
      if (requestId === tradeLoadRequest) {
        console.error("Failed to load trade data:", err);
        loadError = `Couldn't load trades for ${uncanonicalizeName(requestedNationId)}. Check your connection and try again.`;
      }
    } finally {
      if (requestId === tradeLoadRequest) {
        loading = false;
        loadingNationId = "";
      }
    }
  }

  async function handleRandom() {
    if (loading || randomLoading) return;
    randomLoading = true;
    try {
      let pick = pickRandomCandidate();
      while (!pick) {
        const status = await refillRandomCandidates();
        if (status === "error") {
          showNotice("Couldn't load random candidates. Please try again.");
          break;
        }
        if (status === "exhausted") break;
        pick = pickRandomCandidate();
      }
      if (pick) {
        // Show the human-friendly name immediately; loadTradeData
        // canonicalizes internally for query/URL. (Previously the raw
        // canonical name sat in the input for the whole load, then flipped.)
        nationId = uncanonicalizeName(pick);
        await loadTradeData();
        if (randomCandidateCount() === 0) {
          await refillRandomCandidates();
        }
      } else if (!loadError && !notice) {
        showNotice("No random candidates available right now.");
      }
    } catch (err) {
      console.error("Random nation failed:", err);
      showNotice("Couldn't load a random nation. Please try again.");
    } finally {
      randomLoading = false;
    }
  }

  function openConfig() {
    showConfig = true;
  }

  function closeConfig() {
    showConfig = false;
  }

  function closeNationPopup() {
    showNationPopup = false;
    if (popupCloseHandler) {
      window.removeEventListener("scroll", popupCloseHandler, true);
      window.removeEventListener("resize", popupCloseHandler);
      window.removeEventListener("click", popupCloseHandler);
      popupCloseHandler = null;
    }
  }

  function showPopupForNation(names, el) {
    popupNations = Array.isArray(names) ? names : [names];
    const rect = el.getBoundingClientRect();
    popupX = rect.left;
    popupY = rect.bottom;
    showNationPopup = true;
    popupCloseHandler = () => { closeNationPopup(); };
    window.addEventListener("scroll", popupCloseHandler, true);
    window.addEventListener("resize", popupCloseHandler);
    setTimeout(() => {
      window.addEventListener("click", popupCloseHandler);
    }, 0);
  }

  function getPopupNations(el) {
    const cell = el.closest("td, li, [data-nation-container]");
    if (cell) {
      const links = cell.querySelectorAll("[data-nation-name]");
      const names = [...new Set(Array.from(links).map(l => l.getAttribute("data-nation-name")).filter(Boolean))];
      return names.length > 0 ? names : [el.getAttribute("data-nation-name")];
    }
    return [el.getAttribute("data-nation-name")];
  }

  function handleContextMenu(e) {
    if (!useSettings().enableRightClickPopup) return;
    const link = e.target.closest("[data-nation]");
    if (link) {
      e.preventDefault();
      const names = getPopupNations(link);
      if (names.length > 0) {
        showPopupForNation(names, link);
      }
    }
  }

  function handleTouchStart(e) {
    if (!useSettings().enableRightClickPopup) return;
    const link = e.target.closest("[data-nation]");
    if (link) {
      longPressTarget = link;
      longPressTimer = setTimeout(() => {
        if (longPressTarget) {
          const names = getPopupNations(longPressTarget);
          if (names.length > 0) {
            showPopupForNation(names, longPressTarget);
          }
        }
        longPressTimer = null;
        longPressTarget = null;
      }, 500);
    }
  }

  function handleTouchMove() {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
      longPressTarget = null;
    }
  }

  function handleTouchEnd() {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
      longPressTarget = null;
    }
  }

  // Keep Escape to close popup
  function handleKeyDown(e) {
    if (e.key === "Escape" && showNationPopup) {
      closeNationPopup();
    }
  }

  async function loadSheets() {
    try {
      await fetchSheets();
      if (loadError.startsWith("Couldn't load puppet data")) loadError = "";
    } catch (err) {
      console.error("Failed to load puppet data:", err);
      loadError = "Couldn't load puppet data — some nation info may be missing.";
    }
  }

  async function handleAuxDataReady() {
    await loadSheets();
  }

  onMount(async () => {
    document.addEventListener("contextmenu", handleContextMenu);
    document.addEventListener("touchstart", handleTouchStart, { passive: true });
    document.addEventListener("touchmove", handleTouchMove, { passive: true });
    document.addEventListener("touchend", handleTouchEnd);
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("click", handleCardClick);
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    mediaQuery.addEventListener('change', (e) => {
      systemDark = e.matches;
      applyTheme($settingsStore.theme, $settingsStore.midnightMode);
    });

    const fromURL = getQueryParam("q");
    if (getQueryParam("group") === "card" || getQueryParam("g") === "card") {
      groupView = "card";
    }
    const viewFromURL = getQueryParam("v");
    const masterFromURL = getQueryParam("m");
    const cardFromURL = getQueryParam("card");
    const cardNameFromURL = getQueryParam("name");
    const seasonFromURL = getQueryParam("s");
    
    if (window.visualViewport) {
      let lastVpHeight = -1;
      let lastVpTop = -9999;
      const updateViewport = () => {
        const viewport = window.visualViewport;
        keyboardOpen = viewport.height < window.innerHeight * 0.85;
        const roundedHeight = Math.round(viewport.height);
        const roundedTop = Math.round(viewport.offsetTop);
        if (roundedHeight !== lastVpHeight || roundedTop !== lastVpTop) {
          lastVpHeight = roundedHeight;
          lastVpTop = roundedTop;
          document.documentElement.style.setProperty('--app-height', `${viewport.height}px`);
          document.documentElement.style.setProperty('--visual-viewport-height', `${viewport.height}px`);
          document.documentElement.style.setProperty('--visual-viewport-offset-top', `${viewport.offsetTop}px`);
        }
        document.documentElement.dataset.keyboardOpen = keyboardOpen;
      };
      window.visualViewport.addEventListener('resize', updateViewport);
      window.visualViewport.addEventListener('scroll', updateViewport);
      cleanupViewportListener = () => {
        window.visualViewport.removeEventListener('resize', updateViewport);
        window.visualViewport.removeEventListener('scroll', updateViewport);
      };
      updateViewport();
    }

    // An explicit v param wins over a stray m param.
    if (viewFromURL === 'q') {
      currentView = 'qna';
      document.title = "Unsmurf | Q&A";
    } else if (viewFromURL === 'c' || viewFromURL === 'card') {
      currentView = 'card';
      if (cardFromURL) cardId = cardFromURL;
      if (cardNameFromURL) cardName = cardNameFromURL;
      if (seasonFromURL) cardSeason = seasonFromURL;
      document.title = cardDocumentTitle(cardSeason, cardNameFromURL, cardId);
    } else if (viewFromURL === 'm' || masterFromURL) {
      currentView = 'masters';
      document.title = masterFromURL
        ? `Unsmurf | ${uncanonicalizeName(masterFromURL)}'s Puppets`
        : "Unsmurf | Puppetmasters";
    }

    if (masterFromURL) {
      selectedMaster = masterFromURL;
    }

    auxDataReadyHandler = handleAuxDataReady;
    window.addEventListener('UNSMURF_AUX_DATA_READY', auxDataReadyHandler);

    // Intentional init order: load the puppet sheets (masters, puppets and
    // the current-nations/CTE set) *before* any trade data is fetched or
    // rendered, so the first paint already groups nations by puppetmaster
    // and marks CTE correctly instead of flashing ungrouped nations.
    await loadSheets();

    if (fromURL) {
      nationId = uncanonicalizeName(fromURL);
      if (currentView === 'trades') {
        await loadTradeData();
      }
    }
  });

  function handleViewChange(event) {
    currentView = event.detail;
    selectedMaster = "";
    if (currentView === "trades") {
      setQueryParam("v", null);
    } else if (currentView === "masters") {
      setQueryParam("v", "m");
    } else if (currentView === "qna") {
      setQueryParam("v", "q");
    } else if (currentView === "card") {
      setQueryParam("v", "c");
    }
    setQueryParam("m", null);
    if (currentView === "masters") {
      setQueryParam("q", null);
    } else {
      setQueryParam("mq", null);
      setQueryParam("ma", null);
      setQueryParam("ms", null);
      setQueryParam("m", null);
    }
    if (currentView !== "card") {
      setQueryParam("card", null);
      setQueryParam("name", null);
      setQueryParam("s", null);
    }
    if (currentView === "trades") {
      document.title = loadedNationId
        ? `Unsmurf | ${uncanonicalizeName(loadedNationId)}`
        : nationId
          ? `Unsmurf | ${uncanonicalizeName(nationId)}`
          : "Unsmurf";
    } else if (currentView === "masters") {
      document.title = "Unsmurf | Puppetmasters";
    } else if (currentView === "qna") {
      document.title = "Unsmurf | Q&A";
    } else if (currentView === "card") {
      document.title = cardDocumentTitle(cardSeason, cardName, cardId);
    }
  }

  function handleSelectMaster(masterName) {
    selectedMaster = masterName;
    setQueryParam("m", masterName);
    document.title = `Unsmurf | ${uncanonicalizeName(masterName)}'s Puppets`;
  }

  function handleBackToMasters() {
    selectedMaster = "";
    setQueryParam("m", null);
    if (currentView === 'masters') {
        document.title = "Unsmurf | Puppetmasters";
    }
  }

  function cardDocumentTitle(seasonValue, name, id) {
    const season = String(seasonValue ?? "").trim();
    const label = name ? uncanonicalizeName(canonicalizeName(name)) : (id ? `Card ${id}` : "");
    if (!label) return "Unsmurf | Card Lookup";
    return `Unsmurf | ${season ? `S${season} ` : ""}${label}`;
  }

  function handleCardSearch(name, seasonValue, id = "") {
    const safeName = name ? canonicalizeName(name) : "";
    const safeSeason = String(seasonValue ?? "").trim();
    const safeId = String(id ?? "").trim();
    currentView = "card";
    cardName = safeName;
    cardSeason = safeSeason;
    cardId = safeId;
    setQueryParam("v", "c");
    setQueryParam("name", safeName || null);
    setQueryParam("s", safeSeason || null);
    setQueryParam("card", safeId || null);
    setQueryParam("q", null);
    setQueryParam("m", null);
    document.title = cardDocumentTitle(safeSeason, safeName, safeId);
    window.scrollTo({
      top: 0,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  }

  // Route in-app card links (rendered by the detailed tables) without a reload.
  function handleCardClick(e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    const link = e.target?.closest?.("a[data-card]");
    if (!link) return;
    const href = link.getAttribute("href") || "";
    const queryIndex = href.indexOf("?");
    if (queryIndex === -1) return;
    const params = new URLSearchParams(href.slice(queryIndex + 1));
    const id = params.get("card");
    const s = params.get("s");
    const name = params.get("name");
    if (!s || (!id && !name)) return;
    e.preventDefault();
    handleCardSearch(name || "", s, id || "");
  }

  $: selectedMasterPuppets = (selectedMaster && $settingsStore?.dataFetched) ? (() => { void masterToPuppetsCache; return listPuppets(selectedMaster).map(p => uncanonicalizeName(p)); })() : (selectedMaster ? (() => { void masterToPuppetsCache; return listPuppets(selectedMaster).map(p => uncanonicalizeName(p)); })() : []);
  $: selectedMasterCount = (selectedMaster && $settingsStore?.dataFetched) ? (() => { void masterToPuppetsCache; return tallyPuppets(selectedMaster); })() : (selectedMaster ? (() => { void masterToPuppetsCache; return tallyPuppets(selectedMaster); })() : 0);

  // Theme: handle light / system / dark
  let systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  let mediaQuery;

  function applyTheme(theme, midnight) {
    const isDark = theme === 'dark' || (theme === 'system' && systemDark);
    if (isDark) {
      document.documentElement.classList.add("dark");
      if (midnight) {
        document.documentElement.classList.add("midnight");
      } else {
        document.documentElement.classList.remove("midnight");
      }
    } else {
      document.documentElement.classList.remove("dark");
      document.documentElement.classList.remove("midnight");
    }
  }

  $: if ($settingsStore) {
    applyTheme($settingsStore.theme, $settingsStore.midnightMode);
  }

  onDestroy(() => {
    if (auxDataReadyHandler) {
      window.removeEventListener('UNSMURF_AUX_DATA_READY', auxDataReadyHandler);
    }
    document.removeEventListener("contextmenu", handleContextMenu);
    document.removeEventListener("touchstart", handleTouchStart);
    document.removeEventListener("touchmove", handleTouchMove);
    document.removeEventListener("touchend", handleTouchEnd);
    document.removeEventListener("keydown", handleKeyDown);
    document.removeEventListener("click", handleCardClick);
    if (cleanupViewportListener) cleanupViewportListener();
  });
</script>

<!-- Page Layout Wrapper -->
<Sidebar {currentView} on:viewChange={handleViewChange} on:showSettings={openConfig} />

<!-- Main Content Wrapper -->
<div
  class="md:ml-16 px-3 sm:px-6 md:px-8 lg:px-[5%] min-h-dvh pb-20 md:pb-0"
  class:mt-10={!centerContent}
  class:pt-4={compactSearchContent}
  class:md:py-12={!centerContent}
  class:pt-[28vh]={centerContent}
  class:sm:pt-[35vh]={centerContent}
>
  <!-- Header -->
  <Header mode={currentView === 'masters' ? 'masters' : currentView === 'qna' ? 'qna' : currentView === 'card' ? 'card' : mode} />

  {#if currentView === 'trades'}
    <div class="w-full max-w-xl">
      <UnsmurfTrades bind:nationId {loadTradeData} {loading} randomLoading={randomLoading} onRandom={handleRandom} />
    </div>

    {#if notice}
      <p role="status" class="mt-2 text-sm text-red-600 dark:text-red-400">{notice}</p>
    {/if}

    {#if loadError}
      <div class="mt-3 max-w-xl flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-700 dark:text-red-300" role="alert">
        <span>{loadError}</span>
        <button
          type="button"
          disabled={loading}
          on:click={() => loadTradeData(true)}
          class="font-semibold underline decoration-dotted underline-offset-2 hover:no-underline focus:outline-none disabled:opacity-60 disabled:cursor-wait"
        >
          Retry
        </button>
      </div>
    {/if}

    {#if nationId.trim().length > 2 && canonicalizedName !== loadedNationId}
      <div class="nation-preview-shell bg-white dark:bg-gray-800 border border-gray-200/80 dark:border-gray-700/70 rounded-xl shadow-lg mt-2 midnight:!bg-black midnight:!border-gray-700">
        <NationAlert {nationId} preview {loading} onSelect={(name) => { nationId = uncanonicalizeName(name); loadTradeData(); }} />
      </div>
    {/if}

    <!-- Results header (CSS-collapsed during loading so the preview is alone) -->
    {#if !hasSearched}
      <p class="text-gray-500 dark:text-gray-400 text-sm mt-6">
        Puppets missing? Add them <a href="https://forms.gle/DW4CMWAVQ3TDpj25A" target="_blank" rel="noopener noreferrer" class="text-blue-600 dark:text-blue-400 hover:underline">here</a>.
      </p>
    {/if}

    {#if lastCacheTime && loadedNationId}
      <div
        class="transition-all duration-300 ease-out overflow-hidden"
        aria-busy={loading || revalidating}
        style="max-height: {loadingResults ? '0' : '500'}px; opacity: {loadingResults ? '0' : '1'}; margin-top: {loadingResults ? '0' : '1.5rem'}; margin-bottom: {loadingResults ? '0' : '1.5rem'};"
      >
        <NationAlert
          nationId={loadedNationId}
          cacheTime={lastCacheTime}
          loading={loading || revalidating}
          onRefresh={() => loadTradeData(true)}
          onReport={() => { reportNationName = uncanonicalizeName(loadedNationId); showReportPopup = true; }}
          hasRecords={buys.length > 0 || sells.length > 0}
          minTs={tsExtent.minTs}
          maxTs={tsExtent.maxTs}
          {rangePreset}
          {customZoom}
          {isFiltered}
          {canStepOlder}
          {canStepNewer}
          visibleCount={visibleBuys.length + visibleSells.length}
          totalCount={buys.length + sells.length}
          {filterTitle}
          {filterWidthCh}
          {filterRangeLabel}
          onSelectRange={handleSelectRange}
          onStepWindow={handleStepWindow}
        />
      </div>
    {/if}

    <!-- Tables (stay visible until lookup is clicked) -->
    {#if loadedNationId}
      {#if buys.length > 0 || sells.length > 0}
        <TradeActivityPlot
          loading={loadingResults}
          {buys}
          {sells}
          timeWindow={activeTimeWindow}
          onZoom={handleZoom}
          onResetZoom={handleResetZoom}
          onShowAll={handleShowAll}
        />

        <div class="mt-4 mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-6">
          <div class="flex items-center gap-2 shrink-0">
            <span class="text-sm font-semibold text-gray-600 dark:text-gray-300 shrink-0 select-none">Group by</span>
            <div class="toggle-track flex items-center gap-1 p-1 bg-gray-200 dark:bg-gray-800 rounded-full h-[42px] w-fit max-w-full" role="group" aria-label="Group results by">
              {#each [{ id: "nation", label: "Nation" }, { id: "card", label: "Card" }] as opt}
                <button
                  type="button"
                  aria-pressed={groupView === opt.id}
                  on:click={() => handleGroupViewChange(opt.id)}
                  class={`px-5 py-1.5 h-full rounded-full text-[11px] font-bold uppercase transition-all focus:outline-none ${groupView === opt.id ? "bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow" : "text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"}`}
                >
                  {opt.label}
                </button>
              {/each}
            </div>
          </div>
          <div class="flex items-center gap-2 flex-1 min-w-0">
            <label for="results-filter" class="text-sm font-semibold text-gray-600 dark:text-gray-300 shrink-0 select-none">Filter</label>
            <input
              id="results-filter"
              type="search"
              bind:value={resultsSearchQuery}
              placeholder="Nations, masters, cards"
              aria-label="Filter by nations, masters, or cards"
              class="flex-1 min-w-0 sm:max-w-md h-[42px] rounded-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-4 py-2 text-base text-gray-900 dark:text-gray-100 placeholder-gray-400 text-left shadow-sm transition-colors focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500"
            />
          </div>
        </div>

        {#if groupView === "card"}
          <CardGroupTables
            loading={loadingResults}
            buys={visibleBuys}
            sells={visibleSells}
            allBuys={buys}
            allSells={sells}
            resolveMaster={resolveCardMaster}
            {filterLabel}
            {filterTitle}
            onShowAll={handleShowAll}
            globalSearch={resultsSearchQuery}
          />

          <DetailedTables
            loading={loadingResults}
            buys={visibleBuys}
            sells={visibleSells}
            {makeTradeColumns}
            {makeGiftColumns}
            {filterLabel}
            {filterTitle}
            {allTimeCounts}
            rowMarkers={cardRowMarkers}
            onShowAll={handleShowAll}
            globalSearch={resultsSearchQuery}
          />
        {:else}
        <TallyTables
          loading={loadingResults}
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

        <DetailedTables
          loading={loadingResults}
          buys={visibleBuys}
          sells={visibleSells}
          {makeTradeColumns}
          {makeGiftColumns}
          {filterLabel}
          {filterTitle}
          {allTimeCounts}
          onShowAll={handleShowAll}
          globalSearch={resultsSearchQuery}
        />
        {/if}
      {:else if !loadingResults}
        <p class="text-gray-500 dark:text-gray-400 mt-6 text-sm">
          No trades found for {uncanonicalizeName(loadedNationId || canonicalizedName)}.
        </p>
      {/if}
    {:else if loading}
      <!-- First-ever lookup: skeletons at realistic heights instead of a
           blank gap that later explodes into full-height results. -->
      <TradeActivityPlot loading buys={[]} sells={[]} timeWindow={null} />
      {#if groupView === "card"}
        <CardGroupTables loading buys={[]} sells={[]} resolveMaster={resolveCardMaster} globalSearch="" />
        <DetailedTables
          loading={true}
          buys={[]}
          sells={[]}
          {makeTradeColumns}
          {makeGiftColumns}
          filterLabel=""
          filterTitle=""
          allTimeCounts={null}
          globalSearch=""
        />
      {:else}
      <TallyTables
        loading={true}
        sellTallyGifts={[]}
        buyTallyGifts={[]}
        sellTallyTrades={[]}
        buyTallyTrades={[]}
        {makeTallyColumns}
        {makeTallyRows}
        filterLabel=""
        filterTitle=""
        allTimeCounts={null}
        globalSearch=""
      />
      <DetailedTables
        loading={true}
        buys={[]}
        sells={[]}
        {makeTradeColumns}
        {makeGiftColumns}
        filterLabel=""
        filterTitle=""
        allTimeCounts={null}
        globalSearch=""
      />
      {/if}
    {/if}
  {:else if currentView === 'masters'}
    <Puppetmasters onSelectMaster={handleSelectMaster} />

    {#if selectedMaster}
      <PuppetPopup
        nationName={uncanonicalizeName(selectedMaster)}
        puppetCount={selectedMasterCount}
        puppetList={selectedMasterPuppets}
        onClose={handleBackToMasters}
      />
    {/if}
  {:else if currentView === 'qna'}
    <QnA />
  {:else if currentView === 'card'}
    <CardView cardId={cardId} cardName={cardName} season={cardSeason} onSearch={handleCardSearch} />
  {/if}

  <!-- Global Config Overlay -->
  <Config {showConfig} {closeConfig} />
</div>

{#if showReportPopup}
  <ReportPuppetPopup
    nationName={reportNationName}
    {sellTallyTrades}
    {sellTallyGifts}
    {buyTallyTrades}
    {buyTallyGifts}
    onClose={() => { showReportPopup = false; }}
  />
{/if}

{#if showNationPopup}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div id="nation-popup" class="fixed z-[9999] bg-white dark:bg-gray-800 midnight:!bg-black border border-gray-200 dark:border-gray-700 midnight:!border-gray-800 rounded-md shadow-xl py-1 text-xs overflow-hidden" style="left: {popupX}px; top: {popupY}px;" on:click|stopPropagation>
    <div class="flex flex-row">
      {#each popupNations as nation, i}
        <div class="w-32" class:border-l={i > 0} class:border-gray-200={i > 0} class:dark:border-gray-700={i > 0} class:midnight:!border-gray-800={i > 0}>
          {#if popupNations.length > 1}
            <div class="px-2 py-0.5 font-bold text-gray-400 uppercase tracking-wider text-[10px] truncate">{nation}</div>
          {/if}
          {#each getAllNationLinks(nation) as link}
            <button
              on:click={() => { if (link.url) window.open(link.url, "_blank"); closeNationPopup(); }}
              class="w-full text-left px-2 py-0.5 text-gray-700 dark:text-gray-200 midnight:!text-gray-100 hover:bg-gray-100 dark:hover:bg-gray-700 midnight:hover:!bg-[#0f1115] transition-colors truncate"
              disabled={!link.url}
              title={link.url || "No custom URL configured"}
            >
              {link.label}
            </button>
          {/each}
        </div>
      {/each}
    </div>
  </div>
{/if}
