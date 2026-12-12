<script>
  import { onMount } from "svelte";
  import CollapsibleTable from "./CollapsibleTable.svelte";
  import { settingsStore } from "./settingsStore";
  import { analyzeCardUsage } from "./cardGrouping.js";
  import { makeNationCell } from "./dataUtils.js";
  import { formatLargeNumber, formatPricePlain } from "./settingsUtils.js";

  // Backing and transfer usage for the card on the Card Lookup page, in the
  // same tally-table style as the rest of the page. Renders nothing when the
  // card has neither backers nor bank transfers in the visible range.
  export let trades = [];
  export let resolveMaster = null;
  // Precomputed analyzeCardUsage() result; computed from trades when absent.
  export let usage = null;
  export let globalSearch = "";
  export let filterLabel = "";
  export let filterTitle = "";
  export let onShowAll = null;

  $: computedUsage = analyzeCardUsage(trades, resolveMaster);
  $: effectiveUsage = usage ?? computedUsage;
  $: backedRows = effectiveUsage.backedBuyers;
  $: transferRows = effectiveUsage.transferByPair;
  $: hasUsage = backedRows.length > 0 || transferRows.length > 0;

  // Row HTML depends on settings (nation links, CTE/puppetmaster lines,
  // midnight pill) — remount on those changes, mirroring CardDetailedTables.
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

  $: backedColumns = [
    { label: "Buyer", alignment: "left", styles: ["min-w-[6ch]", "max-w-[12ch]"], weight: 40 },
    { label: formatLargeNumber(backedRows.reduce((s, r) => s + r.buys, 0)), alignment: "right", weight: 16, nowrap: true },
    { label: "Price", alignment: "center", styles: ["min-w-[3ch]"], weight: 20, nowrap: true },
    { label: "Sellers", alignment: "right", weight: 16, nowrap: true },
  ];

  $: transferColumns = [
    { label: "From", alignment: "left", styles: ["min-w-[6ch]", "max-w-[12ch]"], weight: 34 },
    { label: "To", alignment: "left", styles: ["min-w-[6ch]", "max-w-[12ch]"], weight: 34 },
    { label: "Pairs", alignment: "right", weight: 14, nowrap: true },
    { label: "Moved", alignment: "right", weight: 18, nowrap: true },
  ];
</script>

{#if hasUsage}
{#key tableSettingsKey}
<div class={`grid grid-cols-1 gap-4 xl:gap-6 items-start ${backedRows.length > 0 && transferRows.length > 0 ? 'xl:grid-cols-2' : 'xl:grid-cols-1'}`}>
  {#if backedRows.length > 0}
    <CollapsibleTable
      title="Backing this card"
      columns={backedColumns}
      rowsKey={backedRows}
      totalRows={backedRows.length}
      getRow={(i) => {
        const r = backedRows[i];
        return [
          makeNationCell(r.buyer, "detailedReceived"),
          formatLargeNumber(r.buys),
          { value: formatPricePlain(r.modePrice), class: "tabular-nums", copy: String(r.modePrice) },
          formatLargeNumber(r.sellers),
        ];
      }}
      getSearchDocument={(i) => backedRows[i].buyer}
      defaultRows={10}
      increment={10}
      {filterLabel}
      {filterTitle}
      {globalSearch}
      {onShowAll}
    />
  {/if}

  {#if transferRows.length > 0}
    <CollapsibleTable
      title="Transfer usage"
      columns={transferColumns}
      rowsKey={transferRows}
      totalRows={transferRows.length}
      getRow={(i) => {
        const r = transferRows[i];
        return [
          makeNationCell(r.from, "detailedReceived"),
          makeNationCell(r.to, "detailedSent"),
          formatLargeNumber(r.pairs),
          { value: formatPricePlain(r.moved), class: "tabular-nums", copy: String(r.moved) },
        ];
      }}
      getSearchDocument={(i) => `${transferRows[i].from} ${transferRows[i].to}`}
      defaultRows={10}
      increment={10}
      {filterLabel}
      {filterTitle}
      {globalSearch}
      {onShowAll}
    />
  {/if}
</div>
{/key}
{/if}
