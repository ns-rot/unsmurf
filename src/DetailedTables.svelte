<script>
  import CollapsibleTable from './CollapsibleTable.svelte';
  import LoadingTable from './LoadingTable.svelte';
  import { settingsStore } from './settingsStore';

  export let loading;
  export let buys = [];
  export let sells = [];
  export let makeTradeColumns;
  export let makeTradeRows;
  export let makeGiftColumns;
  export let makeGiftRows;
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
<div class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4 gap-2.5 md:gap-4 mt-6">
  {#each [
    { title: 'Detailed Gifts Sent', columns: makeGiftColumns('buyer'), rows: makeGiftRows(sells, 'buyer', 'detailedSent'), allTimeCount: allTimeCounts?.sellGifts },
    { title: 'Detailed Gifts Received', columns: makeGiftColumns('seller'), rows: makeGiftRows(buys, 'seller', 'detailedReceived'), allTimeCount: allTimeCounts?.buyGifts },
    { title: 'Detailed Cards Sold', columns: makeTradeColumns('buyer'), rows: makeTradeRows(sells, 'buyer', 'detailedSent'), allTimeCount: allTimeCounts?.sellTrades },
    { title: 'Detailed Cards Purchased', columns: makeTradeColumns('seller'), rows: makeTradeRows(buys, 'seller', 'detailedReceived'), allTimeCount: allTimeCounts?.buyTrades }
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
