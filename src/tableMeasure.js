// Canvas text measurement for table column sizing + font loading.
//
// Row heights are NOT predicted here: they are measured exactly by
// rendering rows in a hidden clone table (see CollapsibleTable). This
// module only provides natural widths for `nowrap` columns (price/date)
// and word-wrap decisions in wrapRow, plus font preloading so glyph
// subsets cannot swap in mid-scroll and change wrapping.
export const TABLE_FONT = '16px "Vend Sans", "UnsmurfIcons", sans-serif';
export const TABLE_FONT_SMALL = '13px "Vend Sans", "UnsmurfIcons", sans-serif';

const widthCache = new Map();
let measureCtx = null;

function getMeasureCtx() {
  if (!measureCtx && typeof document !== "undefined") {
    measureCtx = document.createElement("canvas").getContext("2d");
  }
  return measureCtx;
}

export function naturalWidth(text, font = TABLE_FONT) {
  const value = text ?? "";
  const key = font + "\u0000" + value;
  let w = widthCache.get(key);
  if (w === undefined) {
    const ctx = getMeasureCtx();
    if (!ctx) return value.length * 8;
    ctx.font = font;
    w = ctx.measureText(value).width;
    widthCache.set(key, w);
  }
  return w;
}

/**
 * Make sure the table fonts are measured only after Vend Sans is available.
 * Firefox rejects `rem` font strings in canvas, so these are px on purpose.
 */
export async function loadTableFonts(sampleText = "Aa0") {
  if (typeof document === "undefined" || !document.fonts) return;
  try {
    await Promise.all([
      document.fonts.load(TABLE_FONT, sampleText),
      document.fonts.load(TABLE_FONT_SMALL, sampleText),
      // The CTE marker is a private-use glyph from the icon font; load it
      // explicitly so canvas measurement does not use a fallback box.
      document.fonts.load(TABLE_FONT, "\uE000"),
      document.fonts.load(TABLE_FONT_SMALL, "\uE000"),
    ]);
    await document.fonts.ready;
  } catch {
    // Canvas measurement still works with the fallback font.
  }
}

let tableFontsPromise = null;

/**
 * Share font loading across all tables, extending it with each caller's
 * sample: the first table to mount must not be the only one whose glyphs
 * get preloaded, or later tables' accented characters would swap in
 * mid-scroll (changing wraps and row heights after measurement).
 */
export function ensureTableFonts(sampleText = "Aa0") {
  const next = (tableFontsPromise ?? Promise.resolve()).then(() => loadTableFonts(sampleText));
  tableFontsPromise = next.catch(() => {});
  return next;
}
