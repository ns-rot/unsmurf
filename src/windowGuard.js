// Shared window-swap guard for virtualized scrollers.
//
// Scrolling a windowed list is only continuous if the document height
// NEVER shrinks, not even for one painted frame. Browsers can paint a
// window shift's row removal and spacer resize in different frames, so
// the intermediate painted state can be shorter than steady (rows gone,
// spacer not yet grown). Near a scroll container's bottom that lowers
// max scrollTop mid-notch; the browser clamps scrollTop back up, the
// return swap after the clamp excursion recreates the transient, and
// the user is stuck at the end of the lazy slice (observed in Firefox
// APZ and Chrome; magnitude = the dropped rows' height).
//
// Pattern every virtualized scroller must follow:
//   1. Exact, invariant row heights (measure once, constants between
//      rebuilds) so steady-state total height never changes while
//      scrolling. No estimates, corrections, or settling.
//   2. overflow-anchor: none on the scroll container (html for the
//      page scroller) so the browser does not second-guess scrollTop.
//   3. Ratchet freeze at the edges: once the window touches the last
//      row, its start may only move DOWN (render more rows), never
//      back up, until the window leaves the edge. (CollapsibleTable
//      gets this from comparing against the current rendered start;
//      PuppetPopup tracks it explicitly.)
//   4. Two-phase shrink swaps (this module): when the rendered window
//      would shrink, first grow a tail spacer after the last content
//      by exactly the dropped height — every intermediate painted
//      height is then >= steady, so clamping can never bind — then
//      drop the rows and remove the spacer next frame. Growing the
//      window needs no phase: intermediates only grow.
//   5. Proof: drive the real UI in Chromium + Firefox (synthetic
//      scrollTop assignments do NOT reproduce compositor clamping;
//      use real wheel input to the container bottom and assert no
//      scrollTop decreases and constant scrollHeight).
//
// Usage: keep a state object from createWindowPhase(), call
// stepWindowPhase() whenever the target window changes, render
// [win.renderStart, win.renderEnd] with spacer heights from the same
// offsets, render a tail spacer of win.tailGuardH px after the last
// content, and when step returns needsPhase2, schedule
// applyWindowPhase2() on the next rAF (then re-render).

export function createWindowPhase() {
  return {
    renderStart: 0,
    renderEnd: -1,
    tailGuardH: 0,
    phase2Pending: false,
    lastRowCount: -1,
  };
}

// Advance the rendered window toward [targetStart, targetEnd].
// rowTops[i] is the prefix-sum top of row i; rowHeights[i] its height.
// Returns { needsPhase2: true, ts, te } when the caller must schedule
// applyWindowPhase2(win, ts, te) on the next animation frame, else null.
export function stepWindowPhase(win, targetStart, targetEnd, rowTops, rowHeights, allowPhase = true) {
  if (rowHeights.length !== win.lastRowCount) {
    win.lastRowCount = rowHeights.length;
    win.renderStart = targetStart;
    win.renderEnd = targetEnd;
    win.tailGuardH = 0;
    win.phase2Pending = false;
    return null;
  }
  if (win.renderEnd < 0) {
    win.renderStart = targetStart;
    win.renderEnd = targetEnd;
    return null;
  }
  if (!win.phase2Pending && allowPhase && (targetStart > win.renderStart || targetEnd < win.renderEnd)) {
    const dropTop = Math.max(0, (rowTops[targetStart] || 0) - (rowTops[win.renderStart] || 0));
    const dropBottom = Math.max(
      0,
      (rowTops[win.renderEnd] || 0) + (rowHeights[win.renderEnd] || 0) - ((rowTops[targetEnd] || 0) + (rowHeights[targetEnd] || 0))
    );
    win.tailGuardH = dropTop + dropBottom;
    win.phase2Pending = true;
    return { needsPhase2: true, ts: targetStart, te: targetEnd };
  }
  if (!win.phase2Pending || !allowPhase) {
    // Growing, or shrinking away from the bottom zone where clamping
    // cannot bind (programmatic seeks to mid-list land deterministically
    // only if swaps apply immediately, with no one-frame lag).
    win.renderStart = targetStart;
    win.renderEnd = targetEnd;
    win.tailGuardH = 0;
    win.phase2Pending = false;
  }
  return null;
}

export function applyWindowPhase2(win, ts, te) {
  win.renderStart = ts;
  win.renderEnd = te;
  win.tailGuardH = 0;
  win.phase2Pending = false;
}
