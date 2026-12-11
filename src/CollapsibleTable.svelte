<script>
  import { onMount, onDestroy, tick } from "svelte";
  import { settingsStore } from "./settingsStore";
  import { formatLargeNumber } from "./settingsUtils.js";
  import {
    TABLE_FONT,
    TABLE_FONT_SMALL,
    TABLE_LINE_HEIGHT,
    TABLE_PAD_Y,
    TABLE_BORDER,
    lineCount,
    naturalWidth,
    ensureTableFonts,
  } from "./pretext";

  export let title = "";
  export let columns = [];
  export let rows = [];
  // Factory mode (alternative to `rows`): rows are built on demand via
  // getRow(index) — only for rows actually measured/rendered — with
  // totalRows as the count, rowsKey as the metrics-cache identity token
  // (e.g. the underlying record subset array), and getSearchDocument(index)
  // supplying plain search text without building row HTML.
  export let totalRows = null;
  export let getRow = null;
  export let getSearchDocument = null;
  export let rowsKey = null;
  export let defaultRows = 25;
  export let increment = 25;
  export let onCopy = null;
  export let filterLabel = "";
  export let filterTitle = "";
  export let allTimeCount = null;
  export let showAllTimeTotal = false;
  export let onShowAll = null;
  export let globalSearch = "";

  let searchQuery = "";
  let showTableSearch = false;
  let filteredIndices = null; // null = unfiltered (identity mapping)
  let debouncedLocalTerm = "";
  let debouncedGlobalTerm = "";
  let searchDebounceTimer = null;
  let prevRowsKey = undefined;
  let filteredCount = 0;
  let baseCount = 0;
  let factoryMode = false;
  let searchDocuments = [];
  let previousGlobalSearch = "";

  const OVERSCAN = 6;
  const HEADER_GAP = 8;
  const PAD_X = 24; // px-3 left + right

  let visibleCount = defaultRows;
  let containerWidth = 0;
  let tableWidth = 0;
  let colWidths = [];
  let totalHeight = 0;
  let topSpacer = 0;
  let bottomSpacer = 0;
  let visibleStart = 0;
  let visibleEnd = 0;
  let effectiveCount = 0;
  let visibleRows = [];
  let copied = false;
  let copyTimer = null;

  async function handleCopyClick() {
    // Copy respects the active filter (per-table search and the global
    // results filter): hand the handler the filtered row indices, not
    // just the currently rendered window. Handlers that ignore arguments
    // keep working unchanged.
    const indices = filteredIndices ?? Array.from({ length: baseCount }, (_, i) => i);
    const result = await onCopy?.(indices);
    if (result !== false) {
      copied = true;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copied = false; }, 1600);
    }
  }

  onDestroy(() => clearTimeout(copyTimer));
  let tableEl;
  let rootEl;
  let relativeDates = false;
  let lastDefaultDateFormat;
  let fontsLoaded = false;
  let windowTimer = 0;
  let measureTickScheduled = false;
  let measureRounds = 0;

  $: if ($settingsStore?.dateFormat !== lastDefaultDateFormat) {
    lastDefaultDateFormat = $settingsStore?.dateFormat;
    relativeDates = lastDefaultDateFormat === "relative";
  }
  $: isFiltered = Boolean(filterLabel);
  $: factoryMode = typeof getRow === "function";
  $: baseCount = factoryMode ? (totalRows || 0) : (rows?.length || 0);
  $: isEmptyWithHistory = !searchQuery.trim() && isFiltered && baseCount === 0 && allTimeCount != null && allTimeCount > 0;
  $: emptyScope = filterLabel === "Custom" ? "range" : filterLabel;
  $: showAllTimeInFooter = isFiltered && showAllTimeTotal && baseCount > 0 && allTimeCount != null && allTimeCount > baseCount;
  // Search documents are built lazily, only while a search term is active:
  // for giant datasets this is an O(rows) regex pass over every cell plus a
  // retained string per row, paid on every rows change even with no search.
  // Arguments are passed explicitly so Svelte tracks every input.
  $: searchDocuments = (debouncedLocalTerm || debouncedGlobalTerm)
    ? buildSearchDocuments(rows, baseCount, getRow, getSearchDocument, factoryMode)
    : [];
  $: localSearchTerm = normalizeSearchText(searchQuery);
  $: globalSearchTerm = normalizeSearchText(globalSearch);
  $: if (globalSearchTerm !== previousGlobalSearch) {
    previousGlobalSearch = globalSearchTerm;
    visibleCount = defaultRows;
  }
  // Debounce filter terms so per-keystroke work is one cached-documents
  // scan, not a full document rebuild per character.
  $: {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      debouncedLocalTerm = localSearchTerm;
      debouncedGlobalTerm = globalSearchTerm;
    }, 120);
  }
  // A new data source (rowsKey change / new nation) resets expansion and
  // the per-table search so they don't leak across datasets.
  $: if (rowsKey !== prevRowsKey) {
    const first = prevRowsKey !== undefined;
    prevRowsKey = rowsKey;
    if (first) {
      visibleCount = defaultRows;
      searchQuery = "";
    }
  }
  $: filteredIndices = (debouncedLocalTerm || debouncedGlobalTerm)
    ? (() => {
        const out = [];
        for (let index = 0; index < searchDocuments.length; index++) {
          const document = searchDocuments[index] ?? "";
          if ((!debouncedLocalTerm || document.includes(debouncedLocalTerm)) &&
              (!debouncedGlobalTerm || document.includes(debouncedGlobalTerm))) {
            out.push(index);
          }
        }
        return out;
      })()
    : null;
  $: filteredCount = filteredIndices ? filteredIndices.length : baseCount;
  $: if (containerWidth > 0 && fontsLoaded) {
    rebuild(containerWidth, columns, visibleCount, filteredIndices, rows, rowsKey, baseCount);
  }

  function rowAt(index) {
    return typeof getRow === "function" ? getRow(index) : rows[index];
  }

  function searchTextFromRow(row) {
    return (row || []).map((cell) => {
      const value = typeof cell === "object" && cell !== null ? cell.value : cell;
      const copy = typeof cell === "object" && cell !== null ? cell.copy : "";
      return `${extractText(value)} ${copy ?? ""}`;
    }).join(" ");
  }

  function buildSearchDocuments(sourceRows, count, getRowFn, getSearchDocumentFn, isFactory) {
    // Documents depend only on the data source, not the search term:
    // cache them in metrics keyed by source identity so typing costs one
    // includes-scan over cached strings instead of a rebuild per keystroke.
    const m = getMetrics();
    const cacheKey = isFactory ? rowsKey : sourceRows;
    if (cacheKey && m.searchDocsKey === cacheKey && m.searchDocs) return m.searchDocs;
    let docs;
    if (isFactory) {
      docs = new Array(count);
      for (let i = 0; i < count; i++) {
        docs[i] = normalizeSearchText(
          getSearchDocumentFn ? getSearchDocumentFn(i) : searchTextFromRow(getRowFn(i))
        );
      }
    } else {
      docs = sourceRows.map((row) => normalizeSearchText(searchTextFromRow(row)));
    }
    if (cacheKey) {
      m.searchDocsKey = cacheKey;
      m.searchDocs = docs;
    }
    return docs;
  }

  // Metrics live outside Svelte's reactive graph. Pretext handles are opaque
  // objects and row arrays can be large; keeping them in component state would
  // make Svelte proxy/probe them unnecessarily.
  const metricsToken = {};
  const metricsStore = new WeakMap();

  function getMetrics() {
    let m = metricsStore.get(metricsToken);
    if (!m) {
      m = {
        rowsRef: null,
        columnsRef: null,
        blocks: [],
        natural: [],
        heights: new Int32Array(0),
        offsets: new Float64Array(1),
        widths: [],
        count: 0,
        heightsKey: null,
        measuredHeights: new Map(),
        measuredKey: null,
        searchDocs: null,
        searchDocsKey: null,
      };
      metricsStore.set(metricsToken, m);
    }
    return m;
  }

  const NAMED_ENTITIES = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\u00A0",
    shy: "\u00AD",
  };

  function decodeEntities(text) {
    return text.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (match, entity) => {
      if (entity[0] === "#") {
        const hex = entity[1]?.toLowerCase() === "x";
        const code = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
    });
  }

  function extractText(value) {
    let html = String(value ?? "");
    // Hidden blocks and the inactive date format never contribute to layout.
    html = html.replace(
      /<(span|div)[^>]*class="[^"]*(?:hidden|date-relative)[^"]*"[^>]*>[\s\S]*?<\/\1>/gi,
      ""
    );
    html = html.replace(/<br\s*\/?>/gi, " ");
    html = html.replace(/<[^>]*>/g, "");
    html = decodeEntities(html);
    // Browsers collapse ASCII whitespace in normal white-space mode; keep
    // non-ASCII spaces such as the icon font's thin space.
    return html.replace(/[ \t\r\n]+/g, " ").trim();
  }

  const SHY = "\u00AD";
  const SHY_MARKER = `<span class="select-none" style="font-size: 0.7em; line-height: 0; vertical-align: middle;">${SHY}</span>`;
  const HTML_UNIT_RE = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);|./gisu;
  const WORD_RE = /[^\s-]+/g;
  const NON_BREAK_UNIT_RE = /^[\p{M}\u200d\ufe0f]/u;

  /**
   * A word only needs soft hyphens when it is wider than a whole line. If it
   * fits a line, leaving it intact lets the browser move it to the next line
   * instead of splitting it for no gain. If it does not fit, insert a break
   * opportunity at every character so whichever point the browser wraps at is
   * marked with ↵.
   */
  function wrapWord(word, font, width) {
    const plain = decodeEntities(word);
    if (!plain || naturalWidth(plain, font) <= width) return word;

    const units = word.match(HTML_UNIT_RE) ?? [];
    if (units.length < 2) return word;

    let out = units[0];
    for (let i = 1; i < units.length; i++) {
      const unit = units[i];
      // Never split a grapheme cluster (combining mark, emoji joiner or
      // variation selector).
      if (NON_BREAK_UNIT_RE.test(unit)) {
        out += unit;
        continue;
      }
      out += SHY_MARKER + unit;
    }
    return out;
  }

  function wrapTextToken(text, font, width) {
    if (!text || !/\S/.test(text)) return text;
    return text.replace(WORD_RE, (word) => wrapWord(word, font, width));
  }

  const PLAIN_UNIT_RE = /./gsu;

  function wrapPlainWord(word, font, width) {
    if (!word || naturalWidth(word, font) <= width) return word;
    const units = word.match(PLAIN_UNIT_RE) ?? [];
    if (units.length < 2) return word;

    let out = units[0];
    for (let i = 1; i < units.length; i++) {
      const unit = units[i];
      if (NON_BREAK_UNIT_RE.test(unit)) {
        out += unit;
        continue;
      }
      out += SHY + unit;
    }
    return out;
  }

  // Same decisions as wrapHtml, but for the plain text used to measure rows so
  // the virtualized row height matches the HTML that is actually rendered.
  function wrapPlainText(text, font, width) {
    if (!text || !/\S/.test(text)) return text;
    return text.replace(WORD_RE, (word) => wrapPlainWord(word, font, width));
  }

  /**
   * Insert soft hyphens into the text nodes of a cell based on the column's
   * rendered content width. Table-cell HTML is generated by dataUtils, so split
   * on tags and leave every tag untouched. Track the font of the enclosing
   * span because puppet-master lines use the smaller table font.
   */
  function wrapHtml(html, width) {
    if (!html || width <= 0) return html;

    const tokens = html.split(/(<[^>]*>)/g);
    const fonts = [TABLE_FONT];
    let changed = false;
    const out = [];

    for (const token of tokens) {
      if (!token) continue;

      if (token[0] === "<") {
        if (/^<span\b/i.test(token) && !/\/>\s*$/.test(token)) {
          const current = fonts[fonts.length - 1];
          fonts.push(/text-\[13px\]|text-sm/.test(token) ? TABLE_FONT_SMALL : current);
        } else if (/^<\/span\s*>/i.test(token)) {
          if (fonts.length > 1) fonts.pop();
        }
        out.push(token);
        continue;
      }

      const wrapped = wrapTextToken(token, fonts[fonts.length - 1], width);
      if (wrapped !== token) changed = true;
      out.push(wrapped);
    }

    return changed ? out.join("") : html;
  }

  function wrapRow(row) {
    return row.map((cell, ci) => {
      if (columns[ci]?.nowrap) return cell;
      const width = (colWidths[ci] ?? 0) - PAD_X;
      if (width <= 0) return cell;

      const value = typeof cell === "object" && cell !== null ? cell.value : cell;
      const raw = String(value ?? "");
      if (!raw) return cell;

      const wrapped = wrapHtml(raw, width);
      if (wrapped === raw) return cell;
      return typeof cell === "object" && cell !== null ? { ...cell, value: wrapped } : wrapped;
    });
  }

  function normalizeSearchText(value) {
    return String(value ?? "")
      .normalize("NFKC")
      .replace(/[\u00ad\u200b]/g, "")
      .replace(/[_\s]+/g, " ")
      .trim()
      .toLocaleLowerCase();
  }

  function buildCell(cell, column) {
    const value = typeof cell === "object" && cell !== null ? cell.value : cell;
    const nowrap = !!column?.nowrap;
    if (nowrap) {
      // Date cells hold both formats; measure the wider one so toggling the
      // date format cannot overflow a nowrap column.
      const blocks = [];
      const html = String(value ?? "");
      const datePattern =
        /<span[^>]*class="[^"]*date-(formatted|relative)[^"]*"[^>]*>([\s\S]*?)<\/span>/gi;
      let match;
      while ((match = datePattern.exec(html))) {
        blocks.push({ text: extractText(match[2]), font: TABLE_FONT });
      }
      if (!blocks.length) blocks.push({ text: extractText(html), font: TABLE_FONT });
      return { nowrap, blocks };
    }
    const parts = String(value ?? "").split(/<br\s*\/?>/i);
    return {
      nowrap,
      blocks: parts.map((part) => ({
        text: extractText(part),
        // Only the block's own wrapper sets its font. Nested spans such as the
        // superscript decimals in `formatPrice` are smaller but the line itself
        // is still the table font, so match the leading tag only.
        font: /^\s*<span[^>]*class="[^"]*(?:text-sm|text-\[13px\])/i.test(part)
          ? TABLE_FONT_SMALL
          : TABLE_FONT,
      })),
    };
  }

  function getMinWidth(column) {
    const styles = column?.styles ?? [];
    let ch = 0;
    for (const style of styles) {
      const match = /min-w-\[(\d+(?:\.\d+)?)ch\]/.exec(style);
      if (match) ch = Math.max(ch, parseFloat(match[1]));
    }
    const chWidth = Math.max(8, naturalWidth("0", TABLE_FONT));
    return ch > 0 ? ch * chWidth + PAD_X : 48;
  }

  function measureCellNatural(cell) {
    let width = 0;
    for (const block of cell.blocks) {
      width = Math.max(width, naturalWidth(block.text, block.font));
    }
    if (cell.nowrap) {
      // Pretext cannot express tabular-nums; price/date columns use it for
      // alignment, so reserve the measured width plus a small digit margin.
      width = width * 1.08 + 2;
    }
    return width + PAD_X;
  }

  function ensureTypedArray(current, length, Ctor) {
    if (current.length === length) return current;
    // Copy the overlapping prefix when reallocating: rebuild() reuses the
    // first `prevMeasured` heights/offsets after a count change (expand /
    // collapse / search), so a fresh zero-filled array would resurrect
    // 0px rows and offsets restarting near zero.
    const next = new Ctor(length);
    next.set(current.subarray(0, Math.min(current.length, length)));
    return next;
  }

  function isMidnightMode() {
    return (
      typeof document !== "undefined" &&
      document.documentElement?.classList.contains("midnight")
    );
  }

  function predictRowHeight(cells, widths, borderHeight) {
    let maxLines = 1;
    for (let ci = 0; ci < cells.length; ci++) {
      if (columns[ci]?.nowrap) continue;
      const contentWidth = Math.max(1, widths[ci] - PAD_X);
      let lines = 0;
      for (const block of cells[ci].blocks) {
        const text = wrapPlainText(block.text, block.font, contentWidth);
        lines += lineCount(text, block.font, contentWidth, TABLE_LINE_HEIGHT);
      }
      if (lines > maxLines) maxLines = lines;
    }
    return maxLines * TABLE_LINE_HEIGHT + TABLE_PAD_Y + borderHeight;
  }

  function computeWidths(count, m) {
    const available = Math.max(containerWidth, 1);
    m.natural.fill(0);

    for (let i = 0; i < count; i++) {
      const cells = m.blocks[i];
      for (let ci = 0; ci < cells.length; ci++) {
        if (!columns[ci]?.nowrap) continue;
        const width = measureCellNatural(cells[ci]);
        if (width > m.natural[ci]) m.natural[ci] = width;
      }
    }

    const nowrapBase = columns.map((column, ci) =>
      column?.nowrap ? Math.max(m.natural[ci] || 0, 64) : 0
    );
    const nowrapTotal = nowrapBase.reduce((sum, w) => sum + w, 0);
    const wrappingCount = columns.filter((column) => !column?.nowrap).length;
    const remaining = Math.max(0, available - nowrapTotal);
    const perWrapping = wrappingCount > 0 ? remaining / wrappingCount : 0;

    const base = columns.map((column, ci) => {
      if (column?.nowrap) return nowrapBase[ci];
      // Prefer the 6ch minimum, but shrink it when the container is narrow so
      // the table fits instead of always forcing a horizontal scrollbar. Keep
      // at least 48px of content so narrow layouts stay readable.
      return Math.max(72, Math.min(getMinWidth(column), perWrapping || 72));
    });
    const baseTotal = base.reduce((sum, w) => sum + w, 0);
    const extra = available - baseTotal;
    const flex = columns.map((column) => (column?.nowrap ? 0 : (column?.weight ?? 1)));
    const flexTotal = flex.reduce((sum, w) => sum + w, 0);

    const widths = base.slice();
    if (extra > 0) {
      if (flexTotal > 0) {
        for (let i = 0; i < widths.length; i++) widths[i] += (extra * flex[i]) / flexTotal;
      } else {
        const share = extra / Math.max(1, widths.length);
        for (let i = 0; i < widths.length; i++) widths[i] += share;
      }
    }

    let rounded = widths.map((w) => Math.max(24, Math.round(w * 4) / 4));
    let total = rounded.reduce((sum, w) => sum + w, 0);
    // Quarter-pixel rounding can leave a sub-pixel horizontal scrollbar, or a
    // sub-pixel gap that the browser would silently distribute.
    if (total > available && total - available < 1) {
      const idx = columns.findIndex((column) => !column?.nowrap);
      if (idx >= 0) {
        rounded[idx] = Math.max(24, rounded[idx] - (total - available));
        total = rounded.reduce((sum, w) => sum + w, 0);
      }
    } else if (total < available && total > 0) {
      const idx = columns.findIndex((column) => !column?.nowrap);
      const target = idx >= 0 ? idx : rounded.length - 1;
      rounded[target] += available - total;
    }
    return rounded;
  }

  function rebuild(width, nextColumns, nextVisibleCount, filteredIdx, sourceRows, sourceKey, count0) {
    if (!width || width <= 0) return;

    const m = getMetrics();
    const available = filteredIdx ? filteredIdx.length : count0;
    const count = Math.min(Math.max(0, nextVisibleCount | 0), available);
    // Cache identity: the filtered index list when searching (a fresh array
    // per search computation, like the old filtered rows array), else the
    // factory rowsKey token, else the rows array itself.
    const cacheKey = filteredIdx || sourceKey || sourceRows;

    if (m.rowsRef !== cacheKey || m.columnsRef !== nextColumns) {
      m.rowsRef = cacheKey;
      m.columnsRef = nextColumns;
      m.blocks = [];
      m.natural = nextColumns.map(() => 0);
      m.heights = new Int32Array(0);
      m.offsets = new Float64Array(1);
      m.widths = [];
      m.count = 0;
      m.heightsKey = null;
      m.measuredHeights.clear();
      m.measuredKey = null;
      m.searchDocs = null;
      m.searchDocsKey = null;
    }

    for (let i = m.blocks.length; i < count; i++) {
      const row = rowAt(filteredIdx ? filteredIdx[i] : i) ?? [];
      m.blocks[i] = row.map((cell, ci) => buildCell(cell, nextColumns[ci]));
    }

    const widths = computeWidths(count, m);
    m.widths = widths;
    // Heights only depend on (blocks, widths, midnight): when those are
    // unchanged, reuse already-measured rows and only measure newly
    // expanded ones instead of re-wrapping every row on every rebuild.
    // Midnight CSS adds a top border on top of the counted bottom border.
    const midnight = isMidnightMode();
    const borderHeight = TABLE_BORDER + (midnight ? 1 : 0);
    const measureKey = widths.join(",") + "|" + (midnight ? "m" : "");
    const sameMeasure = m.heightsKey === measureKey;
    if (m.measuredKey !== measureKey) {
      m.measuredHeights.clear();
      m.measuredKey = measureKey;
    }
    const prevMeasured = sameMeasure ? Math.min(m.count || 0, count) : 0;
    // Corrections for indices < prevMeasured invalidate the reused offsets
    // suffix, so recompute offsets from the smallest corrected index.
    // Heights before prevMeasured are reused as-is (measureRenderedRows
    // keeps m.heights and the correction map in sync); only suffixes
    // starting at/after prevMeasured pay the pretext prediction cost.
    let startMeasure = prevMeasured;
    for (const idx of m.measuredHeights.keys()) {
      if (idx < count && idx < startMeasure) startMeasure = idx;
    }
    m.count = count;
    m.heights = ensureTypedArray(m.heights, count, Int32Array);
    m.offsets = ensureTypedArray(m.offsets, count + 1, Float64Array);
    if (startMeasure === 0) m.offsets[0] = 0;
    let offset = startMeasure ? m.offsets[startMeasure] : 0;
    for (let i = startMeasure; i < count; i++) {
      let height;
      if (i < prevMeasured && m.heights[i] > 0) {
        height = m.measuredHeights.get(i) ?? m.heights[i];
      } else {
        height =
          m.measuredHeights.get(i) ??
          predictRowHeight(m.blocks[i], widths, borderHeight);
      }
      m.heights[i] = height;
      offset += height;
      m.offsets[i + 1] = offset;
    }
    m.heightsKey = measureKey;

    effectiveCount = count;
    colWidths = widths;
    tableWidth = Math.max(
      width,
      widths.reduce((sum, w) => sum + w, 0)
    );
    totalHeight = offset;
    updateWindow(true);
  }

  function lowerBound(value, count, offsets) {
    let lo = 0;
    let hi = count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid] < value) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function updateWindow(force = false) {
    if (!tableEl) return;
    const m = getMetrics();
    const count = effectiveCount;
    if (count === 0) {
      if (force || visibleRows.length) {
        visibleStart = 0;
        visibleEnd = 0;
        visibleRows = [];
        topSpacer = 0;
        bottomSpacer = 0;
      }
      return;
    }

    const tableRect = tableEl.getBoundingClientRect();
    const headerHeight = tableEl.tHead?.getBoundingClientRect().height ?? 0;
    const bodyTop = tableRect.top + headerHeight + HEADER_GAP;
    const viewTop = Math.max(0, -bodyTop);
    const viewBottom = Math.min(totalHeight, window.innerHeight - bodyTop);

    let start;
    let end;

    if (viewBottom <= 0 || viewTop >= totalHeight) {
      if (tableRect.bottom < 0) {
        end = count;
        start = Math.max(0, count - OVERSCAN);
      } else {
        start = 0;
        end = Math.min(count, OVERSCAN);
      }
    } else {
      start = lowerBound(viewTop, count, m.offsets);
      if (start > 0 && m.offsets[start] > viewTop) start--;
      end = lowerBound(viewBottom, count, m.offsets);
      if (end < count) end++;
      start = Math.max(0, start - OVERSCAN);
      end = Math.min(count, end + OVERSCAN);
    }

    if (!force && start === visibleStart && end === visibleEnd) return;

    visibleStart = start;
    visibleEnd = end;
    topSpacer = m.offsets[start];
    bottomSpacer = m.offsets[count] - m.offsets[end];
    const windowRows = new Array(end - start);
    for (let k = start; k < end; k++) {
      const idx = filteredIndices ? filteredIndices[k] : k;
      windowRows[k - start] = {
        row: wrapRow(rowAt(idx) ?? []),
        index: k,
        height: m.heights[k],
      };
    }
    visibleRows = windowRows;
    scheduleMeasureRenderedRows();
  }

  // Self-correct predictions against reality: pretext can under-count
  // (soft-hyphen markers render wider than assumed, midnight borders,
  // font fallback), and any error makes spacers disagree with the
  // rendered rows, so heights flip as rows enter/leave the window.
  // Measure the rendered rows and fold actual heights back into the
  // metrics so spacers/offsets match what is on screen. Bounded to a
  // few rounds per flush so a stubborn sub-pixel mismatch cannot loop.
  function measureRenderedRows() {
    if (!tableEl || !visibleRows.length) return false;
    const domRows = tableEl.querySelectorAll("tbody tr:not(.table-spacer-row)");
    if (domRows.length !== visibleRows.length) return false;

    const m = getMetrics();
    const corrections = [];
    for (let i = 0; i < domRows.length; i++) {
      const idx = visibleRows[i]?.index;
      if (!Number.isInteger(idx) || idx < 0 || idx >= m.heights.length) return false;
      const measured = Math.round(domRows[i].getBoundingClientRect().height);
      if (!(measured > 0)) return false;
      if (measured !== m.heights[idx]) corrections.push([idx, measured]);
    }
    if (!corrections.length) return false;

    let minChanged = Infinity;
    for (const [idx, measured] of corrections) {
      m.measuredHeights.set(idx, measured);
      m.heights[idx] = measured;
      if (idx < minChanged) minChanged = idx;
    }
    let offset = m.offsets[minChanged];
    for (let i = minChanged; i < effectiveCount; i++) {
      offset += m.heights[i];
      m.offsets[i + 1] = offset;
    }
    totalHeight = offset;
    topSpacer = m.offsets[visibleStart];
    bottomSpacer = m.offsets[effectiveCount] - m.offsets[visibleEnd];
    visibleRows = visibleRows.map((visible) => ({
      ...visible,
      height: m.heights[visible.index],
    }));
    return true;
  }

  function scheduleMeasureRenderedRows() {
    if (measureTickScheduled) return;
    measureTickScheduled = true;
    tick()
      .then(() => {
        measureTickScheduled = false;
        if (measureRounds >= 3) {
          measureRounds = 0;
          return;
        }
        measureRounds++;
        if (measureRenderedRows()) {
          scheduleMeasureRenderedRows();
        } else {
          measureRounds = 0;
        }
      })
      .catch(() => {
        measureTickScheduled = false;
        measureRounds = 0;
      });
  }

  function scheduleWindow() {
    if (windowTimer) return;
    windowTimer = setTimeout(() => {
      windowTimer = 0;
      updateWindow(false);
    }, 0);
  }

  function showMore() {
    visibleCount = Math.min(visibleCount + increment, filteredCount);
  }

  function showAll() {
    // Expand in doubling chunks (min 1000 rows) rather than materializing
    // every row's measurements at once on giant datasets. Measured blocks
    // are cached incrementally, so each click extends by roughly the
    // current count and reaching even 200k rows takes ~8 clicks.
    const chunk = Math.max(1000, visibleCount);
    visibleCount = Math.min(filteredCount, visibleCount + chunk);
  }

  function collapse() {
    visibleCount = defaultRows;
  }

  function onToggleDateFormat(event) {
    relativeDates = typeof event?.detail?.relative === "boolean"
      ? event.detail.relative
      : !relativeDates;
  }

  function handleCopy(event) {
    if (typeof window === "undefined" || !event.clipboardData) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const toElement = (node) =>
      node?.nodeType === 1 ? node : node?.parentElement ?? null;
    const start = toElement(range.startContainer);
    const end = toElement(range.endContainer);

    // Selecting a nation link itself copies just that nation's canonical name.
    const directLink = start?.closest?.("[data-nation-name]");
    if (
      directLink &&
      directLink.contains(range.startContainer) &&
      directLink.contains(range.endContainer)
    ) {
      const source = directLink.getAttribute("data-nation-name");
      if (source) {
        event.clipboardData.setData("text/plain", source);
        event.preventDefault();
        return;
      }
    }

    // A single-cell selection can use the canonical value attached by the row
    // builder, independently of the display formatting and break markers.
    const startCell = start?.closest?.("td");
    const endCell = end?.closest?.("td");
    if (startCell && startCell === endCell) {
      const copy = startCell.getAttribute("data-copy");
      if (copy != null) {
        event.clipboardData.setData("text/plain", copy);
        event.preventDefault();
        return;
      }
    }

    let link = null;
    // A whole-cell selection starts at the <td>, not inside the <a>. If the
    // cell holds exactly one nation link (possibly with select-none decoration
    // such as the CTE icon or a tally count), copy the canonical nation name.
    if (!link) {
      const cell = startCell ?? endCell;
      if (
        cell &&
        cell.contains(range.startContainer) &&
        cell.contains(range.endContainer)
      ) {
        const links = [...cell.querySelectorAll("[data-nation-name]")];
        if (links.length === 1) link = links[0];
      }
    }

    if (!link) return;
    const source = link.getAttribute("data-nation-name");
    if (!source) return;
    event.clipboardData.setData("text/plain", source);
    event.preventDefault();
  }

  onMount(() => {
    containerWidth = rootEl?.clientWidth || rootEl?.getBoundingClientRect().width || 0;
    const sampleRows = [];
    for (let i = 0; i < Math.min(30, baseCount); i++) sampleRows.push(rowAt(i) ?? []);
    const sample = sampleRows
      .map((row) => row.map((cell) => (typeof cell === "object" ? cell.value : cell)).join(" "))
      .join(" ")
      .replace(/<[^>]*>/g, " ")
      .slice(0, 4000);
    let cancelled = false;

    ensureTableFonts(sample)
      .then(() => {
        if (cancelled) return;
        fontsLoaded = true;
        // The reactive rebuild runs when fontsLoaded flips.
      })
      .catch(() => {
        if (!cancelled) fontsLoaded = true;
      });

    const onWindowEvent = () => scheduleWindow();
    let lastWidth = containerWidth;
    const onResize = () => {
      const width = rootEl?.clientWidth || 0;
      if (width > 0 && width !== containerWidth) {
        containerWidth = width;
        lastWidth = width;
      }
      scheduleWindow();
    };
    window.addEventListener("scroll", onWindowEvent, { passive: true });
    window.addEventListener("resize", onResize);

    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? rootEl?.clientWidth ?? 0;
      if (width <= 0 || Math.abs(width - lastWidth) < 0.5) return;
      lastWidth = width;
      containerWidth = width;
    });
    if (rootEl) observer.observe(rootEl);

    return () => {
      cancelled = true;
      observer.disconnect();
      window.removeEventListener("scroll", onWindowEvent);
      window.removeEventListener("resize", onResize);
      if (windowTimer) clearTimeout(windowTimer);
    };
  });
