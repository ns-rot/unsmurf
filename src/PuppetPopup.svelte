<script>
  import { onMount, tick, flushSync } from "svelte";
  import { isNationCurrent, countActivePuppets, findPuppetmaster, puppetMasterCache, masterToPuppetsCache } from "./sheetFetch.js";
  import { canonicalizeName, createNaturalCompare, classicNaturalCompare } from "./settingsUtils.js";
  import { getNationLink } from "./dataUtils.js";
  import { settingsStore } from "./settingsStore.js";

  // Props
  import { slog, scrollDebugEnabled } from "./scrollDebug";
  import { createWindowPhase, stepWindowPhase, applyWindowPhase2 } from "./windowGuard";
  export let nationName = "";
  export let puppetCount = 0;
  export let puppetList = [];
  export let onClose = () => {};

  // Sort state: 0 = Alphabetical, 1 = Active First, 2 = CTE First
  let sortMode = 0;

  // Virtualized rendering: giant puppet lists (tens of thousands) made
  // the popup lag by building every row's DOM up front. Only the rows
  // around the current scroll position are built, between full-height
  // spacers so the native scrollbar still reflects the entire list.
  let listScrollTop = 0;
  const OVERSCAN_PX = 600;

  const palette = [
    "bg-[rgb(0,158,115)]",   // Green
    "bg-[rgb(0,114,178)]",   // Blue
    "bg-[rgb(86,180,233)]",  // Cyan
    "bg-[rgb(204,121,167)]", // Purple/Pink
    "bg-[rgb(213,94,0)]",    // Orange
    "bg-[rgb(230,159,0)]",   // Yellow
    "bg-[rgb(240,228,66)]",  // Light Yellow
    "bg-[rgb(0,0,0)]",       // Black
  ];

  const paletteRgb = [
    "rgb(0,158,115)",
    "rgb(0,114,178)",
    "rgb(86,180,233)",
    "rgb(204,121,167)",
    "rgb(213,94,0)",
    "rgb(230,159,0)",
    "rgb(240,228,66)",
    "rgb(0,0,0)",
  ];

  // Dynamically build color mapping from actual sheet names in cache
  function buildSourceColors() {
    if (!puppetMasterCache) return { colors: { default: "bg-gray-500" }, order: [] };
    const sheets = new Set();
    for (const e of Object.values(puppetMasterCache)) {
      (e?.sheets || [e?.sheet]).filter(Boolean).forEach(s => sheets.add(s.toLowerCase()));
    }
    const colors = {};
    const order = [];
    [...sheets].forEach((sheet, i) => {
      colors[sheet] = palette[i % palette.length];
      order.push(sheet);
    });
    colors.default = "bg-gray-500";
    return { colors, order };
  }

  // Reactive source colors - memoised by cache identity so unrelated
  // updates (scrolling, sorting) don't rescan the whole puppet cache.
  let _sourceColorCache = null;
  let _sourceColorFor = undefined;
  $: ({ colors: sourceColors, order: sourceOrder } = (() => {
    // Re-run when the popup mounts before the sheet cache arrives (deep
    // links) and the data lands afterwards — otherwise the empty
    // pre-load result would be memoised forever (all-grey source dots).
    void puppetList;
    void $settingsStore?.dataFetched;
    if (_sourceColorFor !== puppetMasterCache) {
      _sourceColorFor = puppetMasterCache;
      _sourceColorCache = buildSourceColors();
    }
    return _sourceColorCache;
  })());

  // Equal-angle conic gradient split across source colors
  function conicStops(sheets) {
    const n = sheets.length;
    return sheets
      .map((s, i) => {
        const idx = sourceOrder.indexOf(s);
        const col = idx === -1 ? "rgb(107,114,128)" : paletteRgb[idx % paletteRgb.length];
        return `${col} ${((i / n) * 100).toFixed(2)}% ${(((i + 1) / n) * 100).toFixed(2)}%`;
      })
      .join(", ");
  }

  function getSourceSheets(puppet) {
    if (!$settingsStore.showSource) return [];
    const entry = findPuppetmaster(canonicalizeName(puppet));
    if (!entry || entry.sheets.length === 0) return [];
    return [...new Set(entry.sheets.map(s => s?.toLowerCase()).filter(Boolean))];
  }

  let sortCmp = null;
  $: sortCmp = $settingsStore.sortMode === 'context' ? createNaturalCompare(puppetList)
    : $settingsStore.sortMode === 'natural' ? classicNaturalCompare
    : null;

  // Sort puppets
  $: sortedPuppetList = (() => {
    void masterToPuppetsCache;
    void puppetMasterCache;
    const cmp = sortCmp;
    return [...puppetList].sort((a, b) => {
      if (sortMode === 1) {
        // Active First
        const aActive = isNationCurrent(a);
        const bActive = isNationCurrent(b);
        if (aActive !== bActive) {
          return aActive ? -1 : 1;
        }
      } else if (sortMode === 2) {
        // CTE First
        const aActive = isNationCurrent(a);
        const bActive = isNationCurrent(b);
        if (aActive !== bActive) {
          return aActive ? 1 : -1;
        }
      }
      // Default / Tie-breaker
      return cmp ? cmp(a, b) : a.localeCompare(b);
    });
  })();

  // Count active (non-CTE) puppets
  $: activePuppetCount = countActivePuppets(puppetList);

  // Unique sources in current puppet list for dynamic legend
  $: usedSources = [...new Set(sortedPuppetList.flatMap(p => getSourceSheets(p)).filter(Boolean))];

  let scrollContainer;
  let containerHeight = 0;
  let containerWidth = 0;
  // Exact row heights measured in a hidden clone (see measurePopupRows):
  // the char-count estimator below is only the initial fallback. Clone
  // slices overwrite it progressively; changes to rows inside the current
  // window are deferred (pending) so settling never shifts visible rows.
  // Exact row heights, measured synchronously in a hidden clone whenever
  // the measure key (list/columns/width/source dots) or fonts change.
  // Heights are constants between measures: no estimates, no settling.
  let popupHeights = [];
  let popupCloneProgress = 0;
  let popupScrollRaf = 0;
  let popupMeasureTimer = 0;
  let popupMeasureKey = "";
  let popupMeasureKeyNow = "";
  // Seed from the real viewport: starting at 0 made the first paint use
  // the 2-column layout until bind:innerWidth landed.
  let windowWidth = typeof window !== "undefined" ? window.innerWidth : 0;

  const ROW_HEIGHT = 40;

  $: numColumns = (() => {
    if (windowWidth >= 1280) return 6; // xl
    if (windowWidth >= 1024) return 5; // lg
    if (windowWidth >= 768) return 4; // md
    if (windowWidth >= 640) return 3; // sm
    return 2; // default
  })();

  // Virtual window: chunk into visual rows (matching the CSS column
  // breakpoints), prefix-sum row heights, and render only the rows
  // overlapping the scroll viewport (plus overscan). Spacer heights
  // above/below preserve total scroll height, so the scrollbar thumb
  // size/position stay truthful.
  // Heights are measured exactly and synchronously in a hidden clone
  // (same markup/classes at the real fractional container width) whenever
  // the list/columns/width/fonts change. Between measures they are
  // constants: pinned rows, spacers and rowTops agree by construction —
  // no clipping, no whitespace variance, no settling, deterministic seeks.
  // NOTE: no reactive reset block here — one that assigns listScrollTop
  // re-runs whenever listScrollTop changes, which would snap every
  // programmatic jump (and manual scroll) back to the top. Resetting is
  // explicit, from the sort buttons only; a new master remounts fresh.
  function resetVirtualScroll() {
    listScrollTop = 0;
    if (scrollContainer) scrollContainer.scrollTop = 0;
  }
  $: virtualRows = (() => {
    const rows = [];
    const cols = Math.max(1, numColumns);
    for (let i = 0; i < sortedPuppetList.length; i += cols) {
      rows.push(sortedPuppetList.slice(i, i + cols));
    }
    return rows;
  })();
  // words break anywhere (the link uses overflow-wrap:anywhere).
  $: rowHeights = virtualRows.map((_, i) => popupHeights[i] ?? ROW_HEIGHT);
  $: popupMeasureKeyNow = [
    numColumns,
    containerWidth,
    $settingsStore.showSource ? 1 : 0,
    sortMode,
    sortedPuppetList.length,
    sortedPuppetList[0] || "",
    sortedPuppetList[sortedPuppetList.length - 1] || "",
  ].join("|");
  // Clone heights are only exact under the real font: measuring in the
  // fallback font freezes wrong wraps/heights. Wait for fonts.ready, and
  // re-measure if a late subset (loadingdone) swaps glyphs later.
  let popupFontsReady = false;
  $: if (containerWidth > 0 && popupFontsReady && popupMeasureKeyNow && popupMeasureKeyNow !== popupMeasureKey) {
    const key = popupMeasureKeyNow;
    clearTimeout(popupMeasureTimer);
    // First measure is immediate; re-measures debounce so a resize drag
    // does not freeze on every tick (old heights serve until then).
    popupMeasureTimer = setTimeout(() => {
      if (popupMeasureKeyNow === key) measureAllPopupRows();
    }, popupHeights.length ? 150 : 0);
  }

  function escapePopupHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // Measure visual rows [from, to) in a hidden clone appended to the
  // scroll container (same padding classes and item markup as the real
  // list, at the real content width) and read their true heights.
  function measurePopupRows(from, to) {
    const sc = scrollContainer;
    const heights = [];
    if (!sc || from >= to) return heights;
    const wrap = document.createElement("div");
    wrap.setAttribute("aria-hidden", "true");
    wrap.style.cssText = "position:absolute;top:0;left:0;visibility:hidden;pointer-events:none;";
    // Fractional content width (rect minus scrollbar): clientWidth rounds
    // up to an integer, and a sub-pixel width difference flips borderline
    // word wraps (clone 3 lines vs real 4 -> clipped names).
    const scrollbarW = sc.offsetWidth - sc.clientWidth;
    wrap.style.width = `${sc.getBoundingClientRect().width - scrollbarW}px`;
    let html = `<div class="pl-3 pr-14 sm:pl-4 sm:pr-14">`;
    for (let r = from; r < to; r++) {
      const row = virtualRows[r] || [];
      html += `<div class="flex w-full">`;
      for (const puppet of row) {
        html += `<div class="w-1/2 sm:w-1/3 md:w-1/4 lg:w-1/5 xl:w-1/6 pb-2 text-left transition-colors whitespace-normal break-words overflow-hidden flex items-start pr-2" style="min-height: ${ROW_HEIGHT}px;">`;
        html += `<span class="block w-full leading-tight flex items-start gap-1.5 min-w-0">`;
        if (!isNationCurrent(canonicalizeName(puppet))) {
          html += `<span class="font-sans select-none text-red-600 dark:text-red-400 flex-shrink-0">&#xe000;</span>`;
        }
        if ($settingsStore.showSource) {
          const srcs = getSourceSheets(puppet);
          if (srcs.length === 1) {
            html += `<span class="w-2 h-2 rounded-full flex-shrink-0 mt-1 ${sourceColors[srcs[0]] || "bg-gray-500"}"></span>`;
          } else if (srcs.length > 1) {
            html += `<span class="w-2 h-2 rounded-full flex-shrink-0 mt-1" style="background: conic-gradient(${conicStops(srcs)})"></span>`;
          }
        }
        html += `<a href="#" class="text-gray-900 hover:text-gray-600 dark:text-gray-100 dark:hover:text-gray-400 no-underline hover:underline min-w-0 break-words" style="overflow-wrap: anywhere; word-break: break-word;">${escapePopupHtml(puppet)}</a>`;
        html += `</span></div>`;
      }
      html += `</div>`;
    }
    html += `</div>`;
    wrap.innerHTML = html;
    sc.appendChild(wrap);
    const trs = wrap.querySelectorAll(":scope > div > div");
    for (let i = 0; i < trs.length; i++) heights.push(trs[i].getBoundingClientRect().height);
    wrap.remove();
    return heights;
  }

  function measureAllPopupRows() {
    const dbgPrevTotal = totalVirtualHeight;
    popupMeasureKey = popupMeasureKeyNow;
    const total = virtualRows.length;
    const values = measurePopupRows(0, total);
    if (values.length === total) {
      popupHeights = values;
      popupCloneProgress = total;
    }
    if (scrollDebugEnabled()) {
      const nt = values.reduce((a, b) => a + b, 0);
      slog(`popup-measure rows=${total} cols=${numColumns} width=${Math.round(containerWidth)} total=${Math.round(dbgPrevTotal)}->${Math.round(nt)} scrollTop=${scrollContainer ? Math.round(scrollContainer.scrollTop) : -1} scrollH=${scrollContainer ? scrollContainer.scrollHeight : -1}`);
    }
  }

  $: rowTops = (() => {
    const tops = [];
    let y = 0;
    for (const h of rowHeights) {
      tops.push(y);
      y += h;
    }
    return tops;
  })();
  $: totalVirtualHeight = rowHeights.reduce((a, b) => a + b, 0);
  $: rawStartRow = (() => {
    const target = Math.max(0, listScrollTop - OVERSCAN_PX);
    let lo = 0;
    let hi = Math.max(0, rowHeights.length - 1);
    let ans = hi;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (rowTops[mid] + rowHeights[mid] > target) {
        ans = mid;
        hi = mid - 1;
      } else lo = mid + 1;
    }
    return ans;
  })();
  // Bottom freeze (mirrors CollapsibleTable): once the window reaches
  // the last row, stop dropping rows from its top. Swapping there is
  // observable mid-update by the browser's scroll validation, which
  // transiently shrinks the scrollable height and clamps scrollTop
  // back up — the stuck-at-the-end loop. Extra rendered rows are cheap.
  let popupBottomStart = -1;
  // Ratchet: in the bottom zone the frozen start only ever moves DOWN
  // (following clamp excursions), never back up — mirroring
  // CollapsibleTable, whose freeze compares against the current
  // rendered start. A fixed frozen value would swap rows back in on
  // every return from a clamp excursion and re-create the transient.
  $: if (targetEnd < rowHeights.length - 3) popupBottomStart = -1;
  else if (targetEnd >= rowHeights.length - 1 && (popupBottomStart < 0 || rawStartRow < popupBottomStart)) popupBottomStart = rawStartRow;
  $: targetStart = targetEnd >= rowHeights.length - 3 && popupBottomStart >= 0
    ? Math.min(rawStartRow, popupBottomStart)
    : rawStartRow;
  $: targetEnd = (() => {
    const target = listScrollTop + (containerHeight || 600) + OVERSCAN_PX;
    let lo = 0;
    let hi = Math.max(0, rowHeights.length - 1);
    let ans = lo;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (rowTops[mid] <= target) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  })();
  // Two-phase window swap via the shared guard in windowGuard.js
  // (pattern documented there): shrinking swaps grow the tail guard
  // first so no painted frame is ever shorter than steady state.
  const winPhase = createWindowPhase();
  let renderStart = 0;
  let renderEnd = -1;
  let tailGuardH = 0;
  // syncRendered re-steps after phase 2: targets may have moved during
  // the pending frame, and nothing else would re-trigger the step
  // (the previous inline version self-triggered via its own assignments).
  const syncRendered = () => {
    // Two-phase only matters near the bottom, where a transient shrink
    // can bind scroll clamping. Elsewhere (including seeks) swaps apply
    // immediately — a one-frame lag there only makes landings stale.
    const nearBottom = targetEnd >= rowHeights.length - 3 || renderEnd >= rowHeights.length - 3;
    const step = stepWindowPhase(winPhase, targetStart, targetEnd, rowTops, rowHeights, nearBottom);
    renderStart = winPhase.renderStart;
    renderEnd = winPhase.renderEnd;
    tailGuardH = winPhase.tailGuardH;
    if (step?.needsPhase2) {
      requestAnimationFrame(() => {
        applyWindowPhase2(winPhase, step.ts, step.te);
        syncRendered();
      });
    }
  };
  $: {
    void targetStart;
    void targetEnd;
    void rowTops;
    void rowHeights;
    syncRendered();
  }
  $: startRow = renderStart;
  $: endRow = renderEnd;
  $: visibleRows = virtualRows.slice(renderStart, renderEnd + 1).map((row, r) => ({ row, index: renderStart + r }));
  $: topSpacerH = rowTops[renderStart] || 0;
  $: bottomSpacerH = Math.max(0, totalVirtualHeight - (rowTops[renderEnd] + (rowHeights[renderEnd] || 0)));

  $: seekSections = (() => {
    if (sortedPuppetList.length === 0 || !containerHeight) return [];

    function ch1(s) {
      if ($settingsStore.sortMode === 'context' && sortCmp) {
        const stem = sortCmp.getStem(s);
        return stem ? stem.charAt(0).toUpperCase() : s.charAt(0).toUpperCase();
      }
      return s.charAt(0).toUpperCase();
    }

    function ch2(s) {
      if ($settingsStore.sortMode === 'context' && sortCmp) {
        const stem = sortCmp.getStem(s);
        return stem.length > 1 ? stem.charAt(1).toUpperCase() : "";
      }
      return s.length > 1 ? s.charAt(1).toUpperCase() : "";
    }

    const availableHeight = containerHeight - 40;
    const LABEL_HEIGHT = 14;
    const maxTicks = Math.floor(availableHeight / LABEL_HEIGHT);

    if (maxTicks < 3) return [];

    const totalItems = sortedPuppetList.length;

    function getGroup(p, mode) {
      if (mode === 0) return "All";
      const active = isNationCurrent(p);
      if (mode === 1) return active ? "Active" : "CTE";
      return active ? "CTE" : "Active";
    }

    const headerCounts = new Map();
    for (let j = 0; j < totalItems; j++) {
      const item = sortedPuppetList[j];
      if (!item) continue;
      const g = getGroup(item, sortMode);
      const c = ch1(item);
      const key = g + "|" + c;
      headerCounts.set(key, (headerCounts.get(key) || 0) + 1);
    }

    const THRESHOLD = Math.ceil(totalItems * 0.02);

    function isSignificant(g, c) {
      return (headerCounts.get(g + "|" + c) || 0) >= THRESHOLD;
    }

    let targetSize = Math.max(1, Math.floor(totalItems / maxTicks));

    let iterations = 0;
    while (iterations < 8) {
      let estimatedTicks = 0;
      headerCounts.forEach((count) => {
        estimatedTicks += count / targetSize;
      });
      estimatedTicks = Math.ceil(estimatedTicks * 1.1);
      if (estimatedTicks <= maxTicks) break;
      targetSize = Math.ceil(targetSize * 1.15);
      iterations++;
    }

    const collapsed = [];
    let sectionStart = 0;
    let sectionStartItem = sortedPuppetList[0];
    let sectionStartGroup = getGroup(sectionStartItem, sortMode);
    let lastChar1 = null;

    for (let i = 1; i < totalItems; i++) {
      const p = sortedPuppetList[i];
      const prevP = sortedPuppetList[i - 1];

      const currentGroup = getGroup(p, sortMode);
      const prevGroup = getGroup(prevP, sortMode);

      const currentChar1 = ch1(p);
      const prevChar1 = ch1(sortedPuppetList[sectionStart]);

      const currentChar2 = ch2(p);
      const prevChar2 = ch2(prevP);

      const currentCount = i - sectionStart;
      let shouldBreak = false;

      if (currentGroup !== prevGroup) {
        shouldBreak = true;
      } else if (currentChar1 !== prevChar1) {
        if (currentCount >= targetSize) {
          shouldBreak = true;
        } else if (isSignificant(currentGroup, currentChar1)) {
          shouldBreak = true;
        }
      } else if (currentChar2 !== prevChar2) {
        if (currentCount >= targetSize) {
          const orphanThreshold = Math.max(1, Math.floor(targetSize * 0.15));
          let subdivisionCount = 0;
          for (let k = i; k < totalItems; k++) {
            const nextP = sortedPuppetList[k];
            const nextGroup = getGroup(nextP, sortMode);
            const nextChar1 = ch1(nextP);
            const nextChar2 = ch2(nextP);

            if (nextGroup !== currentGroup || nextChar1 !== currentChar1) break;
            if (nextChar2 !== currentChar2) break;

            subdivisionCount++;
          }

          if (subdivisionCount > orphanThreshold) {
            shouldBreak = true;
          }
        }
      }

      if (shouldBreak) {
        const startP = sortedPuppetList[sectionStart];
        const startChar1 = ch1(startP);
        let label = startChar1;

        if (lastChar1 === startChar1) {
          const startChar2 = ch2(startP);
          label = startChar1 + startChar2;
        }

        collapsed.push({
          group: sectionStartGroup,
          label: label,
          startIndex: sectionStart,
          count: currentCount,
        });

        sectionStart = i;
        sectionStartItem = p;
        sectionStartGroup = currentGroup;
        lastChar1 = startChar1;
      }
    }

    const startP = sortedPuppetList[sectionStart];
    const startChar1 = ch1(startP);
    let label = startChar1;
    if (lastChar1 === startChar1) {
      const startChar2 = ch2(startP);
      label = startChar1 + startChar2;
    }

    collapsed.push({
      group: sectionStartGroup,
      label: label,
      startIndex: sectionStart,
      count: totalItems - sectionStart,
    });

    return collapsed;
  })();

  // Fit every rail label inside the pill: shrink buttons when there are
  // many sections instead of letting overflow-hidden clip the ends.
  $: railBtnH = seekSections.length
    ? Math.max(14, Math.min(24, Math.floor(((containerHeight || 550) - 24) / seekSections.length)))
    : 24;

  async function waitForScrollSettle(sc, destTop) {
    // Break when the position is stable (animation done), regardless
    // of distance to destTop — scrollToDestTop retries if anchoring
    // left it off target, so waiting for <4px here would just burn
    // the full timeout on every nudged landing.
    let last = -1;
    let stable = 0;
    for (let w = 0; w < 40; w++) {
      await new Promise((r) => setTimeout(r, 50));
      if (Math.abs(sc.scrollTop - last) < 1) {
        if (++stable >= 2) break;
      } else {
        stable = 0;
      }
      last = sc.scrollTop;
    }
  }
  // Smooth-scroll to destTop, re-issuing if scroll anchoring nudged
  // the settled position off target (observed: ~28px on far seeks).
  async function scrollToDestTop(sc, destTop) {
    for (let attempt = 0; attempt < 3; attempt++) {
      listScrollTop = destTop;
      sc.scrollTo({ top: destTop, behavior: "smooth" });
      await waitForScrollSettle(sc, destTop);
      if (Math.abs(sc.scrollTop - destTop) < 2) break;
    }
  }
  async function scrollToSection(index) {
    if (index === undefined || !scrollContainer) return;
    // Destination is rowTops[row] by construction: the top spacer is
    // rowTops[startRow] tall and rows are pinned to rowHeights, so a
    // row's content-box top is exactly its rowTops entry (verified in
    // Chrome: settled spacer rect == style height, element delta ==
    // rowTop - scrollTop). Do NOT measure the element instead:
    // getBoundingClientRect() taken in the same turn as the preroll
    // render returns the spacer at its PREVIOUS height (layout lags
    // the flush), which sent every seek to roughly the previous
    // scroll position + one viewport. Pure rowTops need no
    // measurement and are identical on every seek to the same section.
    const row = Math.floor(index / Math.max(1, numColumns));
    const sc = scrollContainer;
    const PREROLL = 360;
    const destTop = Math.max(0, rowTops[row] || 0);
    // Close target: smooth-scroll directly from the current position
    // (a no-op if already there, e.g. clicking the same rail letter
    // twice), instead of the preroll jump-and-return.
    if (Math.abs(destTop - sc.scrollTop) <= PREROLL * 2) {
      await scrollToDestTop(sc, destTop);
      return;
    }
    // Far target: silently jump to just before the destination (just
    // after it when seeking backwards), render that window, then
    // smoothly glide the short remaining distance into place instead
    // of animating through the whole list.
    const prevBehavior = sc.style.scrollBehavior;
    try {
      const dir = destTop >= sc.scrollTop ? 1 : -1;
      const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
      const startPos = Math.max(0, Math.min(destTop - dir * PREROLL, maxScroll));
      sc.style.scrollBehavior = "auto";
      listScrollTop = startPos;
      sc.scrollTop = startPos;
      await tick();
      sc.style.scrollBehavior = prevBehavior;
      await scrollToDestTop(sc, destTop);
    } finally {
      sc.style.scrollBehavior = prevBehavior;
    }
  }

  let dbgLastPopupTop = 0;
  function handleListScroll() {
    if (!scrollContainer || popupScrollRaf) return;
    popupScrollRaf = requestAnimationFrame(() => {
      popupScrollRaf = 0;
      if (scrollContainer) {
        if (scrollDebugEnabled() && scrollContainer.scrollTop < dbgLastPopupTop - 0.5) {
          slog(`popup-scrollTop-decrease ${Math.round(dbgLastPopupTop)}->${Math.round(scrollContainer.scrollTop)} scrollH=${scrollContainer.scrollHeight} range=${startRow}-${endRow}`);
        }
        dbgLastPopupTop = scrollContainer.scrollTop;
        listScrollTop = scrollContainer.scrollTop;
      }
    });
  }

  let closeBtn = null;
  function handleKeydown(e) {
    if (e.key === "Escape") onClose();
  }

  onMount(() => {
    const opener = document.activeElement;
    closeBtn?.focus();
    let cancelled = false;
    document.fonts?.ready.then(() => {
      if (!cancelled) popupFontsReady = true;
    });
    const onFontsDone = () => {
      if (cancelled) return;
      // A late subset changed glyph metrics: clear the key so the trigger
      // re-measures (old heights serve until the new measure completes).
      popupMeasureKey = "";
    };
    document.fonts?.addEventListener?.("loadingdone", onFontsDone);
    return () => {
      cancelled = true;
      document.fonts?.removeEventListener?.("loadingdone", onFontsDone);
      if (popupMeasureTimer) clearTimeout(popupMeasureTimer);
      if (popupScrollRaf) cancelAnimationFrame(popupScrollRaf);
      if (opener && opener !== document.body) opener.focus?.();
    };
  });
