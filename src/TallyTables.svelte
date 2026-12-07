<script>
  import CollapsibleTable from './CollapsibleTable.svelte';
  import LoadingTable from './LoadingTable.svelte';

  export let loading;
  export let sellTallyGifts = [];
  export let buyTallyGifts = [];
  export let sellTallyTrades = [];
  export let buyTallyTrades = [];
  export let makeTallyColumns;
  export let makeTallyRows;
  export let filterLabel = "";
  export let filterTitle = "";
  export let allTimeCounts = null;
  export let onShowAll = null;
  export let globalSearch = "";

  function copyToClipboard(data) {
    if (!data || data.length === 0) return;
    const names = data.map((item) => item[2]).join("\n");
    navigator.clipboard.writeText(names);
  }
</script>

<div id="tally-row" class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 md:gap-4 mt-6">
{#each [
  { title: 'Gifts Sent', data: sellTallyGifts, allTimeCount: allTimeCounts?.sellGifts },
  { title: 'Gifts Received', data: buyTallyGifts, allTimeCount: allTimeCounts?.buyGifts },
  { title: 'Cards Sold', data: sellTallyTrades, allTimeCount: allTimeCounts?.sellTrades },
  { title: 'Cards Purchased', data: buyTallyTrades, allTimeCount: allTimeCounts?.buyTrades }
] as { title, data, allTimeCount }}
  <div>
    {#if loading}
      <LoadingTable {title} content="Loading data..." />
    {:else}
      <CollapsibleTable
        {title}
        defaultRows={10}
        increment={10}
        columns={makeTallyColumns(data)}
        rows={makeTallyRows(data)}
        onCopy={() => copyToClipboard(data)}
        {filterLabel}
        {filterTitle}
        {allTimeCount}
        {globalSearch}
        {onShowAll}
      />
    {/if}
  </div>
{/each}
</div>
