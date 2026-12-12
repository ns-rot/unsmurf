<script>
  import { canonicalizeName, uncanonicalizeName, formatLargeNumber } from "./settingsUtils.js";
  import { RANGE_STEPS, isRangePresetEnabled } from "./tradePlotUtils.js";
  import {
    isNationCurrent,
    findPuppetmaster,
    listPuppets,
    tallyPuppets,
    countActivePuppets,
    searchNations,
  } from "./sheetFetch.js";
  import PuppetPopup from "./PuppetPopup.svelte";
  import CacheRefresh from "./CacheRefresh.svelte";
  import Spinner from "./Spinner.svelte";

  import { settingsStore } from "./settingsStore.js";
  import { getAllNationLinks } from "./dataUtils.js";

  export let nationId = "";
  export let cacheTime = null;
  export let onRefresh = null;
  export let preview = false;
  export let loading = false;
  export let onSelect = null;
  export let onReport = null;
  export let hasRecords = true;
  export let minTs = null;
  export let maxTs = null;
  export let rangePreset = "all";
  export let customZoom = null;
  export let isFiltered = false;
  export let visibleCount = 0;
  export let totalCount = 0;
  export let filterTitle = "";
  export let filterWidthCh = 0;
  export let filterRangeLabel = "";
  export let onSelectRange = null;
  export let canStepOlder = false;
  export let canStepNewer = false;
  export let onStepWindow = null;

  $: showStepControls = Boolean(isFiltered && onStepWindow && (canStepOlder || canStepNewer));

  $: ratioTooltip = isFiltered
    ? `${visibleCount.toLocaleString()} of ${totalCount.toLocaleString()} records`
    : "";


  $: dataReady = $settingsStore.dataFetched;
  $: canonicalizedName = canonicalizeName(nationId);
  $: canonicalizedMasterName = (() => {
    if (!dataReady) return "";
    const info = findPuppetmaster(canonicalizedName).master;
    return canonicalizeName(info) === canonicalizedName ? "" : info;
  })();
  $: isCTE = dataReady ? !isNationCurrent(canonicalizedName) : false;
  $: isPuppet = canonicalizedMasterName != "";
  $: isMasterCte = dataReady
    ? !isNationCurrent(canonicalizedMasterName)
    : false;

  $: puppetCountSelf = dataReady ? tallyPuppets(canonicalizedName) : 0;
  $: puppetCountMaster = dataReady ? tallyPuppets(canonicalizedMasterName) : 0;
  $: puppetTally = isPuppet ? puppetCountMaster : puppetCountSelf;

  $: activePuppetTally = dataReady
    ? countActivePuppets(
        listPuppets(isPuppet ? canonicalizedMasterName : canonicalizedName),
      )
    : 0;

  let isPopupVisible = false;

  function togglePopup() {
    isPopupVisible = !isPopupVisible;
  }

  function closePopup() {
    isPopupVisible = false;
  }

  let showNationLinks = false;
  let linksPopupX = 0;
  let linksPopupY = 0;
  let linksCloseHandler = null;
  let linksTrigger = null;

  function handleLinksEscape(e) {
    if (e.key === "Escape") {
      closeLinksPopup();
      linksTrigger?.focus?.();
    }
  }

  let popupEl = null;

  function openLinksPopup(e) {
    linksTrigger = e.currentTarget;
    const rect = e.currentTarget.getBoundingClientRect();
    const popupWidth = masterLinks.length > 0 ? 256 : 128;
    let x = rect.left;
    if (x + popupWidth > window.innerWidth - 8) {
      x = Math.max(8, window.innerWidth - popupWidth - 8);
    }
    linksPopupX = x;
    linksPopupY = rect.bottom;
    showNationLinks = true;
    linksCloseHandler = () => { closeLinksPopup(); };
    window.addEventListener("scroll", linksCloseHandler, true);
    window.addEventListener("resize", linksCloseHandler);
    window.addEventListener("keydown", handleLinksEscape);
    setTimeout(() => {
      window.addEventListener("click", linksCloseHandler);
    }, 0);
  }

  function closeLinksPopup() {
    showNationLinks = false;
    if (linksCloseHandler) {
      window.removeEventListener("scroll", linksCloseHandler, true);
      window.removeEventListener("resize", linksCloseHandler);
      window.removeEventListener("keydown", handleLinksEscape);
      window.removeEventListener("click", linksCloseHandler);
      linksCloseHandler = null;
    }
  }

  $: nationLinks = dataReady ? getAllNationLinks(uncanonicalizeName(canonicalizedName)) : [];
  $: masterLinks = dataReady && isPuppet ? getAllNationLinks(uncanonicalizeName(canonicalizedMasterName)) : [];

  $: popupNationName = isPuppet
    ? uncanonicalizeName(canonicalizedMasterName)
    : uncanonicalizeName(canonicalizedName);

  $: puppetList = (() => {
    const nameToCheck = isPuppet ? canonicalizedMasterName : canonicalizedName;
    return listPuppets(nameToCheck).map((p) => uncanonicalizeName(p));
  })();

  let debouncedName = "";
  let nameDebounceTimer = null;
  $: {
    clearTimeout(nameDebounceTimer);
    nameDebounceTimer = setTimeout(() => { debouncedName = canonicalizedName; }, 100);
  }
  $: matchingNations = preview && dataReady && debouncedName.length > 2
    ? searchNations(debouncedName).filter(n => n !== debouncedName)
    : [];
