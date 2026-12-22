import { DITHER_CELL_CSS } from "./backdropRenderer.js";
import { themeStamp } from "./color.js";
import { BAYER_8 } from "./ditherMath.js";

// Dither-kit area fills for the widget charts and T3's own Usage chart. The
// SVG keeps the smooth path for hover math and as the no-canvas fallback; this
// paints the visible fill as square cells on the same pixel grid as the
// backdrop (whole device pixels, its cell size from the settings), with an
// ordered Bayer "fade": dense just under the line, dissolving toward the
// baseline over each area's own height.

/** Fill density at a depth through an area (0 = just under its line, 1 = baseline). */
export function ditherDensity(depth) {
  const d = Math.max(0, Math.min(1, depth));
  return 0.02 + 0.98 * (1 - d) ** 1.8;
}

/** Whether the ordered-dither cell at (col, row) is lit at a density 0..1. */
export const ditherOn = (col, row, density) => (BAYER_8[row & 7][col & 7] + 0.5) / 64 < density;

/**
 * The area's top edge (0..1 from the top) at x (0..1), or null outside the series,
 * for x that only grows (one column after another). Each call's segment is the first
 * from the start whose end is at or past x; every point before the last call's segment
 * ends before that x, so the search goes on from there instead of from the start.
 */
function edgeWalker(points) {
  let i = 1;
  return (x) => {
    if (points.length < 2 || x < points[0][0] || x > points.at(-1)[0]) return null;
    while (i < points.length - 1 && points[i][0] < x) i += 1;
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    return x1 === x0 ? y1 : y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
  };
}

/**
 * Cell map for a plot: for each cell, the series index that owns it and
 * whether it is that series' edge (the stepped line). Pure, for tests.
 * @param {{ cols: number, rows: number, series: { points: [number, number][], dashed?: boolean }[] }} grid
 * @returns {{ fill: Int16Array, edge: Int16Array }} -1 where empty
 */
export function ditherCells({ cols, rows, series }) {
  const fill = new Int16Array(cols * rows).fill(-1);
  const edge = new Int16Array(cols * rows).fill(-1);
  // Each row's density under an edge at `top`: the same for every column with that top.
  const densities = new Map();
  const densityUnder = (top) => {
    let d = densities.get(top);
    if (!d) {
      d = new Float64Array(Math.max(0, Math.ceil(rows)) || 0);
      for (let r = top + 1; r < rows; r += 1) d[r] = ditherDensity((r - top) / Math.max(1, rows - top));
      densities.set(top, d);
    }
    return d;
  };
  series.forEach((s, si) => {
    let prevTop = null;
    const edgeAt = edgeWalker(s.points);
    for (let c = 0; c < cols; c += 1) {
      const y = edgeAt((c + 0.5) / cols);
      if (y === null) {
        prevTop = null;
        continue;
      }
      const top = Math.max(0, Math.min(rows - 1, Math.floor(y * rows)));
      // A steep step fills the gap from the neighbouring column's edge, so the
      // line reads as one stepped stroke instead of loose dots.
      const from = prevTop === null ? top : Math.min(top, prevTop + (prevTop < top ? 1 : 0));
      const to = prevTop === null ? top : Math.max(top, prevTop - (prevTop > top ? 1 : 0));
      prevTop = top;
      const lineOn = !s.dashed || c % 3 !== 2;
      for (let r = from; r <= to && lineOn; r += 1) edge[r * cols + c] = si;
      // The series index shifts the Bayer phase so overlapping areas interleave.
      const density = densityUnder(top);
      for (let r = top + 1; r < rows; r += 1) {
        if (ditherOn(c + si * 4, r, density[r])) fill[r * cols + c] = si;
      }
    }
  });
  return { fill, edge };
}

/** The attribute a plot gets once its canvas has painted: CSS then hides the SVG's own fills. */
export const PAINTED_ATTR = "data-t3plus-painted";

