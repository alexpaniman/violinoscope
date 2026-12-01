// The Timeline's waterfall, as in Jaeger, over every compilation in view: one row per span, compilations one after
// another in the order they ran, run after run, each followed by its spans in tree order, on a wall-clock axis with
// long idle stretches folded and each run on its own clock. Spans fold into their parents, one at a time or a level
// at a time; asynchronous ones are hollow. The stretch of time shown is the one the flame chart shares (X.nav), and
// zoom changes the scale without changing the rows. Rows are drawn only where the list is scrolled to.
(function () {
  'use strict';
  const X = window.TX, S = X.S, data = X.data;
  const { $, esc, clamp } = X;
  const ROW = 26, INDENT = 16, MAXH = 8e6;

  let root, head, rowsEl, gridEl, layerEl;
  let M = null;              // every row the folding leaves, in order, with its display times
  let hi = null;             // the span picked: compilation and row
  let pending = null;        // a compilation whose rows to bring up when the view next opens
  let pickedHere = false;    // the selection came from a row here, which is on screen already
  const folded = new Map();  // Unit -> folded span rows
  let level = Infinity;      // the depth the fold buttons last showed down to
  let frame = 0, rebuildTimer = 0;
  let critical = !X.meta.sampled_cpu;

  function init() {
    root = $('timeline');
    root.innerHTML = '<div class="tl-head"><div class="tl-axis-row"><div class="tl-headcell"><span class="tl-th">Span</span><span class="tl-folds" role="group" aria-label="Fold spans">'
      + X.foldButtons() + '</span><button class="quiet-btn tl-critical-toggle" aria-label="Critical path" aria-pressed="false" title="Highlight the recorded critical path">' + X.icon('route',15) + '</button></div><div class="tl-ticks" title="Time since the first span in view began; each run counts from its own"></div></div></div>'
      + '<div class="tl-rows"><div class="tl-grid"></div><div class="tl-layer"></div></div>';
    head = root.firstChild;
    const sizes=X.columnWidths.widths('waterfall');
    X.columnWidths.handleIn(head.querySelector('.tl-headcell'),'Span',
      ()=>head.querySelector('.tl-headcell').getBoundingClientRect().width,
      width=>{sizes.set('name',width); render();},()=>{sizes.delete('name'); render();});
    head.querySelector('.tl-critical-toggle').setAttribute('aria-pressed', String(critical));
    if (X.meta.sampled_cpu) {
      head.querySelector('.tl-critical-toggle').hidden = true;
      head.querySelector('.tl-th').textContent = 'Stack segment';
      head.querySelector('.tl-ticks').title = 'Sampled CPU time in recording order; independent units are concatenated';
    }
    head.querySelector('.tl-critical-toggle').addEventListener('click', e => {
      critical = !critical; e.currentTarget.setAttribute('aria-pressed', String(critical)); schedule();
    });
    rowsEl = root.lastChild;
    gridEl = rowsEl.firstChild;
    layerEl = rowsEl.lastChild;
    root.tabIndex = 0;
    root.addEventListener('scroll', () => schedule());
    root.addEventListener('wheel', e => {
      if (!M || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      const g = scrollGeometry(), scale = e.deltaMode === 1 ? ROW : e.deltaMode === 2 ? g.view : 1;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const delta = Math.abs(e.deltaX) >= Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const [a,b] = X.nav.win(), shift = delta*scale*(b-a)/Math.max(1,gridEl.clientWidth);
        X.nav.set(a+shift,b+shift);
        return;
      }
      scrollToOffset(g.v + e.deltaY * scale);
      schedule();
    }, {passive:false});
    root.addEventListener('keydown', e => {
      if (!M || e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input,textarea,[contenteditable]')) return;
      const g = scrollGeometry(), targets = {ArrowUp:g.v-ROW, ArrowDown:g.v+ROW,
        PageUp:g.v-g.view, PageDown:g.v+g.view, Home:0, End:g.total};
      if (!(e.key in targets)) return;
      e.preventDefault(); scrollToOffset(targets[e.key]); schedule();
    });
    // Span trees arrive in files of a few hundred compilations; each brings their spans in, keeping the view still.
    X.on('chunk', () => {
      if (S.view === 'timeline' && M) {
        clearTimeout(rebuildTimer);
        rebuildTimer = setTimeout(() => rebuild(), 250);
      }
    });
    X.on('name', () => { if (S.view === 'timeline') schedule(); });
    // The shared stretch moved: list what is in it; a compilation shown brings its rows up.
    // While the window glides only the bars move; the rows settle when it stops, so none go before it gets there.
    X.on('window', (opts) => {
      if (opts.unit !== undefined) pending = opts.unit;
      if (S.view !== 'timeline' || !M) return;
      if (opts.animating) { schedule(); return; }
      bringUp();
      if (opts.focus) {
        const k = rowIndex(opts.focus.unit, opts.focus.row);
        if (k >= 0) scrollToRow(Math.max(0, k - 2));
      }
      schedule();
    });
    // A span picked in the flame graph is picked here too.
    const show = X.panelShowSpan;
    X.panelShowSpan = (unit, row) => { show(unit, row); hi = { unit, row }; schedule(); };

    layerEl.addEventListener('click', (e) => {
      const fold = e.target.closest('[data-fold]');
      if (fold) { toggle(Number(fold.dataset.fold)); return; }
      const el = e.target.closest('[data-j]');
      if (!el || !M) return;
      const {unit,row} = rowAt(Number(el.dataset.j));
      hi = hi && hi.unit === unit && hi.row === row ? null : { unit, row };
      pickedHere = true;
      X.select(unit, { keepWindow: true });
      pickedHere = false;
      const t=treeOf(unit);
      if (t) X.spans.pick(hi ? t.names[t.flat[row*5]] : null);
      X.flame.highlightSpan(hi ? unit : null, hi ? row : null);
      schedule();
    });
    layerEl.addEventListener('dblclick', (e) => {
      const el = e.target.closest('[data-j]');
      if (!el || !M || e.target.closest('[data-fold]')) return;
      const {unit,row,start,end} = rowAt(Number(el.dataset.j)), pad = Math.max((end-start)*0.05, 1e-3);
      window.getSelection()?.removeAllRanges();
      X.nav.set(start-pad, end+pad, { animate: true, push: true, focus: {unit,row} });
    });
    layerEl.addEventListener('pointermove', (e) => {
      const el = e.target.closest('[data-j]');
      if (!el || !M) { X.hideTip(); return; }
      const st = $('stage').getBoundingClientRect();
      X.tip(tipFor(Number(el.dataset.j)), e.clientX - st.left, e.clientY - st.top);
    });
    layerEl.addEventListener('pointerleave', () => X.hideTip());
    // Ctrl and the wheel over the bars zoom around the pointer.
    rowsEl.addEventListener('wheel', (e) => {
      if (!(e.ctrlKey || e.metaKey) || !M) return;
      e.preventDefault();
      const b = gridEl.getBoundingClientRect(), f = clamp((e.clientX - b.left) / b.width, 0, 1), w = X.nav.win();
      const at = w[0] + f * (w[1] - w[0]), span = (w[1] - w[0]) * Math.exp(e.deltaY * 0.004);
      X.nav.set(at - f * span, at + (1 - f) * span);
    }, { passive: false });
    head.addEventListener('click', (e) => {
      const b = e.target.closest('[data-level]');
      if (!b || !M) return;
      if (b.dataset.level === 'all') { setLevel(Infinity); return; }
      if (b.dataset.level === 'none') { setLevel(0); return; }
      const deepest = M.units.reduce((max,i) => Math.max(max,treeOf(i)?.maxDepth ?? 0),0), now = Math.min(level, deepest);
      setLevel(b.dataset.level === 'less' ? Math.max(0,now-1) : now+1 >= deepest ? Infinity : now+1);
    });
  }

  // ---------------------------------------------------------------------------------------------------------
  // The model.

  // A compilation's spans as its file has them, with each one's depth, subtree size and number of children. Small,
  // so kept once read.
  const trees = new Map();
  function treeOf(i) {
    let t = trees.get(i);
    if (t) return t;
    const u = data.units[i], chunk = X.chunk(u.k);
    if (!chunk) return null;
    const tree = chunk.trees[i - u.k * X.meta.chunk], flat = tree.rows, n = flat.length / 5;
    const depth = new Int16Array(n), size = new Int32Array(n).fill(1), kids = new Int32Array(n);
    let maxDepth = 0;
    for (let r = 0; r < n; r++) {
      const p = flat[5 * r + 1];
      depth[r] = p >= 0 ? depth[p] + 1 : 0;
      maxDepth = Math.max(maxDepth, depth[r]);
    }
    // Rows are in tree order, so a span's descendants follow it.
    for (let r = n - 1; r > 0; r--) { const p = flat[5 * r + 1]; size[p] += size[r]; kids[p]++; }
    t = { tree, flat, names: chunk.names, links: tree.links || [], flow: X.traceFlows(tree), n, depth, size, kids, maxDepth };
    trees.set(i, t);
    return t;
  }

  // Open trees already have their display order on disk. Index one offset per unit.
  // Only a folded tree needs a mapping from visible rows to recorded rows.
  function build() {
    const nav = X.nav.model(), units = nav.units, offsets = new Float64Array(units.length+1);
    const visible = new Map();
    for (let k = 0; k < units.length; k++) {
      const i = units[k], closed = folded.get(i);
      let count = (X.rawSpans(i)?.flat.length ?? 5)/5;
      if (closed?.size) {
        const t = treeOf(i), rows = [];
        for (let r = 0; r < count; r++) {
          rows.push(r);
          if (closed.has(r)) r += t.size[r]-1;
        }
        visible.set(i, rows);
        count = rows.length;
      }
      offsets[k+1] = offsets[k]+count;
    }
    return {key:nav.key, nav, units, offsets, visible, n:offsets[units.length]};
  }
  function rowAt(j) {
    let lo = 0, hi = M.units.length;
    while (lo+1 < hi) {
      const mid = Math.floor((lo+hi)/2);
      if (M.offsets[mid] <= j) lo = mid; else hi = mid;
    }
    const unit = M.units[lo], local = j-M.offsets[lo], row = M.visible.get(unit)?.[local] ?? local;
    const t = treeOf(unit), start = M.nav.start[unit] + (t ? t.flat[row*5+2]/1000 : 0);
    const end = start + (t ? t.flat[row*5+3]/1000 : data.units[unit].ms);
    return {unit,row,start,end};
  }

  // The model again, keeping the row at the top of the list where it is.
  function rebuild() {
    const anchor = topRow();
    M = build();
    if (anchor) {
      const t = treeOf(anchor.unit);
      // A collapsed ancestor can replace the old top row. Keep its screen offset.
      for (let r = anchor.row; r >= 0; r = t ? t.flat[r * 5 + 1] : -1) {
        const k = rowIndex(anchor.unit, r);
        if (k >= 0) { scrollToOffset(k * ROW - anchor.offset); break; }
      }
    }
    draw();
  }

  // Every span shown down to a depth: those at it fold, those above it open. One arrow can still open or fold any.
  function setLevel(to) {
    level = to;
    folded.clear();
    if (Number.isFinite(to)) {
      for (const i of M.units) {
        const t = treeOf(i);
        if (!t || t.maxDepth <= to) continue;
        const closed = new Set();
        for (let r = 0; r < t.n; r++) if (t.depth[r] === to && t.kids[r]) closed.add(r);
        if (closed.size) folded.set(i, closed);
      }
    }
    rebuild();
  }

  function toggle(j) {
    const {unit,row} = rowAt(j), closed = folded.get(unit) || new Set();
    if (closed.has(row)) closed.delete(row); else closed.add(row);
    if (closed.size) folded.set(unit, closed); else folded.delete(unit);
    rebuild();
  }

  // The rows of a compilation just shown, at the top of the list.
  function bringUp() {
    if (pending === null || !M) return;
    const i = pending;
    pending = null;
    const k = M.nav.pos.get(i);
    if (k !== undefined) scrollToRow(M.offsets[k]);
  }
  function rowIndex(unit, row) {
    const k = M.nav.pos.get(unit);
    if (k === undefined || row < 0) return -1;
    const offset = M.offsets[k], rows = M.visible.get(unit);
    if (!rows) return offset+row < M.offsets[k+1] ? offset+row : -1;
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo+hi) >>> 1;
      if (rows[mid] < row) lo = mid+1; else hi = mid;
    }
    return rows[lo] === row ? offset+lo : -1;
  }

  // ---------------------------------------------------------------------------------------------------------
  // The native scrollbar spans the whole recording. Wheel and keyboard movement
  // use logical pixels, independent of the browser's scroll-height limit.
  let logicalTop = 0, physicalTop = 0;
  function scrollGeometry() {
    const total = M.n * ROW, height = Math.min(total, MAXH), view = Math.max(1, root.clientHeight - head.offsetHeight);
    const s = clamp(root.scrollTop - rowsEl.offsetTop + head.offsetHeight, 0, Math.max(0, height - view));
    if (root.scrollTop !== physicalTop) {
      logicalTop = height > view ? s * (Math.max(0, total - view) / Math.max(1, height - view)) : 0;
      physicalTop = root.scrollTop;
    }
    logicalTop = clamp(logicalTop, 0, Math.max(0, total - view));
    return { total, height, view, s, v:logicalTop };
  }
  function topRow() {
    if (!M || !M.n) return null;
    const g = scrollGeometry(), k = clamp(Math.floor(g.v / ROW), 0, M.n - 1);
    return {...rowAt(k), offset:k*ROW-g.v};
  }
  function scrollToOffset(v) {
    rowsEl.style.height = `${Math.min(M.n * ROW, MAXH) + 8}px`;
    const total = M.n * ROW, height = Math.min(total, MAXH), view = Math.max(1, root.clientHeight - head.offsetHeight);
    logicalTop = clamp(v, 0, Math.max(0, total - view));
    const s = total > view ? logicalTop * Math.max(0, height - view) / (total - view) : 0;
    root.scrollTop = s + rowsEl.offsetTop - head.offsetHeight;
    physicalTop = root.scrollTop;
  }
  function scrollToRow(k) { scrollToOffset(k * ROW); }

  // ---------------------------------------------------------------------------------------------------------
  // Drawing.

  function schedule() { if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); }); }

  function render() {
    if (S.view !== 'timeline') return;
    root.style.top = `${X.contentTop()}px`;
    const automatic=clamp(Math.round(root.clientWidth*.3),240,420);
    const requested=X.columnWidths.widths('waterfall').get('name') ?? automatic;
    root.style.setProperty('--name',`${clamp(requested,120,Math.max(120,root.clientWidth-120))}px`);
    if (!M || M.key !== X.nav.model().key) { M = build(); X.prefetchChunks(); }
    bringUp();
    draw();
  }

  let axisNav, axisStart, axisEnd, axisWidth;
  function drawAxis(w, span) {
    // Ticks on the axis and through the rows, around each run's title; a folded idle stretch is only a break in the
    // axis, and where one run ends and the next begins a line runs down through the rows.
    const ticks = head.querySelector('.tl-ticks'), tw = ticks.clientWidth;
    if (axisNav === M.nav && axisStart === w[0] && axisEnd === w[1] && axisWidth === tw) return;
    axisNav = M.nav; axisStart = w[0]; axisEnd = w[1]; axisWidth = tw;
    const labels = X.runLabels(M.nav, w[0], w[1], tw);
    let marks = '', lines = '';
    // Time since the first compilation in view began: in a waterfall it is durations that are read, not the clock.
    for (const { d, label } of X.elapsedTicks(M.nav, w[0], w[1], tw, labels)) {
      const x = (d - w[0]) / span * 100;
      if (x > 96) continue;
      marks += `<i style="left:${pct(x)}"></i><span style="left:${pct(x)}">${label}</span>`;
      lines += `<i style="left:${pct(x)}"></i>`;
    }
    for (const l of labels) marks += `<b style="left:${l.x.toFixed(1)}px" title="${esc(X.runTitle(l.run))}">${esc(l.text)}</b>`;
    for (const g of M.nav.gaps) {
      const x = ((g.d0 + g.d1) / 2 - w[0]) / span * 100;
      if (x > 0 && x < 100) marks += `<u style="left:${pct(x)}" title="${X.fmtSpan(g.r1 - g.r0, g.r1 - g.r0)} idle, folded"></u>`;
    }
    for (const d of M.nav.breaks) {
      const x = (d - w[0]) / span * 100;
      if (x > 0 && x < 100) { marks += `<s style="left:${pct(x)}"></s>`; lines += `<s style="left:${pct(x)}"></s>`; }
    }
    ticks.innerHTML = marks;
    for (const d of X.nav.unitBreaks(w[0], w[1], tw)) lines += `<s style="left:${pct((d-w[0])/span*100)}"></s>`;
    gridEl.innerHTML = lines;
  }

  function draw() {
    if (S.view !== 'timeline' || !M) return;
    const T = X.T, w = X.nav.win(), span = w[1] - w[0];
    rowsEl.style.height = `${Math.min(M.n * ROW, MAXH) + 8}px`;
    drawAxis(w, span);
    // Only the rows on screen, and a few around them.
    const g = scrollGeometry();
    const a = Math.max(0, Math.floor(g.v / ROW) - 8), b = Math.min(M.n, Math.ceil((g.v + g.view) / ROW) + 8);
    const html = [], at = new Map();
    for (let j = a; j < b; j++) {
      const y = g.s + j*ROW-g.v, span = rowAt(j);
      html.push(rowHtml(j, span, y, T, w));
      if (span.unit === S.sel) at.set(span.row, {...span,y});
    }
    layerEl.innerHTML = html.length ? html.join('') + flowsHtml(at, g, w) : '<p class="tl-empty">No spans in this stretch of time.</p>';
  }

  // The selected compilation's links between rows on screen, as Perfetto draws flows: an arrow from what a span
  // waited for to its end (depends_on), or from what it followed to its start (follows_from).
  function flowsHtml(at, g, w) {
    const t = S.sel !== null ? treeOf(S.sel) : null;
    if (!t || !t.links.length || !at.size) return '';
    const nameW = parseFloat(root.style.getPropertyValue('--name')) || 0, tw = gridEl.clientWidth, span = w[1] - w[0];
    const xOf = (d) => nameW + clamp((d - w[0]) / span, 0, 1) * tw;
    let paths = '';
    for (let k = 0; k < t.links.length; k += 3) {
      if (!t.links[k + 2]) continue;
      const a = at.get(t.links[k]), b = at.get(t.links[k + 1]);
      if (!a || !b) continue;
      let x1 = xOf(b.end), x2 = xOf(t.links[k + 2] === 2 ? a.start : a.end);
      const y1 = b.y - g.s + ROW / 2, y2 = a.y - g.s + ROW / 2, near = Math.abs(x2 - x1) < 24;
      // Nearly coincident endpoints bow left without moving their causal timestamps.
      const d = near ? -18 : Math.max(10, (x2 - x1) / 2), c1 = x1 + d, c2 = near ? x2 + d : x2 - d, s = x2 >= c2 ? 1 : -1;
      paths += `<path d="M${x1.toFixed(1)} ${y1.toFixed(1)}C${c1.toFixed(1)} ${y1.toFixed(1)} ${c2.toFixed(1)} ${y2.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}"/>`
        + `<path class="head" d="M${x2.toFixed(1)} ${y2.toFixed(1)}l${-6 * s} -3.5v7z"/>`;
    }
    return paths ? `<svg class="tl-flows" style="top:${g.s.toFixed(1)}px;height:${g.view}px" aria-hidden="true">${paths}</svg>` : '';
  }

  const pct = (v) => `${v.toFixed(3)}%`;
  function criticalIntervals(t, r, collapsed) {
    const cache = t.criticalRows ??= new Map();
    const index = 2*r + Number(collapsed);
    if (!cache.has(index)) cache.set(index, computeCriticalIntervals(t, r, collapsed));
    return cache.get(index);
  }
  function computeCriticalIntervals(t, r, collapsed) {
    const cp = X.criticalPath(t.tree, t.flow), f = t.flat, a = f[r*5+2], b = a+f[r*5+3];
    const source = collapsed ? [...cp.segments].filter(([fr]) => fr === t.flow.root[r] || (fr > r && fr < r+t.size[r])).flatMap(([,spans]) => spans)
      : cp.segments.get(t.flow.root[r]) || [];
    const spans = source.filter(v => v[1] > a && v[0] < b).map(v => [Math.max(a,v[0]),Math.min(b,v[1])]);
    if (collapsed) {
      const merged = [];
      for (const v of spans.sort((a,b)=>a[0]-b[0])) {
        const last = merged[merged.length-1];
        if (last && v[0] <= last[1]) last[1] = Math.max(last[1],v[1]); else merged.push(v);
      }
      return merged;
    }
    // Show exclusive segments on open rows, leaving children to carry their own highlights.
    const children = [];
    for (let q = r+1; q < r+t.size[r]; q += t.size[q]) if (!t.flow.start[q]) children.push([f[q*5+2],f[q*5+2]+f[q*5+3]]);
    children.sort((a,b) => a[0]-b[0]);
    const out = [];
    let child = 0;
    for (const [a,b] of spans) {
      let at = a;
      while (child < children.length && children[child][1] <= at) child++;
      for (let q = child; q < children.length && children[q][0] < b; q++) {
        if (children[q][0] > at) out.push([at,Math.min(b,children[q][0])]);
        at = Math.max(at,children[q][1]);
      }
      if (at < b) out.push([at,b]);
    }
    return out;
  }
  // A bar's length label: after the bar, before it near the right edge, or inside its end when it spans the track.
  function durLabel(x0, x1, text) {
    if (x1 < 0 || x0 > 100) return '';
    if (x1 < 84) return `<span class="tl-dur" style="left:${pct(Math.max(0, x1))}">${text}</span>`;
    if (x0 > 16) return `<span class="tl-dur end" style="right:${pct(clamp(100 - x0, 0, 100))}">${text}</span>`;
    return `<span class="tl-dur in" style="right:${pct(clamp(100 - x1, 0, 100))}">${text}</span>`;
  }

  function rowHtml(j, {unit:i,row:r,start,end}, y, T, w) {
    const t = treeOf(i), u = data.units[i], span = w[1] - w[0];
    const flags = t ? t.flat[5 * r + 4] : 0, part = X.layout.partOfRow(i, r), depth = t ? t.depth[r] : 0;
    const color = r === 0 ? (T.scheme === 'dark' ? '#4a505a' : '#a9b0ba') : part >= 0 ? T.cols[part] : T.unowned;
    const async = t && t.flow.root[r] > 0;
    const x0 = (start - w[0]) / span * 100, x1 = (end - w[0]) / span * 100;
    const neutral=r===0 ? color : T.unowned, baseFill=async ? X.mix(neutral,T.bg,.82) : neutral;
    let background=baseFill;
    if (t && x1>x0 && x1>0 && x0<100) {
      const a=t.flat[r*5+2], dur=t.flat[r*5+3], stops=[];
      const pos=us=>((us-a)/dur*100)+'%';
      const clock=M.nav.start[i];
      let last=a;
      X.layout.colors.visit(i,r,Math.max(a,(w[0]-clock)*1000),Math.min(a+dur,(w[1]-clock)*1000),(lo,hi,part)=>{
        if (lo>last) stops.push(baseFill+' '+pos(last)+' '+pos(lo));
        const tint=async ? X.mix(T.cols[part],T.bg,.82) : T.cols[part];
        stops.push(tint+' '+pos(lo)+' '+pos(hi));
        last=hi;
      });
      if (stops.length) {
        if (last<a+dur) stops.push(baseFill+' '+pos(last)+' 100%');
        background=stops.length===1 ? stops[0].split(' ')[0] : 'linear-gradient(to right,'+stops.join(',')+')';
      }
    }
    const isFolded = folded.get(i)?.has(r) ?? false, kids = t ? t.kids[r] : 0;
    let highlight = '';
    if (critical && t && x1 > 0 && x0 < 100) {
      const base = M.nav.start[i];
      for (const [a,b] of criticalIntervals(t,r,isFolded)) {
        const x = clamp((base+a/1000-w[0])/span*100,0,100), end = clamp((base+b/1000-w[0])/span*100,0,100);
        if (end > x) highlight += `<span class="tl-critical" style="left:${pct(x)};width:${pct(end-x)}"></span>`;
      }
    }
    const tw = kids ? `<button type="button" class="tl-tw" data-fold="${j}" aria-expanded="${!isFolded}" aria-label="${isFolded ? 'Open' : 'Fold'}">`
      + X.icon('chevron-right',12) + '</button>'
      : '<span class="tl-tw"></span>';
    const name = t ? t.names[t.flat[5 * r]] : X.UNIT;
    let label;
    if (r === 0) {
      const side = X.sideKey(u.g);
      label = `${X.glyph(side === 'left' || side === 'right' ? side : 'marker', T[side])}<span class="nm">${esc(u.l)}</span><span class="grp">${esc(X.groupName(u.g))}</span>`;
    } else label = `<i style="background:${color}"></i><span class="nm">${esc(name)}</span>`;
    // With a compilation selected the others recede, so it stands out wherever it is.
    const cls = `tl-row${r === 0 ? ' root' : ''}${i === S.sel ? ' sel' : S.sel !== null ? ' dim' : ''}${hi && hi.unit === i && hi.row === r ? ' on' : ''}${S.name === name ? ' named' : ''}`;
    return `<div class="${cls}" data-j="${j}" data-unit="${i}" data-row="${r}" style="top:${y.toFixed(1)}px">`
      + `<div class="tl-name" style="padding-left:${4 + depth * INDENT}px">${tw}${label}`
      + `${isFolded && t ? `<em>${t.size[r] - 1}</em>` : ''}${flags & 2 ? '<span class="tl-err">error</span>' : ''}</div>`
      + `<div class="tl-track"><span class="tl-bar${async ? ' async' : ''}" style="left:${pct(x0)};width:${pct(Math.max(0, x1 - x0))};--c:${color};background:${background}"></span>`
      + `${highlight}${durLabel(x0, x1, X.fmtUs(end - start))}</div></div>`;
  }

  function tipFor(j) {
    const {unit:i,row:r} = rowAt(j), u = data.units[i], t = treeOf(i);
    const criticalNote = critical && t ? (() => {
      const cp = X.criticalPath(t.tree,t.flow);
      return cp.reasons.length ? `Critical path estimate: ${cp.reasons.join('; ')}` : 'Critical path: sequential calls with recorded dependencies';
    })() : '';
    if (r === 0 || !t) {
      const top = u.p ? data.partition.map((p, q) => [p.label, u.p[q]]).sort((a, b) => b[1] - a[1]).slice(0, 2) : [];
      return [u.l, X.groupName(u.g), `${X.UNIT} ${X.fmtMs(u.ms)}`, ...top.map(([label, v]) => `${label} ${X.fmtPct(v)}`), criticalNote].filter(Boolean);
    }
    const f = t.flat, flags = f[5 * r + 4], dur = f[5 * r + 3] / 1000;
    // Self time: less what its synchronous children cover.
    let inner = 0;
    for (let q = r + 1; q < r + t.size[r]; q++) if (t.depth[q] === t.depth[r] + 1 && !(f[5 * q + 4] & 1)) inner += f[5 * q + 3] / 1000;
    const lines = [t.names[f[5 * r]], `${X.fmtMs(dur)} · self ${X.fmtMs(Math.max(0, dur - inner))}`, `from ${X.fmtMs(f[5 * r + 2] / 1000)} into ${u.l}`];
    lines.push(...X.layout.colors.describe(X.layout.colors.accumulate(new Map(),i,r)));
    if (t.flow.root[r] > 0) lines.push(t.flow.start[r] ? 'Starts a separate logical flow' : 'Within a separate logical flow');
    if (criticalNote) lines.push(criticalNote);
    return lines.filter((l, k) => l || k < 3);
  }

  // ---------------------------------------------------------------------------------------------------------

  X.timeline = {
    init, render,
    // The window follows a selection through X.nav; here its rows come up, unless it was picked from them, and the
    // other compilations' rows recede.
    selectionChanged(keepWindow) {
      if (!keepWindow) hi = null;
      if (S.sel !== null && !pickedHere) pending = S.sel;
      if (S.view === 'timeline' && M) { bringUp(); schedule(); }
    },
    invalidate() { M = null; },
  };
})();