</script>

{#if preview}
  <div class="transition-all duration-300 ease-out">
    <div class="px-3.5 py-3 sm:hidden">
    <div class="flex items-start justify-between gap-3 sm:items-center sm:gap-6">
      <div class="min-w-0">
        <div class="text-xl sm:text-2xl font-bold leading-snug sm:leading-tight break-words">
          {#if isCTE}<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>{/if}
          <a href="https://www.nationstates.net/nation={canonicalizedName}" target="_blank" rel="noopener noreferrer" data-nation="true" data-nation-name={uncanonicalizeName(canonicalizedName)} class="no-underline hover:underline text-inherit">{uncanonicalizeName(canonicalizedName)}</a>
        </div>

        {#if isPuppet}
          <div class="text-sm sm:text-base text-gray-500 dark:text-gray-400 mt-0.5 leading-snug">
            Puppet of
            {#if isMasterCte}<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>{/if}
            <a href="https://www.nationstates.net/nation={canonicalizedMasterName}" target="_blank" rel="noopener noreferrer" data-nation="true" data-nation-name={uncanonicalizeName(canonicalizedMasterName)} class="font-bold text-gray-900 dark:text-gray-100 no-underline hover:underline">{uncanonicalizeName(canonicalizedMasterName)}</a>
          </div>
        {/if}
      </div>

      <button
        on:click={openLinksPopup}
        aria-label={`Nation links for ${uncanonicalizeName(canonicalizedName)}`} aria-haspopup="menu" aria-expanded={showNationLinks}
        class="text-sm font-bold px-2 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-gray-100 transition shrink-0 focus:outline-none leading-none tracking-wider mt-0.5"
      >
        ...
      </button>
    </div>

    {#if puppetTally > 0}
      <div class="mt-2.5 sm:mt-3 flex items-center justify-between gap-3">
        <span class="text-sm text-gray-600 dark:text-gray-400 tabular-nums min-w-0">
          {puppetTally !== activePuppetTally
            ? `${activePuppetTally} active, ${puppetTally} known puppets`
            : `${puppetTally} known puppets`}
        </span>
        <button
          on:click={togglePopup}
          aria-label="View puppets"
          class="text-sm font-medium px-3 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-gray-100 transition shrink-0 focus:outline-none"
        >
          View All
        </button>
      </div>
    {/if}

    {#if matchingNations.length > 0}
      <div class="mt-2.5">
        <div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">Matching:</div>
        <div class="flex flex-wrap gap-1.5">
          {#each matchingNations as name}
            <button
              type="button"
              on:click={() => onSelect?.(name)}
              class="text-xs px-2.5 py-1 rounded-full bg-gray-100 dark:bg-gray-700 midnight:!bg-gray-900 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 midnight:hover:!bg-gray-800 transition"
            >
              {uncanonicalizeName(name)}
            </button>
          {/each}
        </div>
      </div>
    {/if}

    {#if loading}
      <div class="mt-2.5 flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400" role="status">
        <Spinner size="w-4 h-4" />
        <span>Loading trade data…</span>
      </div>
    {/if}
    </div>

    <!-- Desktop preview follows the loaded NationAlert header structure. -->
    <div class="hidden sm:flex sm:justify-between gap-4 px-0 py-2">
      <div class="min-w-0 flex flex-col">
        <div class="min-w-0 font-bold text-2xl leading-tight break-words">
          {#if isCTE}<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>{/if}
          <a href="https://www.nationstates.net/nation={canonicalizedName}" target="_blank" rel="noopener noreferrer" data-nation="true" data-nation-name={uncanonicalizeName(canonicalizedName)} class="no-underline hover:underline text-inherit">
            {uncanonicalizeName(canonicalizedName)}
          </a>
          {#if !isPuppet}
            <button
              on:click={openLinksPopup}
              aria-label={`Nation links for ${uncanonicalizeName(canonicalizedName)}`} aria-haspopup="menu" aria-expanded={showNationLinks}
              class="text-sm font-bold px-2 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-gray-100 transition shrink-0 focus:outline-none leading-none tracking-wider ml-2 align-middle"
            >
              ...
            </button>
          {/if}
        </div>

        {#if isPuppet || puppetTally > 0}
          <div class="flex flex-col gap-1.5 mt-1.5">
            {#if isPuppet}
              <div class="text-base text-gray-500 dark:text-gray-400">
                Puppet of
                <a href="https://www.nationstates.net/nation={canonicalizedMasterName}" target="_blank" rel="noopener noreferrer" data-nation="true" data-nation-name={uncanonicalizeName(canonicalizedMasterName)} class="text-gray-900 dark:text-gray-100 font-bold no-underline hover:underline">
                  {#if isMasterCte}<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>{/if}
                  {uncanonicalizeName(canonicalizedMasterName)}
                </a>
                <button
                  on:click={openLinksPopup}
                  aria-label={`Nation links for ${uncanonicalizeName(canonicalizedMasterName)}`} aria-haspopup="menu" aria-expanded={showNationLinks}
                  class="text-sm font-bold px-2 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-gray-100 transition shrink-0 focus:outline-none leading-none tracking-wider ml-2 align-middle"
                >
                  ...
                </button>
              </div>
            {/if}

            {#if puppetTally > 0}
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <span class="text-base text-gray-500 dark:text-gray-400">
                  {puppetTally !== activePuppetTally
                    ? `${activePuppetTally} active, ${puppetTally} known puppets`
                    : `${puppetTally} known puppets`}
                </span>
                <button
                  on:click={togglePopup}
                  aria-label="View puppets"
                  class="text-sm font-medium px-3 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-gray-100 transition shrink-0 focus:outline-none"
                >
                  View All
                </button>
              </div>
            {/if}
          </div>
        {/if}

        {#if matchingNations.length > 0}
          <div class="mt-2.5">
            <div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">Matching:</div>
            <div class="flex flex-wrap gap-1.5">
              {#each matchingNations as name}
                <button
                  type="button"
                  on:click={() => onSelect?.(name)}
                  class="text-xs px-2.5 py-1 rounded-full bg-gray-100 dark:bg-gray-700 midnight:!bg-gray-900 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 midnight:hover:!bg-gray-800 transition focus:outline-none focus:ring-2 focus:ring-gray-400 dark:focus:ring-gray-500"
                >
                  {uncanonicalizeName(name)}
                </button>
              {/each}
            </div>
          </div>
        {/if}
      </div>

      <div class="flex flex-col items-end justify-between gap-2 min-w-0 max-w-full">
        {#if loading}
          <div class="toggle-track flex items-center gap-1 p-1 bg-gray-200 dark:bg-gray-800 rounded-full opacity-60" aria-hidden="true">
            {#each RANGE_STEPS as step}
              <span class="px-3 py-1 rounded-full text-[11px] font-bold uppercase text-gray-500 dark:text-gray-400">{step.label}</span>
            {/each}
          </div>
          <div class="text-sm text-gray-500 dark:text-gray-400 mt-auto inline-flex items-center gap-2" role="status">
            <Spinner size="w-3.5 h-3.5" />
            Loading trade data…
          </div>
        {:else}
          <div class="text-sm text-gray-500 dark:text-gray-400 mt-auto text-right">
            Run lookup to load trade activity.
          </div>
        {/if}
      </div>
    </div>
  </div>
{:else}
  <div
    class="transition-all duration-300 ease-out"
    class:sm:pb-4={cacheTime}
    class:sm:border-b={cacheTime}
    class:sm:border-gray-200={cacheTime}
    class:sm:dark:border-gray-700={cacheTime}
    class:sm:mb-6={cacheTime}
  >
    <!-- Mobile Layout (< sm) -->
    <div class="sm:hidden">
      <div class="nation-mobile-card bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200/80 dark:border-gray-700/70 px-3.5 py-3">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <a
              href="https://www.nationstates.net/nation={canonicalizedName}"
              target="_blank"
              rel="noopener noreferrer"
              data-nation="true"
              data-nation-name={uncanonicalizeName(canonicalizedName)}
              class="text-xl font-bold leading-snug break-words no-underline hover:underline text-inherit block"
            >
              {#if isCTE}<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>{/if}
              {uncanonicalizeName(canonicalizedName)}
            </a>

            {#if isPuppet}
              <div class="text-sm text-gray-500 dark:text-gray-400 mt-0.5 leading-snug">
                Puppet of
                <a
                  href="https://www.nationstates.net/nation={canonicalizedMasterName}"
                  target="_blank"
                  rel="noopener noreferrer"
                  data-nation="true"
                  data-nation-name={uncanonicalizeName(canonicalizedMasterName)}
                  class="text-gray-900 dark:text-gray-100 font-bold no-underline hover:underline"
                >
                  {#if isMasterCte}<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>{/if}
                  {uncanonicalizeName(canonicalizedMasterName)}
                </a>
              </div>
            {/if}
          </div>

          <button
            on:click={openLinksPopup}
            aria-label={`Nation links for ${uncanonicalizeName(canonicalizedName)}`} aria-haspopup="menu" aria-expanded={showNationLinks}
            class="text-sm font-bold px-2 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-gray-100 transition shrink-0 focus:outline-none leading-none tracking-wider mt-0.5"
          >
            ...
          </button>
        </div>

        {#if puppetTally > 0 || (dataReady && cacheTime && !isPuppet && hasRecords)}
          <div class="mt-2.5 pt-2.5 border-t border-gray-100 dark:border-gray-700/80 midnight:!border-gray-800 flex items-center justify-between gap-3">
            {#if puppetTally > 0}
              <span class="text-sm text-gray-600 dark:text-gray-400 tabular-nums min-w-0">
                {puppetTally !== activePuppetTally
                  ? `${activePuppetTally} active, ${puppetTally} known puppets`
                  : `${puppetTally} known puppets`}
              </span>
              <button
                on:click={togglePopup}
                aria-label="View puppets"
                class="text-sm font-medium px-3 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-gray-100 transition shrink-0 focus:outline-none"
              >
                View All
              </button>
            {:else}
              <span class="text-sm text-gray-500 dark:text-gray-400 min-w-0">No known puppet connections.</span>
              <button
                on:click={() => onReport?.()}
                class="text-sm font-medium px-3 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-gray-100 transition shrink-0 focus:outline-none"
              >
                Flag for review
              </button>
            {/if}
          </div>
        {/if}
      </div>

      {#if cacheTime && hasRecords && onSelectRange}
        <div class="mt-3">
          <div class="toggle-track flex items-center gap-1 p-1 bg-gray-200 dark:bg-gray-800 rounded-full w-full">
            {#if customZoom}
              <span
                aria-current="true"
                class="shrink-0 px-3 py-1.5 rounded-full text-[11px] font-bold uppercase transition-all bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow"
              >
                Custom
              </span>
              <span
                class="w-px h-4 bg-gray-300 dark:bg-gray-600 mx-0.5 shrink-0"
                aria-hidden="true"
              ></span>
            {/if}
            {#each RANGE_STEPS as step}
              {@const enabled = isRangePresetEnabled(step.id, minTs, maxTs)}
              {@const active = !customZoom && rangePreset === step.id}
              <button
                type="button"
                disabled={loading || !enabled}
                aria-pressed={active}
                on:click={() => onSelectRange(step.id)}
                class="flex-1 py-1.5 rounded-full text-[11px] font-bold uppercase text-center transition-all {active
                  ? 'bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow'
                  : enabled
                    ? 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                    : 'text-gray-400 dark:text-gray-600 opacity-35 cursor-not-allowed'}"
              >
                {step.label}
              </button>
            {/each}
          </div>
        </div>
      {/if}

      {#if cacheTime}
        <div class="mt-2 px-0.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
          {#if hasRecords && isFiltered}
            <div class="flex items-center gap-1.5 min-w-0 w-full">
              {#if showStepControls}
                <button
                  type="button"
                  disabled={loading || !canStepOlder}
                  on:click={() => onStepWindow(-1)}
                  aria-label="Older period"
                  title={canStepOlder ? "Older period" : "At oldest trades"}
                  class="w-7 h-7 inline-flex items-center justify-center rounded-full border transition shrink-0 focus:outline-none {canStepOlder
                    ? 'border-gray-300 dark:border-gray-600 midnight:!border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 midnight:hover:!bg-gray-900 hover:text-gray-900 dark:hover:text-white'
                    : 'border-gray-200 dark:border-gray-700/70 midnight:!border-gray-800 text-gray-300 dark:text-gray-600 opacity-45 cursor-not-allowed'}"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5" aria-hidden="true">
                    <path d="M15 18l-6-6 6-6" />
                  </svg>
                </button>
              {/if}

              {#if filterTitle}
                <span class="range-stepper-label flex-1" style={filterWidthCh ? `min-width:${filterWidthCh}ch` : undefined}>{filterRangeLabel || filterTitle}</span>
              {/if}

              {#if showStepControls}
                <button
                  type="button"
                  disabled={loading || !canStepNewer}
                  on:click={() => onStepWindow(1)}
                  aria-label="Newer period"
                  title={canStepNewer ? "Newer period" : "At latest trades"}
                  class="w-7 h-7 inline-flex items-center justify-center rounded-full border transition shrink-0 focus:outline-none {canStepNewer
                    ? 'border-gray-300 dark:border-gray-600 midnight:!border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 midnight:hover:!bg-gray-900 hover:text-gray-900 dark:hover:text-white'
                    : 'border-gray-200 dark:border-gray-700/70 midnight:!border-gray-800 text-gray-300 dark:text-gray-600 opacity-45 cursor-not-allowed'}"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5" aria-hidden="true">
                    <path d="M9 18l6-6-6-6" />
                  </svg>
                </button>
              {/if}
            </div>
          {/if}

          <div class="w-full flex items-center justify-center gap-1.5">
            {#if hasRecords && isFiltered}
              <span class="whitespace-nowrap" title={ratioTooltip || undefined}>
                {formatLargeNumber(visibleCount)} / {formatLargeNumber(totalCount)}
              </span>
              <span class="text-gray-300 dark:text-gray-600 select-none" aria-hidden="true">·</span>
            {/if}

            {#if $settingsStore.sheetsLoading}
              <span class="text-gray-400 dark:text-gray-500" role="status">Loading nation data…</span>
            {/if}
            <CacheRefresh {cacheTime} {onRefresh} {loading} />
          </div>
        </div>
      {/if}
    </div>

    <!-- Desktop Layout (sm and above) -->
    <div class="hidden sm:flex sm:justify-between gap-4">
      <div class="min-w-0 flex flex-col">
        <div class="min-w-0 font-bold text-2xl leading-tight break-words transition-all duration-300 ease-out">
          <a href="https://www.nationstates.net/nation={canonicalizedName}" target="_blank" rel="noopener noreferrer" data-nation="true" data-nation-name={uncanonicalizeName(canonicalizedName)} class="no-underline hover:underline text-inherit">
            {#if isCTE}<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>{/if}
            {uncanonicalizeName(canonicalizedName)}
          </a>
          {#if !isPuppet}
            <button
              on:click={openLinksPopup}
              aria-label={`Nation links for ${uncanonicalizeName(canonicalizedName)}`} aria-haspopup="menu" aria-expanded={showNationLinks}
              class="text-sm font-bold px-2 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-gray-100 transition shrink-0 focus:outline-none leading-none tracking-wider ml-2 align-middle"
            >
              ...
            </button>
          {/if}
        </div>

        {#if isPuppet || puppetTally > 0 || (dataReady && cacheTime && !isPuppet && hasRecords)}
          <div class="flex flex-col gap-1.5 mt-1.5">
            {#if isPuppet}
              <div class="text-base text-gray-500 dark:text-gray-400 transition-all duration-300 ease-out">
                Puppet of
                <a href="https://www.nationstates.net/nation={canonicalizedMasterName}" target="_blank" rel="noopener noreferrer" data-nation="true" data-nation-name={uncanonicalizeName(canonicalizedMasterName)} class="text-gray-900 dark:text-gray-100 font-bold no-underline hover:underline">
                  {#if isMasterCte}<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>{/if}
                  {uncanonicalizeName(canonicalizedMasterName)}
                </a>
                <button
                  on:click={openLinksPopup}
                  aria-label={`Nation links for ${uncanonicalizeName(canonicalizedMasterName)}`} aria-haspopup="menu" aria-expanded={showNationLinks}
                  class="text-sm font-bold px-2 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-gray-100 transition shrink-0 focus:outline-none leading-none tracking-wider ml-2 align-middle"
                >
                  ...
                </button>
              </div>
            {/if}

            {#if puppetTally > 0 || (dataReady && cacheTime && !isPuppet && hasRecords)}
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                {#if puppetTally > 0}
                  <span class="text-base text-gray-500 dark:text-gray-400 transition-all duration-300 ease-out">
                    {puppetTally !== activePuppetTally
                      ? `${activePuppetTally} active, ${puppetTally} known puppets`
                      : `${puppetTally} known puppets`}
                  </span>
                  <button
                    on:click={togglePopup}
                    aria-label="View puppets"
                    class="text-sm font-medium px-3 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-gray-100 transition shrink-0 focus:outline-none"
                  >
                    View All
                  </button>
                {:else}
                  <span class="text-sm text-gray-500 dark:text-gray-400">No known puppet connections.</span>
                  <button
                    on:click={() => onReport?.()}
                    class="text-sm font-medium px-3 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-gray-100 transition shrink-0 focus:outline-none"
                  >
                    Flag for review
                  </button>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
      </div>

      {#if cacheTime}
        <div class="flex flex-col items-end justify-between gap-2 min-w-0 max-w-full">
          {#if hasRecords && onSelectRange}
            <div class="flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 min-w-0 max-w-full">
              {#if isFiltered}
                <div class="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 min-w-0 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                  {#if showStepControls}
                    <button
                      type="button"
                      disabled={loading || !canStepOlder}
                      on:click={() => onStepWindow(-1)}
                      aria-label="Older period"
                      title={canStepOlder ? "Older period" : "At oldest trades"}
                      class="w-7 h-7 inline-flex items-center justify-center rounded-full border transition shrink-0 focus:outline-none {canStepOlder
                        ? 'border-gray-300 dark:border-gray-600 midnight:!border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 midnight:hover:!bg-gray-900 hover:text-gray-900 dark:hover:text-white'
                        : 'border-gray-200 dark:border-gray-700/70 midnight:!border-gray-800 text-gray-300 dark:text-gray-600 opacity-45 cursor-not-allowed'}"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5" aria-hidden="true">
                        <path d="M15 18l-6-6 6-6" />
                      </svg>
                    </button>
                  {/if}
                  {#if filterTitle}
                    <span class="range-stepper-label" style={filterWidthCh ? `min-width:${filterWidthCh}ch` : undefined}>{filterRangeLabel || filterTitle}</span>
                  {/if}
                  {#if showStepControls}
                    <button
                      type="button"
                      disabled={loading || !canStepNewer}
                      on:click={() => onStepWindow(1)}
                      aria-label="Newer period"
                      title={canStepNewer ? "Newer period" : "At latest trades"}
                      class="w-7 h-7 inline-flex items-center justify-center rounded-full border transition shrink-0 focus:outline-none {canStepNewer
                        ? 'border-gray-300 dark:border-gray-600 midnight:!border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 midnight:hover:!bg-gray-900 hover:text-gray-900 dark:hover:text-white'
                        : 'border-gray-200 dark:border-gray-700/70 midnight:!border-gray-800 text-gray-300 dark:text-gray-600 opacity-45 cursor-not-allowed'}"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5" aria-hidden="true">
                        <path d="M9 18l6-6-6-6" />
                      </svg>
                    </button>
                  {/if}
                  {#if filterTitle}
                    <span class="text-gray-300 dark:text-gray-600 select-none" aria-hidden="true">·</span>
                  {/if}
                  <span class="whitespace-nowrap" title={ratioTooltip || undefined}>{formatLargeNumber(visibleCount)} / {formatLargeNumber(totalCount)}</span>
                </div>
              {/if}

              <div class="toggle-track flex items-center gap-1 p-1 bg-gray-200 dark:bg-gray-800 rounded-full w-fit max-w-full">
                {#if customZoom}
                  <span
                    aria-current="true"
                    class="px-3 py-1.5 rounded-full text-[11px] font-bold uppercase transition-all bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow"
                  >
                    Custom
                  </span>
                  <span
                    class="w-px h-3.5 bg-gray-300 dark:bg-gray-600 mx-0.5 shrink-0"
                    aria-hidden="true"
                  ></span>
                {/if}
                {#each RANGE_STEPS as step}
                  {@const enabled = isRangePresetEnabled(step.id, minTs, maxTs)}
                  {@const active = !customZoom && rangePreset === step.id}
                  <button
                    type="button"
                    disabled={loading || !enabled}
                    aria-pressed={active}
                    on:click={() => onSelectRange(step.id)}
                    class="px-3 py-1 rounded-full text-[11px] font-bold uppercase transition-all {active
                      ? 'bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow'
                      : enabled
                        ? 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                        : 'text-gray-400 dark:text-gray-600 opacity-35 cursor-not-allowed'}"
                  >
                    {step.label}
                  </button>
                {/each}
              </div>
            </div>
          {/if}

          <div
            class="mt-auto text-right"
          >
            {#if $settingsStore.sheetsLoading}
              <span class="block mb-1 text-xs text-gray-400 dark:text-gray-500" role="status">Loading nation data…</span>
            {/if}
            <CacheRefresh {cacheTime} {onRefresh} {loading} />
          </div>
        </div>
      {/if}
    </div>
  </div>
{/if}

{#if isPopupVisible && puppetTally > 0}
  <PuppetPopup
    nationName={popupNationName}
    puppetCount={puppetTally}
    {puppetList}
    onClose={closePopup}
  />
{/if}

{#if showNationLinks}
  <div
    role="menu"
    aria-label={`Links for ${popupNationName}`}
    class="fixed z-[9999] bg-white dark:bg-gray-800 midnight:!bg-black border border-gray-200 dark:border-gray-700 midnight:!border-gray-800 rounded-md shadow-xl py-1 text-xs overflow-hidden"
    style="left: {linksPopupX}px; top: {linksPopupY}px;"
    on:mouseleave={closeLinksPopup}
    on:click|stopPropagation
  >
    <div class="flex flex-row">
      <div class="w-32">
        <div class="px-2 py-0.5 font-bold text-gray-400 uppercase tracking-wider text-[10px]">{uncanonicalizeName(canonicalizedName)}</div>
        {#each nationLinks as link}
          <button
            on:click={() => { if (link.url) window.open(link.url, "_blank"); closeLinksPopup(); }}
            class="w-full text-left px-2 py-1.5 min-h-6 text-gray-700 dark:text-gray-200 midnight:!text-gray-100 hover:bg-gray-100 dark:hover:bg-gray-700 midnight:hover:!bg-[#0f1115] transition-colors truncate"
            disabled={!link.url}
            role="menuitem"
            title={link.url || "No custom URL configured"}
          >
            {link.label}
          </button>
        {/each}
      </div>
      {#if masterLinks.length > 0}
        <div class="w-32 border-l border-gray-200 dark:border-gray-700 midnight:!border-gray-800">
          <div class="px-2 py-0.5 font-bold text-gray-400 uppercase tracking-wider text-[10px]">{uncanonicalizeName(canonicalizedMasterName)}</div>
          {#each masterLinks as link}
            <button
              on:click={() => { if (link.url) window.open(link.url, "_blank"); closeLinksPopup(); }}
              class="w-full text-left px-2 py-1.5 min-h-6 text-gray-700 dark:text-gray-200 midnight:!text-gray-100 hover:bg-gray-100 dark:hover:bg-gray-700 midnight:hover:!bg-[#0f1115] transition-colors truncate"
              disabled={!link.url}
            role="menuitem"
              title={link.url || "No custom URL configured"}
            >
              {link.label}
            </button>
          {/each}
        </div>
      {/if}
    </div>
  </div>
{/if}