/**
 * A canvas behind a plot's SVG. `series` points are fractions of the plot box.
 * The canvas's parent gets PAINTED_ATTR once it has painted. `cell`: the
 * backdrop's dither cell size in CSS px (settings composerGradient.ditherSize).
 * @param {Document} doc
 * @param {{ points: [number, number][], color: string, fillAlpha?: number, lineAlpha?: number, dashed?: boolean }[]} series
 */
export function createDitherCanvas(doc, series, { className = "t3plus-w-dither", cell: cellCss = DITHER_CELL_CSS.medium } = {}) {
  const win = doc.defaultView;
  const canvas = doc.createElement("canvas");
  canvas.className = className;
  canvas.setAttribute("aria-hidden", "true");
  let key = "";
  // Its size as its ResizeObserver last reported it: a check's paint (one that changes
  // nothing, mostly) reads no layout. Read from the canvas only until it has reported.
  let size = null;

  /** Draws the fill if anything it depends on changed (`cell`: a new cell size). */
  function paint({ cell: nextCell = cellCss } = {}) {
    cellCss = nextCell;
    if (!canvas.isConnected || !win) return false;
    const width = size?.width ?? canvas.clientWidth;
    const height = size?.height ?? canvas.clientHeight;
    if (!width || !height) return false;
    const dpr = win.devicePixelRatio || 1;
    const cell = Math.max(2, Math.round(cellCss * dpr)); // whole device px, same rule as the backdrop
    // The theme is part of the key: after a switch (dark to light at sunset) the old
    // colors stayed, a white Codex line on a white page. T3 changes themes on <html>.
    const next = [width, height, dpr, cell, themeStamp(doc.documentElement)].join();
    if (next === key) return true;
    const ctx = canvas.getContext?.("2d");
    if (!ctx) return false;
    key = next;
    // Colors may be CSS variables or color-mix(): let the browser resolve them.
    const colors = series.map((s) => {
      canvas.style.color = s.color;
      return win.getComputedStyle(canvas).color;
    });
    canvas.style.color = "";
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const cols = Math.ceil(canvas.width / cell);
    const rows = Math.ceil(canvas.height / cell);
    const { fill, edge } = ditherCells({ cols, rows, series });
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // The grid hangs from the baseline so the solid bottom row is always whole.
    const y0 = canvas.height - rows * cell;
    // Adjacent cells often share the same ink. Keep the canvas state until
    // it changes instead of reparsing a CSS color for every pixel.
    let ink = -1;
    let alpha = 1;
    for (let i = 0; i < fill.length; i += 1) {
      const si = edge[i] >= 0 ? edge[i] : fill[i];
      if (si < 0) continue;
      const s = series[si];
      const opacity = edge[i] >= 0 ? (s.lineAlpha ?? 1) : (s.fillAlpha ?? 0.7);
      if (alpha !== opacity) ctx.globalAlpha = alpha = opacity;
      if (ink !== si) {
        ink = si;
        ctx.fillStyle = colors[si];
      }
      // One rectangle for a solid run, stopping at gaps and line edges.
      const start = i;
      const col = start % cols;
      const end = start - col + cols;
      while (i + 1 < end && edge[i + 1] === edge[start] && (edge[start] >= 0 || fill[i + 1] === si)) i += 1;
      ctx.fillRect(col * cell, y0 + Math.floor(start / cols) * cell, (i - start + 1) * cell, cell);
    }
    ctx.globalAlpha = 1;
    // Hide the SVG's fills only when there is something to show instead. Not the
    // dithered glow's attribute: on <html> too, its every toggle restyled each <path>.
    canvas.parentElement?.toggleAttribute(PAINTED_ATTR, series.length > 0);
    return true;
  }

  const observer = win?.ResizeObserver
    ? new win.ResizeObserver((entries) => {
        const box = entries.at(-1).contentRect;
        size = { width: box.width, height: box.height };
        paint();
      })
    : null;
  observer?.observe(canvas);
  return {
    canvas,
    paint,
    /** New data for the same canvas (T3 re-rendered its chart); `options` as paint's. */
    setSeries(next, options) {
      series = next;
      key = "";
      return paint(options);
    },
    disconnect: () => observer?.disconnect(),
  };
}
