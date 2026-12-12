// settingsUtils.js

import { get } from 'svelte/store';
import { settingsStore, useSettings } from './settingsStore.js';
import { createNaturalCompare, naturalCompare, classicNaturalCompare } from './contextAwareSort.js';
import { formatRelativeDuration } from './tradePlotUtils.js';


// Normalize names using constant time patterns
export function normalizeName(name) {
  if (!name) return name;

  const decimalPattern = /\d(?:[\d_-]*\d)?/g;
  const hexPattern = /^[0-9A-Fa-f]+$/;
  const romanPattern = /^[IVXLCDM]+$/i;

  const decimalMatches = [...name.matchAll(decimalPattern)];
  const decimalMatch = decimalMatches.reduce((l, m) => (m[0].length > (l?.length || 0) ? m[0] : l), null);

  const tokens = name.split(/[_\s-]/);
  let selectedMatch = null;

  tokens.forEach((token) => {
    if (hexPattern.test(token)) {
      if (!selectedMatch || (selectedMatch.type !== "decimal" && token.length > selectedMatch.value.length)) {
        selectedMatch = { type: "hex", value: token };
      }
    }
    if (romanPattern.test(token) && isValidRoman(token)) {
      if (!selectedMatch || (selectedMatch.type !== "decimal" && selectedMatch.type !== "hex")) {
        selectedMatch = { type: "roman", value: token };
      }
    }
  });

  if (decimalMatch && (!selectedMatch || decimalMatch.length >= selectedMatch.value.length)) {
    selectedMatch = { type: "decimal", value: decimalMatch };
  }

  if (selectedMatch) {
    const { type, value } = selectedMatch;
    if (type === "decimal") {
      return name.replace(value, value.replace(/\d/g, "@"));
    } else if (type === "hex") {
      return name.replace(value, value.replace(/[0-9A-Fa-f]/g, "@"));
    } else if (type === "roman") {
      return name.replace(value, "#");
    }
  }

  return name;
}

//Canonicalize the nation name
export function canonicalizeName(name) {
  return name.toLowerCase().trim()
    .replace(/\s+/g, "_")   // Collapse multiple spaces into a single underscore
    .replace(/_+/g, "_")   // Collapse multiple underscores into a single underscore
    .replace(/[^a-z0-9_-]/g, ""); // Remove any character not in A-Z, a-z, 0-9, _, or -
}

const romanValues = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };

function romanToNumber(s) {
  let total = 0, prev = 0;
  for (let i = s.length - 1; i >= 0; i--) {
    const curr = romanValues[s[i]];
    total += curr < prev ? -curr : curr;
    prev = curr;
  }
  return total;
}

// createNaturalCompare and naturalCompare are re-exported from contextAwareSort.js
export { createNaturalCompare, naturalCompare, classicNaturalCompare } from './contextAwareSort.js';

//Uncanonicalize the nation name
export function uncanonicalizeName(name) {
  return name.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

// Helper to validate Roman numerals
function isValidRoman(roman) {
  const romanRegex = /^(M{0,4}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3}))$/i;
  return romanRegex.test(roman);
}

/**
 * Format a display name: normalise separators, capitalise each word and escape
 * HTML. Actual line wrapping is decided per table column by CollapsibleTable,
 * which knows the rendered width; formatting here cannot know whether a word
 * fits on a line and pre-inserting soft hyphens would split words unnecessarily.
 *
 * @param {string} name - The name to format.
 * @returns {string} - The formatted name.
 */
const nameFormatCache = new Map();

export function formatNationName(name) {
  if (!name) return name;
  const cacheKey = String(name);
  const cached = nameFormatCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const htmlEscape = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };

  const styled = String(name)
    .replace(/_/g, " ")
    .split(/(?=[-\s])|(?<=[-\s])/g)
    .map((segment) => {
      if (segment === " " || segment === "-" || segment === "") return segment;
      return segment.charAt(0).toUpperCase() + segment.slice(1);
    })
    .join("")
    .replace(/[&<>"']/g, (ch) => htmlEscape[ch]);

  const result = `<span style="hyphens: manual; -webkit-hyphens: manual; hyphenate-character: '↵'; -webkit-hyphenate-character: '↵'; overflow-wrap: break-word;">${styled}</span>`;
  nameFormatCache.set(cacheKey, result);
  // Bound growth over a long session: evict oldest (insertion order).
  while (nameFormatCache.size > 8000) {
    nameFormatCache.delete(nameFormatCache.keys().next().value);
  }
  return result;
}

// Utility to format dates
export function formatDate(ts) {
  if (!ts) return { formatted: "", relative: "" };

  const now = new Date();
  const date = new Date(ts * 1000);

  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const yy = String(date.getFullYear()).slice(-2);
  const formatted = `${dd}/${mm}<wbr>/${yy}`;

  const relative = formatRelativeDuration(ts, now.getTime());

  return { formatted, relative };
}

// Utility to format prices
export function formatPrice(price) {
  if (typeof price !== 'number') return 'N/A';
  const [integer, decimal] = price.toFixed(2).split('.');
  if (decimal === '00') {
    return `<span class="whitespace-nowrap">${integer}-</span>`;
  }
  return `<span class="whitespace-nowrap">${integer}<span class="text-sm font-medium underline relative top-[-0.4em]">${decimal}</span></span>`;
}

// Plain-text price (no superscript-fraction HTML): for small badges and
// table cells where formatPrice's markup would overflow.
export function formatPricePlain(price) {
  if (typeof price !== 'number' || !Number.isFinite(price)) return 'N/A';
  return String(Number(price.toFixed(2)));
}

// Format large numbers into human-readable forms
export function formatLargeNumber(value) {
  if (value > 10000) {
    return `${Math.floor(value / 1000)}K`;
  } else if (value > 1000) {
    return `${(value / 1000).toFixed(1)}K`;
  }
  return value;
}
