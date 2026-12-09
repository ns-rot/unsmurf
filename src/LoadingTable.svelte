<script>
  import Spinner from "./Spinner.svelte";

  export let title = "";
  export let content = "";
  // Reserve a realistic height so the loaded content doesn't pop the page
  // height when it swaps in (callers pass plot/table-sized values).
  export let minHeight = "";
</script>

<h2
  class="text-xl font-semibold font-sans mt-2 mb-2 text-gray-800 dark:text-gray-200"
>
  {title}
</h2>
<div
  class="loading-container w-full bg-white dark:bg-gray-800 rounded-xl p-6 flex items-center justify-center shadow-sm border border-gray-100 dark:border-gray-700"
  style={minHeight ? `min-height: ${minHeight}` : undefined}
  role="status"
  aria-live="polite"
  aria-busy="true"
>
  <div class="flex items-center space-x-3 text-gray-800 dark:text-gray-200">
    <Spinner />
    <span class="font-medium">{content}</span>
  </div>
</div>
