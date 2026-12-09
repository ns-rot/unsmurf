<script context="module">
  let nextSpinnerId = 0;
</script>

<script>
  // Original brand swoosh spinner, slimmed down: unique gradient id per
  // instance (was a hard-coded id="a" duplicated by every copy on a page),
  // no random animation delay (instances spun out of phase), and
  // currentColor stops so it adapts to light/dark via text color instead
  // of JS theme plumbing at every call site.
  export let size = "w-6 h-6";
  const gradientId = `spinner-gradient-${++nextSpinnerId}`;
</script>

<svg
  aria-hidden="true"
  class="{size} animate-spin shrink-0"
  clip-rule="evenodd"
  fill-rule="evenodd"
  stroke-linejoin="round"
  stroke-miterlimit="2"
  viewBox="0 0 119 119"
  xmlns="http://www.w3.org/2000/svg"
>
  <defs>
    <linearGradient
      id={gradientId}
      gradientTransform="matrix(-227.325 -227.326 -227.326 227.325 277.325 236.998)"
      gradientUnits="userSpaceOnUse"
      x1="0"
      y1="0"
      x2="1"
      y2="0"
    >
      <stop offset="0" stop-color="currentColor" stop-opacity="0.15" />
      <stop offset="1" stop-color="currentColor" />
    </linearGradient>
  </defs>
  <path
    d="m1394.27 1733.6c-17.37.02-33.83 10.32-40.89 27.36-9.36 22.6 1.37 48.51 23.97 57.87s48.51-1.37 57.87-23.97c1.56-3.77 5.88-5.56 9.65-4 3.76 1.56 5.55 5.88 3.99 9.65v.01c-8.88 21.38-29.96 36.44-54.56 36.44-32.62 0-59.05-26.44-59.05-59.05s26.42-59.04 59.02-59.06z"
    fill="currentColor"
    fill-opacity="0.25"
    transform="translate(-1335.24 -1718.85)"
  />
  <path
    d="m50 9.672c125.548 0 227.325 101.777 227.325 227.326 0 15.694-12.722 28.416-28.415 28.416-15.694 0-28.416-12.722-28.416-12.722 0-80.351-76.333-145.489-170.494-145.489-22.599 0-40.919-18.32-40.919-40.918 0-22.599 18.32-40.919 40.919-40.919z"
    fill="url(#{gradientId})"
    transform="matrix(0 -.259782 -.259782 0 120.63 72.05)"
  />
</svg>
