<script>
  import { onDestroy, onMount } from "svelte";
  import { uncanonicalizeName } from "./settingsUtils.js";
  import { settingsStore } from "./settingsStore.js";
  import { isNationCurrent } from "./sheetFetch.js";
  import { optimizeChordOrder } from "./tradePlotUtils.js";

  export let flow = null; // result of buildGiftFlow()
  export let globalSearch = "";
  // When false, self (within-group) flows are excluded from the geometry and
  // the ring renormalises on external flows only.
  export let includeSelf = true;
  // Heading shown above the diagram (e.g. "Gift Flows", "Trade Flows").
  export let title = "Gift Flows";
  // "gifts" | "trades" — only affects wording.
  export let mode = "gifts";

  // Rank-assigned categorical palette (10 = MAX_NODES). Two lightness tiers keep
  // every pair distinguishable under protan/deuteran/tritan simulation (worst
  // pair ΔE ≈ 18–21) while staying ≥ ~2.8:1 on both card backgrounds. Labels use
  // neutral ink with a colour swatch, so text contrast never depends on these.
  const PALETTE = [
    "#D87845", "#BE78D1", "#2F97EA", "#407A1F", "#1E8095",
    "#905C7B", "#8A87E8", "#86681B", "#E5689D", "#197C4B",
  ];
  const MAX_NODES = 10;

  // Desktop reserves side columns for labels; mobile gives the ring nearly the
  // full width and moves the full labels into a key below it.
  let W = 1080;
  let CX = W / 2;
  let H = 640;
  let CY = H / 2;
  let R_RIB = 236; // ribbons end here
  let R_RING0 = 239; // player arc inner edge
  let R_RING1 = 254; // player arc outer edge
  let R_LABEL = 270; // label anchor radius
  // Minimum clearances in viewBox arc-length units (converted to radians
  // at R_RIB in buildModel). Minimising total gap subject to the arcs not
  // touching puts the optimum on the constraint boundary, i.e. exactly
  // these minima: ~5× the widest stroke, plus anti-aliasing room.
  const MIN_GAP_ARC = 6; // between groups
  const MIN_HALF_GAP_ARC = 3; // between a group's sent and received halves
  const LABEL_FONT = 14; // base label size in viewBox units
  let LABEL_ROOM = CX - R_LABEL - 18; // room for a full label in either side column
  const LIST_MAX = 6;

  // Per-instance prefix so the two diagrams on the page don't share <defs> ids.
  const uid = "gf" + Math.random().toString(36).slice(2, 8);

  // A "group" is one player: all nations sharing a puppetmaster (or similar
  // name). Flows inside a group are a player moving cards between their own
  // nations, so user-facing text talks about players and self-transfers.
  $: words =
    mode === "trades"
      ? {
          to: "Sold to players", from: "Bought from players", one: "trade", many: "trades",
          empty: "No paid trades in this range.",
        }
      : {
          to: "Gifted to players", from: "Gifted by players", one: "gift", many: "gifts",
          empty: "No gifts in this range.",
        };

  let hoverNode = null; // index into model.nodes
  let hoverRibbon = null; // ribbon object
  let wrapW = 0;
  let wrapH = 0;
  let tipH = 0;
  let px = 0;
  let py = 0;
  let compact = typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches;
  let compactQuery = null;
  let compactListener = null;

  onMount(() => {
    compactQuery = window.matchMedia("(max-width: 639px)");
    compact = compactQuery.matches;
    compactListener = (event) => { compact = event.matches; };
    compactQuery.addEventListener("change", compactListener);
  });

  onDestroy(() => {
    if (compactQuery && compactListener) compactQuery.removeEventListener("change", compactListener);
  });

  // On mobile the labels move below the diagram, freeing the ring to grow.
  $: W = compact ? 720 : 1080;
  $: CX = W / 2;
  $: R_RIB = compact ? 292 : 236;
  $: R_RING0 = R_RIB + 3;
  $: R_RING1 = R_RIB + 18;
  $: R_LABEL = R_RING1 + 18;
  $: H = compact ? 720 : R_LABEL * 2 + 36;
  $: CY = H / 2;
  $: LABEL_ROOM = Math.max(0, CX - R_LABEL - 18);
  $: showCteMark = !!$settingsStore?.showCTE && $settingsStore?.section === "puppets";

  const f2 = (p) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`;

  // angle 0 = top, increasing clockwise (screen coords, y down)
  function polar(angle, radius) {
    return { x: CX + radius * Math.sin(angle), y: CY - radius * Math.cos(angle) };
  }

  // Filled annular sector between radii r0 < r1, clockwise from a0 to a1.
  function sectorPath(a0, a1, r0, r1) {
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return (
      `M ${f2(polar(a0, r1))} A ${r1} ${r1} 0 ${large} 1 ${f2(polar(a1, r1))} ` +
      `L ${f2(polar(a1, r0))} A ${r0} ${r0} 0 ${large} 0 ${f2(polar(a0, r0))} Z`
    );
  }

  // Standard d3-chord ribbon: source arc s0→s1, quadratic through the centre
  // to t0, target arc t0→t1, quadratic back to s0. The long edges join
  // s1↔t0 and t1↔s0 so the band never twists over itself.
  function ribbonPath(r) {
    const R = R_RIB;
    const largeS = r.sa1 - r.sa0 > Math.PI ? 1 : 0;
    const largeT = r.ta1 - r.ta0 > Math.PI ? 1 : 0;
    const c = `${CX} ${CY}`;
    return (
      `M ${f2(polar(r.sa0, R))} ` +
      `A ${R} ${R} 0 ${largeS} 1 ${f2(polar(r.sa1, R))} ` +
      `Q ${c} ${f2(polar(r.ta0, R))} ` +
      `A ${R} ${R} 0 ${largeT} 1 ${f2(polar(r.ta1, R))} ` +
      `Q ${c} ${f2(polar(r.sa0, R))} Z`
    );
  }

  // Within-group flow: a filled petal spanning the group's sent→received
  // seam, bulging inward. Like every other flow in a chord diagram it
  // fills the interior — a dominant self-trader should look mostly filled,
  // not hollow. It is drawn *behind* the between-player ribbons, so small
  // traders' flows render on top instead of being masked. `within` is
  // drawn largest-span first, so contained petals nest cleanly on top.
  function selfPetal(r) {
    const span = r.ta1 - r.sa0;
    const large = span > Math.PI ? 1 : 0;
    // Arch shape: quadratic (same curve family as the between-player
    // ribbons). Tested in situ against the old centre-pinched cubic
    // (pointed apex, large empty wedge) and a correctly-oriented sampled
    // catenary of equal sagitta (deflection maximal at the apex, zero at
    // the ends — an earlier draft inverted that profile and bowed the
    // wrong way); the corrected catenary rendered essentially identically,
    // so the native single-segment quadratic is kept.
    const p0 = polar(r.sa0, R_RIB);
    const p1 = polar(r.ta1, R_RIB);
    // Apex radius blends between the centre-control depth (d/2, too deep
    // for small spans — it crosses the node's own between-ribbons) and
    // the sagitta depth ((R−18)·cos(span/2), too shallow — a thin sliver
    // that undersells the count). The blend keeps small self-petals as
    // clearly visible seam lenses while clearing adjacent ribbons.
    // Wide spans (> π) scale taller: the control point
    // overshoots past the centre, opposite the chord midpoint, by a
    // factor growing with span — apex radius drops from d/2 toward d/5 —
    // so the arch clears the tips of the smaller spans it contains.
    // (Quadratic apex = midpoint of chord-midpoint and control point,
    // hence control magnitude = 2ρ − d along the chord-midpoint direction.)
    const mRelX = (p0.x + p1.x) / 2 - CX;
    const mRelY = (p0.y + p1.y) / 2 - CY;
    const dMid = Math.hypot(mRelX, mRelY);
    let ctrlX = CX;
    let ctrlY = CY;
    let apexR = 0;
    if (dMid > 1e-6) {
      let rho;
      if (span <= Math.PI) {
        const rhoDeep = dMid / 2;
        const rhoShallow = (R_RIB - 18) * Math.cos(span / 2);
        rho = rhoDeep + 0.55 * (rhoShallow - rhoDeep);
      } else {
        const over = Math.min(0.6, ((span - Math.PI) / Math.PI) * 0.6);
        rho = ((1 - over) / 2) * dMid;
      }
      const cMag = 2 * rho - dMid;
      ctrlX = CX + (cMag / dMid) * mRelX;
      ctrlY = CY + (cMag / dMid) * mRelY;
      apexR = rho;
    }
    const path =
      `M ${f2(p0)} ` +
      `A ${R_RIB} ${R_RIB} 0 ${large} 1 ${f2(p1)} ` +
      `Q ${ctrlX.toFixed(2)} ${ctrlY.toFixed(2)} ${f2(p0)} Z`;
    const lp = polar((r.sa0 + r.ta1) / 2, (R_RIB + apexR) / 2);
    return { path, lx: lp.x, ly: lp.y, roomy: R_RIB * span > 16 && R_RIB - apexR > 26 };
  }

  function wrapName(name, maxChars) {
    const text = uncanonicalizeName(name);
    const lines = [];
    let line = "";
    for (const word of text.split(/\s+/)) {
      if (line && line.length + 1 + word.length <= maxChars) {
        line += ` ${word}`;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (let i = 0; i < word.length; i += maxChars) {
        const part = word.slice(i, i + maxChars);
        if (i + maxChars < word.length) lines.push(part);
        else line = part;
      }
    }
    if (line || lines.length === 0) lines.push(line);
    return lines;
  }

  // Horizontal labels outside the ring, split into left/right columns and
  // pushed apart vertically so they never overlap; a leader line ties each
  // label back to its arc.
  function layoutLabels(nodes, lines, fontSize) {
    const items = nodes.map((nd, k) => {
      // Normalise: the ring may be rotated, so midpoints can exceed 2π.
      const midRaw = (nd.startSent + nd.endRecv) / 2;
      const midNorm = ((midRaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const right = midNorm <= Math.PI; // sin(mid) >= 0 on [0, π]
      // Leader attachment: relax the midpoint rule. Attach at the point
      // of the arc closest to the horizontal diameter on the label's
      // side (π/2 right, 3π/2 left), inset from the arc ends so the line
      // still lands inside the sector. The radial leg then meets the
      // horizontal leg at the elbow with the least diagonal sprawl —
      // horizontal-first leaders instead of crab-leg diagonals. The
      // label's ideal height follows the attachment point, keeping the
      // horizontal leg horizontal before push-apart spacing.
      const len = nd.endRecv - nd.startSent;
      const desiredBase = right ? Math.PI / 2 : (3 * Math.PI) / 2;
      const desired = desiredBase + Math.round((midRaw - desiredBase) / (Math.PI * 2)) * Math.PI * 2;
      const inset = Math.min(0.06, len * 0.18);
      const attach =
        len > inset * 2
          ? Math.min(Math.max(desired, nd.startSent + inset), nd.endRecv - inset)
          : midRaw;
      const height = Math.max(1, lines[k]?.length || 1) * fontSize * 1.16;
      // Reachable label-centre heights for a perfectly flat leader: the
      // horizontal line at that height must intersect this node's arc.
      const R0 = R_RING1 + 2;
      let cosMin = Math.min(Math.cos(nd.startSent), Math.cos(nd.endRecv));
      let cosMax = Math.max(Math.cos(nd.startSent), Math.cos(nd.endRecv));
      for (let m = Math.ceil(nd.startSent / Math.PI); m <= Math.floor(nd.endRecv / Math.PI); m++) {
        cosMin = Math.min(cosMin, Math.cos(m * Math.PI));
        cosMax = Math.max(cosMax, Math.cos(m * Math.PI));
      }
      const yLo = CY - R0 * cosMax;
      const yHi = CY - R0 * cosMin;
      return { k, mid: attach, right, y: CY - R_LABEL * Math.cos(attach), height, a0: nd.startSent, a1: nd.endRecv, yLo, yHi };
    });
    const minY = CY - R_RING1;
    const maxY = CY + R_RING1;
    // Relaxed packing: a comfortable minimum gap rather than packing
    // labels tight against each other — columns are rarely full, and
    // breathing room lets straight leaders fan cleanly (below).
    const gap = fontSize * 0.28;
    for (const side of [true, false]) {
      const col = items.filter((it) => it.right === side).sort((a, b) => a.y - b.y);
      for (let i = 0; i < col.length; i++) {
        const item = col[i];
        const prev = col[i - 1];
        item.y = Math.max(item.y, minY + item.height / 2, prev ? prev.y + prev.height / 2 + gap + item.height / 2 : -Infinity);
      }
      for (let i = col.length - 1; i >= 0; i--) {
        const item = col[i];
        const next = col[i + 1];
        item.y = Math.min(item.y, maxY - item.height / 2, next ? next.y - next.height / 2 - gap - item.height / 2 : Infinity);
      }
      // Flat-leader repair: if push-apart moved a label outside its arc's
      // reachable height range, clamp it back into range — but only when
      // neighbour gaps still hold, so labels never overlap for this.
      for (let i = 0; i < col.length; i++) {
        const item = col[i];
        if (item.y < item.yLo || item.y > item.yHi) {
          const cy = Math.min(Math.max(item.y, item.yLo), item.yHi);
          const prev = col[i - 1];
          const next = col[i + 1];
          const okPrev = !prev || cy - prev.y >= (prev.height + item.height) / 2 + gap;
          const okNext = !next || next.y - cy >= (item.height + next.height) / 2 + gap;
          if (okPrev && okNext) item.y = cy;
        }
      }
    }
    return items.map((it) => {
      // Reserve room between the text and the ring for the colour swatch
      // (swatch + gap + leader margin) so wrapped text never runs under it.
      const sw = fontSize * 0.9;
      const gap = fontSize * 0.45;
      const reserve = sw + gap + 7;
      const textRoom = Math.max(0, LABEL_ROOM - reserve);
      const x = it.right ? W - 12 - textRoom : 12 + textRoom;
      const swX = it.right ? x - gap - sw : x + gap;
      const from = polar(it.mid, R_RING1 + 2);
      const to = { x: it.right ? swX - 7 : swX + sw + 7, y: it.y };
      // Elbow sits on the label's height line: the arc-side leg may run
      // diagonally (radially out from the sector), but the leg that
      // attaches to the text is always perfectly horizontal.
      const elbow = { x: polar(it.mid, R_LABEL + 8).x, y: to.y };
      // Perfectly flat leader when possible: intersect the label's
      // horizontal line (y = it.y) with the ring's outer edge and start
      // there — if that point falls inside this node's arc (the usual
      // case after push-apart), the whole leader is one horizontal
      // segment. Otherwise fall back to the radial-then-horizontal elbow
      // at the relaxed attachment angle.
      let line;
      {
        const R0 = R_RING1 + 2;
        const dy = it.y - CY;
        if (Math.abs(dy) <= R0) {
          const dxSide = Math.sqrt(R0 * R0 - dy * dy) * (it.right ? 1 : -1);
          const px = CX + dxSide;
          let theta = Math.atan2(dxSide, CY - it.y);
          if (theta < 0) theta += Math.PI * 2;
          const midRaw = (it.a0 + it.a1) / 2;
          theta += Math.round((midRaw - theta) / (Math.PI * 2)) * Math.PI * 2;
          if (theta >= it.a0 && theta <= it.a1) {
            line = `M ${px.toFixed(2)} ${it.y.toFixed(2)} L ${f2(to)}`;
          }
        }
        line ??= `M ${f2(from)} L ${f2(elbow)} L ${f2(to)}`;
      }
      return {
        x,
        y: it.y,
        anchor: it.right ? "start" : "end",
        line,
        swX,
        swY: it.y - sw / 2,
        swSize: sw,
      };
    });
  }

  $: model = buildModel(flow, includeSelf, compact, showCteMark);
  $: totals = headerTotals(flow);
  $: if (model && hoverNode != null && hoverNode >= model.nodes.length) hoverNode = null;
  $: if (model == null) { hoverNode = null; hoverRibbon = null; }

  function headerTotals(f) {
    if (!f) return null;
    const intra = f.intraTotal ?? 0;
    return { intra, inter: Math.max(0, (f.totals?.total ?? 0) - intra) };
  }

  function buildModel(f, withSelf, _compact, markCte) {
    if (!f || !Array.isArray(f.groups) || f.groups.length === 0) return null;
    const sourceGroups = f.groups;
    const n = sourceGroups.length;
    // Volume per group from the sparse edge list in O(E). (The previous
    // dense-matrix version was O(n^2) in both time and memory — for a
    // giant with tens of thousands of distinct partners that is billions
    // of operations before the chart collapses to MAX_NODES anyway.)
    const groupIndex = new Map(sourceGroups.map((g, i) => [g, i]));
    const volume = new Array(n).fill(0);
    for (const edge of f.edges || []) {
      const i = groupIndex.get(edge.from);
      const j = groupIndex.get(edge.to);
      if (i == null || j == null) continue;
      if (i === j) {
        if (withSelf) volume[i] += 2 * edge.count;
      } else {
        volume[i] += edge.count;
        volume[j] += edge.count;
      }
    }

    const ranked = sourceGroups
      .map((_, i) => [volume[i], i])
      .filter(([v]) => v > 0)
      .sort((a, b) => b[0] - a[0])
      .map(([, i]) => i);
    const hasOthers = ranked.length > MAX_NODES;
    const individualCount = hasOthers ? MAX_NODES - 1 : MAX_NODES;
    const buckets = ranked.slice(0, individualCount).map((i) => ({ label: sourceGroups[i], members: [i] }));
    if (hasOthers) buckets.push({ label: "Others", members: ranked.slice(individualCount), isOthers: true });

    // Collapse the lower-ranked players into one visual node while retaining
    // the distinction between transfers among those players and own-nation transfers.
    const groups = buckets.map((b) => b.label);
    const matrix = buckets.map(() => new Array(buckets.length).fill(0));
    const ownCounts = buckets.map(() => 0);
    const collapsedCounts = buckets.map(() => 0);
    const sourceToBucket = new Map();
    buckets.forEach((bucket, bi) => {
      for (const gi of bucket.members) {
        sourceToBucket.set(gi, bi);
      }
    });
    // Collapse via the sparse edge list in O(E) instead of an n^2 pair loop.
    // Edges touching unranked groups (volume 0 — e.g. self-only when
    // withSelf is false) are skipped, matching the previous behavior.
    for (const edge of f.edges || []) {
      const gi = groupIndex.get(edge.from);
      const gj = groupIndex.get(edge.to);
      if (gi == null || gj == null) continue;
      const bi = sourceToBucket.get(gi);
      const bj = sourceToBucket.get(gj);
      if (bi == null || bj == null) continue;
      matrix[bi][bj] += edge.count;
      if (gi === gj) ownCounts[bi] += edge.count;
      else if (bi === bj) collapsedCounts[bi] += edge.count;
    }
    const eff = (gi, gj) => {
      if (gi !== gj) return matrix[gi][gj];
      return collapsedCounts[gi] + (withSelf ? ownCounts[gi] : 0);
    };

    let order = buckets.map((_, i) => i);

    // Renormalise on the displayed matrix so each width matches a drawn flow.
    const subSent = (gi, ord) => ord.reduce((s, gj) => s + eff(gi, gj), 0);
    const subRecv = (gj, ord) => ord.reduce((s, gi) => s + eff(gi, gj), 0);
    order = order.filter((gi) => subSent(gi, order) + subRecv(gi, order) > 0);
    if (order.length < 1) return null;

    // Order nodes around the ring to minimise ribbon crossings/length:
    // hill-climb swaps/relocations on the weighted circular-arrangement
    // cost (largest node kept first), then rotate the whole ring below
    // so arc midpoints sit near the left/right diameter for short leaders.
    order = optimizeChordOrder(order, (a, b) => (a === b ? 0 : eff(a, b) + eff(b, a)));

    const giToIdx = new Map(order.map((gi, k) => [gi, k]));
    const count = order.length;
    const sent = order.map((gi) => subSent(gi, order));
    const recv = order.map((gi) => subRecv(gi, order));
    const weightTotal = sent.reduce((a, b) => a + b, 0) + recv.reduce((a, b) => a + b, 0) || 1;
    // Gaps at their minimum-clearance optimum (see MIN_GAP_ARC): constant
    // arc length at the ribbon radius, not a fixed angle that would waste
    // proportionally more circle on small diagrams / the larger mobile ring.
    const gap = MIN_GAP_ARC / R_RIB;
    const halfGap = MIN_HALF_GAP_ARC / R_RIB;
    const usable = Math.PI * 2 - (gap + halfGap) * count;
    const unit = usable / weightTotal; // radians per transfer, identical at both ends

    // Unrotated spans and arc midpoints (for the rotation optimum below).
    const spans = order.map((_, k) => {
      const wSent = sent[k] * unit;
      const wRecv = recv[k] * unit;
      const hg = sent[k] && recv[k] ? halfGap : 0;
      return { wSent, wRecv, hg, total: wSent + hg + wRecv };
    });
    const mids0 = [];
    {
      let acc = 0;
      for (const s of spans) {
        mids0.push(acc + s.total / 2);
        acc += s.total + gap + (s.hg ? 0 : halfGap);
      }
    }

    // Rotation optimum: a node's leader runs radially out, then
    // horizontally to its side column, so (up to constants) its length is
    // C − (R_LABEL+8)·|sin(mid)| — the horizontal leg shrinks as the arc
    // midpoint approaches the left/right diameter. Rotating the whole ring
    // by φ therefore minimises total leader length exactly when it
    // maximises Σ|sin(mid_k + φ)|. One-dimensional periodic maximisation:
    // fine grid + local refinement (≤10 nodes, negligible cost). Skipped
    // on compact layouts, where labels live in a key below the ring.
    let phase = 0;
    if (!_compact && count > 1) {
      const score = (phi) => mids0.reduce((s, m) => s + Math.abs(Math.sin(m + phi)), 0);
      const STEPS = 2880;
      let best = -Infinity;
      for (let i = 0; i < STEPS; i++) {
        const phi = (i / STEPS) * Math.PI * 2;
        const sc = score(phi);
        if (sc > best + 1e-12) { best = sc; phase = phi; }
      }
      let step = (Math.PI * 2) / STEPS;
      for (let iter = 0; iter < 28; iter++) {
        let improved = false;
        for (const cand of [phase - step / 2, phase + step / 2]) {
          const sc = score(cand);
          if (sc > best + 1e-12) { best = sc; phase = cand; improved = true; }
        }
        if (!improved) step /= 2;
      }
      phase = ((phase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    }

    const nodes = [];
    let cursor = phase;
    for (let k = 0; k < count; k++) {
      const gi = order[k];
      const s = spans[k];
      const startSent = cursor;
      const endSent = startSent + s.wSent;
      const startRecv = endSent + s.hg;
      const endRecv = startRecv + s.wRecv;
      nodes.push({
        gi, label: groups[gi], isOthers: buckets[gi].isOthers,
        isCte: markCte && !buckets[gi].isOthers && !isNationCurrent(groups[gi]),
        color: PALETTE[k % PALETTE.length],
        startSent, endSent, startRecv, endRecv, sent: sent[k], recv: recv[k],
      });
      cursor = endRecv + gap + (s.hg ? 0 : halfGap);
    }

    const ribbons = [];
    for (const gi of order) for (const gj of order) {
      const c = eff(gi, gj);
      if (c > 0) ribbons.push({
        gi, gj, count: c, self: gi === gj, key: `${gi}-${gj}`,
        ownCount: gi === gj && withSelf ? ownCounts[gi] : 0,
        collapsedCount: gi === gj ? collapsedCounts[gi] : 0,
        isOthers: gi === gj && buckets[gi].isOthers,
      });
    }
    if (ribbons.length === 0) return null;

    // Allocate each ribbon inside its source's sent half and target's received
    // half. Partners are ordered by clockwise distance (farthest first) so the
    // ribbon to the nearest clockwise neighbour sits at the clockwise end —
    // this keeps ribbons from one group fanning out without crossing.
    // The self petal sits at the seam: end of sent / start of received.
    const sentEntries = nodes.map(() => []);
    const recvEntries = nodes.map(() => []);
    for (const r of ribbons) {
      if (r.self) continue;
      const s = giToIdx.get(r.gi);
      const t = giToIdx.get(r.gj);
      sentEntries[s].push({ r, off: (t - s + count) % count });
      recvEntries[t].push({ r, off: (s - t + count) % count });
    }

    const layOut = (entries, start, a0, a1) => {
      entries.sort((a, b) => b.off - a.off);
      let cur = start;
      for (const e of entries) {
        e.r[a0] = cur;
        cur += unit * e.r.count;
        e.r[a1] = cur;
      }
    };

    for (let k = 0; k < count; k++) {
      const node = nodes[k];
      const self = ribbons.find((x) => x.self && giToIdx.get(x.gi) === k) || null;
      const selfSpan = self ? unit * self.count : 0;
      layOut(sentEntries[k], node.startSent, "sa0", "sa1");
      layOut(recvEntries[k], node.startRecv + selfSpan, "ta0", "ta1");
      if (self) {
        self.sa0 = node.endSent - selfSpan;
        self.sa1 = node.endSent;
        self.ta0 = node.startRecv;
        self.ta1 = node.startRecv + selfSpan;
      }
    }

    for (const r of ribbons) {
      const from = nodes[giToIdx.get(r.gi)];
      const to = nodes[giToIdx.get(r.gj)];
      r.colorFrom = from.color;
      r.colorTo = to.color;
      r.fromLabel = from.label;
      r.toLabel = to.label;
      r.reverse = r.self ? 0 : matrix[r.gj][r.gi];
      const s = polar((r.sa0 + r.sa1) / 2, R_RIB);
      const t = polar((r.ta0 + r.ta1) / 2, R_RIB);
      r.grad = { x1: s.x, y1: s.y, x2: t.x, y2: t.y };
      if (!r.self) r.path = ribbonPath(r);
      else r.petal = selfPetal(r);
    }

    // Big ribbons first so small ones stay on top and remain hoverable.
    // Petals likewise draw largest-span first (deepest arch behind), so a
    // contained smaller petal renders cleanly on top of its container.
    const between = ribbons.filter((r) => !r.self).sort((a, b) => b.count - a.count);
    const within = ribbons
      .filter((r) => r.self)
      .sort((a, b) => (b.ta1 - b.sa0) - (a.ta1 - a.sa0));

    return { nodes, between, within, groups, matrix, ownCounts, collapsedCounts, hasOthers };
  }

  // Grow labels at narrow widths and wrap them to the available side columns.
  $: labelFont = compact || wrapW <= 0
    ? LABEL_FONT
    : Math.min(26, Math.max(LABEL_FONT, (12 * W) / wrapW));
  $: labelChars = Math.max(8, Math.min(24, Math.floor(Math.max(0, LABEL_ROOM - (labelFont * 1.35 + 7)) / (labelFont * 0.56))));
  $: labelLines = model && !compact
    ? model.nodes.map((nd) => wrapName(nd.label, Math.max(8, labelChars - (nd.isCte ? 2 : 0))))
    : [];
  $: labels = model && !compact ? layoutLabels(model.nodes, labelLines, labelFont) : [];

  function pairsFor(m, gi, withSelf) {
    const { groups, matrix } = m;
    const out = [];
    const inc = [];
    let sentT = 0;
    let recvT = 0;
    for (let j = 0; j < groups.length; j++) {
      if (j === gi) continue;
      const o = matrix[gi][j];
      const i = matrix[j][gi];
      if (o > 0) { out.push({ name: groups[j], count: o }); sentT += o; }
      if (i > 0) { inc.push({ name: groups[j], count: i }); recvT += i; }
    }
    out.sort((a, b) => b.count - a.count);
    inc.sort((a, b) => b.count - a.count);
    return {
      out, inc, sentT, recvT,
      self: withSelf ? m.ownCounts[gi] : 0,
      collapsed: m.collapsedCounts[gi] || 0,
    };
  }

  $: activeNode = model && hoverNode != null ? model.nodes[hoverNode] : null;
  $: activePairs = activeNode && !hoverRibbon ? pairsFor(model, activeNode.gi, includeSelf) : null;
  $: focusGi = hoverRibbon ? null : activeNode ? activeNode.gi : null;

  // Dark or white ink, whichever contrasts better on the given palette colour
  // (used for the count printed on own-nation petals).
  function inkOn(hex) {
    const n = parseInt(hex.slice(1), 16);
    const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
    return lum > 0.22 ? "#111827" : "#FFFFFF";
  }

  function ribbonOpacity(r, focus, hr) {
    if (hr) return r === hr ? 0.9 : 0.06;
    if (focus == null) return r.self ? 0.7 : 0.55;
    return r.gi === focus || r.gj === focus ? 0.85 : 0.06;
  }

  function nodeLit(nd, focus, hr) {
    if (hr) return nd.gi === hr.gi || nd.gi === hr.gj;
    return focus == null || focus === nd.gi;
  }

  const plural = (c) => `${c} ${c === 1 ? words.one : words.many}`;

  function trackPointer(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    px = e.clientX - rect.left;
    py = e.clientY - rect.top;
  }

  function clearHover() {
    hoverNode = null;
    hoverRibbon = null;
  }

  const TIP_W = 240;
  $: tipLeft = px + 16 + TIP_W > wrapW ? Math.max(0, px - 16 - TIP_W) : px + 16;
  $: tipTop = Math.max(0, Math.min(py + 12, wrapH - tipH - 4));
</script>

<div>
  <div class="mt-2 mb-2">
    <div class="flex min-h-7 items-center justify-between gap-3">
      <h2 class="text-xl font-semibold font-sans text-gray-800 dark:text-gray-200">{title}</h2>
      <label
        class="inline-flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 cursor-pointer select-none"
        title="A player can own multiple nations; these transfers happen between that player's own nations."
      >
        <input type="checkbox" bind:checked={includeSelf} class="w-3.5 h-3.5 rounded accent-gray-600 dark:accent-indigo-400" />
        Own-nation transfers
      </label>
    </div>
  </div>

  {#if !model}
    <div class="rounded-lg bg-white dark:bg-gray-800 shadow-sm p-2 sm:p-3">
      <div
        class="relative w-full max-w-[900px] mx-auto flex items-center justify-center"
        style="aspect-ratio: {W} / {H}"
      >
        <p class="px-6 text-center text-sm text-gray-500 dark:text-gray-400">
          {#if !includeSelf && totals && totals.intra > 0 && totals.inter === 0}
            Only transfers between a player's own nations in this range. Enable “Own-nation transfers” to show them.
          {:else}
            {words.empty}
          {/if}
        </p>
      </div>
    </div>
    <div class="mx-auto max-w-[900px] px-1 pt-2 text-xs text-gray-500 dark:text-gray-400">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
        <span>Between players: <strong class="font-semibold text-gray-700 dark:text-gray-200">{totals?.inter ?? 0}</strong> {words.many}</span>
        {#if totals?.intra > 0}
          <span>Own nations: <strong class="font-semibold text-gray-700 dark:text-gray-200">{totals.intra}</strong> {words.many}</span>
        {/if}
      </div>
    </div>
  {:else}
    <div class="rounded-lg bg-white dark:bg-gray-800 shadow-sm p-2 sm:p-3">
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="relative w-full max-w-[900px] mx-auto"
        bind:clientWidth={wrapW}
        bind:clientHeight={wrapH}
        on:mousemove={trackPointer}
        on:mouseleave={clearHover}
      >
        <svg
          viewBox={`0 0 ${W} ${H}`}
          class="block w-full h-auto text-white dark:text-gray-800"
          role="img"
          aria-label={`${title} chord diagram`}
        >
          <defs>
            {#each model.between as r (r.key)}
              <linearGradient id={`${uid}-rib-${r.key}`} gradientUnits="userSpaceOnUse" x1={r.grad.x1} y1={r.grad.y1} x2={r.grad.x2} y2={r.grad.y2}>
                <stop offset="0%" stop-color={r.colorFrom} />
                <stop offset="100%" stop-color={r.colorTo} />
              </linearGradient>
            {/each}
            <pattern id={`${uid}-hatch`} width="5" height="5" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
              <line x1="0" y1="0" x2="0" y2="5" stroke="#000" stroke-opacity="0.35" stroke-width="2.2" />
            </pattern>
            <pattern id={`${uid}-hatchDark`} width="5" height="5" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
              <line x1="0" y1="0" x2="0" y2="5" stroke="#fff" stroke-opacity="0.45" stroke-width="2.2" />
            </pattern>
          </defs>

          <!-- Own-nation petals first (behind the between-player ribbons,
               so a dominant self-transfer can't mask real flows) -->
          {#each model.within as r (r.key)}
            {@const op = ribbonOpacity(r, focusGi, hoverRibbon)}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <path
              d={r.petal.path}
              fill={r.colorFrom}
              fill-opacity={op}
              stroke="currentColor"
              stroke-width="1.2"
              stroke-linejoin="round"
              class="transition-[fill-opacity] duration-150"
              on:mouseenter={() => (hoverRibbon = r)}
              on:mouseleave={() => { if (hoverRibbon === r) hoverRibbon = null; }}
            ></path>
            {#if op > 0.8 && r.petal.roomy}
              <text x={r.petal.lx} y={r.petal.ly} text-anchor="middle" dominant-baseline="central" font-size="11" font-weight="700" fill={inkOn(r.colorFrom)} class="font-sans select-none pointer-events-none tabular-nums">
                {r.count}
              </text>
            {/if}
          {/each}

          <!-- Between-player ribbons (stroke = card background for separation) -->
          {#each model.between as r (r.key)}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <path
              d={r.path}
              fill={`url(#${uid}-rib-${r.key})`}
              fill-opacity={ribbonOpacity(r, focusGi, hoverRibbon)}
              stroke="currentColor"
              stroke-width="0.6"
              stroke-opacity="0.6"
              class="transition-[fill-opacity] duration-150"
              on:mouseenter={() => (hoverRibbon = r)}
              on:mouseleave={() => { if (hoverRibbon === r) hoverRibbon = null; }}
            ></path>
          {/each}

          <!-- Player arcs: solid = sent, hatched = received -->
          {#each model.nodes as nd, k (nd.gi)}
            {@const lit = nodeLit(nd, focusGi, hoverRibbon)}
            {@const lb = labels[k]}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <g
              class="cursor-pointer"
              on:mouseenter={() => { hoverNode = k; hoverRibbon = null; }}
              on:mouseleave={() => { if (hoverNode === k) hoverNode = null; }}
            >
              <path d={sectorPath(nd.startSent, nd.endRecv, R_RIB, R_RING1 + 8)} fill="transparent"></path>
              {#if nd.endSent > nd.startSent}
                <path d={sectorPath(nd.startSent, nd.endSent, R_RING0, R_RING1)} fill={nd.color} opacity={lit ? 1 : 0.3} class="transition-opacity duration-150"></path>
              {/if}
              {#if nd.endRecv > nd.startRecv}
                <g opacity={lit ? 1 : 0.3} class="transition-opacity duration-150">
                  <path d={sectorPath(nd.startRecv, nd.endRecv, R_RING0, R_RING1)} fill={nd.color} fill-opacity="0.5"></path>
                  <path d={sectorPath(nd.startRecv, nd.endRecv, R_RING0, R_RING1)} fill={`url(#${uid}-hatch)`} class="dark:hidden"></path>
                  <path d={sectorPath(nd.startRecv, nd.endRecv, R_RING0, R_RING1)} fill={`url(#${uid}-hatchDark)`} class="hidden dark:block"></path>
                </g>
              {/if}
              {#if !compact}
                <path d={labels[k].line} fill="none" stroke={nd.color} stroke-width="1" stroke-opacity={lit ? 0.7 : 0.25}></path>
                <rect x={labels[k].swX} y={labels[k].swY} width={labels[k].swSize} height={labels[k].swSize} rx={labels[k].swSize * 0.28} fill={nd.color} opacity={lit ? 1 : 0.4} class="transition-opacity duration-150"></rect>
                <text
                  x={labels[k].x}
                  y={labels[k].y}
                  text-anchor={labels[k].anchor}
                  dominant-baseline="central"
                  font-size={labelFont}
                  font-weight={focusGi === nd.gi ? 700 : 600}
                  opacity={lit ? 1 : 0.6}
                  class="fill-gray-900 dark:fill-gray-100 font-sans select-none transition-opacity duration-150"
                >
                  <title>{uncanonicalizeName(nd.label)}</title>
                  {#each labelLines[k] as line, i}
                    <tspan x={labels[k].x} dy={i === 0 && labelLines[k].length > 1 ? -labelFont * 0.55 * (labelLines[k].length - 1) : i > 0 ? labelFont * 1.1 : 0}>
                      {#if i === 0 && nd.isCte}<tspan class="fill-red-600 dark:fill-red-400">&#xe000;&#x2009;</tspan>{/if}{line}
                    </tspan>
                  {/each}
                </text>
              {/if}
            </g>
          {/each}
        </svg>

        {#if !compact && (hoverRibbon || (activeNode && activePairs))}
          <div
            class="pointer-events-none absolute z-10 rounded-md border border-gray-200 dark:border-gray-700 bg-white/95 dark:bg-gray-900/95 shadow-lg px-3 py-2 text-xs"
            style={`left:${tipLeft}px; top:${tipTop}px; width:${TIP_W}px`}
            bind:offsetHeight={tipH}
          >
            {#if hoverRibbon}
              {@const r = hoverRibbon}
              {#if r.self}
                <div class="flex items-center gap-1.5 font-semibold text-gray-900 dark:text-gray-100">
                  <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${r.colorFrom}`}></span>
                  <span class="truncate">{uncanonicalizeName(r.fromLabel)}</span>
                </div>
                {#if r.isOthers}
                  <div class="mt-1 text-gray-600 dark:text-gray-300">Within Others: <span class="font-semibold tabular-nums">{plural(r.count)}</span></div>
                  {#if r.collapsedCount > 0}
                    <div class="text-gray-500 dark:text-gray-400">{plural(r.collapsedCount)} between different players</div>
                  {/if}
                  {#if r.ownCount > 0}
                    <div class="text-gray-500 dark:text-gray-400">{plural(r.ownCount)} between own nations</div>
                  {/if}
                {:else}
                  <div class="mt-1 text-gray-600 dark:text-gray-300">Between own nations: <span class="font-semibold tabular-nums">{plural(r.count)}</span></div>
                {/if}
              {:else}
                <div class="flex items-center gap-1.5 font-semibold text-gray-900 dark:text-gray-100 min-w-0">
                  <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${r.colorFrom}`}></span>
                  <span class="truncate">{uncanonicalizeName(r.fromLabel)}</span>
                </div>
                <div class="flex items-center gap-1.5 font-semibold text-gray-900 dark:text-gray-100 min-w-0">
                  <span class="w-2.5 text-center shrink-0 text-gray-400">↓</span>
                  <span class="tabular-nums font-normal text-gray-600 dark:text-gray-300">{plural(r.count)}</span>
                </div>
                <div class="flex items-center gap-1.5 font-semibold text-gray-900 dark:text-gray-100 min-w-0">
                  <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${r.colorTo}`}></span>
                  <span class="truncate">{uncanonicalizeName(r.toLabel)}</span>
                </div>
                {#if r.reverse > 0}
                  <div class="mt-1 pt-1 border-t border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400">
                    and {plural(r.reverse)} back
                  </div>
                {/if}
              {/if}
            {:else}
              <div class="flex items-center gap-1.5 mb-1">
                <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${activeNode.color}`}></span>
                <span class="font-semibold text-gray-900 dark:text-gray-100 truncate">{uncanonicalizeName(activeNode.label)}</span>
              </div>
              <div class="text-[11px] text-gray-500 dark:text-gray-400 tabular-nums mb-1.5">
                {`${activePairs.sentT} sent to shown players · ${activePairs.recvT} received from shown players` + (activePairs.self > 0 ? ` · ${activePairs.self} between own nations` : "")}
              </div>
              {#each [[words.to, activePairs.out], [words.from, activePairs.inc]] as [heading, list]}
                <div class="mt-1">
                  <div class="text-[10px] font-bold uppercase tracking-wider text-gray-400 dark:text-gray-500">{heading} ({list.length})</div>
                  {#if list.length === 0}
                    <div class="text-gray-400 dark:text-gray-500 italic">No players</div>
                  {:else}
                    <ul>
                      {#each list.slice(0, LIST_MAX) as e}
                        <li class="flex items-baseline justify-between gap-2">
                          <span class="truncate text-gray-700 dark:text-gray-200">{uncanonicalizeName(e.name)}</span>
                          <span class="tabular-nums text-gray-500 dark:text-gray-400">{e.count}</span>
                        </li>
                      {/each}
                    </ul>
                    {#if list.length > LIST_MAX}
                      <div class="text-[10px] text-gray-400 dark:text-gray-500">+{list.length - LIST_MAX} more</div>
                    {/if}
                  {/if}
                </div>
              {/each}
            {/if}
          </div>
        {/if}
      </div>
      {#if compact}
        <div class="mt-1 border-t border-gray-200 dark:border-gray-700 pt-1 sm:hidden" aria-label="Top players and Others in the diagram">
          <div class="grid grid-cols-2 gap-x-3 gap-y-0">
          {#each model.nodes as nd, k (nd.gi)}
            <button
              type="button"
              aria-pressed={hoverNode === k}
              on:click={() => { hoverNode = hoverNode === k ? null : k; hoverRibbon = null; }}
              class="flex min-w-0 items-start gap-1.5 rounded px-1 py-0.5 text-left text-sm font-semibold leading-snug text-gray-900 dark:text-gray-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 {hoverNode === k ? 'bg-gray-100 dark:bg-gray-700/70' : ''}"
            >
              <span class="mt-1 size-3 shrink-0 rounded-[4px]" style={`background:${nd.color}`} aria-hidden="true"></span>
              <span class="min-w-0 break-words">
                {#if nd.isCte}<span class="select-none text-red-600 dark:text-red-400">&#xe000;&#x2009;</span>{/if}
                {uncanonicalizeName(nd.label)}
              </span>
            </button>
          {/each}
          </div>
        </div>
        {#if activeNode && activePairs}
          <div class="mt-1 rounded-md bg-gray-100 dark:bg-gray-700/70 px-2 py-1.5 text-xs leading-4 text-gray-700 dark:text-gray-200 sm:hidden">
            <div class="mb-1 truncate font-semibold">{uncanonicalizeName(activeNode.label)}</div>
            <div class={`grid gap-x-3 ${activePairs.out.length > 0 && activePairs.inc.length > 0 ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {#each [["To", activePairs.out], ["From", activePairs.inc]] as [heading, list]}
                {#if list.length > 0}
                <div class="min-w-0">
                  <div class="mb-0.5 text-[10px] font-bold uppercase leading-3 tracking-wide text-gray-500 dark:text-gray-400">{heading}</div>
                  {#each list as e}
                    <div class="flex h-4 items-center justify-between gap-1">
                      <span class="min-w-0 truncate">{uncanonicalizeName(e.name)}</span>
                      <span class="shrink-0 tabular-nums">{e.count}</span>
                    </div>
                  {/each}
                </div>
                {/if}
              {/each}
            </div>
            {#if activePairs.self > 0}<div class="mt-1 border-t border-gray-300 pt-1 tabular-nums dark:border-gray-600">Own nations: {activePairs.self}</div>{/if}
            {#if activeNode.isOthers && activePairs.collapsed > 0}<div class="mt-1 border-t border-gray-300 pt-1 tabular-nums dark:border-gray-600">Others: {activePairs.collapsed}</div>{/if}
          </div>
        {/if}
      {/if}
    </div>
    <div class="mx-auto max-w-[900px] px-1 pt-2 text-xs text-gray-500 dark:text-gray-400">
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div class="flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
          <span>Between players: <strong class="font-semibold text-gray-700 dark:text-gray-200">{totals?.inter ?? 0}</strong> {words.many}</span>
          {#if totals?.intra > 0}
            <span>Own nations: <strong class="font-semibold text-gray-700 dark:text-gray-200">{totals.intra}</strong> {words.many}</span>
          {/if}
        </div>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="Diagram key">
          <span class="inline-flex items-center gap-1"><span class="inline-block h-2.5 w-4 rounded-sm bg-gray-500"></span>Sent</span>
          <span class="inline-flex items-center gap-1"><span class="inline-block h-2.5 w-4 rounded-sm border border-gray-400 bg-[repeating-linear-gradient(45deg,transparent,transparent_2px,#9ca3af_2px,#9ca3af_3px)]"></span>Received</span>
        </div>
      </div>
    </div>
  {/if}
</div>
