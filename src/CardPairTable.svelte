<script>
  import CollapsibleTable from './CollapsibleTable.svelte';
  import LoadingTable from './LoadingTable.svelte';
  import {
    makeCardPairColumns,
    makeCardPaidRows,
    makeCardGiftPairRows,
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

  // Below this width the five-column paid table no longer fits on phones, so
  // Price and Avg share one column and stack instead of forcing a scroll.
  const STACK_BELOW = 460;

  let width = 0;
  $: compact = paid && width > 0 && width < STACK_BELOW;

  $: columns = makeCardPairColumns(paid, paid, compact);
  $: rows = paid
    ? makeCardPaidRows(records, "detailedReceived", avgSeries, compact)
    : makeCardGiftPairRows(records, "detailedReceived", avgSeries);
</script>

<div bind:clientWidth={width} class="min-w-0">
  {#if loading}
    <LoadingTable {title} content="Loading data..." />
  {:else}
    <CollapsibleTable
      {title}
      {columns}
      {rows}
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
