<script>
  import Spinner from "./Spinner.svelte";
  import { settingsStore } from "./settingsStore.js";

  export let label = "Loading…";
  export let aspect = "";

  $: systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  $: isDarkMode = $settingsStore.theme === "dark" || ($settingsStore.theme === "system" && systemDark);
  $: spinnerProps = isDarkMode
    ? { ringColor: "#374151", spinnerHeadColor: "#9ca3af", spinnerTailColor: "#6b7280" }
    : { ringColor: "#e5e7eb", spinnerHeadColor: "#6b7280", spinnerTailColor: "#d1d5db" };
</script>

<div
  class={`relative w-full rounded-lg bg-gray-100 dark:bg-gray-800/60 ${aspect}`}
  aria-busy="true"
  aria-live="polite"
>
  <div class="absolute inset-0 flex flex-col items-center justify-center gap-2 text-gray-500 dark:text-gray-400">
    <Spinner
      ringColor={spinnerProps.ringColor}
      spinnerHeadColor={spinnerProps.spinnerHeadColor}
      spinnerTailColor={spinnerProps.spinnerTailColor}
    />
    {#if label}
      <span class="text-xs font-medium">{label}</span>
    {/if}
  </div>
</div>
