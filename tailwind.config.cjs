/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: [
    './src/**/*.{html,js,svelte,ts}', // Include Svelte, JS, and TS files in src/
    './public/index.html',           // Include your HTML entry file
  ],
  safelist: [
    'max-w-[12ch]',
    'min-w-[3ch]', 'min-w-[6ch]', 'min-w-[7ch]',
    'bg-rarity-L1',
    'bg-rarity-L',
    'bg-rarity-E1',
    'bg-rarity-E',
    'bg-rarity-UR',
    'bg-rarity-R',
    'bg-rarity-U',
    'bg-rarity-C',
    'dark:bg-rarityDark-L1',
    'dark:bg-rarityDark-L',
    'dark:bg-rarityDark-E1',
    'dark:bg-rarityDark-E',
    'dark:bg-rarityDark-UR',
    'dark:bg-rarityDark-R',
    'dark:bg-rarityDark-U',
    'dark:bg-rarityDark-C',
    'bg-rarityMidnight-L1',
    'bg-rarityMidnight-L',
    'bg-rarityMidnight-E1',
    'bg-rarityMidnight-E',
    'bg-rarityMidnight-UR',
    'bg-rarityMidnight-R',
    'bg-rarityMidnight-U',
    'bg-rarityMidnight-C',
    // Season chip fills / switcher top rules. Values derive from Nagi's
    // --season-* hues (lightened for black-ink contrast; see colors.season
    // below), the same source as SEASON_COLORS in tradePlotUtils.js.
    'bg-season-1',
    'bg-season-2',
    'bg-season-3',
    'bg-season-4',
    'bg-season-5',
    'border-season-1',
    'border-season-2',
    'border-season-3',
    'border-season-4',
    'border-season-5',
    'text-center',
    'text-right',
    'font-sans',
    'font-unsmurf',
    'animate-spin',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Vend Sans"', '"UnsmurfIcons"', 'sans-serif'], // Default for all text
        head: ['"Fredoka"', '"UnsmurfIcons"', 'sans-serif'],      // For headings
      },
      colors: {
        rarity: {
          L: '#FEF08A',
          E1: '#FECACA',
          E: '#FED7AA',
          UR: '#E9D5FF',
          R: '#BFDBFE',
          U: '#A7F3D0',
          C: '#E5E7EB',
        },
        rarityDark: {
          L: '#615f0a',
          E1: '#550e0e',
          E: '#57210f',
          UR: '#452061',
          R: '#10255f',
          U: '#0a4939',
          C: '#303641',
        },
        rarityMidnight: {
          L: '#FACC15',
          E1: '#FF4D4D',
          E: '#FF8C1A',
          UR: '#B366FF',
          R: '#3399FF',
          U: '#00E676',
          C: '#D1D5DB',
        },
        // Season accents, derived from Nagi's --season-1..5 hues (see
        // safelist note). Lightened from Nagi's exact values so the chip's
        // black numeral reaches ≥10:1 contrast on every fill (Nagi's own
        // values give only 5.2–9.0:1, which still reads muddy behind a
        // small glyph on saturated fills); hues are unchanged. Used ONLY
        // for the season chip / switcher rule; rarity keeps the rarity*
        // palettes above so the two encodings stay distinguishable by
        // shape as well as colour.
        season: {
          1: '#DEA5A5',
          2: '#92B8D9',
          3: '#C6B272',
          4: '#6DC67A',
          5: '#C4A9DD',
        },
        hyphens: {
          none: 'none',
          manual: 'manual',
          auto: 'auto',
        },
        button: {
          DEFAULT: '#007BFF',
          hover: '#0056b3',
          active: '#004085',
          disabled: '#cccccc',
          disabledText: '#666666',
        },
      },
      backgroundImage: {
        'rarity-L1': 'linear-gradient(135deg, #FECACA 0%, #FED7AA 14%, #FEF08A 28%, #A7F3D0 42%, #BFDBFE 56%, #DDD6FE 70%, #FBCFE8 84%)',
        'rarityDark-L1': 'linear-gradient(135deg, #550e0e 0%, #57210f 14%, #615f0a 28%, #0a4939 42%, #10255f 56%, #452061 70%, #5e0e19ff 84%)',
        'rarityMidnight-L1': 'linear-gradient(135deg, #FF4D4D 0%, #FF8C1A 14%, #FACC15 28%, #00E676 42%, #3399FF 56%, #B366FF 70%, #FF99CC 84%)',
      },
      boxShadow: {
        button: '0px 2px 5px rgba(0, 0, 0, 0.1)',
        buttonHover: '0px 4px 10px rgba(0, 0, 0, 0.2)',
        buttonActive: '0px 1px 3px rgba(0, 0, 0, 0.2)',
      },
      spacing: {
        25: '6.25rem', // For button height/width
      },
      borderRadius: {
        lg: '15px', // Match rounded button corners
      },
      fontSize: {
        '11pt': '11pt', // Custom font size
        sm: ['0.8rem', { lineHeight: '1rem' }], // For entry count
      },
    },
  },
  plugins: [
    function ({ addComponents, addVariant }) {
      addVariant('midnight', '.midnight &'); // Enables 'midnight:bg-black' etc.
      addComponents({
        '.font-sans': {
          fontFeatureSettings: '"liga" 1, "dlig" 1',
        }
      });
    },
  ],
};
