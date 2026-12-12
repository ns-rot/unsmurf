<script>
  import { onMount } from "svelte";
  import LoadingTable from "./LoadingTable.svelte";
  import CardTallyTable from "./CardTallyTable.svelte";
  import { settingsStore } from "./settingsStore";
  import { groupTradesByCard } from "./cardGrouping.js";

  export let loading = false;
  export let buys = [];
  export let sells = [];
  export let allBuys = null;
  export let allSells = null;
  export let resolveMaster = null;
  export let globalSearch = "";
  export let filterLabel = "";
  export let filterTitle = "";
  export let onShowAll = null;

  // The six by-card tables: special types (Backed, Transfer) in a row above
  // the regular four, which keep the by-nation tally titles/order. Like the
  // by-nation view (Card Lookup hides gift/trade tables with no all-time
  // rows), a regular table is hidden entirely when it has no rows throughout
  // all time, while the special Backed/Transfer pair hides/shows together;
  // when the selected period alone is empty it shows the dummy
  // "0 in <range> (N all-time)" placeholder (via allTimeCount from the
  // unfiltered grouping). Per-trade detail tables render below (App.svelte).
  $: grouped = groupTradesByCard(buys, sells, resolveMaster);
  $: allGrouped = groupTradesByCard(allBuys ?? buys, allSells ?? sells, resolveMaster);

  // Card cells carry the detailed tables' rarity background (midnight pill
  // under midnight mode), so remount on those settings, like DetailedTables.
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
    $settingsStore.redEpics,
    $settingsStore.rainbowLegs,
    midnightActive,
  ].join("|");

  function distinctCount(records, key) {
    const seen = new Set();
    for (const r of records) if (r[key]) seen.add(r[key]);
    return seen.size;
  }

  function byCount(get) {
    return (a, b) => get(b.group) - get(a.group);
  }

  // All-time row count per table, for the empty-period placeholder.
  function sectionCount(result, key) {
    switch (key) {
      case "backed":
        return result.backedGroups.length;
      case "transfer":
        return result.transferGroups.length;
      case "giftsSent":
        return result.groups.filter((g) => g.kind !== "transfer" && g.giftsSent.length > 0).length;
      case "giftsReceived":
        return result.groups.filter((g) => g.kind !== "transfer" && g.giftsReceived.length > 0).length;
      case "cardsSold":
        return result.groups.filter((g) => g.kind !== "transfer" && g.sells.length > 0).length;
      case "cardsPurchased":
        return result.groups.filter((g) => g.kind === "card" && g.buys.length > 0).length;
      default:
        return 0;
    }
  }

  // Row entries are built once per grouping; CollapsibleTable (factory mode)
  // materializes row HTML lazily, like DetailedTables.
  $: specialTables = [
    {
      key: "backed",
      title: "Backed cards",
      variant: "backed",
      allTimeCount: sectionCount(allGrouped, "backed"),
      rows: grouped.backedGroups
        .slice()
        .sort((a, b) => b.buys.length - a.buys.length)
        .map((group) => ({
          group,
          count: group.buys.length,
          counterparties: distinctCount(group.buys, "seller"),
        })),
    },
    {
      key: "transfer",
      title: "Transfer cards",
      variant: "transfer",
      allTimeCount: sectionCount(allGrouped, "transfer"),
      rows: grouped.transferGroups.map((group) => ({ group, count: 0, counterparties: 0 })),
    },
  ];

  // Backed + Transfer are one special group: shown/hidden together, present
  // when either type has all-time rows (the other then shows its empty
  // placeholder), unlike the regular tables which hide individually.
  $: visibleSpecialTables = specialTables.some((t) => t.allTimeCount > 0) ? specialTables : [];

  $: regularTables = [
    {
      key: "giftsSent",
      title: "Gifts Sent",
      counterpartLabel: "Buyers",
      allTimeCount: sectionCount(allGrouped, "giftsSent"),
      rows: grouped.groups
        .filter((g) => g.kind !== "transfer" && g.giftsSent.length > 0)
        .map((group) => ({ group, count: group.giftsSent.length, counterparties: distinctCount(group.giftsSent, "buyer") }))
        .sort(byCount((g) => g.giftsSent.length)),
    },
    {
      key: "giftsReceived",
      title: "Gifts Received",
      counterpartLabel: "Sellers",
      allTimeCount: sectionCount(allGrouped, "giftsReceived"),
      rows: grouped.groups
        .filter((g) => g.kind !== "transfer" && g.giftsReceived.length > 0)
        .map((group) => ({ group, count: group.giftsReceived.length, counterparties: distinctCount(group.giftsReceived, "seller") }))
        .sort(byCount((g) => g.giftsReceived.length)),
    },
    {
      key: "cardsSold",
      title: "Cards Sold",
      counterpartLabel: "Buyers",
      allTimeCount: sectionCount(allGrouped, "cardsSold"),
      rows: grouped.groups
        .filter((g) => g.kind !== "transfer" && g.sells.length > 0)
        .map((group) => ({ group, count: group.sells.length, counterparties: distinctCount(group.sells, "buyer") }))
        .sort(byCount((g) => g.sells.length)),
    },
    {
      key: "cardsPurchased",
      title: "Cards Purchased",
      counterpartLabel: "Sellers",
      allTimeCount: sectionCount(allGrouped, "cardsPurchased"),
      rows: grouped.groups
        .filter((g) => g.kind === "card" && g.buys.length > 0)
        .map((group) => ({ group, count: group.buys.length, counterparties: distinctCount(group.buys, "seller") }))
        .sort(byCount((g) => g.buys.length)),
    },
  ];

  $: visibleRegularTables = regularTables.filter((t) => t.allTimeCount > 0);
  // Like TallyTables: with only one or two regular tables visible, don't
  // stretch the grid to four columns and leave empty slots.
  $: regularGridClass = visibleRegularTables.length <= 2
    ? "grid-cols-1 sm:grid-cols-2"
    : "grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4";

</script>

{#if loading}
  <div class="grid grid-cols-1 lg:grid-cols-2 gap-2.5 md:gap-4 mt-6">
    <LoadingTable title="Backed cards" content="Loading data..." minHeight="300px" />
    <LoadingTable title="Transfer cards" content="Loading data..." minHeight="300px" />
  </div>
  <div class="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4 gap-2.5 md:gap-4 mt-6">
    {#each ["Gifts Sent", "Gifts Received", "Cards Sold", "Cards Purchased"] as title}
      <LoadingTable {title} content="Loading data..." minHeight="300px" />
    {/each}
  </div>
{:else if allGrouped.groups.length === 0}
  <p class="text-gray-500 dark:text-gray-400 mt-6 text-sm">No cards in this range.</p>
{:else}
  {#key tableSettingsKey}
  {#if visibleSpecialTables.length > 0}
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-2.5 md:gap-4 mt-6">
      {#each visibleSpecialTables as table (table.key)}
        <CardTallyTable {table} {filterLabel} {filterTitle} {globalSearch} {onShowAll} />
      {/each}
    </div>
  {/if}

  {#if visibleRegularTables.length > 0}
    <div class={`grid gap-2.5 md:gap-4 mt-6 ${regularGridClass}`}>
      {#each visibleRegularTables as table (table.key)}
        <CardTallyTable {table} {filterLabel} {filterTitle} {globalSearch} {onShowAll} />
      {/each}
    </div>
  {/if}
  {/key}
{/if}
