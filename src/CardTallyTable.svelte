<script>
  import CollapsibleTable from "./CollapsibleTable.svelte";
  import { makeCardCell } from "./dataUtils.js";
  import { formatLargeNumber, formatPricePlain } from "./settingsUtils.js";

  // One by-card tally table (see CardGroupTables for the six definitions).
  // Mirrors CardPairTable's compact mode: below STACK_BELOW the counterpart
  // and count columns merge into one stacked column (count on top,
  // counterparties below), like Price/MV on the Card Lookup tables.
  export let table;
  export let filterLabel = "";
  export let filterTitle = "";
  export let globalSearch = "";
  export let onShowAll = null;

  const STACK_BELOW = 460;

  let width = 0;
  $: compact = width > 0 && width < STACK_BELOW;

  const actionsColumn = { label: "", alignment: "right", weight: 10, nowrap: true };
  const cardColumn = { label: "Card", alignment: "left", styles: ["min-w-[6ch]", "max-w-[12ch]"], weight: 46 };

  $: columns = makeColumns(table, compact);

  function makeColumns(t, isCompact) {
    if (t.variant === "transfer") {
      return [cardColumn, actionsColumn];
    }
    if (t.variant === "backed") {
      if (isCompact) {
        return [
          cardColumn,
          { label: "Buys / Sellers", alignment: "right", styles: ["min-w-[3ch]"], weight: 20 },
          { label: "Price", alignment: "center", weight: 14, nowrap: true },
          actionsColumn,
        ];
      }
      return [
        cardColumn,
        { label: "Buys", alignment: "right", weight: 14, nowrap: true },
        { label: "Sellers", alignment: "right", weight: 14, nowrap: true },
        { label: "Price", alignment: "center", weight: 14, nowrap: true },
        actionsColumn,
      ];
    }
    const total = t.rows.reduce((sum, r) => sum + r.count, 0);
    if (isCompact) {
      return [
        cardColumn,
        { label: `${t.counterpartLabel} / Count`, alignment: "right", styles: ["min-w-[3ch]"], weight: 24 },
        actionsColumn,
      ];
    }
    return [
      cardColumn,
      { label: t.counterpartLabel, alignment: "right", weight: 16, nowrap: true },
      { label: formatLargeNumber(total), alignment: "right", weight: 14, nowrap: true },
      actionsColumn,
    ];
  }

  // Actions column: open the card on NationStates, as a round icon button
  // matching the table's own search toggle (CollapsibleTable) and the other
  // small round icon buttons (CardView dice/steppers). The card name itself
  // is the details action (Card Lookup, via makeCardCell).
  function actionsCell(group) {
    return {
      value: `<a href="https://www.nationstates.net/page=deck/card=${group.cardId}/season=${group.season}" target="_blank" rel="noopener noreferrer" title="Open on NationStates" aria-label="Open on NationStates" class="inline-flex size-7 items-center justify-center rounded-full border border-gray-300 bg-white text-gray-500 shadow-sm transition-colors hover:bg-gray-200 hover:text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-3.5 w-3.5" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg></a>`,
      copy: "NationStates",
    };
  }

  function stackedCell(top, bottom, copy) {
    return {
      value: `${top}<br><span class="text-gray-500 dark:text-gray-400">${bottom}</span>`,
      class: "tabular-nums",
      copy,
    };
  }

  function searchDocument(entry) {
    const g = entry.group;
    return [
      `S${g.season}`,
      g.cardName,
      g.cardId,
      g.category,
      g.isTransfer ? "transfer" : "",
      g.isBacked ? "backed" : "",
      ...g.sellers,
      ...g.buyers,
    ].filter(Boolean).join(" ");
  }

  function getRow(i) {
    const entry = table.rows[i];
    const cells = [makeCardCell(entry.group)];
    if (table.variant === "backed") {
      if (compact) {
        cells.push(
          stackedCell(
            formatLargeNumber(entry.count),
            formatLargeNumber(entry.counterparties),
            `${entry.count} ${entry.counterparties}`,
          ),
          { value: formatPricePlain(entry.group.backedPrice), class: "tabular-nums", copy: String(entry.group.backedPrice) },
        );
      } else {
        cells.push(
          formatLargeNumber(entry.count),
          formatLargeNumber(entry.counterparties),
          { value: formatPricePlain(entry.group.backedPrice), class: "tabular-nums", copy: String(entry.group.backedPrice) },
        );
      }
    } else if (table.variant !== "transfer") {
      if (compact) {
        // Header order is "<counterparties> / Count", like Price / MV:
        // counterparties on top, count below, bare numbers only.
        cells.push(
          stackedCell(
            formatLargeNumber(entry.counterparties),
            formatLargeNumber(entry.count),
            `${entry.counterparties} ${entry.count}`,
          ),
        );
      } else {
        cells.push(formatLargeNumber(entry.counterparties), formatLargeNumber(entry.count));
      }
    }
    cells.push(actionsCell(entry.group));
    return cells;
  }
</script>

<div bind:clientWidth={width} class="min-w-0">
  <CollapsibleTable
    title={table.title}
    {columns}
    rowsKey={table.rows}
    totalRows={table.rows.length}
    getRow={getRow}
    getSearchDocument={(i) => searchDocument(table.rows[i])}
    defaultRows={10}
    increment={10}
    {filterLabel}
    {filterTitle}
    allTimeCount={table.allTimeCount}
    {globalSearch}
    {onShowAll}
  />
</div>
