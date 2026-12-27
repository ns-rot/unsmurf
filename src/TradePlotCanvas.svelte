<script>
  import { onDestroy } from "svelte";
  import { settingsStore } from "./settingsStore.js";
  import { uncanonicalizeName, formatLargeNumber } from "./settingsUtils.js";
  import {
    computeDotRadius,
    computeGiftDotRadius,
    computeBankDotRadius,
    computeBankDotAlpha,
    computeDotAlpha,
    createXScale,
    computePinchTimeWindow,
    createPaidYScale,
    formatCompactPrice,
    formatPeriodUnit,
    formatRelativeDuration,
    formatTimeRange,
    findHoveredBucket,
    mapMetricToY,
    findSeriesPointAtTs,
    interpolateRollingAverageAt,
    roundAvg,
    SEASON_COLORS,
  } from "./tradePlotUtils.js";

  export let title = "";
  export let side = "outbound";
  export let paidBuckets = [];
  export let giftBuckets = [];
  export let bankBuckets = [];
  export let paidSeries = [];
  export let paidTotal = 0;
  export let paidValue = 0;
  export let giftTotal = 0;
  export let bankValue = 0;
  export let xMin = null;
  export let xMax = null;
  export let dataMinTs = null;
  export let dataMaxTs = null;
  export let paidYConfig = { hasPaid: false, minPaid: null, maxPaid: null };
  export let showGiftsStrip = false;
  export let showBankStrip = false;
  export let sharedMaxVolume = 0;
  export let sharedMaxValue = 0;
  export let sharedMaxBank = 0;
  export let dotReferenceCount = 0;
  export let palette = null;
  export let isDark = false;
  export let isMidnight = false;
  export let showVolume = true;
  export let showValue = true;
  export let scaleMode = "log";
  export let period = "1d";
  export let onZoom = null;
  export let onResetZoom = null;
  export let onShowAll = null;
  export let rollingAverage = null;
  export let showHeaders = true;
  export let showBackgroundSeries = true;
  export let avgPriceMode = false;
  export let seasonMarkers = [];

  const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  let canvasEl = null;
  let containerWidth = 0;

  let hoveredBucket = null;
  let pinnedBucket = null;
  let hoveredSeriesPoint = null;
  let hoveredCursorX = 0;
  let hoveredCursorY = 0;
  let tooltipWidth = 260;
  let tooltipHeight = 160;
  let seriesTooltipWidth = 196;
  let seriesTooltipHeight = 76;

  let isDragging = false;
  let brushActive = false;
  let brushStartX = 0;
  let brushCurrX = 0;
  let touchStartPos = null;
  let pinchState = null;
  let pinchPreviewWindow = null;
  let pinchPreviewFull = false;
  let suppressNextTap = false;
  let dragListenersAttached = false;
  let lastDataRef = null;

  $: if (paidBuckets !== lastDataRef) {
    lastDataRef = paidBuckets;
    hoveredBucket = null;
    pinnedBucket = null;
    hoveredSeriesPoint = null;
    pinchState = null;
    pinchPreviewWindow = null;
    pinchPreviewFull = false;
  }

  $: showPaidArea = paidYConfig.hasPaid || (!showGiftsStrip && !showBankStrip);
  $: paidTop = 12;
  $: paidHeight = showPaidArea ? 184 : 0;
  $: paidBottom = paidTop + paidHeight;

  $: giftTop = showGiftsStrip ? (showPaidArea ? paidBottom + 14 : 12) : paidBottom;
  $: giftHeight = showGiftsStrip ? 46 : 0;
  $: giftBottom = giftTop + giftHeight;
  $: giftCenterY = giftTop + giftHeight / 2;

  $: prevBottom = showGiftsStrip ? giftBottom : (showPaidArea ? paidBottom : 12);
  $: bankTop = showBankStrip ? ((showPaidArea || showGiftsStrip) ? prevBottom + 10 : 12) : prevBottom;
  $: bankHeight = showBankStrip ? 36 : 0;
  $: bankBottom = bankTop + bankHeight;
  $: bankCenterY = bankTop + bankHeight / 2;

  $: lowestBottom = showBankStrip ? bankBottom : showGiftsStrip ? giftBottom : paidBottom;
  $: chartHeight = lowestBottom + 24;

  $: lineTop = paidBottom - (paidBottom - paidTop) * 0.55;
  $: showVolAxis = showPaidArea && showBackgroundSeries && showVolume && sharedMaxVolume > 0;
  $: showValAxis = showPaidArea && showBackgroundSeries && showValue && sharedMaxValue > 0;
  $: showRightAxis = showVolAxis || showValAxis;
  $: rightMargin = showRightAxis ? (containerWidth < 420 ? 48 : 58) : 12;

  $: plotLeft = containerWidth < 420 ? 44 : 50;
  $: plotRight = Math.max(plotLeft + 40, containerWidth - rightMargin);
  $: periodUnit = formatPeriodUnit(period);

  $: xScale = createXScale(xMin, xMax, plotLeft, plotRight);
  $: displayXScale = pinchPreviewWindow
    ? createXScale(pinchPreviewWindow[0], pinchPreviewWindow[1], plotLeft, plotRight)
    : xScale;
  $: paidYScale = createPaidYScale({
    hasPaid: paidYConfig.hasPaid,
    minPaid: paidYConfig.minPaid,
    maxPaid: paidYConfig.maxPaid,
    plotTop: paidTop,
    plotBottom: paidBottom,
    scaleMode,
    linearCap: paidYConfig.linearCap ?? null,
  });

  $: projectedPaid = (() => {
    for (let i = 0; i < paidBuckets.length; i++) {
      const b = paidBuckets[i];
      b.sx = displayXScale.toX(b.timeCenter);
      b.sy = paidYScale.toY(b.plotPrice);
      b.sr = computeDotRadius(b.count, dotReferenceCount);
    }
    return paidBuckets;
  })();

  $: projectedGifts = (() => {
    for (let i = 0; i < giftBuckets.length; i++) {
      const b = giftBuckets[i];
      b.sx = displayXScale.toX(b.timeCenter);
      b.sy = giftCenterY - ((b.rarityIdx - 2.5) / 2.5) * 7;
      b.sr = computeGiftDotRadius(b.count, dotReferenceCount);
    }
    return giftBuckets;
  })();

  $: projectedBank = (() => {
    for (let i = 0; i < bankBuckets.length; i++) {
      const b = bankBuckets[i];
      b.sx = displayXScale.toX(b.timeCenter);
      b.sy = bankCenterY;
      b.sr = computeBankDotRadius(b.totalBank, sharedMaxBank);
    }
    return bankBuckets;
  })();

  $: projectedAverage = (() => {
    if (!rollingAverage || rollingAverage.length === 0) return [];
    const out = new Array(rollingAverage.length);
    for (let i = 0; i < rollingAverage.length; i++) {
      const p = rollingAverage[i];
      // Clamp to the paid area so out-of-domain values (e.g. junk values
      // below the price domain) still draw along the nearest edge instead
      // of being clipped away entirely.
      const y = Math.min(paidBottom, Math.max(paidTop, paidYScale.toY(p.avgPrice)));
      out[i] = { x: displayXScale.toX(p.timeCenter), y };
    }
    return out;
  })();

  // Season-release markers projected onto the display scale (follows pinch
  // previews); those outside the visible window are dropped.
  $: projectedMarkers = (seasonMarkers ?? [])
    .map((m) => ({ ...m, x: displayXScale.toX(m.ts) }))
    // 1px tolerance for float rounding at the plot edges, then clamp onto
    // the edge so a marker exactly on the boundary still draws.
    .filter((m) => Number.isFinite(m.x) && m.x >= plotLeft - 1 && m.x <= plotRight + 1)
    .map((m) => ({ ...m, x: Math.min(plotRight, Math.max(plotLeft, m.x)) }));

  $: hasRollingAverage = !!(rollingAverage && rollingAverage.length > 0);
  // The rolling average is defined at every hovered timestamp in the paid
  // area (junk value before it becomes calculable, carried to present),
  // not just where trades happen to fall.
  $: hoveredRollingAvg =
    hasRollingAverage && hoveredSeriesPoint
      ? interpolateRollingAverageAt(rollingAverage, displayXScale.fromX(hoveredCursorX), scaleMode)
      : null;

  $: activeBucket = hoveredBucket || pinnedBucket;
  $: activePeriodPoint = activeBucket?.kind === "paid"
    ? findSeriesPointAtTs(paidSeries, activeBucket.timeCenter)
    : null;

  $: headerSummary = (() => {
    const parts = [];
    if (paidTotal > 0) {
      parts.push(`${formatLargeNumber(paidTotal)} ${paidTotal === 1 ? "trade" : "trades"}`);
      if (paidValue > 0) parts.push(`${formatCompactPrice(paidValue)} bank`);
    }
    if (giftTotal > 0) {
      parts.push(`${formatLargeNumber(giftTotal)} ${giftTotal === 1 ? "gift" : "gifts"}`);
    }
    if (bankValue > 0) {
      parts.push(`${formatCompactPrice(bankValue)} transferred`);
    }
    return parts.join(" · ");
  })();

  $: if (canvasEl && palette && containerWidth > 0 && chartHeight > 0) {
    paintCanvas({
      paidDots: projectedPaid,
      giftDots: projectedGifts,
      bankDots: projectedBank,
      average: projectedAverage,
      series: paidSeries,
      maxVol: sharedMaxVolume,
      maxVal: sharedMaxValue,
      maxBank: sharedMaxBank,
      drawVol: showVolume && showBackgroundSeries,
      drawVal: showValue && showBackgroundSeries,
      scaleMode,
      pal: palette,
      dark: isDark,
      midnight: isMidnight,
      highlighted: activeBucket,
      isBrushing: brushActive,
      bStart: brushStartX,
      bCurr: brushCurrX,
      width: containerWidth,
      height: chartHeight,
      pLeft: plotLeft,
      pRight: plotRight,
      sPaidArea: showPaidArea,
      pTop: paidTop,
      pBottom: paidBottom,
      sGifts: showGiftsStrip,
      gTop: giftTop,
      gHeight: giftHeight,
      sBank: showBankStrip,
      bTop: bankTop,
      bHeight: bankHeight,
      lBottom: lowestBottom,
      xs: displayXScale,
    });
  }

  function drawRarityCircle(ctx, b, pal, dark, midnight) {
    ctx.beginPath();
    ctx.arc(b.sx, b.sy, b.sr, 0, Math.PI * 2);

    if (b.rarity === "L" && pal.isRainbowLegendary) {
      const grad = ctx.createLinearGradient(b.sx - b.sr, b.sy - b.sr, b.sx + b.sr, b.sy + b.sr);
      const stops = pal.rainbowStops;
      const denom = Math.max(1, stops.length - 1);
      for (let s = 0; s < stops.length; s++) {
        grad.addColorStop(s / denom, stops[s]);
      }
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = pal.colors[b.rarity];
    }

    ctx.globalAlpha = computeDotAlpha(b.count, dark, midnight, dotReferenceCount);
    ctx.fill();
    ctx.globalAlpha = 1;

    if (b.count >= 4) {
      ctx.lineWidth = 0.75;
      ctx.strokeStyle = pal.strokeColor;
      ctx.stroke();
    }

    if (b.isCapped) {
      const tipY = b.sy - b.sr - 5;
      ctx.beginPath();
      ctx.moveTo(b.sx - 3, tipY + 3);
      ctx.lineTo(b.sx, tipY);
      ctx.lineTo(b.sx + 3, tipY + 3);
      ctx.lineWidth = 1.4;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = b.rarity === "L" && pal.isRainbowLegendary
        ? (dark ? "#FDE047" : "#CA8A04")
        : pal.colors[b.rarity];
      ctx.stroke();
    }
  }

  function traceSmoothPath(ctx, pts) {
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const midX = (pts[i].x + pts[i + 1].x) / 2;
      const midY = (pts[i].y + pts[i + 1].y) / 2;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
    }
    ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
  }

  function paintCanvas(state) {
    const ctx = canvasEl.getContext("2d");
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? (window.devicePixelRatio || 1) : 1;
    const targetW = Math.max(1, Math.round(state.width * dpr));
    const targetH = Math.max(1, Math.round(state.height * dpr));
    if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
      canvasEl.width = targetW;
      canvasEl.height = targetH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, state.width, state.height);

    const plotWidth = state.pRight - state.pLeft;

    // 1. Background Paid Volume & Value smoothed lines (lower ~55% of paid area)
    if (state.sPaidArea && state.series.length > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(state.pLeft, state.pTop, plotWidth, state.pBottom - state.pTop);
      ctx.clip();

      const lineTop = state.pBottom - (state.pBottom - state.pTop) * 0.55;
      let activeCount = 0;
      for (let i = 0; i < state.series.length; i++) {
        if (state.series[i].volume > 0 || state.series[i].value > 0) activeCount++;
      }
      const lineAlpha = activeCount <= 2 ? 0.55 : 1;

      if (state.drawVol && state.maxVol > 0) {
        const volFill = state.midnight
          ? "rgba(156, 163, 175, 0.14)"
          : state.dark
            ? "rgba(148, 163, 184, 0.12)"
            : "rgba(100, 116, 139, 0.10)";
        const volStroke = state.midnight
          ? "rgba(156, 163, 175, 0.44)"
          : state.dark
            ? "rgba(148, 163, 184, 0.38)"
            : "rgba(100, 116, 139, 0.34)";

        ctx.save();
        ctx.globalAlpha = lineAlpha;
        if (state.series.length === 1) {
          const p = state.series[0];
          const x0 = Math.max(state.pLeft, state.xs.toX(p.timeStart));
          const x1 = Math.min(state.pRight, state.xs.toX(p.timeEnd));
          const y = mapMetricToY(p.smoothVolume ?? p.volume, state.maxVol, lineTop, state.pBottom, state.scaleMode);
          ctx.fillStyle = volFill;
          ctx.fillRect(x0, y, Math.max(2, x1 - x0), state.pBottom - y);
          ctx.beginPath();
          ctx.moveTo(x0, y);
          ctx.lineTo(Math.max(x0 + 2, x1), y);
          ctx.lineWidth = 1.25;
          ctx.strokeStyle = volStroke;
          ctx.stroke();
        } else {
          const pts = state.series.map((p) => ({
            x: state.xs.toX(p.timeCenter),
            y: mapMetricToY(p.smoothVolume ?? p.volume, state.maxVol, lineTop, state.pBottom, state.scaleMode),
          }));
          ctx.beginPath();
          ctx.moveTo(pts[0].x, state.pBottom);
          ctx.lineTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length - 1; i++) {
            const midX = (pts[i].x + pts[i + 1].x) / 2;
            const midY = (pts[i].y + pts[i + 1].y) / 2;
            ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
          }
          ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
          ctx.lineTo(pts[pts.length - 1].x, state.pBottom);
          ctx.closePath();
          ctx.fillStyle = volFill;
          ctx.fill();

          ctx.beginPath();
          traceSmoothPath(ctx, pts);
          ctx.lineWidth = 1.25;
          ctx.strokeStyle = volStroke;
          ctx.stroke();
        }
        ctx.restore();
      }

      if (state.drawVal && state.maxVal > 0) {
        const valStroke = state.midnight
          ? "rgba(255, 255, 255, 0.48)"
          : state.dark
            ? "rgba(229, 231, 235, 0.42)"
            : "rgba(55, 65, 81, 0.42)";

        ctx.save();
        ctx.globalAlpha = lineAlpha;
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = valStroke;
        ctx.beginPath();
        if (state.series.length === 1) {
          const p = state.series[0];
          const x0 = Math.max(state.pLeft, state.xs.toX(p.timeStart));
          const x1 = Math.min(state.pRight, state.xs.toX(p.timeEnd));
          const y = mapMetricToY(p.smoothValue ?? p.value, state.maxVal, lineTop, state.pBottom, state.scaleMode);
          ctx.moveTo(x0, y);
          ctx.lineTo(Math.max(x0 + 2, x1), y);
        } else {
          const pts = state.series.map((p) => ({
            x: state.xs.toX(p.timeCenter),
            y: mapMetricToY(p.smoothValue ?? p.value, state.maxVal, lineTop, state.pBottom, state.scaleMode),
          }));
          traceSmoothPath(ctx, pts);
        }
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore();
    }

    // 1.5 Rolling average of paid selling price (behind the trade dots)
    if (state.sPaidArea && state.average && state.average.length > 1) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(state.pLeft, state.pTop, plotWidth, state.pBottom - state.pTop);
      ctx.clip();
      const avgStroke = state.midnight
        ? "#FACC15"
        : state.dark
          ? "#FBBF24"
          : "#B45309";
      ctx.beginPath();
      // Step path: NS revalues MV only at trades, so hold each value flat
      // until the next trade point, then jump vertically to the new value.
      ctx.moveTo(state.average[0].x, state.average[0].y);
      for (let i = 1; i < state.average.length; i++) {
        ctx.lineTo(state.average[i].x, state.average[i - 1].y);
        ctx.lineTo(state.average[i].x, state.average[i].y);
      }
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.strokeStyle = avgStroke;
      ctx.globalAlpha = 0.9;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.restore();
    }

    // 2. Paid scatter bubbles
    if (state.sPaidArea && state.paidDots.length > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(state.pLeft - 6, state.pTop - 12, plotWidth + 12, state.pBottom - state.pTop + 18);
      ctx.clip();
      for (let i = 0; i < state.paidDots.length; i++) {
        drawRarityCircle(ctx, state.paidDots[i], state.pal, state.dark, state.midnight);
      }
      ctx.restore();
    }

    // 3. Gifts strip bubbles
    if (state.sGifts && state.giftDots.length > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(state.pLeft - 6, state.gTop, plotWidth + 12, state.gHeight);
      ctx.clip();
      for (let i = 0; i < state.giftDots.length; i++) {
        drawRarityCircle(ctx, state.giftDots[i], state.pal, state.dark, state.midnight);
      }
      ctx.restore();
    }

    // 4. Bank strip rings
    if (state.sBank && state.bankDots.length > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(state.pLeft - 6, state.bTop, plotWidth + 12, state.bHeight);
      ctx.clip();

      const bankFill = state.midnight
        ? "#cbd5e1"
        : state.dark
          ? "#94a3b8"
          : "#64748b";
      const bankStroke = state.midnight
        ? "#e5e7eb"
        : state.dark
          ? "#cbd5e1"
          : "#475569";

      for (let i = 0; i < state.bankDots.length; i++) {
        const b = state.bankDots[i];
        const alpha = computeBankDotAlpha(b.totalBank, state.maxBank);
        ctx.beginPath();
        ctx.arc(b.sx, b.sy, b.sr, 0, Math.PI * 2);
        ctx.fillStyle = bankFill;
        ctx.globalAlpha = alpha * 0.28;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = bankStroke;
        ctx.globalAlpha = alpha;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.restore();
    }

    // 5. Active highlight ring
    if (state.highlighted) {
      ctx.beginPath();
      ctx.arc(state.highlighted.sx, state.highlighted.sy, state.highlighted.sr + 2.5, 0, Math.PI * 2);
      ctx.lineWidth = 1.75;
      ctx.strokeStyle = state.dark ? "#ffffff" : "#111827";
      ctx.stroke();
    }

    // 6. Horizontal brush selection overlay
    if (state.isBrushing && Math.abs(state.bCurr - state.bStart) >= 6) {
      const x0 = Math.max(state.pLeft, Math.min(state.bStart, state.bCurr));
      const x1 = Math.min(state.pRight, Math.max(state.bStart, state.bCurr));
      if (x1 > x0) {
        ctx.fillStyle = state.dark ? "rgba(156, 163, 175, 0.16)" : "rgba(107, 114, 128, 0.14)";
        ctx.fillRect(x0, state.pTop, x1 - x0, state.lBottom - state.pTop);
        ctx.strokeStyle = state.dark ? "rgba(209, 213, 219, 0.55)" : "rgba(75, 85, 99, 0.5)";
        ctx.lineWidth = 1;
        ctx.strokeRect(x0 + 0.5, state.pTop + 0.5, Math.max(0, x1 - x0 - 1), Math.max(0, state.lBottom - state.pTop - 1));
      }
    }
  }

  function findHitAcrossStrips(x, y, hitPadding) {
    const tried = new Set();
    const tryList = (list) => {
      if (!list || tried.has(list)) return null;
      tried.add(list);
      return findHoveredBucket(list, x, y, hitPadding);
    };
    if (showBankStrip && y >= bankTop - 4) {
      const hit = tryList(projectedBank);
      if (hit) return hit;
    }
    if (showGiftsStrip && y >= giftTop - 4 && y <= giftBottom + 4) {
      const hit = tryList(projectedGifts);
      if (hit) return hit;
    }
    if (showPaidArea && y <= paidBottom + 8) {
      const hit = tryList(projectedPaid);
      if (hit) return hit;
    }
    if (showGiftsStrip) {
      const hit = tryList(projectedGifts);
      if (hit) return hit;
    }
    if (showBankStrip) {
      const hit = tryList(projectedBank);
      if (hit) return hit;
    }
    return null;
  }

  function getCanvasCoords(clientX, clientY) {
    if (!canvasEl) return { x: 0, y: 0 };
    const rect = canvasEl.getBoundingClientRect();
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  }

  function attachWindowDragListeners() {
    if (dragListenersAttached || typeof window === "undefined") return;
    window.addEventListener("mousemove", handleWindowMouseMove);
    window.addEventListener("mouseup", handleWindowMouseUp);
    dragListenersAttached = true;
  }

  function detachWindowDragListeners() {
    if (!dragListenersAttached || typeof window === "undefined") return;
    window.removeEventListener("mousemove", handleWindowMouseMove);
    window.removeEventListener("mouseup", handleWindowMouseUp);
    dragListenersAttached = false;
  }

  function handleCanvasMouseDown(e) {
    if (e.button !== 0 || xMin == null || xMax == null) return;
    const { x } = getCanvasCoords(e.clientX, e.clientY);
    if (x < plotLeft - 6 || x > plotRight + 6) return;
    isDragging = true;
    brushActive = false;
    brushStartX = x;
    brushCurrX = x;
    pinnedBucket = null;
    attachWindowDragListeners();
  }

  let hoverRafId = null;
  let pendingHoverCoords = null;

  function handleCanvasMouseMove(e) {
    if (isDragging) return;
    pendingHoverCoords = { x: e.clientX, y: e.clientY };
    if (hoverRafId != null) return;
    hoverRafId = requestAnimationFrame(() => {
      hoverRafId = null;
      const pending = pendingHoverCoords;
      pendingHoverCoords = null;
      if (pending && !isDragging) processHover(pending.x, pending.y);
    });
  }

  function processHover(clientX, clientY) {
    const { x, y } = getCanvasCoords(clientX, clientY);
    if (x < plotLeft - 6 || x > plotRight + 6 || y < paidTop - 8 || y > lowestBottom + 8) {
      if (hoveredBucket || hoveredSeriesPoint) {
        hoveredBucket = null;
        hoveredSeriesPoint = null;
      }
      return;
    }

    const hit = findHitAcrossStrips(x, y, 6);
    if (hit) {
      if (hit !== hoveredBucket) hoveredBucket = hit;
      if (hoveredSeriesPoint) hoveredSeriesPoint = null;
    } else {
      hoveredBucket = null;
      const ts = xScale.fromX(x);
      const inPaidArea = showPaidArea && y >= paidTop && y <= paidBottom;
      const wantSeriesPoint = inPaidArea && (hasRollingAverage || showVolume || showValue);
      let point = wantSeriesPoint ? findSeriesPointAtTs(paidSeries, ts) : null;
      if (!point && wantSeriesPoint && hasRollingAverage) {
        // Outside the aggregated series buckets (e.g. axis padding before
        // the first bucket): still show the rolling average there.
        point = { timeStart: ts, timeEnd: ts, volume: 0, value: 0, period: "1d" };
      }
      if (point !== hoveredSeriesPoint) hoveredSeriesPoint = point;
      hoveredCursorX = x;
      hoveredCursorY = y;
    }
  }

  function handleWindowMouseMove(e) {
    if (!isDragging) return;
    const { x } = getCanvasCoords(e.clientX, e.clientY);
    brushCurrX = Math.max(plotLeft, Math.min(plotRight, x));
    if (Math.abs(brushCurrX - brushStartX) >= 6) {
      brushActive = true;
      hoveredBucket = null;
      hoveredSeriesPoint = null;
    }
  }

  function handleWindowMouseUp(e) {
    if (!isDragging) return;
    const { x } = getCanvasCoords(e.clientX, e.clientY);
    const endX = Math.max(plotLeft, Math.min(plotRight, x));
    const startX = Math.max(plotLeft, Math.min(plotRight, brushStartX));

    if (brushActive && Math.abs(endX - startX) >= 14) {
      let t0 = xScale.fromX(Math.min(startX, endX));
      let t1 = xScale.fromX(Math.max(startX, endX));
      if (t1 - t0 < 60) {
        const mid = (t0 + t1) / 2;
        t0 = mid - 30;
        t1 = mid + 30;
      }
      hoveredBucket = null;
      pinnedBucket = null;
      hoveredSeriesPoint = null;
      onZoom?.([t0, t1]);
    }

    isDragging = false;
    brushActive = false;
    detachWindowDragListeners();
  }

  function handleCanvasMouseLeave() {
    if (!isDragging) {
      hoveredBucket = null;
      hoveredSeriesPoint = null;
    }
  }

  function handleCanvasDoubleClick() {
    hoveredBucket = null;
    pinnedBucket = null;
    hoveredSeriesPoint = null;
    onResetZoom?.();
  }

  function getPinchMetrics(touch0, touch1) {
    const p0 = getCanvasCoords(touch0.clientX, touch0.clientY);
    const p1 = getCanvasCoords(touch1.clientX, touch1.clientY);
    return {
      dist: Math.hypot(p1.x - p0.x, p1.y - p0.y),
      midX: (p0.x + p1.x) / 2,
    };
  }

  function getEffectiveDataBounds() {
    const effMin = dataMinTs != null && xMin != null ? Math.min(dataMinTs, xMin) : (dataMinTs ?? xMin);
    const effMax = dataMaxTs != null && xMax != null ? Math.max(dataMaxTs, xMax) : (dataMaxTs ?? xMax);
    if (effMin == null || effMax == null || effMax <= effMin || xMin == null || xMax == null || xMax <= xMin) {
      return null;
    }
    return { effMin, effMax };
  }

  function beginPinch(e) {
    const bounds = getEffectiveDataBounds();
    if (!bounds || e.touches.length < 2) return false;
    const metrics = getPinchMetrics(e.touches[0], e.touches[1]);
    pinchState = {
      initStart: xMin,
      initEnd: xMax,
      minTs: bounds.effMin,
      maxTs: bounds.effMax,
      initDist: metrics.dist,
      initMidX: metrics.midX,
    };
    pinchPreviewWindow = [xMin, xMax];
    pinchPreviewFull = false;
    touchStartPos = null;
    pinnedBucket = null;
    hoveredBucket = null;
    hoveredSeriesPoint = null;
    suppressNextTap = true;
    return true;
  }

  function bindTouchGestures(node) {
    const onTouchStart = (e) => {
      if (e.touches.length === 2) {
        if (beginPinch(e)) {
          e.preventDefault();
        }
        return;
      }
      if (e.touches.length === 1) {
        if (!suppressNextTap && !pinchState) {
          const t = e.touches[0];
          touchStartPos = { x: t.clientX, y: t.clientY };
        } else {
          touchStartPos = null;
        }
        return;
      }
      touchStartPos = null;
      if (pinchState) e.preventDefault();
    };

    const onTouchMove = (e) => {
      if (e.touches.length === 2) {
        if (!pinchState) beginPinch(e);
        if (pinchState) {
          e.preventDefault();
          const metrics = getPinchMetrics(e.touches[0], e.touches[1]);
          const res = computePinchTimeWindow({
            initStart: pinchState.initStart,
            initEnd: pinchState.initEnd,
            minTs: pinchState.minTs,
            maxTs: pinchState.maxTs,
            plotLeft,
            plotRight,
            initDist: pinchState.initDist,
            initMidX: pinchState.initMidX,
            currDist: metrics.dist,
            currMidX: metrics.midX,
          });
          if (res) {
            pinchPreviewWindow = res.window;
            pinchPreviewFull = res.isFullExtent;
          }
        }
      } else if (pinchState) {
        e.preventDefault();
      }
    };

    const onTouchEnd = (e) => {
      if (pinchState && e.touches.length < 2) {
        const state = pinchState;
        const preview = pinchPreviewWindow;
        const isFull = pinchPreviewFull;
        pinchState = null;
        pinchPreviewWindow = null;
        pinchPreviewFull = false;
        touchStartPos = null;
        if (e.touches.length === 0) suppressNextTap = false;

        if (preview) {
          const initSpan = state.initEnd - state.initStart;
          const fullSpan = state.maxTs - state.minTs;
          const wasFiltered = initSpan < fullSpan * 0.985;
          if (isFull && wasFiltered) {
            (onShowAll || onResetZoom)?.();
          } else if (
            !isFull &&
            (Math.abs(preview[0] - state.initStart) > initSpan * 0.02 ||
              Math.abs(preview[1] - state.initEnd) > initSpan * 0.02)
          ) {
            onZoom?.(preview);
          }
        }
        return;
      }

      if (e.touches.length === 0 && suppressNextTap) {
        touchStartPos = null;
        suppressNextTap = false;
        return;
      }

      if (!touchStartPos || e.changedTouches.length === 0) {
        touchStartPos = null;
        return;
      }
      const t = e.changedTouches[0];
      const moved = Math.hypot(t.clientX - touchStartPos.x, t.clientY - touchStartPos.y);
      touchStartPos = null;
      if (moved > 10) return;

      const { x, y } = getCanvasCoords(t.clientX, t.clientY);
      const hit = x >= plotLeft - 6 && x <= plotRight + 6
        ? findHitAcrossStrips(x, y, 12)
        : null;
      pinnedBucket = hit;
    };

    const onTouchCancel = () => {
      pinchState = null;
      pinchPreviewWindow = null;
      pinchPreviewFull = false;
      touchStartPos = null;
      suppressNextTap = false;
    };

    node.addEventListener("touchstart", onTouchStart, { passive: false });
    node.addEventListener("touchmove", onTouchMove, { passive: false });
    node.addEventListener("touchend", onTouchEnd);
    node.addEventListener("touchcancel", onTouchCancel);

    return {
      destroy() {
        node.removeEventListener("touchstart", onTouchStart);
        node.removeEventListener("touchmove", onTouchMove);
        node.removeEventListener("touchend", onTouchEnd);
        node.removeEventListener("touchcancel", onTouchCancel);
      },
    };
  }

  function observeChartWidth(node) {
    const updateWidth = (rect) => {
      const nextW = rect?.width ?? node.clientWidth ?? 0;
      if (nextW > 0) containerWidth = nextW;
    };

    updateWidth();
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      updateWidth(entries[0]?.contentRect);
    });
    observer.observe(node);

    return {
      destroy() {
        observer.disconnect();
      },
    };
  }

  function formatShortDate(d) {
    return `${d.getDate()} ${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatHHMM(d) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function formatHHMMSS(d) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function formatBucketPeriod(b) {
    if (!b) return "";
    const start = new Date(b.timeStart * 1000);
    if (b.period === "1s") {
      return `${formatShortDate(start)}, ${formatHHMMSS(start)}`;
    }
    if (b.period === "10s") {
      const end = new Date(b.timeEnd * 1000);
      return `${formatShortDate(start)}, ${formatHHMMSS(start)}–${formatHHMMSS(end)}`;
    }
    if (b.period === "1m") {
      return `${formatShortDate(start)}, ${formatHHMM(start)}`;
    }
    if (["5m", "15m", "30m", "1h", "3h", "6h", "12h"].includes(b.period)) {
      const end = new Date(b.timeEnd * 1000);
      return `${formatShortDate(start)}, ${formatHHMM(start)}–${formatHHMM(end)}`;
    }
    if (b.period === "1mo") {
      return `${MONTH_NAMES[start.getMonth()]} ${start.getFullYear()}`;
    }
    if (b.period === "2d" || b.period === "1w" || b.period === "2w") {
      const end = new Date((b.timeEnd - 1) * 1000);
      if (start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth()) {
        return `${start.getDate()}–${end.getDate()} ${MONTH_NAMES[start.getMonth()]} ${start.getFullYear()}`;
      }
      if (start.getFullYear() === end.getFullYear()) {
        return `${start.getDate()} ${MONTH_NAMES[start.getMonth()]} – ${end.getDate()} ${MONTH_NAMES[end.getMonth()]} ${start.getFullYear()}`;
      }
      return `${formatShortDate(start)} – ${formatShortDate(end)}`;
    }
    return formatShortDate(start);
  }

  function formatRelativeAge(ts) {
    const dur = formatRelativeDuration(ts);
    return dur ? `${dur} ago` : "";
  }

  function formatTooltipPrice(price) {
    if (!Number.isFinite(price)) return "N/A";
    if (price === 0) return "0";
    if (price >= 1000) {
      return price.toLocaleString(undefined, { maximumFractionDigits: 2 });
    }
    return price.toFixed(2).replace(/\.00$/, "");
  }

  // Average prices display tier-rounded (see roundAvg); actual prices and
  // totals keep the plain 2-decimal tooltip format above.
  function formatAvgTooltipPrice(price) {
    const rounded = roundAvg(price);
    return formatTooltipPrice(rounded == null ? price : rounded);
  }

  function getPartnerRole(kind, panelSide) {
    if (panelSide === "outbound") {
      if (kind === "paid") return { singular: "Buyer", plural: "Buyers" };
      return { singular: "Recipient", plural: "Recipients" };
    }
    if (kind === "paid") return { singular: "Seller", plural: "Sellers" };
    if (kind === "gift") return { singular: "Gifter", plural: "Gifters" };
    return { singular: "Sender", plural: "Senders" };
  }

  function getTallyHeading(singular, plural, uniqueCount, shownCount) {
    if (uniqueCount <= 1) return singular;
    if (uniqueCount > shownCount) return `Top ${plural}`;
    return plural;
  }

  function formatCardLabel(card) {
    const rawName = card?.name ? uncanonicalizeName(String(card.name)) : String(card?.cardId ?? "");
    return card?.season != null && card.season !== "" ? `S${card.season} ${rawName}` : rawName;
  }

  function raritySwatchStyle(r, pal) {
    if (!pal) return "";
    if (r === "L" && pal.isRainbowLegendary) {
      return `background: linear-gradient(135deg, ${pal.rainbowStops.join(", ")})`;
    }
    return `background-color: ${pal.colors[r]}`;
  }

  function formatBucketPriceRange(b) {
    if (b.minPrice === b.maxPrice) {
      return `${formatTooltipPrice(b.minPrice)} bank`;
    }
    return `${formatTooltipPrice(b.minPrice)}–${formatTooltipPrice(b.maxPrice)} bank`;
  }

  function getTooltipPosition(b, width, height, measuredW, measuredH) {
    const boxW = measuredW > 0 ? measuredW : 260;
    const boxH = measuredH > 0 ? measuredH : 160;
    const preferLeft = b.sx > width * 0.55;
    let left = preferLeft ? b.sx - boxW - b.sr - 10 : b.sx + b.sr + 10;
    left = Math.max(8, Math.min(Math.max(8, width - boxW - 8), left));
    let top = b.sy - Math.min(36, boxH * 0.25);
    top = Math.max(6, Math.min(Math.max(6, height - boxH - 6), top));
    return `left: ${Math.round(left)}px; top: ${Math.round(top)}px;`;
  }

  function getSeriesTooltipPosition(cx, cy, width, height, measuredW, measuredH) {
    const boxW = measuredW > 0 ? measuredW : 196;
    const boxH = measuredH > 0 ? measuredH : 76;
    // Sit beside the cursor (on whichever side has room) rather than
    // centred on it, so the popup never covers the point being inspected.
    const preferLeft = cx > width * 0.55;
    let left = preferLeft ? cx - boxW - 12 : cx + 12;
    left = Math.max(8, Math.min(Math.max(8, width - boxW - 8), left));
    let top = cy - boxH / 2;
    top = Math.max(6, Math.min(Math.max(6, height - boxH - 6), top));
    return `left: ${Math.round(left)}px; top: ${Math.round(top)}px;`;
  }

  onDestroy(() => {
    detachWindowDragListeners();
    if (hoverRafId != null) cancelAnimationFrame(hoverRafId);
  });
</script>

<div>
  {#if showHeaders}
    <div class="trade-plot-header px-3 py-2.5 bg-gray-300 dark:bg-gray-950 text-gray-900 dark:text-gray-100 rounded-lg flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <span class="font-bold text-base">{title}</span>
      {#if headerSummary}
        <span class="text-xs font-normal text-gray-600 dark:text-gray-400 tabular-nums">
          {headerSummary}
        </span>
      {/if}
    </div>
  {/if}

  <div class="{showHeaders ? 'mt-2' : ''} trade-plot-card bg-white dark:bg-gray-800 rounded-lg px-2 py-2.5 sm:px-3 sm:py-3">
    <div
      use:observeChartWidth
      class="relative w-full select-none"
      style="height: {chartHeight}px;"
    >
      {#if containerWidth > 0 && chartHeight > 0}
        <svg
          class="absolute inset-0 w-full h-full pointer-events-none"
          viewBox={`0 0 ${containerWidth} ${chartHeight}`}
        >
          <!-- Paid graph horizontal hairlines + price labels -->
          {#if showPaidArea}
            {#each paidYScale.ticks as tick}
              <line
                x1={plotLeft}
                y1={tick.y}
                x2={plotRight}
                y2={tick.y}
                stroke={isDark ? "rgba(75, 85, 99, 0.25)" : "rgba(229, 231, 235, 0.9)"}
                stroke-width="1"
              />
              <text
                x={plotLeft - 8}
                y={tick.y + 4}
                text-anchor="end"
                fill={isDark ? "#9CA3AF" : "#6B7280"}
                font-size="11"
                class="font-sans tabular-nums"
              >
                {tick.label}
              </text>
            {/each}

            <line
              x1={plotLeft}
              y1={paidBottom}
              x2={plotRight}
              y2={paidBottom}
              stroke={isDark ? "rgba(107, 114, 128, 0.35)" : "rgba(209, 213, 219, 0.9)"}
              stroke-width="1"
            />
            {#if paidYConfig.linearCap != null}
              <line
                x1={plotLeft}
                y1={paidTop}
                x2={plotRight}
                y2={paidTop}
                stroke={isDark ? "rgba(156, 163, 175, 0.45)" : "rgba(107, 114, 128, 0.45)"}
                stroke-width="1"
                stroke-dasharray="3 3"
              />
            {/if}
          {/if}

          {#if showRightAxis}
            <line
              x1={plotRight}
              y1={lineTop}
              x2={plotRight}
              y2={paidBottom}
              stroke={isDark ? "rgba(107, 114, 128, 0.35)" : "rgba(209, 213, 219, 0.9)"}
              stroke-width="1"
            />
            <line
              x1={plotRight}
              y1={lineTop}
              x2={plotRight + 3}
              y2={lineTop}
              stroke={isDark ? "rgba(107, 114, 128, 0.45)" : "rgba(156, 163, 175, 0.9)"}
              stroke-width="1"
            />
            <line
              x1={plotRight}
              y1={paidBottom}
              x2={plotRight + 3}
              y2={paidBottom}
              stroke={isDark ? "rgba(107, 114, 128, 0.45)" : "rgba(156, 163, 175, 0.9)"}
              stroke-width="1"
            />

            <text
              x={plotRight + 5}
              y={lineTop - 6}
              text-anchor="start"
              fill={isDark ? "#6B7280" : "#9CA3AF"}
              font-size="9.5"
              class="font-sans"
            >
              ~{periodUnit}
            </text>

            {#if showVolAxis}
              {@const volRowY = lineTop + 4}
              <line
                x1={plotRight + 5}
                y1={volRowY - 3}
                x2={plotRight + 11}
                y2={volRowY - 3}
                stroke={isDark ? "#94A3B8" : "#64748B"}
                stroke-width="1.5"
              />
              <text
                x={plotRight + 14}
                y={volRowY}
                text-anchor="start"
                fill={isDark ? "#9CA3AF" : "#6B7280"}
                font-size="10.5"
                class="font-sans tabular-nums"
              >
                {formatCompactPrice(sharedMaxVolume)}
              </text>
            {/if}

            {#if showValAxis}
              {@const valRowY = showVolAxis ? lineTop + 16 : lineTop + 4}
              <line
                x1={plotRight + 5}
                y1={valRowY - 3}
                x2={plotRight + 11}
                y2={valRowY - 3}
                stroke={isDark ? "#D1D5DB" : "#4B5563"}
                stroke-width="1.5"
                stroke-dasharray="2.5 1.5"
              />
              <text
                x={plotRight + 14}
                y={valRowY}
                text-anchor="start"
                fill={isDark ? "#D1D5DB" : "#4B5563"}
                font-size="10.5"
                class="font-sans tabular-nums"
              >
                {formatCompactPrice(sharedMaxValue)}
              </text>
            {/if}

            <text
              x={plotRight + 5}
              y={paidBottom + 3}
              text-anchor="start"
              fill={isDark ? "#6B7280" : "#9CA3AF"}
              font-size="10"
              class="font-sans tabular-nums"
            >
              0
            </text>
          {/if}

          <!-- Separate Gifts strip -->
          {#if showGiftsStrip}
            {#if showPaidArea}
              <line
                x1={plotLeft}
                y1={(paidBottom + giftTop) / 2}
                x2={plotRight}
                y2={(paidBottom + giftTop) / 2}
                stroke={isDark ? "rgba(55, 65, 81, 0.85)" : "rgba(243, 244, 246, 1)"}
                stroke-width="1"
              />
            {/if}
            <text
              x={plotLeft - 8}
              y={giftCenterY + 4}
              text-anchor="end"
              fill={isDark ? "#9CA3AF" : "#6B7280"}
              font-size="11"
              class="font-sans"
            >
              Gifts
            </text>
          {/if}

          <!-- Separate Bank Transfers strip -->
          {#if showBankStrip}
            {#if showPaidArea || showGiftsStrip}
              <line
                x1={plotLeft}
                y1={(prevBottom + bankTop) / 2}
                x2={plotRight}
                y2={(prevBottom + bankTop) / 2}
                stroke={isDark ? "rgba(55, 65, 81, 0.85)" : "rgba(243, 244, 246, 1)"}
                stroke-width="1"
              />
            {/if}
            <text
              x={plotLeft - 8}
              y={bankCenterY + 4}
              text-anchor="end"
              fill={isDark ? "#9CA3AF" : "#6B7280"}
              font-size="11"
              class="font-sans"
            >
              Bank
            </text>
          {/if}

          <!-- Shared X-axis date ticks -->
          {#each displayXScale.ticks as tick}
            <text
              x={tick.x}
              y={chartHeight - 6}
              text-anchor="middle"
              fill={isDark ? "#9CA3AF" : "#6B7280"}
              font-size="11"
              class="font-sans tabular-nums"
            >
              {tick.label}
            </text>
          {/each}
        </svg>
      {/if}

      <canvas
        bind:this={canvasEl}
        use:bindTouchGestures
        on:mousedown={handleCanvasMouseDown}
        on:mousemove={handleCanvasMouseMove}
        on:mouseleave={handleCanvasMouseLeave}
        on:dblclick={handleCanvasDoubleClick}
        class="touch-pan-y absolute inset-0 w-full h-full {hoveredBucket ? 'cursor-pointer' : 'cursor-crosshair'}"
      ></canvas>

      <!-- Season release markers, drawn above the canvas -->
      {#if projectedMarkers.length > 0}
        <svg
          class="absolute inset-0 w-full h-full pointer-events-none"
          viewBox={`0 0 ${containerWidth} ${chartHeight}`}
          aria-hidden="true"
        >
          {#each projectedMarkers as marker (marker.ts)}
            <line
              x1={marker.x}
              y1={paidTop}
              x2={marker.x}
              y2={lowestBottom}
              stroke={isDark ? "rgba(156, 163, 175, 0.7)" : "rgba(107, 114, 128, 0.6)"}
              stroke-width="1.25"
              stroke-dasharray="4 3"
            />
          {/each}
        </svg>
      {/if}

      {#if pinchPreviewWindow}
        <div class="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 z-20 px-2.5 py-0.5 rounded-full text-[11px] font-medium tabular-nums shadow-sm bg-white/95 dark:bg-gray-900/95 midnight:!bg-black/95 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 whitespace-nowrap">
          {pinchPreviewFull ? "All time" : formatTimeRange(pinchPreviewWindow[0], pinchPreviewWindow[1])}
        </div>
      {/if}

      {#if projectedPaid.length === 0 && projectedGifts.length === 0 && projectedBank.length === 0}
        <div class="absolute inset-0 flex items-center justify-center pointer-events-none">
          <span class="text-xs text-gray-400 dark:text-gray-500">
            No trades in this range
          </span>
        </div>
      {/if}

      {#if activeBucket && containerWidth > 0}
        <div
          bind:offsetWidth={tooltipWidth}
          bind:offsetHeight={tooltipHeight}
          class="trade-plot-tooltip absolute z-20 pointer-events-none w-[260px] rounded-[10px] overflow-hidden border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-xl text-xs text-gray-800 dark:text-gray-100"
          style={getTooltipPosition(activeBucket, containerWidth, chartHeight, tooltipWidth, tooltipHeight)}
        >
          <div class="px-3 py-1.5 bg-gray-50 dark:bg-gray-900/60 midnight:!bg-[#0f1115] border-b border-gray-200/80 dark:border-gray-700/80 midnight:!border-gray-800 flex items-center justify-between gap-2 tabular-nums">
            <div class="flex items-center gap-1.5 min-w-0">
              {#if activeBucket.kind === "bank"}
                <span class="w-2.5 h-2.5 rounded-full border-[1.5px] border-slate-500 dark:border-slate-300 bg-slate-400/25 shrink-0"></span>
              {:else}
                <span
                  class="w-2.5 h-2.5 rounded-full shrink-0"
                  style={raritySwatchStyle(activeBucket.rarity, palette)}
                ></span>
              {/if}
              <span class="font-semibold text-[11px] text-gray-800 dark:text-gray-100 truncate">
                {formatBucketPeriod(activeBucket)}
              </span>
            </div>
            {#if $settingsStore.dateFormat === "relative"}
              <span class="text-[10px] text-gray-400 dark:text-gray-500 shrink-0">
                {formatRelativeAge(activeBucket.timeCenter)}
              </span>
            {/if}
          </div>

          <div class="px-3 py-2 space-y-1 tabular-nums">
            {#if activeBucket.kind === "bank"}
              <div class="flex items-baseline justify-between gap-3">
                <span class="text-[11px] text-gray-500 dark:text-gray-400 shrink-0">
                  {side === "outbound" ? "Bank sent" : "Bank received"}
                </span>
                <span class="font-semibold text-gray-900 dark:text-gray-100 whitespace-nowrap">
                  {formatTooltipPrice(activeBucket.totalBank)} bank
                </span>
              </div>
              <div class="flex items-baseline justify-between gap-3">
                <span class="text-[11px] text-gray-500 dark:text-gray-400 shrink-0">Transfers</span>
                <span class="font-semibold text-gray-900 dark:text-gray-100 whitespace-nowrap">
                  {activeBucket.count.toLocaleString()}
                </span>
              </div>
              {#if activeBucket.count > 1 && activeBucket.minChunk !== activeBucket.maxChunk}
                <div class="flex items-baseline justify-between gap-3">
                  <span class="text-[11px] text-gray-500 dark:text-gray-400 shrink-0">Per transfer</span>
                  <span class="font-semibold text-gray-900 dark:text-gray-100 whitespace-nowrap">
                    {formatTooltipPrice(activeBucket.minChunk)}–{formatTooltipPrice(activeBucket.maxChunk)} bank
                  </span>
                </div>
              {/if}
            {:else if activeBucket.kind === "gift"}
              <div class="flex items-baseline justify-between gap-3">
                <span class="text-[11px] text-gray-500 dark:text-gray-400 shrink-0">Gifts</span>
                <span class="font-semibold text-gray-900 dark:text-gray-100 whitespace-nowrap">
                  {activeBucket.count.toLocaleString()}
                </span>
              </div>
            {:else}
              <div class="flex items-baseline justify-between gap-3">
                <span class="text-[11px] text-gray-500 dark:text-gray-400 shrink-0">Trades</span>
                <span class="font-semibold text-gray-900 dark:text-gray-100 whitespace-nowrap">
                  {activeBucket.count.toLocaleString()}
                </span>
              </div>
              <div class="flex items-baseline justify-between gap-3">
                <span class="text-[11px] text-gray-500 dark:text-gray-400 shrink-0">Price</span>
                <span class="font-semibold text-gray-900 dark:text-gray-100 whitespace-nowrap">
                  {formatBucketPriceRange(activeBucket)}
                </span>
              </div>
              {#if activeBucket.count > 1}
                <div class="flex items-baseline justify-between gap-3">
                  <span class="text-[11px] text-gray-500 dark:text-gray-400 shrink-0">{avgPriceMode ? "Avg price" : "Total"}</span>
                  <span class="font-semibold text-gray-900 dark:text-gray-100 whitespace-nowrap">
                    {avgPriceMode
                      ? `${formatAvgTooltipPrice(activeBucket.sumPrice / activeBucket.count)} bank`
                      : `${formatTooltipPrice(activeBucket.sumPrice)} bank`}
                  </span>
                </div>
              {/if}
            {/if}
          </div>

          {#if activeBucket.topPartners.length > 0}
            {@const role = getPartnerRole(activeBucket.kind, side)}
            {@const uniquePartners = activeBucket.uniquePartners || activeBucket.topPartners.length}
            {@const remainingPartners = Math.max(0, uniquePartners - activeBucket.topPartners.length)}
            {@const partnerHeading = getTallyHeading(role.singular, role.plural, uniquePartners, activeBucket.topPartners.length)}
            <div class="px-3 py-2 border-t border-gray-100 dark:border-gray-700/80 midnight:!border-gray-800">
              <div class="flex items-baseline justify-between gap-2 mb-1">
                <span class="text-[10px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500">
                  {partnerHeading}
                </span>
                {#if remainingPartners > 0}
                  <span class="text-[10px] text-gray-400 dark:text-gray-500 tabular-nums">
                    {uniquePartners.toLocaleString()} total
                  </span>
                {/if}
              </div>

              <div class="space-y-0.5 text-[11px]">
                {#each activeBucket.topPartners as p}
                  <div class="flex items-baseline justify-between gap-2">
                    <div class="min-w-0 truncate text-gray-700 dark:text-gray-200">
                      <span>{uncanonicalizeName(p.name)}</span>{#if p.groupedCount > 1}<span class="text-[10px] text-gray-400 dark:text-gray-500 ml-1 tabular-nums">[{p.groupedCount}]</span>{/if}
                    </div>
                    {#if activeBucket.count > 1}
                      <span class="text-[11px] font-medium text-gray-500 dark:text-gray-400 tabular-nums shrink-0">
                        ×{p.count.toLocaleString()}
                      </span>
                    {/if}
                  </div>
                {/each}
                {#if remainingPartners > 0}
                  <div class="text-[10px] text-gray-400 dark:text-gray-500 tabular-nums pt-0.5">
                    +{remainingPartners.toLocaleString()} more
                  </div>
                {/if}
              </div>
            </div>
          {/if}

          {#if activeBucket.topCards && activeBucket.topCards.length > 0}
            {@const uniqueCards = activeBucket.uniqueCards || activeBucket.topCards.length}
            {@const remainingCards = Math.max(0, uniqueCards - activeBucket.topCards.length)}
            {@const cardHeading = getTallyHeading("Card", "Cards", uniqueCards, activeBucket.topCards.length)}
            <div class="px-3 py-2 border-t border-gray-100 dark:border-gray-700/80 midnight:!border-gray-800">
              <div class="flex items-baseline justify-between gap-2 mb-1">
                <span class="text-[10px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500">
                  {cardHeading}
                </span>
                {#if remainingCards > 0}
                  <span class="text-[10px] text-gray-400 dark:text-gray-500 tabular-nums">
                    {uniqueCards.toLocaleString()} total
                  </span>
                {/if}
              </div>

              <div class="space-y-0.5 text-[11px]">
                {#each activeBucket.topCards as c}
                  <div class="flex items-baseline justify-between gap-2">
                    <span class="flex items-center gap-1.5 min-w-0 text-gray-700 dark:text-gray-200">
                      {#if SEASON_COLORS[c.season]}
                        <span
                          role="img"
                          aria-label="Season {c.season}"
                          title="Season {c.season}"
                          class="season-chip"
                          style="background-color: {SEASON_COLORS[c.season]}; margin-right: 0;"
                        ><span aria-hidden="true">{c.season}</span></span>
                        <span class="min-w-0 truncate">{c.name ? uncanonicalizeName(String(c.name)) : String(c.cardId ?? "")}</span>
                      {:else}
                        <span class="min-w-0 truncate">{formatCardLabel(c)}</span>
                      {/if}
                    </span>
                    {#if activeBucket.count > 1}
                      <span class="text-[11px] font-medium text-gray-500 dark:text-gray-400 tabular-nums shrink-0">
                        ×{c.count.toLocaleString()}
                      </span>
                    {/if}
                  </div>
                {/each}
                {#if remainingCards > 0}
                  <div class="text-[10px] text-gray-400 dark:text-gray-500 tabular-nums pt-0.5">
                    +{remainingCards.toLocaleString()} more
                  </div>
                {/if}
              </div>
            </div>
          {/if}

          {#if activeBucket.kind === "paid" && activePeriodPoint && activePeriodPoint.volume > activeBucket.count}
            <div class="px-3 py-1.5 bg-gray-50 dark:bg-gray-900/60 midnight:!bg-[#0f1115] border-t border-gray-200/80 dark:border-gray-700/80 midnight:!border-gray-800 flex items-baseline justify-between gap-2 text-[11px] tabular-nums">
              <span class="text-gray-400 dark:text-gray-500 shrink-0">Period total</span>
              <span class="text-gray-600 dark:text-gray-300 font-medium truncate">
                {activePeriodPoint.volume.toLocaleString()} trades{activePeriodPoint.value > 0
                  ? ` · ${avgPriceMode
                    ? `${formatAvgTooltipPrice(activePeriodPoint.value / activePeriodPoint.volume)} avg`
                    : `${formatTooltipPrice(activePeriodPoint.value)} bank`}`
                  : ""}
              </span>
            </div>
          {/if}
        </div>
      {:else if hoveredSeriesPoint && (hasRollingAverage || hoveredSeriesPoint.volume > 0 || hoveredSeriesPoint.value > 0) && containerWidth > 0}
        <div
          bind:offsetWidth={seriesTooltipWidth}
          bind:offsetHeight={seriesTooltipHeight}
          class="trade-plot-tooltip absolute z-20 pointer-events-none min-w-[180px] rounded-[10px] overflow-hidden border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-xl text-xs text-gray-800 dark:text-gray-100"
          style={getSeriesTooltipPosition(hoveredCursorX, hoveredCursorY, containerWidth, chartHeight, seriesTooltipWidth, seriesTooltipHeight)}
        >
          <div class="px-2.5 py-1.5 bg-gray-50 dark:bg-gray-900/60 midnight:!bg-[#0f1115] border-b border-gray-200/80 dark:border-gray-700/80 midnight:!border-gray-800 text-[11px] font-medium text-gray-700 dark:text-gray-200 truncate">
            {formatBucketPeriod(hoveredSeriesPoint)}
          </div>
          <div class="px-2.5 py-1.5 space-y-0.5 text-[11px] tabular-nums">
            <div class="flex items-baseline justify-between gap-3">
              <span class="text-gray-500 dark:text-gray-400 shrink-0">Trades</span>
              <span class="font-semibold text-gray-900 dark:text-gray-100 whitespace-nowrap">
                {hoveredSeriesPoint.volume.toLocaleString()}
              </span>
            </div>
            {#if hoveredRollingAvg != null}
              <div class="flex items-baseline justify-between gap-3">
                <span class="text-gray-500 dark:text-gray-400 shrink-0">MV</span>
                <span class="font-semibold text-gray-900 dark:text-gray-100 whitespace-nowrap">
                  {`${formatAvgTooltipPrice(hoveredRollingAvg)} bank`}
                </span>
              </div>
            {:else if hoveredSeriesPoint.value > 0}
              <div class="flex items-baseline justify-between gap-3">
                <span class="text-gray-500 dark:text-gray-400 shrink-0">{avgPriceMode ? "Avg price" : "Value"}</span>
                <span class="font-semibold text-gray-900 dark:text-gray-100 whitespace-nowrap">
                  {avgPriceMode
                    ? `${formatAvgTooltipPrice(hoveredSeriesPoint.value / hoveredSeriesPoint.volume)} bank`
                    : `${formatTooltipPrice(hoveredSeriesPoint.value)} bank`}
                </span>
              </div>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  </div>
</div>
