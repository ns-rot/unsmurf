<script>
  // Single predictable cache-status + refresh affordance used everywhere
  // (nation mobile header, nation desktop footer, card header):
  //   Cached <time> · ↻ Refresh
  // The date part is elided below the sm breakpoint (full date/time stays
  // in the title), but word order, separator, icon and label never change.
  // Timestamps use one format everywhere: dd/mm/yyyy + 12h time, no seconds.
  export let cacheTime = null;
  export let onRefresh = null;
  export let loading = false;

  $: date = cacheTime ? new Date(cacheTime) : null;
  $: isoTime = date ? date.toISOString() : "";
  $: fullDateTime = date
    ? date.toLocaleString([], { day: "2-digit", month: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit" })
    : "";
  $: shortDate = date
    ? date.toLocaleDateString([], { day: "2-digit", month: "2-digit", year: "numeric" })
    : "";
  $: shortTime = date
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : "";
</script>

{#if date}
  <span class="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-gray-500 dark:text-gray-400 tabular-nums">
    <span>Cached <time datetime={isoTime} title={fullDateTime}><span class="hidden sm:inline">{shortDate}, </span>{shortTime}</time></span>
    {#if onRefresh}
      <span class="text-gray-300 dark:text-gray-600 select-none" aria-hidden="true">·</span>
      <button
        type="button"
        disabled={loading}
        on:click={onRefresh}
        aria-label="Refresh cached data"
        title={`Cached ${fullDateTime} — Refresh (fetches new trades since last sync)`}
        class="inline-flex items-center gap-1 py-1 -my-1 hover:text-gray-800 dark:hover:text-gray-200 disabled:opacity-60 disabled:cursor-wait transition focus:outline-none whitespace-nowrap"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="w-3.5 h-3.5 {loading ? 'animate-spin' : ''}"
          aria-hidden="true"
        >
          <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
        Refresh
      </button>
    {/if}
  </span>
{/if}
