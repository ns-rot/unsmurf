<script context="module">
  // One shared rAF scheduler for every table instance: each scroll frame does
  // all layout reads first (one reflow total), then all DOM writes. Per-table
  // setTimeout/scroll handlers interleaved reads and writes, forcing a reflow
  // per table and updating a frame late (blank viewport on jumps).
  const windowCoordinators = new Set();
  let windowRaf = 0;

  function scheduleWindowUpdate() {
    if (typeof requestAnimationFrame === "undefined") {
      const plans = [];
      for (const c of windowCoordinators) { const p = c.read(); if (p) plans.push([c, p]); }
      for (const [c, p] of plans) c.apply(p);
      return;
    }
    if (windowRaf) return;
    windowRaf = requestAnimationFrame(() => {
      windowRaf = 0;
      const plans = [];
      for (const c of windowCoordinators) {
        const p = c.read();
        if (p) plans.push([c, p]);
      }
      for (const [c, p] of plans) c.apply(p);
    });
  }
</script>

<script>
  import { onMount, onDestroy } from "svelte";
  import { settingsStore } from "./settingsStore";
  import { formatLargeNumber } from "./settingsUtils.js";
  import {
    TABLE_FONT,
    TABLE_FONT_SMALL,
    naturalWidth,
    ensureTableFonts,
  } from "./tableMeasure";
  import { slog, scrollDebugEnabled } from "./scrollDebug";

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
  // Overscan is sized in pixels (not rows) so a wheel notch, fling frame, or
  // one-frame compositor lag can never scroll past the rendered window.
  function overscanPx() {
    return Math.max(360, Math.round((window.innerHeight || 0) * 0.9));
  }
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
  let lastMidnight = null;
  // (No async measurement state: heights are measured synchronously in
  // rebuild(), so there is nothing to schedule, defer, or compensate.)
  // Mirror of the metrics clone cursor for templates/tests: equals the
  // effective row count once every row has an exact measured height.
  let cloneProgress = 0;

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
        heights: new Float64Array(0),
        offsets: new Float64Array(1),
        widths: [],
        count: 0,
        searchDocs: null,
        searchDocsKey: null,
        // Exact heights are measured synchronously in a hidden clone
        // table (see measureRowsHeights) whenever count grows or the
        // measure key (widths + midnight) changes. measuredCount is the
        // prefix of heights[] already exact under measureKey; heights
        // never change outside rebuild(), so spacers/offsets are
        // constants between rebuilds and scroll cannot settle or drift.
        measureKey: null,
        measuredCount: 0,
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
    // Wrapping cells need no measurement blocks: row heights come from
    // exact clone measurement, not text prediction (see measureRows).
    return { nowrap, blocks: [] };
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
      // Canvas cannot express tabular-nums; price/date columns use it for
      // alignment, so reserve the measured width plus a small digit margin.
      width = width * 1.08 + 2;
    }
    return width + PAD_X;
  }

  function ensureTypedArray(current, length, Ctor) {
    if (current.length === length && current instanceof Ctor) return current;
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


  // Single source for td classes: used by the template and by the hidden
  // measurement table so measured heights match rendered rows exactly.
  function cellClass(cell, cellIndex, index, rowLength) {
    const isLastRow = index === effectiveCount - 1;
    const isFirstCol = cellIndex === 0;
    const isLastCol = cellIndex === rowLength - 1;
    const column = columns[cellIndex];
    return [
      // No `transition` on virtualized rows: color transitions make hover
      // backgrounds trail behind scroll (ghost hover on rows the cursor
      // is no longer over, and fade-in on rows scrolling under it).
      "px-3 py-1.5 align-top",
      typeof cell === "object" && cell !== null && cell.class?.includes("bg-rarity")
        ? "group-hover:brightness-95 dark:group-hover:brightness-110"
        : "bg-white dark:bg-gray-800 group-hover:bg-gray-50 dark:group-hover:bg-gray-700",
      isLastRow ? "" : "border-b border-gray-100 dark:border-gray-700",
      column?.alignment === "left" ? "text-left" : "",
      column?.alignment === "center" ? "text-center" : "",
      column?.alignment === "right" ? "text-right" : "",
      index === 0 && isFirstCol ? "rounded-tl-lg" : "",
      index === 0 && isLastCol ? "rounded-tr-lg" : "",
      isLastRow && isFirstCol ? "rounded-bl-lg" : "",
      isLastRow && isLastCol ? "rounded-br-lg" : "",
      column?.nowrap ? "tabular-nums whitespace-nowrap" : "",
      column?.styles?.join(" ") || "",
      typeof cell === "object" && cell !== null ? cell.class || "" : "",
    ].join(" ");
  }

  // Render rows [from, to) once in a hidden clone of the real table (same
  // colgroup widths, same td classes, same wrapped cell HTML, same ancestors
  // for inherited fonts/borders) and read their true heights. One append +
  // one layout. Rows are fetched through the same rowAt/filteredIndices/
  // wrapRow path the template uses, so clone heights match rendered rows.
  function measureRowsHeights(from, to, widths) {
    const heights = [];
    if (!rootEl || from >= to || !widths.length) return heights;
    const wrap = document.createElement("div");
    wrap.setAttribute("aria-hidden", "true");
    wrap.style.cssText =
      "position:absolute;top:0;left:0;visibility:hidden;pointer-events:none;";
    wrap.style.width = `${tableWidth}px`;
    let html =
      `<table class="data-table border-separate text-left border-spacing-0${relativeDates ? " show-relative" : ""}"` +
      ` style="width:${tableWidth}px;table-layout:fixed"><colgroup>` +
      widths.map((w) => `<col style="width:${w}px">`).join("") +
      `</colgroup><tbody>`;
    for (let i = from; i < to; i++) {
      const idx = filteredIndices ? filteredIndices[i] : i;
      const row = wrapRow(rowAt(idx) ?? []);
      html += `<tr class="group">`;
      for (let ci = 0; ci < row.length; ci++) {
        const cell = row[ci];
        html += `<td class="${cellClass(cell, ci, i, row.length)}">${
          typeof cell === "object" && cell !== null ? cell.value ?? "" : cell ?? ""
        }</td>`;
      }
      html += `</tr>`;
    }
    html += `</tbody></table>`;
    wrap.innerHTML = html;
    rootEl.appendChild(wrap);
    const trs = wrap.querySelectorAll("tbody > tr");
    for (let i = 0; i < trs.length; i++) {
      heights.push(trs[i].getBoundingClientRect().height);
    }
    wrap.remove();
    return heights;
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
    const dbgPrevTotal = totalHeight;
    const dbgPrevCount = effectiveCount;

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
      m.heights = new Float64Array(0);
      m.offsets = new Float64Array(1);
      m.widths = [];
      m.count = 0;
      m.measureKey = null;
      m.measuredCount = 0;
      m.searchDocs = null;
      m.searchDocsKey = null;
    }

    for (let i = m.blocks.length; i < count; i++) {
      const row = rowAt(filteredIdx ? filteredIdx[i] : i) ?? [];
      m.blocks[i] = row.map((cell, ci) => buildCell(cell, nextColumns[ci]));
    }

    const widths = computeWidths(count, m);
    m.widths = widths;
    effectiveCount = count;
    colWidths = widths;
    tableWidth = Math.max(
      width,
      widths.reduce((sum, w) => sum + w, 0)
    );
    m.count = count;
    m.heights = ensureTypedArray(m.heights, count, Float64Array);
    m.offsets = ensureTypedArray(m.offsets, count + 1, Float64Array);

    // Exact heights: synchronously clone-measure every row not yet
    // measured under the current key (widths + midnight). Same-key
    // rebuilds measure only newly expanded rows; a key change
    // re-measures all. No predictions, no corrections, no settling:
    // after this, heights/offsets are constants until the next rebuild.
    const measureKey = widths.join(",") + "|" + (isMidnightMode() ? "m" : "");
    if (m.measureKey !== measureKey) {
      m.measureKey = measureKey;
      m.measuredCount = 0;
    }
    if (m.measuredCount > count) m.measuredCount = count;
    if (m.measuredCount < count) {
      const values = measureRowsHeights(m.measuredCount, count, widths);
      for (let j = 0; j < values.length; j++) {
        const h = values[j];
        if (Number.isFinite(h) && h > 0) m.heights[m.measuredCount + j] = h;
      }
      if (values.length === count - m.measuredCount) {
        m.measuredCount = count;
      } else {
        // Measurement unavailable (no rootEl yet): keep rows usable.
        for (let i = m.measuredCount; i < count; i++) {
          if (!(m.heights[i] > 0)) m.heights[i] = 37;
        }
      }
    }
    cloneProgress = m.measuredCount;

    m.offsets[0] = 0;
    let offset = 0;
    for (let i = 0; i < count; i++) {
      offset += m.heights[i];
      m.offsets[i + 1] = offset;
    }
    totalHeight = offset;
    if (scrollDebugEnabled()) {
      slog(`rebuild "${title}" count=${dbgPrevCount}->${count} width=${Math.round(width)} tableW=${Math.round(tableWidth)} total=${Math.round(dbgPrevTotal)}->${Math.round(totalHeight)} scrollY=${Math.round(window.scrollY)}`);
    }
    applyWindowPlan(readWindowPlan(true));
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

  // Layout-read phase of a window update: computes the row range covering
  // the viewport plus pixel overscan. No DOM writes, so the shared rAF
  // scheduler can read every table before writing any of them.
  function readWindowPlan(force = false) {
    if (!tableEl) return null;
    const m = getMetrics();
    const count = effectiveCount;
    if (count === 0) {
      return force || visibleRows.length ? { start: 0, end: 0, count: 0 } : null;
    }

    const tableRect = tableEl.getBoundingClientRect();
    const headerHeight = tableEl.tHead?.getBoundingClientRect().height ?? 0;
    const bodyTop = tableRect.top + headerHeight + HEADER_GAP;

    let start;
    let end;
    let viewTopN = 0;
    let viewBottomN = 0;
    let inNormalBranch = false;

    // Offscreen checks use DOM geometry, not JS totalHeight: while clone
    // measurement lags, rendered rows can expand beyond their estimated
    // heights, making the DOM taller than totalHeight. Comparing the
    // DOM-space viewTop against totalHeight then falsely reports
    // "scrolled past the table" and resets the window to the first rows
    // — the scroll snaps back to the top of the lazy-loaded slice and
    // cannot progress to the bottom.
    let dbgBranch = "normal";
    if (tableRect.bottom < 0) {
      dbgBranch = "past-bottom";
      end = count;
      const floor6 = Math.max(0, count - OVERSCAN);
      // Bottom freeze (see below): if the window already ends at the
      // last row and starts near the bottom, keep it instead of
      // swapping to the last OVERSCAN rows.
      start = visibleEnd === count && visibleStart > floor6 - 64 && visibleStart < floor6 ? visibleStart : floor6;
    } else if (tableRect.top >= window.innerHeight) {
      dbgBranch = "before-top";
      start = 0;
      end = Math.min(count, OVERSCAN);
    } else {
      const viewTop = Math.min(Math.max(0, -bodyTop), totalHeight);
      const viewBottom = Math.min(totalHeight, window.innerHeight - bodyTop);
      viewTopN = viewTop;
      viewBottomN = viewBottom;
      inNormalBranch = true;
      const px = overscanPx();
      const topTarget = viewTop - px;
      start = lowerBound(topTarget, count, m.offsets);
      if (start > 0 && m.offsets[start] > topTarget) start--;
      const botTarget = viewBottom + px;
      end = lowerBound(botTarget, count, m.offsets);
      if (end < count) end++;
      start = Math.max(0, start);
      end = Math.min(count, end);
    }

    // Bottom freeze: once the rendered window touches the last row,
    // never drop rows from its top while still at the bottom. A swap
    // there is not atomic from the browser's scroll validation point
    // of view (Firefox APZ/main thread can observe the intermediate
    // state: rows removed, spacer not yet grown), which transiently
    // shrinks the document by the dropped rows' height. At the page
    // bottom that lowers the maximum scroll position mid-notch and
    // the browser clamps scrollY back up — the "stuck at the end of
    // the lazy slice" loop. Keeping the extra already-rendered rows
    // costs a few DOM nodes and eliminates the transient entirely.
    // (Mirrored at the top for symmetry.)
    if (!force) {
      if (end === count && visibleEnd === count && start > visibleStart) start = visibleStart;
      if (start === 0 && visibleStart === 0 && end < visibleEnd) end = visibleEnd;
    }

    // Swap hysteresis: heights are invariant, so keeping the current
    // window longer changes nothing visually — but every swap used to
    // repaint the whole (potentially 100k px) table layer, which on
    // GPU-composited browsers presents as flicker every row or two of
    // scrolling. Only swap when the rendered window stops covering the
    // viewport plus a safety margin (well inside the 0.9*vh overscan,
    // so fast flings still cannot outrun it; jumps fail coverage and
    // apply immediately via the normal path / jump-sync).
    if (!force && inNormalBranch && visibleEnd > visibleStart) {
      const hyst = Math.max(120, Math.round((window.innerHeight || 0) * 0.35));
      if (m.offsets[visibleStart] <= viewTopN - hyst && m.offsets[visibleEnd] >= viewBottomN + hyst) {
        return null;
      }
    }

    if (!force && start === visibleStart && end === visibleEnd) return null;
    return { start, end, count, branch: dbgBranch };
  }

  // DOM-write phase: swap the rendered rows/spacers for the planned range.
  // With exact measured heights every row's document position is identical
  // before and after this swap, so the swap itself can never shift content.
  function applyWindowPlan(plan) {
    if (!plan) return;
    const dbg = scrollDebugEnabled();
    const dbgPrev = dbg ? { s: visibleStart, e: visibleEnd, h: tableEl?.getBoundingClientRect().height ?? -1, dh: document.documentElement.scrollHeight } : null;
    const m = getMetrics();
    const { start, end, count, branch } = plan;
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
    if (dbg) {
      const dbgCount = count;
      const dbgExpected = (tableEl?.tHead?.getBoundingClientRect().height ?? 0) + HEADER_GAP + (m.offsets[dbgCount] || 0);
      requestAnimationFrame(() => {
        const actual = tableEl?.getBoundingClientRect().height ?? -1;
        const delta = Math.round((actual - dbgExpected) * 10) / 10;
        if (delta !== 0 || dbgPrev.s !== start || dbgPrev.e !== end) {
          slog(`swap "${title}" branch=${branch || "?"} ${dbgPrev.s}-${dbgPrev.e}->${start}-${end} domDelta=${delta} dhTable=${Math.round((actual - dbgPrev.h) * 10) / 10} docH=${dbgPrev.dh}->${document.documentElement.scrollHeight} scrollY=${Math.round(window.scrollY)}`);
          if (delta !== 0 && tableEl) {
            const diffs = [];
            for (const tr of tableEl.querySelectorAll("tr[data-row-index]")) {
              const a = tr.getBoundingClientRect().height;
              const st = parseFloat(tr.style.height);
              if (Math.abs(a - st) > 0.01) diffs.push(`${tr.dataset.rowIndex}:${Math.round((a - st) * 10) / 10}`);
            }
            if (diffs.length) slog(`rowdiff "${title}" ${diffs.join(" ")}`);
          }
        }
      });
    }
  }

  const coordinator = {
    read: () => readWindowPlan(false),
    apply: applyWindowPlan,
  };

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
    // Preload font subsets for every glyph these rows use (plus Latin-1 /
    // Latin Extended-A / common punctuation) so no subset swaps in later
    // and changes wrapping after heights were measured. Sample via rowAt
    // so factory mode works too; cap the scan since the ranges already
    // cover Latin glyphs and later characters only add exotic scripts.
    const sampleChars = new Set();
    for (let cp = 0xc0; cp <= 0x17f; cp++) sampleChars.add(String.fromCodePoint(cp));
    for (const ch of "\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u2020\u2021\u2032\u2033\u2039\u203a\u20ac\u00a0\u00ad\u2009\u21b5\ue000") sampleChars.add(ch);
    for (let i = 0; i < Math.min(500, baseCount); i++) {
      for (const cell of rowAt(i) ?? []) {
        const text = String((typeof cell === "object" && cell !== null ? cell.value : cell) ?? "").replace(/<[^>]*>/g, " ");
        for (const ch of text) sampleChars.add(ch);
      }
    }
    const sample = [...sampleChars].join("").slice(0, 4000);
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

    // Continuous scrolling goes through the shared rAF scheduler (batched
    // reads/writes, before paint). A jump larger than the overscan band is
    // applied synchronously in the scroll handler so the very next paint
    // already shows the landed rows instead of a blank frame. Heights are
    // constants between rebuilds, so scrolling never needs compensation.
    let lastScrollY = window.scrollY;
    const onWindowEvent = () => {
      const y = window.scrollY;
      if (scrollDebugEnabled() && y < lastScrollY - 0.5) {
        slog(`scrollY-decrease "${title}" ${Math.round(lastScrollY)}->${Math.round(y)} vh=${window.innerHeight} maxY=${document.documentElement.scrollHeight - window.innerHeight} tableBottom=${Math.round(tableEl?.getBoundingClientRect().bottom ?? -9999)} docH=${document.documentElement.scrollHeight}`);
        if (title === "Detailed Cards Purchased") {
          const parts = [];
          for (const t of document.querySelectorAll("table.data-table")) {
            const root = t.parentElement?.parentElement;
            const name = (root?.querySelector("h2")?.textContent || "?").trim().slice(0, 18);
            const rows = t.querySelectorAll("tr[data-row-index]");
            const range = rows.length ? `${rows[0].dataset.rowIndex}-${rows[rows.length - 1].dataset.rowIndex}` : "-";
            const spacers = [...t.querySelectorAll("tr.table-spacer-row td")].map((td) => td.style.height).join("/");
            parts.push(`${name} h=${Math.round(t.getBoundingClientRect().height)} ${range} sp=${spacers}`);
          }
          const m = getMetrics();
          slog(`snap-on-decrease docH=${document.documentElement.scrollHeight} bodyH=${document.body.scrollHeight} rowH258=${m.heights[258]} rowH259=${m.heights[259]} | ${parts.join(" ; ")}`);
        }
      }
      const jumped = Math.abs(y - lastScrollY) > window.innerHeight;
      lastScrollY = y;
      if (jumped) applyWindowPlan(readWindowPlan(false));
      scheduleWindowUpdate();
    };
    // Width changes rebuild synchronously (exact re-measure), so debounce
    // them: during a resize drag the table keeps its previous layout for
    // ~200ms, then rebuilds once, instead of freezing on every tick.
    let lastWidth = containerWidth;
    let resizeTimer = 0;
    const applyWidthSoon = (width) => {
      if (!width || width <= 0 || Math.abs(width - lastWidth) < 0.5) return;
      lastWidth = width;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        containerWidth = width;
      }, 200);
    };
    const onResize = () => {
      applyWidthSoon(rootEl?.clientWidth || 0);
      scheduleWindowUpdate();
    };
    if (scrollDebugEnabled()) {
      // Attribute document-height changes to specific tables: snapshot
      // every table's height + rendered range each frame; on change, log
      // which tables moved.
      let prevSh = document.documentElement.scrollHeight;
      let prevSnap = new Map();
      const snap = () => {
        const m = new Map();
        for (const t of document.querySelectorAll("table.data-table")) {
          const root = t.parentElement?.parentElement;
          const name = root?.querySelector("h2")?.textContent?.trim() || "?";
          const rows = t.querySelectorAll("tr[data-row-index]");
          const range = rows.length ? `${rows[0].dataset.rowIndex}-${rows[rows.length - 1].dataset.rowIndex}` : "-";
          m.set(name, `${Math.round(t.getBoundingClientRect().height)}:${range}`);
        }
        return m;
      };
      prevSnap = snap();
      const watch = () => {
        const sh = document.documentElement.scrollHeight;
        if (sh !== prevSh) {
          const now = snap();
          const parts = [];
          for (const [k, v] of now) if (prevSnap.get(k) !== v) parts.push(`${k} ${prevSnap.get(k) || "-"}->${v}`);
          slog(`docH-change ${prevSh}->${sh} scrollY=${Math.round(window.scrollY)} changed=[${parts.join("; ")}]`);
          prevSnap = now;
          prevSh = sh;
        }
        if (!cancelled) requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    }
    window.addEventListener("scroll", onWindowEvent, { passive: true });
    window.addEventListener("resize", onResize);
    windowCoordinators.add(coordinator);

    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? rootEl?.clientWidth ?? 0;
      if (scrollDebugEnabled() && Math.abs(w - lastWidth) >= 0.5) slog(`width "${title}" ${Math.round(lastWidth)}->${Math.round(w)} scrollY=${Math.round(window.scrollY)}`);
      applyWidthSoon(w);
    });
    if (rootEl) observer.observe(rootEl);

    // Midnight mode adds a top border to every cell (row heights +1px).
    // DetailedTables remounts on theme changes, TallyTables does not, so
    // watch the class directly and rebuild with fresh measurements.
    lastMidnight = document.documentElement.classList.contains("midnight");
    const classObserver = new MutationObserver(() => {
      const isMidnight = document.documentElement.classList.contains("midnight");
      if (isMidnight === lastMidnight) return;
      lastMidnight = isMidnight;
      if (fontsLoaded && containerWidth > 0) {
        rebuild(containerWidth, columns, visibleCount, filteredIndices, rows, rowsKey, baseCount);
      }
    });
    classObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

    // A font subset finishing loading after the first measurement (e.g. an
    // accented glyph outside the sampled text) invalidates measured
    // heights: clear the key so the rebuild re-measures everything.
    const onFontsDone = () => {
      if (scrollDebugEnabled()) slog(`fonts-loadingdone "${title}" scrollY=${Math.round(window.scrollY)}`);
      if (cancelled || !fontsLoaded || containerWidth <= 0) return;
      getMetrics().measureKey = null;
      rebuild(containerWidth, columns, visibleCount, filteredIndices, rows, rowsKey, baseCount);
    };
    document.fonts?.addEventListener?.("loadingdone", onFontsDone);

    return () => {
      cancelled = true;
      if (resizeTimer) clearTimeout(resizeTimer);
      observer.disconnect();
      classObserver.disconnect();
      document.fonts?.removeEventListener?.("loadingdone", onFontsDone);
      windowCoordinators.delete(coordinator);
      window.removeEventListener("scroll", onWindowEvent);
      window.removeEventListener("resize", onResize);
    };
  });
</script>

<div class="relative w-full overflow-hidden" bind:this={rootEl} on:copy={handleCopy} data-clone-progress={cloneProgress}>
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
          <tr class="group" style={`height:${height}px`} data-row-index={index}>
            {#each row as cell, cellIndex}
              <!-- Common classes for background, border, and rounding -->
              {#if cell.onClick}
                <td
                  data-copy={typeof cell === "object" ? cell.copy : undefined}
                  class={cellClass(cell, cellIndex, index, row.length)}
                  on:click={(e) => cell.onClick(e)}
                >
                  {@html typeof cell === "object" ? cell.value : cell}
                </td>
              {:else}
                <td
                  data-copy={typeof cell === "object" ? cell.copy : undefined}
                  class={cellClass(cell, cellIndex, index, row.length)}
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
