<script>
  import CardPairTable from './CardPairTable.svelte';
  import { settingsStore } from './settingsStore';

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
    { key: "gifts", title: 'Received / Gift', paid: false, allTimeCount: allTimeCounts?.gifts },
    { key: "trades", title: 'Purchased / Sold', paid: true, allTimeCount: allTimeCounts?.paid },
  ].filter(({ key }) => key === "gifts" ? showGifts : showTrades);
</script>

{#key tableSettingsKey}
{#if tables.length > 0}
<div class={`grid grid-cols-1 gap-2.5 md:gap-4 mt-6 ${tables.length === 1 ? 'sm:grid-cols-1' : 'sm:grid-cols-2'}`}>
{#each tables as { title, paid, allTimeCount }}
    <div class="min-w-0">
      <CardPairTable
        {loading}
        {title}
        {paid}
        records={trades}
        avgSeries={paid ? avgSeries : null}
        {filterLabel}
        {filterTitle}
        {allTimeCount}
        {globalSearch}
        {onShowAll}
      />
    </div>
  {/each}
</div>
{/if}
{/key}
