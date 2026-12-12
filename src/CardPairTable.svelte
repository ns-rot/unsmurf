<script>
  import CollapsibleTable from './CollapsibleTable.svelte';
  import LoadingTable from './LoadingTable.svelte';
  import {
    makeCardPairColumns,
    makeCardPaidRow,
    makeCardGiftPairRow,
    cardTradeSearchText,
    prependMarker,
  } from './dataUtils.js';

  export let loading = false;
  export let title = "";
  export let paid = false;
  export let records = [];
  export let avgSeries = null;
  export let filterLabel = "";
  export let filterTitle = "";
  export let allTimeCount = null;
  export let onShowAll = null;
  export let globalSearch = "";

  // Optional Map<record, "bank"|"backed">: flags bank-transfer legs and
  // backing buys with a coloured dot on the first cell of those rows.
  export let rowMarkers = null;

  // Below this width the five-column paid table no longer fits on phones, so
  // Price and Avg share one column and stack instead of forcing a scroll.
  const STACK_BELOW = 460;

  let width = 0;
  $: compact = paid && width > 0 && width < STACK_BELOW;

  $: columns = makeCardPairColumns(paid, paid, compact);
  // Lazy rows (factory mode): subset is filtered record references only;
  // row HTML is built by CollapsibleTable solely for rendered rows.
  $: subset = records.filter((r) => paid ? r.price !== 0 : r.price === 0);
</script>

<div bind:clientWidth={width} class="min-w-0">
  {#if loading}
    <LoadingTable {title} content="Loading data..." minHeight="420px" />
  {:else}
    <CollapsibleTable
      {title}
      {columns}
      rowsKey={subset}
      totalRows={subset.length}
      getRow={(i) => {
        const base = paid
          ? makeCardPaidRow(subset[i], "detailedReceived", avgSeries, compact)
          : makeCardGiftPairRow(subset[i], "detailedReceived", avgSeries);
        return rowMarkers ? prependMarker(base, rowMarkers.get(subset[i]) ?? null) : base;
      }}
      getSearchDocument={(i) => `${rowMarkers?.get(subset[i]) ?? ""} ${cardTradeSearchText(subset[i], paid ? avgSeries : null)}`}
      defaultRows={25}
      increment={25}
      {filterLabel}
      {filterTitle}
      {allTimeCount}
      {globalSearch}
      showAllTimeTotal={true}
      {onShowAll}
    />
  {/if}
</div>
