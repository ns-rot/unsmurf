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
  export let showDistribution = false;
  export let showGifts = true;
  export let showTrades = true;

  const DIST_COLORS = [
    "#3B82F6", "#10B981", "#F59E0B", "#8B5CF6", "#EF4444", "#14B8A6",
  ];
  const MAX_SEGMENTS = 5;

  function prettyName(raw) {
    return String(raw || "")
      .replace(/_/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  // Summarise the top contributors to a tally for the donut + legend.
  function distributionFor(data) {
    if (!showDistribution || !Array.isArray(data) || data.length === 0) return null;
    const total = data.reduce((sum, item) => sum + (Number(item[1]) || 0), 0);
    if (total <= 0) return null;

    const top = data.slice(0, MAX_SEGMENTS);
    const shownSum = top.reduce((sum, item) => sum + (Number(item[1]) || 0), 0);
    const segments = [];
    let cursor = 0;
    const push = (label, count, color) => {
      const pct = (count / total) * 100;
      segments.push({ label, count, pct, start: cursor, color });
      cursor += pct;
    };
    top.forEach((item, i) => {
      push(prettyName(item[2] ?? item[0]), Number(item[1]) || 0, DIST_COLORS[i % DIST_COLORS.length]);
    });
    const rest = total - shownSum;
    if (data.length > MAX_SEGMENTS && rest > 0) {
      push("Other", rest, "#9CA3AF");
    }
    return { total, segments };
  }

  async function copyToClipboard(data) {
    if (!data || data.length === 0) return false;
    const names = data.map((item) => item[2]).join("\n");
    try {
      await navigator.clipboard.writeText(names);
      return true;
    } catch {
      // Fallback for contexts without the async Clipboard API (older
      // Safari, non-secure origins, denied permission).
      const ta = document.createElement("textarea");
      ta.value = names;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {}
      ta.remove();
      return ok;
    }
  }

  $: distributions = showDistribution
    ? {
        sellGifts: distributionFor(sellTallyGifts),
        buyGifts: distributionFor(buyTallyGifts),
        sellTrades: distributionFor(sellTallyTrades),
        buyTrades: distributionFor(buyTallyTrades),
      }
    : {};
  $: tables = [
    { key: 'sellGifts', title: 'Gifts Sent', data: sellTallyGifts, allTimeCount: allTimeCounts?.sellGifts },
    { key: 'buyGifts', title: 'Gifts Received', data: buyTallyGifts, allTimeCount: allTimeCounts?.buyGifts },
    { key: 'sellTrades', title: 'Cards Sold', data: sellTallyTrades, allTimeCount: allTimeCounts?.sellTrades },
    { key: 'buyTrades', title: 'Cards Purchased', data: buyTallyTrades, allTimeCount: allTimeCounts?.buyTrades },
  ].filter(({ key }) => key.endsWith('Gifts') ? showGifts : showTrades);
</script>

{#if tables.length > 0}
<div id="tally-row" class={`grid grid-cols-2 gap-2.5 md:gap-4 mt-6 ${tables.length === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-4'}`}>
{#each tables as { key, title, data, allTimeCount }}
  <div>
    {#if loading}
      <LoadingTable {title} content="Loading data..." minHeight="300px" />
    {:else}
      {#if distributions[key]}
        {@const dist = distributions[key]}
        <div class="flex flex-col items-center gap-2 sm:flex-row sm:items-center sm:gap-3 mb-1">
          <svg viewBox="0 0 42 42" class="size-24 shrink-0 -rotate-90" role="img" aria-label="{title} distribution">
            <circle cx="21" cy="21" r="15.9155" fill="none" stroke="currentColor" class="text-gray-200 dark:text-gray-700" stroke-width="6"></circle>
            {#each dist.segments as seg}
              <circle
                cx="21"
                cy="21"
                r="15.9155"
                fill="none"
                stroke={seg.color}
                stroke-width="6"
                stroke-dasharray="{seg.pct} {100 - seg.pct}"
                stroke-dashoffset="{-seg.start}"
              ></circle>
            {/each}
            <text x="21" y="21" text-anchor="middle" dominant-baseline="central" class="rotate-90 fill-gray-700 dark:fill-gray-200" style="font-size:6px;font-weight:700;transform-origin:21px 21px;">
              {dist.total}
            </text>
          </svg>
          <ul class="min-w-0 flex-1 space-y-0.5 text-[11px] leading-tight">
            {#each dist.segments as seg}
              <li class="flex items-center gap-1.5" title={`${seg.label}: ${seg.count}`}>
                <span class="size-2 rounded-sm shrink-0" style={`background:${seg.color}`}></span>
                <span class="truncate flex-1 text-gray-600 dark:text-gray-300">{seg.label}</span>
                <span class="tabular-nums text-gray-500 dark:text-gray-400">{Math.round(seg.pct)}%</span>
              </li>
            {/each}
          </ul>
        </div>
      {/if}

      <CollapsibleTable
        {title}
        defaultRows={10}
        increment={10}
        columns={makeTallyColumns(data)}
        rows={makeTallyRows(data)}
        onCopy={data.length
          ? (indices) => copyToClipboard(Array.isArray(indices) ? indices.map((i) => data[i]) : data)
          : null}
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
{/if}
