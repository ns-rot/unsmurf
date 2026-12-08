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
  export let showGifts = true;
  export let showTrades = true;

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
  $: tables = [
    { key: "gifts", title: 'Received / Gift', columns: makeCardPairColumns(false), rows: makeCardGiftPairRows(trades, 'detailedReceived'), allTimeCount: allTimeCounts?.gifts },
    { key: "trades", title: 'Purchased / Sold', columns: makeCardPairColumns(true, true), rows: makeCardPaidRows(trades, 'detailedReceived', avgSeries), allTimeCount: allTimeCounts?.paid },
  ].filter(({ key }) => key === "gifts" ? showGifts : showTrades);
</script>

{#key tableSettingsKey}
{#if tables.length > 0}
<div class={`grid grid-cols-1 gap-2.5 md:gap-4 mt-6 ${tables.length === 1 ? 'sm:grid-cols-1' : 'sm:grid-cols-2'}`}>
{#each tables as { title, columns, rows, allTimeCount }}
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
{/if}
{/key}
