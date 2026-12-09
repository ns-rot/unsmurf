<script>
  import Spinner from "./Spinner.svelte";

  export let nationId;
  export let loadTradeData;
  export let onRandom;
  export let loading = false;
  export let randomLoading = false;

  let validationError = "";

  function lookupNation() {
    if (!nationId.trim()) {
      validationError = "Please enter a nation name.";
      return;
    }
    validationError = "";
    loadTradeData();
  }

  export function handleEnter(e) {
    if (e.key === "Enter") {
      lookupNation();
    }
  }
</script>

<div class="w-full">
  <div class="flex items-center gap-2 w-full max-w-xl">
    <div class="relative w-full min-w-0">
      <input
        type="text"
        bind:value={nationId}
        on:input={() => (validationError = "")}
        on:keydown={handleEnter}
        placeholder="Testlandia"
        aria-label="Nation name"
        aria-invalid={validationError ? true : undefined}
        aria-describedby={validationError ? "nation-name-error" : undefined}
        class="border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder-gray-400 rounded-full px-4 py-2 pr-12 focus:outline-none focus:ring-2 focus:ring-gray-500 focus:border-gray-500 w-full text-left transition-colors shadow-sm"
      />
      <button
        type="button"
        on:click={onRandom}
        disabled={loading || randomLoading}
        title="Random nation"
        aria-label="Random nation"
        class="absolute right-4 top-1/2 -translate-y-1/2 inline-flex items-center justify-center p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {#if randomLoading}
          <Spinner size="h-5 w-5" />
        {:else}
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5 block" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="3" />
            <circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" />
            <circle cx="16" cy="8" r="1.5" fill="currentColor" stroke="none" />
            <circle cx="8" cy="16" r="1.5" fill="currentColor" stroke="none" />
            <circle cx="16" cy="16" r="1.5" fill="currentColor" stroke="none" />
            <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
          </svg>
        {/if}
      </button>
    </div>
    <button
      type="button"
      on:click={lookupNation}
      disabled={loading}
      class="bg-gray-800 hover:bg-gray-900 dark:bg-gray-200 dark:hover:bg-gray-100 text-white dark:text-gray-900 font-bold py-2 px-6 rounded-full focus:outline-none transition shadow-md shrink-0 disabled:opacity-50 disabled:cursor-not-allowed min-w-[7.5rem]"
    >
      {loading ? "Searching..." : "Lookup"}
    </button>
  </div>
  {#if validationError}
    <p id="nation-name-error" role="alert" class="mt-1.5 text-xs text-red-600 dark:text-red-400">{validationError}</p>
  {/if}
</div>
