<script>
  import { onMount } from "svelte";
  import CollapsibleTable from './CollapsibleTable.svelte';
  import LoadingTable from './LoadingTable.svelte';
  import { settingsStore } from './settingsStore';
  import { makeGiftRow, makeTradeRow, tradeSearchText, prependMarker } from './dataUtils.js';

  export let loading;
  export let buys = [];
  export let sells = [];
  export let makeTradeColumns;
  export let makeGiftColumns;
  export let filterLabel = "";
  export let filterTitle = "";
  export let allTimeCounts = null;
  export let onShowAll = null;

  export let globalSearch = "";

  // Optional Map<record, "bank"|"backed">: flags bank-transfer legs and
  // backing buys with a coloured dot on the first cell of those rows.
  export let rowMarkers = null;

  // Rows are built lazily by CollapsibleTable (factory mode): subsets here
  // are just filtered record references — no row HTML is built for trades
  // the user never expands to see, which matters at giant-nation scale.
  $: subsets = {
    giftsSent: sells.filter((r) => r.price === 0),
    giftsReceived: buys.filter((r) => r.price === 0),
    tradesSold: sells.filter((r) => r.price !== 0),
    tradesBought: buys.filter((r) => r.price !== 0),
  };

  // Row HTML depends on theme only through the midnight pill (midnightMode
  // in a dark theme); light/dark variants are both emitted as CSS classes.
  // Keying on the derived boolean avoids a full remount/rebuild on plain
  // theme switches that don't change any row.
  let systemDark = typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : false;
  let mediaQuery = null;
  let mediaListener = null;
  onMount(() => {
    if (typeof window !== "undefined" && window.matchMedia) {
      mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
      systemDark = mediaQuery.matches;
      mediaListener = (e) => { systemDark = e.matches; };
      mediaQuery.addEventListener("change", mediaListener);
    }
    return () => {
      if (mediaQuery && mediaListener) mediaQuery.removeEventListener("change", mediaListener);
    };
  });
  $: midnightActive = $settingsStore.midnightMode &&
    ($settingsStore.theme === "dark" || ($settingsStore.theme === "system" && systemDark));

  $: tableSettingsKey = [
    $settingsStore.dataFetched,
    $settingsStore.showCTE,
    $settingsStore.showPuppetmasters,
    $settingsStore.redEpics,
    $settingsStore.rainbowLegs,
    midnightActive,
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
    { title: 'Detailed Gifts Sent', columns: makeGiftColumns('buyer'), subset: subsets.giftsSent, kind: 'gift', role: 'buyer', context: 'detailedSent', allTimeCount: allTimeCounts?.sellGifts },
    { title: 'Detailed Gifts Received', columns: makeGiftColumns('seller'), subset: subsets.giftsReceived, kind: 'gift', role: 'seller', context: 'detailedReceived', allTimeCount: allTimeCounts?.buyGifts },
    { title: 'Detailed Cards Sold', columns: makeTradeColumns('buyer'), subset: subsets.tradesSold, kind: 'trade', role: 'buyer', context: 'detailedSent', allTimeCount: allTimeCounts?.sellTrades },
    { title: 'Detailed Cards Purchased', columns: makeTradeColumns('seller'), subset: subsets.tradesBought, kind: 'trade', role: 'seller', context: 'detailedReceived', allTimeCount: allTimeCounts?.buyTrades }
  ] as { title, columns, subset, kind, role, context, allTimeCount }}
    <div>
      {#if loading}
        <LoadingTable {title} content="Loading data..." minHeight="420px" />
      {:else}
        <CollapsibleTable
          {title}
          {columns}
          rowsKey={subset}
          totalRows={subset.length}
          getRow={(i) => {
            const base = kind === 'gift' ? makeGiftRow(subset[i], role, context) : makeTradeRow(subset[i], role, context);
            return rowMarkers ? prependMarker(base, rowMarkers.get(subset[i]) ?? null) : base;
          }}
          getSearchDocument={(i) => `${rowMarkers?.get(subset[i]) ?? ""} ${tradeSearchText(subset[i], role)}`}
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