</script>

<svelte:window bind:innerWidth={windowWidth} on:keydown={handleKeydown} />

<!-- Overlay that covers the entire screen -->
<div
  class="fixed inset-0 bg-black bg-opacity-50 dark:bg-opacity-80 flex items-center justify-center z-50 backdrop-blur-sm transition-all"
  on:click|self={onClose}
>
  <!-- Popup container -->
  <div
    role="dialog"
    aria-modal="true"
    aria-labelledby="puppet-popup-title"
    class="puppet-modal h-3/4 w-[95%] sm:w-3/4 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 rounded-lg shadow-2xl flex flex-col overflow-hidden border border-gray-200 dark:border-gray-700"
    data-popup-progress={popupCloneProgress}
  >
    <!-- Header with title and close button -->
    <div
      class="flex justify-between items-center px-3 py-4 sm:p-4 border-b border-gray-200 dark:border-gray-700"
    >
      <div class="flex flex-col">
        <h2 id="puppet-popup-title" class="text-xl font-semibold font-sans">
          {nationName}
        </h2>
        <h3 class="text-gray-600 dark:text-gray-400">
          {#if puppetCount !== activePuppetCount}{activePuppetCount}
            active,
          {/if}
          {puppetCount} known puppets
        </h3>
      </div>

      <div class="flex items-center space-x-2">
        <div
          role="group"
          aria-label="Sort puppets"
          class="toggle-track flex items-center gap-1 p-1 bg-gray-200 dark:bg-gray-950 border border-gray-300 dark:border-gray-700 rounded-full w-44 sm:w-52 shrink-0"
        >
          {#each [[0, "A-Z"], [1, "Active"], [2, "CTE"]] as [option, label]}
            {@const active = sortMode === option}
            <button
              type="button"
              aria-pressed={active}
              on:click={() => {
                sortMode = option;
                resetVirtualScroll();
              }}
              class="flex-1 py-1.5 rounded-full text-[11px] font-bold uppercase transition-all {active
                ? 'bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow'
                : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'}"
            >
              {label}
            </button>
          {/each}
        </div>

        <button
          bind:this={closeBtn}
          on:click={onClose}
          class="p-2 -m-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 focus:outline-none no-focus-outline"
          aria-label="Close popup"
        >
          <svg
            class="w-6 h-6"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              d="M6 18L18 6M6 6l12 12"
            ></path>
          </svg>
        </button>
      </div>
    </div>

    <!-- Content area with scrollable flex container and sidebar -->
    <div class="flex-grow relative overflow-hidden flex">
      <div
        class="flex-grow pl-3 pr-14 py-4 sm:pl-4 sm:py-4 sm:pr-14 overflow-auto scroll-smooth"
        style="overflow-anchor: none;"
        bind:this={scrollContainer}
        bind:clientHeight={containerHeight}
        bind:clientWidth={containerWidth}
        on:scroll={handleListScroll}
      >
        <!-- Virtualized rendering: spacers preserve the full scroll height
             (truthful scrollbar) while only the visible window is built.
             Gated on containerWidth>0 so fallback-width estimates never
             paint (they would shift once the real width binds). -->
        {#if containerWidth > 0}
        <div style="height: {topSpacerH}px" aria-hidden="true"></div>
        {#each visibleRows as { row, index: rowIndex } (rowIndex)}
          <!-- Row height pinned to its estimate: offsets stay exact no
               matter which rows are currently in the window, so jumps
               land once with no end-of-animation correction shift. -->
          <div class="flex w-full" data-vrow={rowIndex} style="height: {rowHeights[rowIndex]}px">
            {#each row as puppet, col (puppet)}
              {@const i = rowIndex * numColumns + col}
              <div
                id="puppet-{i}"
                class="w-1/2 sm:w-1/3 md:w-1/4 lg:w-1/5 xl:w-1/6 pb-2 text-left transition-colors whitespace-normal break-words overflow-hidden flex items-start pr-2"
                style="min-height: {ROW_HEIGHT}px;"
              >
                <span class="block w-full leading-tight flex items-start gap-1.5 min-w-0">
                  {#if !isNationCurrent(canonicalizeName(puppet))}
                    <span
                      class="font-sans select-none text-red-600 dark:text-red-400 flex-shrink-0"
                      >&#xe000;</span
                    >
                  {/if}
                  {#if $settingsStore.showSource}
                    {@const srcs = getSourceSheets(puppet)}
                    {#if srcs.length === 1}
                      <span
                        class="w-2 h-2 rounded-full flex-shrink-0 mt-1 {sourceColors[srcs[0]] || 'bg-gray-500'}"
                        title="Data source: {srcs[0].charAt(0).toUpperCase() + srcs[0].slice(1)}"
                      ></span>
                    {:else if srcs.length > 1}
                      <span
                        class="w-2 h-2 rounded-full flex-shrink-0 mt-1"
                        style="background: conic-gradient({conicStops(srcs)})"
                        title="Data source: {srcs.map(s => s.charAt(0).toUpperCase() + s.slice(1)).join(', ')}"
                      ></span>
                    {/if}
                  {/if}
                  <a
                    href={getNationLink(
                      puppet.replace(/cte/i, "").trim(),
                      "puppetPopup",
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-nation="true"
                    data-nation-name={puppet.replace(/cte/i, "").trim()}
                    class="text-gray-900 hover:text-gray-600 dark:text-gray-100 dark:hover:text-gray-400 no-underline hover:underline min-w-0 break-words"
                    style="overflow-wrap: anywhere; word-break: break-word;"
                  >
                    {puppet}
                  </a>
                </span>
              </div>
            {/each}
          </div>
        {/each}
        <div style="height: {bottomSpacerH}px" aria-hidden="true"></div>
        {/if}

        {#if $settingsStore.showSource && usedSources.length > 0}
          <!-- Legend for source colors -->
          <div class="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700 mr-12">
            <p class="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-2">Data Source Legend</p>
            <div class="flex flex-wrap gap-4 text-sm text-gray-600 dark:text-gray-300">
              {#each usedSources as source}
                <span class="flex items-center gap-1.5">
                  <span class="w-2 h-2 rounded-full {sourceColors[source] || 'bg-gray-500'}"></span>
                  {source.charAt(0).toUpperCase() + source.slice(1)}
                </span>
              {/each}
            </div>
          </div>
        {/if}

        <!-- Disclaimer at bottom of list -->
        <div
          class="mt-4 text-sm text-gray-500 dark:text-gray-400 border-t border-gray-200 dark:border-gray-700 pt-2 mr-12"
        >
          <p>
            This list may be incomplete. Data is sourced from community sheets.
          </p>
          <p>
            Contribute to <a
              href="https://docs.google.com/spreadsheets/d/1MZ-4GLWAZDgB1TDvwtssEcVKHKunOKi3l90Jof1pBB4/edit?gid=733627866#gid=733627866"
              target="_blank"
              rel="noopener noreferrer"
              class="underline hover:text-gray-800 dark:hover:text-gray-200"
              >9003's sheet</a
            >
            through
            <a
              href="https://docs.google.com/forms/d/16t4mlYuSU5p0U9hVkvzKMqP1GRnpdDV7nLNLA9WdFTs/viewform?chromeless=1&edit_requested=trues"
              target="_blank"
              rel="noopener noreferrer"
              class="underline hover:text-gray-800 dark:hover:text-gray-200"
              >this form</a
            >, or to
            <a
              href="https://raw.githubusercontent.com/ns-rot/unsmurf/refs/heads/data/static/puppetData.tsv"
              target="_blank"
              rel="noopener noreferrer"
              class="underline hover:text-gray-800 dark:hover:text-gray-200"
              >our sheet</a
            > by using <a href="https://forms.gle/DW4CMWAVQ3TDpj25A" target="_blank" rel="noopener noreferrer" class="underline hover:text-gray-800 dark:hover:text-gray-200">this form</a>.
          </p>
          <p>
            For any inaccuracies, please contact the respective sheet owner.
          </p>
        </div>
        <!-- Two-phase swap guard (see tailGuardH): only nonzero for the
             single frame between growing it and dropping window rows. -->
        <div style="height: {tailGuardH}px" aria-hidden="true"></div>
        </div>

      <!-- Enhanced Sidebar -->
      {#if seekSections.length > 0}
        <!-- Positioned right-3 to clear scrollbar but keep tight -->
        <div
          class="absolute right-3 top-2 bottom-2 w-9 flex flex-col items-center justify-center py-2 z-10 pointer-events-none"
        >
          <div
            class="pointer-events-auto bg-black/20 dark:bg-black/40 backdrop-blur-sm rounded-full py-1 px-1 flex flex-col items-center shadow-sm max-h-full overflow-hidden border border-transparent dark:border-gray-600"
          >
            {#each seekSections as section, i}
              <!-- Group Separator -->
              {#if i > 0 && section.group !== seekSections[i - 1].group}
                <div class="w-2 h-px bg-gray-400/50 my-1"></div>
              {/if}

              <button
                type="button"
                on:click|stopPropagation={() =>
                  scrollToSection(section.startIndex)}
                class="w-full flex items-center justify-center text-center cursor-pointer hover:text-white text-gray-800 dark:text-gray-200 font-medium transition-colors select-none {section
                  .label.length > 1
                  ? 'text-[10px]'
                  : 'text-[11px]'}"
                aria-label="Scroll to {section.label} (item {section.startIndex + 1})"
                style="height: {railBtnH}px; font-family: 'Noto Sans Mono', sans-serif; font-variation-settings: 'wdth' {section
                  .label.length > 1
                  ? 70
                  : 100}; line-height: 1.1;"
              >
                {section.label.length > 5
                  ? section.label.substring(0, 4) + ".."
                  : section.label}
              </button>
            {/each}
          </div>
        </div>
      {/if}
    </div>
  </div>
</div>
