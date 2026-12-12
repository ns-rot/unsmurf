<script>
  import { onMount } from 'svelte';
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

  // Optional Map<record, "bank"|"backed"> passed through to CardPairTable.
  export let rowMarkers = null;

  // Row HTML depends on theme only through the midnight pill; key on the
  // derived boolean (tracking OS theme for `system`) instead of raw theme
  // so plain light/dark switches don't remount and rebuild every table.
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
        {rowMarkers}
        {onShowAll}
      />
    </div>
  {/each}
</div>
{/if}
{/key}