</script>

<div class="w-full overflow-hidden" bind:this={rootEl} on:copy={handleCopy}>
  <div class="mt-2 mb-2 flex min-h-7 items-center justify-between gap-2">
    {#if title}
      <h2 class="text-xl font-semibold font-sans text-gray-800 dark:text-gray-200">{title}</h2>
    {:else}
      <span></span>
    {/if}
    <div class="flex shrink-0 items-center gap-1.5">
      {#if searchQuery.trim() || globalSearch.trim()}
        <span class="text-xs text-gray-500 dark:text-gray-400">{filteredCount} matches</span>
      {/if}
      <button
        type="button"
        on:click={() => { showTableSearch = !showTableSearch; }}
        aria-label={`${showTableSearch ? "Hide" : "Show"} search for ${title || "this table"}`}
        aria-expanded={showTableSearch}
        title={showTableSearch ? "Hide table search" : "Search this table"}
        class="inline-flex size-8 items-center justify-center rounded-full border border-gray-300 bg-white text-gray-500 shadow-sm transition-colors hover:bg-gray-200 hover:text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100 {searchQuery.trim() ? 'text-blue-600 dark:text-blue-400' : ''}"
      >
        {#if showTableSearch}
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" class="size-4" aria-hidden="true">
            <path d="m5 5 10 10M15 5 5 15" stroke-linecap="round" />
          </svg>
        {:else}
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" class="size-4" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" />
            <path d="m12.5 12.5 4 4" stroke-linecap="round" />
          </svg>
        {/if}
      </button>
    </div>
  </div>

  {#if showTableSearch}
    <div class="mb-2 flex items-center gap-2">
      <input
        type="search"
        bind:value={searchQuery}
        on:input={() => { visibleCount = defaultRows; }}
        placeholder="Filter this table"
        aria-label={`Filter ${title || "results"}`}
        class="min-w-0 flex-1 h-[42px] rounded-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2 text-base text-gray-900 dark:text-gray-100 placeholder-gray-400 shadow-sm transition-colors focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500"
      />
    </div>
  {/if}

  <!-- Table / horizontal scroll for very narrow containers -->
  <div class="overflow-x-auto">
    <table
      bind:this={tableEl}
      class="data-table border-separate mb-3 text-left border-spacing-0"
      class:show-relative={relativeDates}
      style={tableWidth ? `width:${tableWidth}px;table-layout:fixed` : "width:100%"}
      on:toggle-date-format={onToggleDateFormat}
    >
      <colgroup>
        {#each colWidths as width}
          <col style={`width:${width}px`} />
        {/each}
      </colgroup>

      <!-- Table Header -->
      <thead>
        <tr>
          {#each columns as col, index}
            <th
              class={`px-3 py-3 bg-gray-300 dark:bg-gray-950 text-gray-900 dark:text-gray-100 font-bold align-top 
              ${index === 0 ? "rounded-tl-lg rounded-bl-lg" : ""} 
              ${index === columns.length - 1 ? "rounded-tr-lg rounded-br-lg" : ""} text-${col.alignment || "left"}`}
            >
              {col.label}
            </th>
          {/each}
        </tr>
      </thead>

      <!-- Table Body -->
      <tbody>
        <!-- Gap between header and the virtualized body -->
        <tr class="table-spacer-row bg-transparent border-none" aria-hidden="true">
          <td colspan={columns.length} style={`height:${HEADER_GAP}px`}></td>
        </tr>

        <!-- Rows above the visible window -->
        <tr class="table-spacer-row bg-transparent border-none" aria-hidden="true">
          <td colspan={columns.length} style={`height:${topSpacer}px`}></td>
        </tr>

        {#each visibleRows as { row, index, height } (index)}
          <tr class="group transition" style={`height:${height}px`}>
            {#each row as cell, cellIndex}
              <!-- Common classes for background, border, and rounding -->
              {#if cell.onClick}
                <td
                  data-copy={typeof cell === "object" ? cell.copy : undefined}
                  class={`px-3 py-1.5 align-top transition
                    ${
                      typeof cell === "object" &&
                      cell.class?.includes("bg-rarity")
                        ? "group-hover:brightness-95 dark:group-hover:brightness-110"
                        : "bg-white dark:bg-gray-800 group-hover:bg-gray-50 dark:group-hover:bg-gray-700"
                    } 
                    ${index === effectiveCount - 1 ? "" : "border-b border-gray-100 dark:border-gray-700"}
                    ${columns[cellIndex]?.alignment === "left" ? "text-left" : ""} 
                    ${columns[cellIndex]?.alignment === "center" ? "text-center" : ""} 
                    ${columns[cellIndex]?.alignment === "right" ? "text-right" : ""} 
                    ${index === 0 && cellIndex === 0 ? "rounded-tl-lg" : ""}
                    ${index === 0 && cellIndex === row.length - 1 ? "rounded-tr-lg" : ""}
                    ${index === effectiveCount - 1 && cellIndex === 0 ? "rounded-bl-lg" : ""}
                    ${index === effectiveCount - 1 && cellIndex === row.length - 1 ? "rounded-br-lg" : ""}
                    ${columns[cellIndex]?.nowrap ? "tabular-nums whitespace-nowrap" : ""}
                    ${columns[cellIndex]?.styles?.join(" ") || ""} 
                    ${typeof cell === "object" ? cell.class : ""}`}
                  on:click={(e) => cell.onClick(e)}
                >
                  {@html typeof cell === "object" ? cell.value : cell}
                </td>
              {:else}
                <td
                  data-copy={typeof cell === "object" ? cell.copy : undefined}
                  class={`px-3 py-1.5 align-top transition
                    ${
                      typeof cell === "object" &&
                      cell.class?.includes("bg-rarity")
                        ? "group-hover:brightness-95 dark:group-hover:brightness-110"
                        : "bg-white dark:bg-gray-800 group-hover:bg-gray-50 dark:group-hover:bg-gray-700"
                    } 
                    ${index === effectiveCount - 1 ? "" : "border-b border-gray-100 dark:border-gray-700"}
                    ${columns[cellIndex]?.alignment === "left" ? "text-left" : ""} 
                    ${columns[cellIndex]?.alignment === "center" ? "text-center" : ""} 
                    ${columns[cellIndex]?.alignment === "right" ? "text-right" : ""} 
                    ${index === 0 && cellIndex === 0 ? "rounded-tl-lg" : ""}
                    ${index === 0 && cellIndex === row.length - 1 ? "rounded-tr-lg" : ""}
                    ${index === effectiveCount - 1 && cellIndex === 0 ? "rounded-bl-lg" : ""}
                    ${index === effectiveCount - 1 && cellIndex === row.length - 1 ? "rounded-br-lg" : ""}
                    ${columns[cellIndex]?.nowrap ? "tabular-nums whitespace-nowrap" : ""}
                    ${columns[cellIndex]?.styles?.join(" ") || ""} 
                    ${typeof cell === "object" ? cell.class : ""}`}
                >
                  {@html typeof cell === "object" ? cell.value : cell}
                </td>
              {/if}
            {/each}
          </tr>
        {/each}

        <!-- Rows below the visible window -->
        <tr class="table-spacer-row bg-transparent border-none" aria-hidden="true">
          <td colspan={columns.length} style={`height:${bottomSpacer}px`}></td>
        </tr>

        {#if filteredCount === 0}
          <tr class="table-dummy-row">
            <td
              colspan={columns.length}
              class="px-3 py-8 text-center text-sm text-gray-500 dark:text-gray-400 bg-white dark:bg-gray-800 rounded-t-lg rounded-b-lg"
            >
              {#if localSearchTerm || globalSearchTerm}
                No rows match the filter.
              {:else if isFiltered}
                No rows in this range.
              {:else}
                No data.
              {/if}
            </td>
          </tr>
        {/if}
      </tbody>
    </table>
  </div>

  <!-- Toggle Buttons -->
  <div class="flex flex-wrap justify-end items-center gap-1">
    <!-- Always show the row count -->
    {#if isEmptyWithHistory}
      <span class="text-sm text-gray-500 dark:text-gray-400 tabular-nums" title={filterTitle || undefined}>
        0 in {emptyScope} ({#if onShowAll}<button
          type="button"
          on:click={onShowAll}
          class="underline decoration-dotted underline-offset-2 text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition focus:outline-none"
          title="Switch range to All"
        >{formatLargeNumber(allTimeCount)} all-time</button>{:else}{formatLargeNumber(allTimeCount)} all-time{/if})
      </span>
    {:else}
      <span class="text-sm text-gray-600 dark:text-gray-400">
        showing {Math.min(visibleCount, filteredCount)}/{filteredCount} rows{#if showAllTimeInFooter}<span class="text-gray-400 dark:text-gray-500 tabular-nums"> (of {formatLargeNumber(allTimeCount)})</span>{/if}{#if isFiltered}<span class="text-gray-400 dark:text-gray-500" title={filterTitle || undefined}> · {filterLabel}</span>{/if}
      </span>
    {/if}

    <!-- Conditionally show More/Collapse -->
    {#if filteredCount > defaultRows}
      <!-- Show More Button -->
      {#if visibleCount < filteredCount}
        <button
          on:click={showMore}
          aria-label={`Show more rows in ${title || "this table"}`}
          title="Show more rows"
          class="bg-gray-800 dark:bg-gray-200 text-white dark:text-gray-900 size-8
            rounded-full hover:bg-gray-900 dark:hover:bg-gray-100 focus:outline-none
            transition flex items-center justify-center"
        >
          <img src="./icons/arrow_down.svg" alt="" class="size-5 dark:invert" />
        </button>
      {/if}
      <!-- Show All Button -->
      {#if visibleCount + defaultRows < filteredCount}
        <button
          on:click={showAll}
          aria-label={`Show all rows in ${title || "this table"}`}
          title="Show all rows"
          class="bg-gray-800 dark:bg-gray-200 text-white dark:text-gray-900 size-8
            rounded-full hover:bg-gray-900 dark:hover:bg-gray-100 focus:outline-none
            transition flex items-center justify-center"
        >
          <img src="./icons/arrows_down.svg" alt="" class="size-5 dark:invert" />
        </button>
      {/if}
      <!-- Collapse Button -->
      {#if visibleCount > defaultRows}
        <button
          on:click={collapse}
          aria-label={`Collapse rows in ${title || "this table"}`}
          title="Collapse rows"
          class="bg-gray-800 dark:bg-gray-200 text-white dark:text-gray-900 size-8
            rounded-full hover:bg-gray-900 dark:hover:bg-gray-100 focus:outline-none
            transition flex items-center justify-center"
        >
          <img
            src="./icons/arrows_down.svg"
            alt=""
            class="size-5 transform rotate-180 dark:invert"
          />
        </button>
      {/if}
    {/if}

    {#if onCopy}
      <button
        on:click={handleCopyClick}
        aria-label={copied ? "Copied" : "Copy List"}
        title={copied ? "Copied!" : "Copy List"}
        class="bg-gray-800 dark:bg-gray-200 text-white dark:text-gray-900 size-8
          rounded-full hover:bg-gray-900 dark:hover:bg-gray-100 focus:outline-none
          transition flex items-center justify-center ml-1"
      >
        {#if copied}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="size-4" aria-hidden="true"><path d="M20 6L9 17l-5-5" /></svg>
        {:else}
          <img src="./icons/copy.svg" alt="" class="size-4 dark:invert" />
        {/if}
      </button>
    {/if}
  </div>
</div>
