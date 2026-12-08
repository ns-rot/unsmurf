<script>
  import CollapsibleTable from './CollapsibleTable.svelte';
  import LoadingTable from './LoadingTable.svelte';
  import { settingsStore } from './settingsStore';
  import {
    makeCardPairColumns,
    makeCardPaidRows,
    makeCardGiftPairRows,
  } from './dataUtils.js';

  export let loading;
  export let trades = [];
  export let avgSeries = null;
  export let filterLabel = "";
  export let filterTitle = "";
  export let allTimeCounts = null;
  export let onShowAll = null;

  export let globalSearch = "";

  $: tableSettingsKey = [
    $settingsStore.dataFetched,
    $settingsStore.showCTE,
    $settingsStore.showPuppetmasters,
    $settingsStore.redEpics,
    $settingsStore.rainbowLegs,
    $settingsStore.theme,
    $settingsStore.midnightMode,
    $settingsStore.linkTypeDetailedSent,
    $settingsStore.linkTypeDetailedReceived,
    $settingsStore.enableCTELink,
    $settingsStore.linkTypeCTE,
    $settingsStore.customLinkTemplate,
  ].join("|");
</script>

{#key tableSettingsKey}
<div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 md:gap-4 mt-6">
  {#each [
    { title: 'Received / Gift', columns: makeCardPairColumns(false), rows: makeCardGiftPairRows(trades, 'detailedReceived'), allTimeCount: allTimeCounts?.gifts },
    { title: 'Purchased / Sold', columns: makeCardPairColumns(true, true), rows: makeCardPaidRows(trades, 'detailedReceived', avgSeries), allTimeCount: allTimeCounts?.paid }
  ] as { title, columns, rows, allTimeCount }}
    <div>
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
  {/each}
</div>
{/key}
