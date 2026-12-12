import App from './App.svelte';
import { probeMakiEndpoints } from './makiEndpoint.js';

// Prime Maki mirror selection in the background on page load.
// Requests never wait for this; they just use the faster mirror once
// the probe lands.
void probeMakiEndpoints();

const app = new App({
	target: document.body,
	props: {
		name: 'world'
	}
});

export default app;
