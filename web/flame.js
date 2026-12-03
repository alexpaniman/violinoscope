// Spans stacked on one canvas, in two modes as speedscope has them. The Timeline's flame chart (by time): every
// compilation in view where it ran or concatenated by unit, its asynchronous spans on a track per name
// below, in lanes that split only where they overlap; the stretch of time shown is the one the waterfall shares
// (X.nav), zoomed and panned like Perfetto. The Profile's flame graph (left heavy): spans with the same path merged,
// heaviest first, over the selected compilation or else everything in view: the compiler's line as one chart, then
// each asynchronous track as one, as the flame chart has them. Both have the strip above: by time it shows when each
// compilation ran, in left heavy the merged chart in miniature.
(function () {
  'use strict';
  const X = window.TX, S = X.S, data = X.data;
  const { $, clamp } = X;
  X.flameWindow = {
    zoom(d0, d1, fraction, factor, extent) {
      const span = d1 - d0, at = d0 + fraction * span, size = X.clamp(span * factor, 1e-6, extent * 1.2);
      return [at - fraction * size, at + (1 - fraction) * size];
    },
    pan(d0, d1, fraction) { const d = fraction * (d1 - d0); return [d0 + d, d1 + d]; },
  };
  const ROWH = 15, AXIS = 26, LEFT = 16, RIGHT = 20, ROWS = 8, ASYNC_HEAD = 12, TRACK_HEAD = 15;

  let root, canvas, ctx, W = 0, H = 0;
  let M = null;              // the model: the line, time folding, merged trees
  let win = null;            // the stretch on screen, in display units: the shared one by time, heavyWin in left heavy
  let heavyWin = { d0: 0, d1: 1 }, heavyBack = [];
  const focused = () => S.tab === 'profile' && ['callers', 'callees'].includes(S.prof);
  const profileKey = () => (S.tab === 'profile' && S.prof === 'compare') ? 'compare' : focused() ? `${S.prof}|${S.profileRoot}` : 'flame';
  let scrollY = 0, dirty = 0, hot = null, spanHi = null, mergeTimer = 0, pendingFocus = null;

  function init() {
    root = $('flame');
    canvas = $('flame-canvas');
    ctx = canvas.getContext('2d');
    // Spans arriving: the merged chart takes them in, at most every quarter second while it is on screen.
    X.on('chunk', () => {
      if (!M) return;
      const merge = () => { if (M) M.merged = M.heavy = null; };
      if (S.view === 'flame' && S.flame === 'heavy') { clearTimeout(mergeTimer); mergeTimer = setTimeout(() => { merge(); request(); }, 250); return; }
      merge();
      if (S.view === 'flame') request();
    });
    X.on('window', opts => {
      if (opts.focus) pendingFocus = opts.focus;
      else if (opts.unit !== undefined) pendingFocus = {unit:opts.unit, row:0};
      if (S.view === 'flame' && S.flame === 'time') request();
    });
  }

  // The stretch on screen, read again wherever it is used: it moves from outside too.
  function sync() {
    if (S.flame === 'heavy') win = heavyWin;
    else { const w = X.nav.win(); win = { d0: w[0], d1: w[1] }; }
    return win;
  }

  // ---------------------------------------------------------------------------------------------------------
  // The model.

  function build() {
    const nav = X.nav.model(), units = nav.units;
    // The line: compilations one after another. Two that really overlap would get a second line.
    const lines = [], pos = new Map(), trackDepths = Array.from({length:X.TRACKS.length}, () => []);
    for (const i of units) {
      const d = nav.start[i], e = d + data.units[i].ms;
      let line = S.timeline === 'unit' ? lines[0] : lines.find((l) => l.end <= d);
      if (!line) { line = { units: [], raw:[], d0: [], d1: [], spanStart: [], spanEnd: [], disjoint: [], reach: [], end: -Infinity, depth:ROWS }; lines.push(line); line.number = lines.length; }
      pos.set(i, { line, j: line.units.length });
      line.units.push(i); line.d0.push(d); line.d1.push(e);
      const [start, end] = X.spanExtent(i);
      line.spanStart.push(d+start); line.spanEnd.push(d+end);
      line.disjoint.push(X.hasSpans(i));
      line.reach.push(Math.max(line.reach.at(-1) ?? -Infinity, d + end));
      line.end = e;
      line.depth = Math.max(line.depth, X.mainDepthOf(i)+1);
      if (X.TRACKS.length) X.trackDepthsOf(i)?.forEach((lanes, k) => lanes.forEach((depth, lane) => {
        trackDepths[k][lane] = Math.max(trackDepths[k][lane] || 0, depth);
      }));
    }
    for (const line of lines) {
      line.enter = new Float64Array(line.units.length);
      for (let j = line.units.length - 1; j >= 0; j--) {
        line.enter[j] = Math.min(line.enter[j+1] ?? Infinity, line.spanStart[j]);
        // A separate raster pass is safe when no other recording on the line can paint
        // over it. Include asynchronous tails and events before the unit root.
        line.disjoint[j] &&= (line.reach[j-1] ?? -Infinity)<=line.spanStart[j] &&
          (line.enter[j+1] ?? Infinity)>=line.spanEnd[j];
      }
    }
    M = { key: `${nav.key}|${profileKey()}`, nav, units, lines, pos, trackDepths, heavy: null };
    return M;
  }

  function model() {
    const nav = X.nav.model();
    if (!M || M.key !== `${nav.key}|${profileKey()}`) {
      cancelAnimationFrame(anim);
      if (!M || M.nav.viewKey !== nav.viewKey) scrollY = 0;
      build(); heavyBack = [];
    }
    return M;
  }

  const chartCache = new Map();
  let chartRows = 0;
  function chartSpans(i) {
    if (chartCache.has(i)) {
      const cached=chartCache.get(i);
      chartCache.delete(i); chartCache.set(i,cached); return cached;
    }
    const raw = X.rawSpans(i);
    if (!raw) return null;
    const {flat:f,flow} = raw, levels = [];
    for (let r=0; r<f.length/5; r++) {
      if (!flow.root[r]) (levels[flow.depth[r]] ||= []).push(r);
    }
    const index = levels.map(rows => {
      rows.sort((a,b)=>f[a*5+2]-f[b*5+2] || a-b);
      const reach = new Float64Array(rows.length);
      rows.forEach((r,k)=>{reach[k]=Math.max(k ? reach[k-1] : -Infinity,f[r*5+2]+f[r*5+3]);});
      return {rows:Int32Array.from(rows),reach};
    });
    const value = {...raw, levels:index, asyncRows:flow.asyncRows, maxDepth:flow.mainDepth, links:raw.tree.links || []};
    const n=flow.root.length;
    while (chartRows+n>100000 && chartCache.size) {
      const first=chartCache.keys().next().value;
      chartRows-=chartCache.get(first).flow.root.length;
      chartCache.delete(first);
    }
    chartRows+=n; chartCache.set(i,value); return value;
  }
  function* visibleRows(sp, a, scale, first, last, links, density, offset) {
    const f = sp.flat, lo = (LEFT-a)/scale*1000, hi = (W-RIGHT-a)/scale*1000;
    for (let depth=first; depth<Math.min(sp.levels.length,last); depth++) {
      const line = sp.levels[depth];
      if (!line) continue;
      let left=0, right=line.rows.length;
      while (left<right) { const mid=(left+right)>>>1; if (line.reach[mid]<lo) left=mid+1; else right=mid; }
      let lastPixel;
      for (let k=left; k<line.rows.length; k++) {
        const r=line.rows[k];
        if (f[r*5+2]>hi) break;
        // A second subpixel span at the same depth and pixel has no separate hit target.
        // Keep all linked rows in the selected compilation for flow endpoints.
        if (!links && f[r*5+3]*scale*density < 1000) {
          const pixel=Math.floor((a+f[r*5+2]/1000*scale)*density+offset);
          if (pixel===lastPixel) continue;
          lastPixel=pixel;
        }
        yield r;
      }
    }
    yield* sp.asyncRows;
  }
  // Left heavy, as in speedscope: spans with the same path merged, heaviest first, on an axis of their summed time:
  // over what is selected, a compilation, or else every compilation in view. As in the flame chart, the compiler's
  // spans make one chart and each asynchronous track another, so the time spent beside the compiler shows in full:
  // spans that overlap add up. Everything in view is merged once (M.merged); a selection only merges its own spans.
  // dur, self and n read a node's total time, self time and count for the current selection.
  function mergeHeavy() {
    if ((S.tab === 'profile' && S.prof === 'compare')) {
      const c=X.comparison.selection(), {root}=X.comparison.paths(c.pairs);
      const empty = () => ({depth:-1,kids:new Map(),part:-1});
      const nodes=[empty()], trackRoots=[];
      function append(n,parent,async) {
        const index=nodes.length, kids=new Map();
        nodes.push({name:n.name, depth:nodes[parent].depth+1,async,kids,part:-1,value:n.value,weight:n.weight});
        nodes[parent].kids.set(n.id,index);
        for(const child of n.children.values()) append(child,index,async);
      }
      for(const n of root.children.values()) {
        const async=n.path[0][0]==='track';
        let parent=0;
        if(async){parent=nodes.length;nodes.push(empty());trackRoots.push(parent);}
        append(n,parent,async);
      }
      const weight=k=>nodes[k].weight || 0;
      const total=[...nodes[0].kids.values()].reduce((sum,k)=>sum+weight(k),0) || 1;
      const chart=k=>chartTree(nodes,k,weight,1/total), sync=chart(0), tracks=trackRoots.map(chart);
      const moved=!M.heavy || M.heavy.sel!==S.sel;
      const count=c.independent ? c.groups.length : c.pairs.length;
      M.heavy={nodes,sync,tracks,total,comparison:c,sel:S.sel,unit:null,units:count,all:count,
        extent:Math.max(1,...tracks.map(t=>t.width))};
      if(moved)heavyWin={d0:0,d1:M.heavy.extent,key:M.key};
      return;
    }
    if (focused()) {
      const moved = !M.heavy || M.heavy.sel !== S.sel;
      const one = S.sel !== null && M.pos.has(S.sel),
        source = X.spans.focusTree(S.profileRoot, one ? [S.sel] : M.units),
        tree = source[S.prof], nodes = [{name:'',depth:-1,kids:new Map(),dur:0,self:0,n:0,part:-1}], roots = [];
      const append = (tree, parent, depth) => {
        const k = nodes.length, kids = new Map();
        nodes.push({...tree, depth, kids});
        nodes[parent].kids.set(tree.name,k);
        for (const child of tree.kids.values()) append(child,k,depth+1);
        return k;
      };
      append(tree,0,0);
      if (S.prof === 'callees') for (const flow of source.flows) {
        const root = nodes.length;roots.push(root);
        nodes.push({name:'',depth:-1,kids:new Map(),dur:flow.tree.dur,self:0,n:0,part:-1});
        append(flow.tree,root,0);
      }
      const total = tree.dur || 1, dur = k=>nodes[k].dur,
        chart = root=>chartTree(nodes,root,dur,1/total), sync=chart(0), tracks=roots.map(chart);
      M.heavy = {nodes,sync,tracks,total,units:source.loaded,all:source.all,unit:one?S.sel:null,sel:S.sel,
        focus:S.profileRoot,direction:S.prof,origins:source.origins,
        extent:Math.max(1,...tracks.map(t=>t.width)),dur,self:k=>nodes[k].self,inner:k=>dur(k)-nodes[k].self,n:k=>nodes[k].n};
      if (moved) heavyWin = {d0:0,d1:M.heavy.extent,key:M.key};
      return;
    }
    if (!M.merged) M.merged = mergeAll();
    const { nodes, into, chart, roots } = M.merged, moved = !M.heavy || M.heavy.sel !== S.sel;
    M.heavy = Object.assign({}, M.merged, { unit: null, sel: S.sel, dur: (k) => nodes[k].dur, self: (k) => nodes[k].self, inner: (k) => nodes[k].dur-nodes[k].self, n: (k) => nodes[k].n });
    if (S.sel !== null && M.pos.has(S.sel) && X.hasSpans(S.sel)) {
      const sp = X.spansOf(S.sel), own = new Float64Array(nodes.length), self = new Float64Array(nodes.length);
      const mixes = new Map(), raw=X.rawSpans(S.sel);
      const count = new Float64Array(nodes.length), map = new Int32Array(sp.rows.length);
      sp.rows.forEach((s, r) => {
        const pk = s.parent >= 0 ? map[s.parent] : 0, p = into(pk, s), k = nodes[p].kids.get(s.name);
        map[r] = k;
        own[k] += s.dur;
        if (!mixes.has(k)) mixes.set(k,new Map());
        X.layout.colors.accumulate(mixes.get(k),S.sel,r,raw);
        count[k]++;
        self[k] += s.self;
      });
      let total = 0;
      for (const k of nodes[0].kids.values()) total += own[k];
      total = total || 1;
      const mine = k=>own[k], selectedChart = r=>chart(r,mine,1/total);
      const sync=selectedChart(0), tracks=roots.map(selectedChart);
      Object.assign(M.heavy, { unit: S.sel, sync, tracks, total, units: 1, extent: Math.max(1, ...tracks.map((t) => t.width)),
        mix:k=>mixes.get(k), dur: mine, self: (k) => self[k], inner: (k) => own[k]-self[k], n: (k) => count[k] });
    }
    // Another selection starts on all of its chart.
    if (moved) heavyWin = { d0: 0, d1: M.heavy.extent, key: M.key };
  }
  function mergeAll() {
    const units = M.units;
    let loaded = 0;
    // Node 0 is the root of the compiler's chart, and 1 + k that of asynchronous track k.
    const roots = X.TRACKS.map((t, k) => 1 + k);
    const nodes = [0, ...roots].map((r) => ({ name: '', part: -1, depth: -1, async: r > 0, kids: new Map(), dur: 0, n: 0, self: 0 }));
    // Only a new flow starts at its track's root. Ordinary descendants remain under their flow's parent.
    const into = (pk, s) => (s.flowStart ? 1 + s.track : pk);
    for (const i of units) {
      if (!X.hasSpans(i)) continue;
      const raw=X.rawSpans(i), map = new Int32Array(raw.flat.length / 5);
      loaded++;
      X.eachSpan(i, (s, r) => {
        const pk = s.parent >= 0 ? map[s.parent] : 0, p = into(pk, s);
        let k = nodes[p].kids.get(s.name);
        if (k === undefined) {
          k = nodes.length;
          nodes.push({ name: s.name, part: s.part, depth: nodes[p].depth + 1, async: nodes[p].async, kids: new Map(), dur: 0, n: 0, self: 0 });
          nodes[p].kids.set(s.name, k);
        }
        nodes[k].dur += s.dur;
        X.layout.colors.accumulate(nodes[k].mix ||= new Map(),i,r,raw);
        nodes[k].n++;
        nodes[k].self += s.self;
        map[r] = k;
      });
    }
    for (const root of [0, ...roots]) for (const k of nodes[root].kids.values()) nodes[root].dur += nodes[k].dur;
    const total = nodes[0].dur || 1;
    const chart = (root, weight, scale) => chartTree(nodes,root,weight,scale);
    const all = (k) => nodes[k].dur;
    const sync = chart(0, all, 1 / total), tracks = roots.map((r) => chart(r, all, 1 / total));
    if (loaded < units.length) X.prefetchChunks();
    return { nodes, into, chart, roots, total, sync, tracks, units: loaded, all: units.length, extent: Math.max(1, ...tracks.map((t) => t.width)) };
  }

  // A chart: each node as wide as its weight, children heaviest first, squeezed into their parent where they ran
  // beside each other and together outweigh it.
  function chartTree(nodes, root, weight, scale) {
    const rects = [], levels = [];
    let maxDepth = -1;
    const lay = (k, x0, sc, end) => {
      const node = nodes[k];
      if (node.depth >= 0) {
        const bar = { x0, x1: end, depth: node.depth, node, k, w: weight(k) };
        rects.push(bar);
        (levels[node.depth] ||= []).push(bar);
        maxDepth = Math.max(maxDepth, node.depth);
      }
      const list = [...node.kids.values()].filter((j) => weight(j) > 0).sort((a, b) => weight(b) - weight(a));
      const sum = list.reduce((acc, j) => acc + weight(j), 0);
      const inner = node.depth >= 0 && sum > weight(k) ? weight(k) / sum : 1;
      let x = x0;
      const childScale=sc*inner;
      for (let i=0;i<list.length;i++) {
        const j=list[i], fillsParent=node.depth>=0 && i===list.length-1 && sum>=weight(k);
        const next=fillsParent ? end : Math.min(end,x+weight(j)*childScale);
        lay(j,x,childScale,next);
        x=next;
      }
    };
    lay(root, 0, scale, Infinity);
    return { rects, levels, maxDepth, width: rects.reduce((m, rc) => Math.max(m, rc.x1), 0) };
  }

  function heavyColor(node,T) {
    if(node.value) {
      const ratio=node.value.speed;
      if(Number.isNaN(ratio) || ratio===1) return T.line;
      const intensity=Math.min(1,Math.abs(Math.log2(ratio))/2);
      return X.mix(T.line,ratio>1 ? '#249077' : '#cd6448',intensity);
    }
    if (node.depth===0 && !node.async) return T.scheme==='dark' ? '#4a505a' : '#a9b0ba';
    return T.cols[node.part] ?? T.unowned;
  }

  // A merged graph has no common clock. Pack children in graph order, then use
  // the measured phase mix left over for the parent's own width. One strip per
  // track gives every ancestor (and the minimap) the same horizontal boundaries.
  function phaseStrip(chart,h) {
    if (chart.strip) return chart.strip;
    const runs=[], mix=k=>h.mix ? h.mix(k) : h.nodes[k].mix;
    let index=0;
    function append(end,part) {
      const last=runs.at(-1);
      if (last?.part===part) last.end=end;
      else runs.push({end,part});
    }
    function visit() {
      const bar=chart.rects[index++];
      let x=bar.x0;
      while (index<chart.rects.length && chart.rects[index].depth>bar.depth) x=visit();
      if (x<bar.x1) {
        const self=new Map(mix(bar.k));
        for (const child of bar.node.kids.values())
          for (const [part,us] of mix(child) || []) self.set(part,(self.get(part)||0)-us);
        const parts=[...self].filter(([,us])=>us>0).sort(([a],[b])=>a-b);
        const total=parts.reduce((sum,[,us])=>sum+us,0), width=bar.x1-x;
        if (!total) append(bar.x1,bar.node.part);
        for (let j=0;j<parts.length;j++) {
          const [part,us]=parts[j];
          x=Math.min(bar.x1,x+width*us/total);
          append(j===parts.length-1 ? bar.x1 : x,part);
        }
      }
      return bar.x1;
    }
    while (index<chart.rects.length) visit();
    chart.strip=runs;
    return runs;
  }
  function visitStrip(strip,start,end,draw) {
    let lo=0, hi=strip.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (strip[mid].end<=start) lo=mid+1; else hi=mid;
    }
    for (let j=lo;j<strip.length && start<end;j++) {
      const stop=Math.min(end,strip[j].end);
      if (stop>start) draw(start,stop,strip[j].part);
      start=stop;
    }
  }

  // A label can cross two fills with very different luminance.
  function barText(text,x,y,base) {
      ctx.strokeStyle=base;
    ctx.lineWidth=2;
    ctx.lineJoin='round';
    ctx.strokeText(text,x,y);
    ctx.fillStyle=ink(base);
    ctx.fillText(text,x,y);
  }

  // The overview strip in left heavy: the merged chart in miniature.
  function drawMini(c, w, h, T) {
    model();
    if (!M.heavy || M.heavy.sel !== S.sel) mergeHeavy();
    const hv = M.heavy, rows = Math.max(1, hv.sync.maxDepth + 1), rh = (h - 6) / rows, ext = hv.extent;
    const width = Math.max(1, Math.ceil(w)), height = Math.max(1, Math.ceil(h - 6));
    const strip=!hv.comparison && S.slabColors.profile==='through' ? phaseStrip(hv.sync,hv) : null;
    const pixels = new Int32Array(width * height).fill(-1), weights = new Float32Array(pixels.length);
    // Many call paths occupy the same minimap pixel. Paint its widest contributor once.
    hv.sync.rects.forEach((rc, k) => {
      const y = Math.min(height - 1, Math.floor(rc.depth * rh)), a = Math.max(0, Math.floor(rc.x0 / ext * width));
      const b = Math.min(width, Math.max(a + 1, Math.ceil(rc.x1 / ext * width))), weight = rc.x1 - rc.x0;
      for (let x = a; x < b; x++) { const p = y * width + x; if (weight > weights[p]) { weights[p] = weight; pixels[p] = k; } }
    });
    for (let y = 0; y < height; y++) for (let x = 0; x < width;) {
      const k = pixels[y * width + x];
      let end = x + 1;
      while (end < width && pixels[y * width + end] === k) end++;
      if (k >= 0) {
        const bar=hv.sync.rects[k], h=Math.max(1,rh-.5);
        if (strip) visitStrip(strip,x/w*ext,end/w*ext,(a,b,part)=>{
          c.fillStyle=T.cols[part] ?? T.unowned; c.fillRect(a/ext*w,3+y,(b-a)/ext*w,h);
        });
        else { c.fillStyle=heavyColor(bar.node,T); c.fillRect(x,3+y,end-x,h); }
      }
      x = end;
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // The window.

  // Everything: all of the time shown, or all of the merged chart.
  function fit(animate) {
    if (S.flame === 'heavy') setWindow(0, heavyExtent(), animate);
    else X.nav.fitAll();
  }
  function heavyExtent() {
    model();
    if (!M.heavy || M.heavy.sel !== S.sel) mergeHeavy();
    return M.heavy.extent;
  }

  // By time the shared stretch moves, and both views follow; left heavy has its own.
  let anim = 0;
  function setWindow(d0, d1, animate, remember = animate) {
    if (S.flame === 'time') { X.nav.set(d0, d1, { animate, push: animate }); return; }
    cancelAnimationFrame(anim);
    if (remember && (d0 !== heavyWin.d0 || d1 !== heavyWin.d1)) { heavyBack.push([heavyWin.d0, heavyWin.d1]); if (heavyBack.length > 100) heavyBack.shift(); }
    if (!animate) { heavyWin = { d0, d1, key: heavyWin.key }; request(); X.nav.draw(); return; }
    const a = { ...heavyWin }, start = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - start) / 220), e = 1 - Math.pow(1 - k, 3);
      // Glide in log space for the width, so zooming feels even.
      const wa = a.d1 - a.d0, wb = d1 - d0, w = Math.exp(Math.log(wa) + (Math.log(wb) - Math.log(wa)) * e);
      const ca = (a.d0 + a.d1) / 2, cb = (d0 + d1) / 2, c = ca + (cb - ca) * e;
      heavyWin = { d0: c - w / 2, d1: c + w / 2, key: a.key };
      paint();
      X.nav.draw();
      if (k < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  }

  function zoomAt(px, factor) {
    sync();
    if (S.flame === 'heavy') { setWindow(...X.flameWindow.zoom(win.d0, win.d1, (px - LEFT) / (W - LEFT - RIGHT), factor, heavyExtent())); return; }
    const span = win.d1 - win.d0, at = win.d0 + (px - LEFT) / (W - LEFT - RIGHT) * span;
    const ns = S.flame === 'heavy' ? clamp(span * factor, 1e-6, 1.2 * heavyExtent()) : span * factor;
    setWindow(at - (at - win.d0) * ns / span, at + (win.d1 - at) * ns / span);
  }
  function pan(dxPx) {
    sync();
    setWindow(...X.flameWindow.pan(win.d0, win.d1, dxPx / (W - LEFT - RIGHT)));
  }

  // ---------------------------------------------------------------------------------------------------------
  // Painting.

  function request() { if (!dirty) dirty = requestAnimationFrame(() => { dirty = 0; paint(); }); }

  // Prefix maxima retain every compilation whose async tail reaches the window, however many roots ended since.
  function visible(line) {
    let lo = 0, hi = line.units.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (line.reach[m] < win.d0) lo = m + 1; else hi = m; }
    let end = lo, upper = line.units.length;
    while (end < upper) {
      const mid=(end+upper) >>> 1;
      if (line.enter[mid] <= win.d1) end=mid+1; else upper=mid;
    }
    return [lo,end];
  }

  let geometry;
  function layout(top = X.contentTop()+AXIS) {
    if (geometry?.model===M && geometry.top===top && geometry.height===H && geometry.scroll===scrollY) return geometry;

    let y = top + 6 - scrollY;
    // Zoom changes only the horizontal scale. Lane positions and depths belong to the filtered recording.
    const lines = M.lines.map((line) => {
      const depth = line.depth;
      const heading = M.lines.length > 1 ? TRACK_HEAD : 0;
      const l = {line, y0:y+heading, depth, heading}; y += heading+depth*ROWH+4; return l;
    });
    const depths = M.trackDepths, n = depths.map((lanes) => Array.from({length:lanes.length}, (_, k) => lanes[k] || 1).reduce((a, b) => a + b, 0));
    const total = n.reduce((a, b) => a + b, 0);
    let lanes = null;
    if (total) {
      // A track per span name, as in Perfetto, each its name and its lanes, as tall as a row of the line above until
      // they would not fit on screen: then with many lanes each is a pixel, and they read as how many ran at once.
      const head = y + 6, used = n.filter((c) => c).length;
      const room = H - (head + ASYNC_HEAD + scrollY) - 12 - used * (TRACK_HEAD + 4);
      const h = clamp(Math.floor(room / total), 1, ROWH);
      const tracks = new Array(n.length).fill(null);
      let ty = head + ASYNC_HEAD - 6, base = 0;
      n.forEach((c, k) => {
        if (!c) return;
        let offset = 0;
        const offsets = Array.from({length:depths[k].length}, (_, lane) => { const at = offset; offset += depths[k][lane] || 1; return at; });
        tracks[k] = { name: X.TRACKS[k].name, head: ty, y0: ty + TRACK_HEAD, n: c, base, offsets };
        base += c;
        ty += TRACK_HEAD + c * h + 4;
      });
      lanes = { head, h, tracks, total };
      y = ty;
    }
    return geometry={model:M,top,height:H,scroll:scrollY,bottom:y+scrollY+12,lines,lanes};
  }

  function paint() {
    if (S.view !== 'flame' || !M) return;
    if (S.flame==='time' && M.nav!==X.nav.model()) model();
    const T = X.T;
    ctx.setTransform(...X.toView(X.fitCanvas(canvas, W, H, X.layerView(root, W, H))));
    ctx.clearRect(0, 0, W, H);
    if (S.flame === 'heavy' && (!M.heavy || M.heavy.sel !== S.sel)) mergeHeavy();
    sync();
    const x0 = LEFT, x1 = W - RIGHT, span = win.d1 - win.d0, scale = (x1 - x0) / span;
    const X_ = (d) => x0 + (d - win.d0) * scale;
    const top = X.contentTop() + AXIS;
    hot = { bars: [], strips: [], ticks: [] };
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, top, W, H - top);
    ctx.clip();
    ctx.font = `500 11px ${X.SANS}`;
    ctx.textBaseline = 'middle';
    if (S.flame === 'heavy') paintHeavy(top, X_, T);
    else {
      let L = layout(top);
      if (pendingFocus) {
        const {unit, row} = pendingFocus, line = M.pos.get(unit)?.line;
        const l = L.lines.find(l => l.line === line), sp = l && chartSpans(unit);
        if (sp && row < sp.flat.length / 5) {
          const fr = sp.flow.root[row];
          let y = l.y0 + sp.flow.depth[row] * ROWH;
          if (fr > 0) {
            const track = X.trackIndex.get(sp.names[sp.flat[fr * 5]]), lane = sp.flat[fr * 5 + 4] >>> 10;
            const tr = L.lanes?.tracks[track];
            if (tr) y = tr.y0 + (tr.offsets[lane] + sp.flow.depth[row]) * L.lanes.h;
          }
          if (!pendingFocus.reveal || y < L.top || y + ROWH > H) {
            scrollY = clamp(scrollY + y - (L.top + 6 + l.heading), 0, Math.max(0, L.bottom - H));
          }
        }
        pendingFocus = null;
        L = layout();
      }
      if (scrollY > Math.max(0, L.bottom - H)) { scrollY = Math.max(0, L.bottom - H); L = layout(); }
      paintTime(L, X_, scale, T);
    }
    ctx.restore();
    paintAxis(top, X_, T);
  }

  // A tick label beside its tick, or before it at the right edge.
  function tickLabel(label, x, y) {
    const w = X.textWidth(label, 11, 400);
    ctx.fillText(label, x + 3 + w > W - 4 ? x - 3 - w : x + 3, y);
  }

  function paintAxis(top, X_, T) {
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, top - AXIS, W, AXIS);
    ctx.strokeStyle = T.line;
    ctx.beginPath(); ctx.moveTo(LEFT, top - 0.5); ctx.lineTo(W - RIGHT, top - 0.5); ctx.stroke();
    ctx.font = `400 11px ${X.SANS}`;
    ctx.fillStyle = T.muted;
    ctx.textBaseline = 'alphabetic';
    if (S.flame === 'heavy') {
      // Summed time of everything in view.
      const h = M.heavy;
      for (const { x, label } of durationTicks(h.total, X_)) {
        ctx.fillRect(Math.round(x), top - 5, 1, 5);
        tickLabel(label, x, top - 8);
      }
      // While spans still come in, over everything in view: said at the right, over the ticks it would cross.
      if (h && h.unit === null && h.units < h.all) {
        const note = `Loading spans: ${X.fmtInt(h.units)} of ${X.fmtInt(h.all)}`, nw = X.textWidth(note, 10.5, 400);
        ctx.fillStyle = T.bg;
        ctx.fillRect(W - RIGHT - nw - 12, top - 22, nw + 12, 16);
        ctx.fillStyle = T.muted;
        ctx.fillText(note, W - RIGHT - nw, top - 8);
      }
      return;
    }
    // Each run's title where it starts, or held at the left while it is in view, and the clock's ticks around them.
    const labels = X.runLabels(M.nav, win.d0, win.d1, W - LEFT - RIGHT);
    for (const { d, label } of X.clockTicks(M.nav, win.d0, win.d1, W - LEFT - RIGHT, labels)) {
      const x = X_(d);
      ctx.fillRect(Math.round(x), top - 5, 1, 5);
      tickLabel(label, x, top - 8);
    }
    ctx.font = `500 11px ${X.SANS}`;
    ctx.fillStyle = T.ink;
    for (const l of labels) ctx.fillText(l.text, LEFT + l.x, top - 8);
    // A folded idle stretch is only a break in the axis; where one run ends and the next begins, a line through it.
    for (const g of M.nav.gaps) {
      const x = X_((g.d0 + g.d1) / 2);
      if (x < LEFT || x > W - RIGHT) continue;
      breakMark(x, top - 0.5, T);
    }
    ctx.fillStyle = T.line;
    for (const d of M.nav.breaks) {
      const x = Math.round(X_(d));
      if (x >= LEFT && x <= W - RIGHT) ctx.fillRect(x, top - AXIS + 4, 1, AXIS - 4);
    }
  }

  // An axis break: two short slants across the axis line, nothing behind them.
  function breakMark(x, y, T) {
    ctx.strokeStyle = T.muted;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x - 4.5, y + 3); ctx.lineTo(x - 0.5, y - 3);
    ctx.moveTo(x + 0.5, y + 3); ctx.lineTo(x + 4.5, y - 3);
    ctx.stroke();
  }

  function paintTime(L, X_, scale, T) {
    const xL = LEFT, xR = W - RIGHT;
    ctx.fillStyle = T.grid;
    for (const d of X.nav.unitBreaks(win.d0, win.d1, xR-xL)) ctx.fillRect(Math.round(X_(d)), L.top, 1, H-L.top);
    // Where one run ends and the next begins, a line from the axis down.
    ctx.fillStyle = T.line;
    for (const d of M.nav.breaks) {
      const x = Math.round(X_(d));
      if (x >= xL && x <= xR) ctx.fillRect(x, L.top, 1, H - L.top);
    }
    // The asynchronous tracks below a rule, each under its span name.
    if (L.lanes) {
      ctx.fillStyle = T.grid;
      ctx.fillRect(xL, Math.round(L.lanes.head) - 0.5, xR - xL, 1);
      ctx.fillStyle = T.muted;
      ctx.font = `400 10.5px ${X.SANS}`;
      for (const tr of L.lanes.tracks) {
        if (tr && tr.head>=L.top-TRACK_HEAD && tr.head<=H) ctx.fillText(tr.name,xL,tr.head+TRACK_HEAD/2);
      }
    }
    ctx.font = `500 11px ${X.SANS}`;
    flows = null;
    for (const l of L.lines) {
      if (l.heading && l.y0 >= L.top && l.y0 - l.heading < H) {
        ctx.fillStyle = T.muted;
        ctx.font = `400 10.5px ${X.SANS}`;
        ctx.fillText(`Concurrent lane ${l.line.number}`, xL, l.y0 - 4);
        ctx.font = `500 11px ${X.SANS}`;
      }
      if (L.lanes || (l.y0 <= H && l.y0 + l.depth * ROWH >= L.top)) paintLine(l, L.lanes, X_, scale, T, xL, xR, L.top);
    }
    paintFlows(T);
  }

  // Links of the selected compilation's spans, as Perfetto draws flows: an arrow from what a span waited for to it
  // (depends_on, end to end), or from what it followed to its start (follows_from).
  let flows = null;
  function paintFlows(T) {
    if (!flows) return;
    const { pos, links } = flows;
    ctx.save();
    ctx.strokeStyle = T.ink;
    ctx.fillStyle = T.ink;
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = 1.2;
    for (let k = 0; k < links.length; k += 3) {
      if (!links[k + 2]) continue;
      const a = pos.get(links[k]), b = pos.get(links[k + 1]);
      if (!a || !b) continue;
      const x1 = b.x1, y1 = b.y, x2 = links[k + 2] === 2 ? a.x0 : a.x1, y2 = a.y;
      arrow(x1, y1, x2, y2);
    }
    ctx.restore();
  }
  function arrow(x1, y1, x2, y2) {
    // Bulging right where the ends nearly line up, else an S from one to the other.
    const near = Math.abs(x2 - x1) < 24, d = near ? 18 : Math.max(10, (x2 - x1) / 2);
    const c1x = x1 + d, c2x = near ? x2 + d : x2 - d;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.bezierCurveTo(c1x, y1, c2x, y2, x2, y2);
    ctx.stroke();
    // The curve arrives level, so the head points along it: right, or back left when it bulged past.
    const ang = x2 >= c2x ? 0 : Math.PI;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - 6 * Math.cos(ang - 0.45), y2 - 6 * Math.sin(ang - 0.45));
    ctx.lineTo(x2 - 6 * Math.cos(ang + 0.45), y2 - 6 * Math.sin(ang + 0.45));
    ctx.closePath();
    ctx.fill();
  }

  let palette, trackFills;
  const labelInk = new Map();
  function shade(T,color) {
    if (palette!==T) { palette=T; trackFills=new Map(); }
    if (!trackFills.has(color)) trackFills.set(color,X.mix(color,T.bg,0.8));
    return trackFills.get(color);
  }
  function ink(fill) {
    if (!labelInk.has(fill)) labelInk.set(fill,X.inkOn(fill));
    return labelInk.get(fill);
  }
  // One source pixel per physical column and visible stack depth. The ID buffers refer to
  // exactly the samples that were painted, so a tooltip cannot land in a recorded gap.
  function prepareStrip(l,first,last,density,offset) {
    const width=canvas.width, height=last-first;
    let strip=l.strip;
    if (!strip || strip.width!==width || strip.height!==height) {
      strip=l.strip={width,height,pixels:new Int32Array(width*height),owners:new Int32Array(width),
        units:new Int32Array(width*height),rows:new Int32Array(width*height)};
    } else strip.pixels.fill(0);
    Object.assign(strip,{first,last,density,offset,y0:l.y0+first*ROWH,outlines:null});
    return strip;
  }

  // Zero is transparent. The next two slots are the root and unowned paint.
  const ROOT_FILL=1, NEUTRAL_FILL=2, FIRST_PHASE=3;
  function paintStrip(strip,T,root) {
    const {width,height,pixels,density,offset,y0}=strip;
    const groups=[new Map(),new Map()];
    for (let d=0;d<height;d++) {
      const row=d*width;
      for (let x=0;x<width;) {
        const sample=pixels[row+x], start=x++;
        while (x<width && pixels[row+x]===sample) x++;
        if (!sample) continue;
        const color=Math.abs(sample), paths=groups[Number(sample<0)];
        const fill=color===ROOT_FILL ? root : color===NEUTRAL_FILL ? T.unowned : T.cols[color-FIRST_PHASE];
        let path=paths.get(fill);
        if (!path) paths.set(fill,path=new Path2D());
        path.rect((start-offset)/density,y0+d*ROWH,(x-start)/density,ROWH-1);
      }
    }
    const alpha=ctx.globalAlpha;
    for (const [dim,paths] of groups.entries()) {
      ctx.globalAlpha=dim ? alpha*.3 : alpha;
      for (const [fill,path] of paths) { ctx.fillStyle=fill;ctx.fill(path); }
    }
    ctx.globalAlpha=1;
    if (strip.outlines) { ctx.strokeStyle=T.ink;ctx.lineWidth=1.5;ctx.stroke(strip.outlines); }
  }
  function sampleUnit(strip,sp,i,start,stop,a,scale) {
    const {width,density,offset,first,last}=strip, {flat,flow}=sp;
    const pxPerUs=scale*density/1000, origin=a*density+offset;
    const through=S.slabColors.timeline === 'through';
    if (through) X.layout.colors.sampleMain(i,(start+.5-origin)/pxPerUs,1/pxPerUs,strip.owners,start,stop);
    // The compact trace is already in memory. Scan it once and emit only covered pixels.
    // Overlapping spans at the same depth follow the detailed painter's (start, row) order.
    for (let r=0;r<flow.root.length;r++) {
      const d=flow.depth[r];
      if (flow.root[r] || d<first || d>=last) continue;
      const begin=flat[r*5+2], dur=flat[r*5+3], sx=origin+begin*pxPerUs, bw=dur*pxPerUs;
      let left=Math.max(start,Math.ceil(sx-.5));
      let right=Math.min(stop,Math.ceil(sx+bw-(bw>3*density ? density : 0)-.5));
      const tick=right<=left;
      if (tick) {
        // Keep isolated subpixel events visible. A real sample takes precedence in a shared pixel.
        left=Math.floor(sx+bw/2);
        if (left<start || left>=stop) continue;
        right=left+1;
      }
      const match=S.name!==null && sp.names[flat[r*5]]===S.name;
      if (match) {
        (strip.outlines ||= new Path2D()).rect((sx-offset)/density+.75,strip.y0+(d-first)*ROWH+.75,
          Math.max(1,bw/density-1.5),ROWH-2.5);
      }
      const opacity=S.name===null || match ? 1 : -1;
      const base=(d-first)*width, neutral=d===0 ? ROOT_FILL : NEUTRAL_FILL;
      const colorStart=origin+flow.lo[r]*pxPerUs, colorEnd=origin+flow.hi[r]*pxPerUs;
      const part=through || d===0 ? -1 : X.layout.partOfRow(i,r);
      const solid=part<0 ? neutral : FIRST_PHASE+part;
      for (let x=left;x<right;x++) {
        const pos=base+x;
        if (strip.pixels[pos] && strip.units[pos]===i) {
          const previous=strip.rows[pos];
          if (tick || (previous>=0 && flat[previous*5+2]>begin)) continue;
        }
        const owner=strip.owners[x];
        const color=through && owner>=0 && colorStart<=x+.5 && x+.5<colorEnd ? FIRST_PHASE+owner : solid;
        strip.pixels[pos]=opacity*color;
        strip.units[pos]=i; strip.rows[pos]=tick ? ~r : r;
      }
    }
  }

  function paintLine(l, lanes, X_, scale, T, xL, xR, top) {
    const line = l.line;
    const firstDepth=Math.max(0,Math.floor((top-l.y0)/ROWH)), lastDepth=Math.ceil((H-l.y0)/ROWH);
    const [lo, end] = visible(line);
    // Multiple subpixel spans on one row can share a physical pixel.
    const lastPx = new Float64Array(1 + l.depth + (lanes ? lanes.total : 0)).fill(-1);
    const root = T.scheme === 'dark' ? '#4a505a' : '#a9b0ba';
    const dim = S.name !== null, through = S.slabColors.timeline === 'through';
    const laneH = lanes ? lanes.h : 0, gapY = laneH >= 6 ? 1 : 0;
    const transform=ctx.getTransform(), density=transform.a, offset=transform.e;
    const pixel=x=>Math.ceil(x*density+offset-.5);
    let strip, asyncTicks;
    function flushTicks() {
      if (!asyncTicks) return;
      ctx.globalAlpha=S.sel===null ? 1 : .4;
      ctx.fillStyle=T.faint; ctx.fill(asyncTicks);
      ctx.globalAlpha=1; asyncTicks=null;
    }
    for (let j = lo; j < end; j++) {
      const i = line.units[j], a = X_(line.d0[j]), b = X_(line.d1[j]), w = b - a;
      const sel = i === S.sel;
      // No main span in this unit can fit text. Rasterize its actual intervals at device
      // pixel centers. Units with overlapping tails retain the ordinary draw order.
      const spanStart=X_(line.spanStart[j]), spanEnd=X_(line.spanEnd[j]);
      const compact=!sel && spanHi?.unit!==i && spanEnd-spanStart<=26 && line.disjoint[j];
      const start=Math.max(0,pixel(spanStart)), stop=Math.min(canvas.width,pixel(spanEnd));
      let isolated=false;
      if (compact && w<1 && l.y0+ROWH>top && l.y0<H) {
        // Leave an isolated event a one-CSS-pixel click target at any device scale.
        const px=Math.floor(a);
        isolated=(j===0 || X_(line.reach[j-1])<=px) &&
          (j+1===line.units.length || X_(line.enter[j+1])>=px+1);
        if (isolated) hot.ticks.push({i,r:0,x0:px,x1:px+1,y0:l.y0,y1:l.y0+ROWH-1});
      }
      if (compact && stop<=start && !isolated) continue;
      const sp = compact ? (line.raw[j] ||= X.rawSpans(i)) : chartSpans(i);
      if (compact) {
        // An event narrower than one device pixel can still stand alone in that pixel.
        const left=stop>start ? start : Math.floor(spanStart*density+offset);
        const right=stop>start ? stop : left+1;
        if (left>=0 && right<=canvas.width && firstDepth<lastDepth && lastDepth>0 && firstDepth<l.depth) {
          if (!strip) {
            strip=prepareStrip(l,firstDepth,Math.min(l.depth,lastDepth),density,offset);
            hot.strips.push(strip);
          }
          sampleUnit(strip,sp,i,left,right,a,scale);
        }
        if (!sp.flow.asyncRows.length || !lanes || lanes.head>=H) continue;
      }
      // With a compilation selected the others recede, as in the Timeline.
      const fade = S.sel !== null && !sel ? 0.4 : 1;
      if (sel) {
        ctx.fillStyle = T.sel;
        ctx.globalAlpha = 0.07;
        ctx.fillRect(a - 2, l.y0 - 2, w + 4, (sp ? sp.maxDepth + 1 : ROWS) * ROWH + 3);
        ctx.globalAlpha = 1;
      }
      if (sp) {
        // Its links, once it is wide enough for them to read.
        if (sel && w > 60) flows = { pos: new Map(), links: sp.links };
        const s = {}, {flat:f,flow,names} = sp;
        for (const r of (compact ? sp.flow.asyncRows : visibleRows(sp,a,scale,firstDepth,lastDepth,sel && flows,density,offset))) {
          const sx=a+f[r*5+2]*scale/1000, bw=f[r*5+3]*scale/1000, ex=sx+bw;
          if (ex<xL || sx>xR) continue;
          const fr=flow.root[r];
          s.dur=f[r*5+3]/1000; s.name=names[f[r*5]];
          s.flowDepth=flow.depth[r]; s.depth=flow.depth[r]+Number(fr>0);
          s.lane=fr>0?f[fr*5+4]>>>10:-1; s.track=fr>0?X.trackIndex.get(names[f[fr*5]]):-1;
          const async = s.lane >= 0, tr = async && lanes ? lanes.tracks[s.track] : null;
          if (async && (!tr || tr.offsets[s.lane] === undefined)) continue;
          const flowRow = async ? tr.offsets[s.lane] + s.flowDepth : 0;
          const row = async ? 1 + l.depth + tr.base + flowRow : 1 + s.depth;
          const y = async ? tr.y0 + flowRow * laneH : l.y0 + s.depth * ROWH, h = async ? laneH - gapY : ROWH - 1;
          if (y+h<top || y>H) continue;
          if (sel && flows) flows.pos.set(r, { x0: sx, x1: ex, y: y + h / 2 });
          if (bw*density < 1) { const px = Math.floor(sx*density+offset); if (px === lastPx[row]) continue; lastPx[row] = px; }
          if (through && compact && !dim && async && bw*density<1) {
            const x=(Math.floor(sx*density+offset)-offset)/density;
            (asyncTicks ||= new Path2D()).rect(x,y,1/density,h);
            hot.bars.push({i,r,x0:x,x1:x+1/density,y0:y,y1:y+Math.max(h,3)});
            continue;
          }
          if (async) flushTicks();
          // Separate logical flows are hollow; ordinary descendants keep their nesting within that flow.
          const part = through ? -1 : X.layout.partOfRow(i,r);
          const color = s.depth === 0 ? root : part >= 0 ? T.cols[part] : async && through ? T.faint : T.unowned;
          const hollow = async && bw >= 4 && h >= 5, fill = hollow ? shade(T,color) : color;
          if (dim || fade !== 1) ctx.globalAlpha = (dim && s.name !== S.name ? 0.3 : 1) * fade;
          const start=Math.max(sx,xL), stop=Math.min(xR,ex-(bw>3 ? 1 : 0));
          if (!through && bw>=1 && stop>start) {
            ctx.fillStyle=fill; ctx.fillRect(start,y,stop-start,h);
          } else if (bw>=1 && stop>start) {
            // Adjacent phases can share a hue. Paint each continuous color once, including
            // the neutral gaps, so a long parent does not repaint every interval beneath it.
            let from=start, until=start, paint=fill;
            const extend=(end,color)=>{
              if (end<=until) return;
              if (color!==paint) {
                if (until>from) { ctx.fillStyle=paint;ctx.fillRect(from,y,until-from,h); }
                from=until; paint=color;
              }
              until=end;
            };
            X.layout.colors.visit(i,r,(start-a)*1000/scale,(stop-a)*1000/scale,(lo,hi,part)=>{
              extend(Math.min(stop,a+lo*scale/1000),fill);
              extend(Math.min(stop,a+hi*scale/1000),hollow ? shade(T,T.cols[part]) : T.cols[part]);
            },sp);
            extend(stop,fill);
            if (until>from) {ctx.fillStyle=paint;ctx.fillRect(from,y,until-from,h);}
          } else if (bw<1) {
            ctx.fillStyle=fill;ctx.fillRect(sx,y,Math.max(1/density,bw),h);
          }
          if (hollow) { ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.strokeRect(sx + 0.6, y + 0.6, Math.max(1, bw - 2.2), h - 1.2); }
          if (Math.min(ex,xR)-Math.max(sx,xL)>26 && h>=11) {
            let tx = Math.max(sx, xL) + 4;
            const label = s.depth === 0 ? `${data.units[i].l} · ${X.fmtMs(s.dur)}` : s.name;
            if (s.depth === 0 && Math.min(ex, xR) - tx > 40) {
              // The compilation's group, in its colour from the legend.
              ctx.fillStyle = T[X.sideKey(data.units[i].g)] || T.ink;
              ctx.beginPath(); ctx.arc(tx + 3, y + h / 2, 3, 0, Math.PI * 2); ctx.fill();
              tx += 10;
            }
            const room = Math.min(ex, xR) - tx - 3;
            const t = room > 14 ? X.fitText(label, 11, 500, room) : '';
            if (t) barText(t,tx,y+h/2,fill);
          }
          if (dim || fade !== 1) ctx.globalAlpha = 1;
          if ((dim && s.name === S.name) || (spanHi && spanHi.unit === i && spanHi.row === r)) {
            ctx.strokeStyle = T.ink; ctx.lineWidth = 1.5;
            ctx.strokeRect(sx + 0.75, y + 0.75, Math.max(1, bw - 1.5), h - 1.5);
          }
          hot.bars.push({ i, x0: sx, x1: ex, y0: y, y1: y + Math.max(h, 3), r });
        }
      } else {
        // Its parts from the summary, until its spans arrive.
        X.loadChunk(data.units[i].k).catch(() => {});
        const u = data.units[i];
        ctx.globalAlpha = fade;
        ctx.fillStyle = root;
        ctx.fillRect(a, l.y0, Math.max(1, w - 1), ROWH - 1);
        for (let k = 0; k < X.NC; k++) {
          const d = X.depthIdx[k] + 1;
          if (d >= ROWS) continue;
          const f = u.f[k];
          let pos = 0;
          ctx.fillStyle = T.cols[k];
          for (let q = 0; q < f.length; q += 2) {
            const fa = pos + f[q], fb = fa + f[q + 1];
            pos = fb;
            ctx.fillRect(a + fa / X.GRID * w, l.y0 + d * ROWH, Math.max(1, (fb - fa) / X.GRID * w - 1), ROWH - 1);
          }
        }
        hot.bars.push({ i, x0: a, x1: b, y0: l.y0, y1: l.y0 + ROWS * ROWH, r: -1 });
        ctx.globalAlpha = 1;
      }
      if (sel) { ctx.strokeStyle = T.sel; ctx.lineWidth = 2; ctx.strokeRect(a - 1, l.y0 - 1, w + 2, ROWH + 1); }
    }
    flushTicks();
    if (strip) {
      ctx.globalAlpha = S.sel !== null ? 0.4 : 1;
      paintStrip(strip,T,root);
      ctx.globalAlpha=1;
    }
  }

  // Ticks of a duration axis over the window, for a chart whose full width is `total` ms.
  function durationTicks(total, X_) {
    const span = (win.d1 - win.d0) * total, step = X.niceStep(Math.max(span, 1e-6), Math.max(2, (W - LEFT - RIGHT) / 110)), out = [];
    for (let t = Math.ceil(win.d0 * total / step) * step; t <= win.d1 * total; t += step) {
      out.push({ x: X_(t / total), label: t === 0 ? '0' : step >= 1000 ? `${X.round3(t / 1000)} s` : X.fmtSpan(t, step) });
    }
    return out;
  }

  function paintHeavy(top, X_, T) {
    if (M.heavy.comparison && !M.heavy.units) {
      ctx.fillStyle=T.muted;ctx.fillText('No matching queries in this selection.',LEFT,top+18);return;
    }
    heavyBlock(M.heavy.sync, M.heavy.tracks, top + 8 - scrollY, X_, T);
  }

  // The compiler's chart and, below a rule, each asynchronous track's, in the flame chart's order; returns where
  // they end.
  function heavyBlock(sync, tracks, y0, X_, T) {
    const rows = Math.max(1, sync.maxDepth + 1);
    heavyRows(sync, rows, y0, X_, T);
    let y = y0 + rows * ROWH;
    const shown = tracks.filter((t) => t.rects.length);
    if (shown.length) {
      ctx.fillStyle = T.grid;
      ctx.fillRect(LEFT, Math.round(y + 6) - 0.5, W - LEFT - RIGHT, 1);
      y += 12;
      for (const t of shown) {
        const r = t.maxDepth + 1;
        heavyRows(t, r, y, X_, T);
        y += r * ROWH + 4;
      }
    }
    return y;
  }

  function heavyRows(chart, rows, y0, X_, T) {
    const xL = LEFT, xR = W - RIGHT, h = M.heavy, {levels}=chart;
    const strip=!h.comparison && S.slabColors.profile==='through' ? phaseStrip(chart,h) : null;
    ctx.font = `500 11px ${X.SANS}`;
    const clipTop=X.contentTop()+AXIS, first=Math.max(0,Math.floor((clipTop-y0)/ROWH));
    for (let depth=first; depth<rows && y0+depth*ROWH<=H; depth++) {
      const line=levels[depth] || [];
      let lo=0, hi=line.length, lastPixel=-Infinity;
      while (lo<hi) {
        const mid=(lo+hi)>>>1;
        if (line[mid].x1<win.d0) lo=mid+1; else hi=mid;
      }
      for (let k=lo; k<line.length && line[k].x0<=win.d1; k++) {
        const rc=line[k];
        const sx = X_(rc.x0), ex = X_(rc.x1);
        const bw = ex - sx;
        if (bw < 1) { const px = Math.floor(sx); if (px === lastPixel) continue; lastPixel = px; }
        const y = y0 + rc.depth * ROWH;

        const node = rc.node, color = heavyColor(node, T);
        // Asynchronous spans hollow, as in the flame chart.
        const hollow = node.async && bw >= 4, fill = hollow ? X.mix(color,T.bg,.8) : color;
        ctx.globalAlpha = h.comparison && S.name !== null && node.name !== S.name ? 0.3 : 1;
        const width=Math.max(1,bw-(bw>3 ? 1 : 0));
        if (strip) {
          const start=Math.max(rc.x0,win.d0), end=Math.min(rc.x1,win.d1);
          visitStrip(strip,start,end,(a,b,part)=>{
            const tint=T.cols[part] ?? T.unowned;
            ctx.fillStyle=hollow ? shade(T,tint) : tint;
            const left=X_(a), right=Math.min(sx+width,X_(b));
            if (right>left) ctx.fillRect(left,y,bw<1 ? 1 : right-left,ROWH-1);
          });
        } else {
          ctx.fillStyle = fill;
          ctx.fillRect(sx,y,width,ROWH-1);
        }
        if (hollow) { ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.strokeRect(sx + 0.6, y + 0.6, Math.max(1, bw - 2.2), ROWH - 2.2); }
        if (!h.comparison && node.name===S.name && bw>=3) {
          ctx.strokeStyle=T.ink; ctx.lineWidth=1.5;
          ctx.strokeRect(sx+.75,y+.75,bw-2.5,ROWH-2.5);
        }
        // The top bar is all the compilations merged, or the selected one: named as by time. A track's top bar too narrow
        // for its name has it after the bar.
        const label = h.comparison ? node.name : node.depth === 0 && !node.async && !h.focus
          ? (h.unit !== null ? `${data.units[h.unit].l} · ${X.fmtMs(h.total)}` : `${X.nUnits(h.units)} · ${X.fmtMs(h.total)}`)
          : node.name;
        const tx = Math.max(sx, xL) + 4, room = Math.min(ex, xR) - tx - 3;
        if (node.async && node.depth === 0 && X.textWidth(label, 11, 500) > room) {
          ctx.fillStyle = T.muted;
          ctx.fillText(label, Math.max(ex, xL) + 6, y + ROWH / 2);
        } else if (bw > 26) {
          const t = room > 14 ? X.fitText(label, 11, 500, room) : '';
          if (t && strip) barText(t,tx,y+ROWH/2,fill);
          else if (t) { ctx.fillStyle=ink(fill); ctx.fillText(t,tx,y+ROWH/2); }
        }
        ctx.globalAlpha = 1;
        hot.bars.push({ heavy: rc, x0: sx, x1: ex, y0: y, y1: y + ROWH });
      }
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Pointer and keys.

  function barAt(px, py) {
    if (!hot) return null;
    for (let k = hot.bars.length - 1; k >= 0; k--) {
      const b = hot.bars[k];
      if (py >= b.y0 && py < b.y1 && px >= b.x0 - 0.5 && px <= Math.max(b.x1, b.x0 + 1) + 0.5) return b;
    }
    for (const strip of hot.strips) {
      const x=Math.floor(px*strip.density+strip.offset), dy=py-strip.y0, depth=Math.floor(dy/ROWH);
      if (x<0 || x>=strip.width || depth<0 || depth>=strip.height || dy%ROWH>=ROWH-1) continue;
      const pos=depth*strip.width+x;
      if (strip.pixels[pos]) { const r=strip.rows[pos]; return {i:strip.units[pos],r:r<0 ? ~r : r}; }
    }
    return hot.ticks.find(b=>py>=b.y0 && py<b.y1 && px>=b.x0 && px<=b.x1) || null;
  }

  function tipFor(b) {
    if (b.heavy) {
      const node = b.heavy.node, k = b.heavy.k, h = M.heavy, root = node.depth === 0 && !node.async;
      if(h.comparison) {
        const {format,speed}=X.comparison,v=node.value;
        const direction = v.speed>1 ? 'Right faster' : v.speed<1 ? 'Right slower' : v.speed===1 ? 'Same time' : 'No comparable time';
        return [node.name,h.comparison.left+' · '+format(v.left),h.comparison.right+' · '+format(v.right),
          direction+' · '+speed(v),X.comparison.basis(v),'Width · '+format(node.weight)+' mean time across both sides'];
      }
      const who = h.unit !== null ? data.units[h.unit].l : null, dur = h.dur(k), n = h.n(k);
      const lines = [root && !h.focus ? who || 'All in view' : node.name, `${X.fmtMs(dur)} · ${X.fmtPct(dur / h.total)}${who ? ` of ${who}` : ''}`];
      const selfLabel = h.direction === 'callers' ? 'self of '+h.focus : 'self';
      lines.push(node.async ? 'Separate logical flow; overlapping occurrences add up' : `${selfLabel} ${X.fmtUs(h.self(k))}`);
      // How often it runs: spans on this path, and per compilation.
      lines.push(h.units > 1 ? `${X.fmtInt(n)} spans, ${X.round3(n / h.units)} per ${X.UNIT} · ${X.fmtMs(dur / h.units)} each` : `${X.fmtInt(n)} ${n === 1 ? 'span' : 'spans'}`);
      if (h.focus) {
        lines.push(`${h.direction === 'callers' ? 'Callers of' : 'Callees of'} ${h.focus}`);
        if (h.origins.length && root) lines.push(`Flow started by ${h.origins.join(', ')}`);
      }
      lines.push(...X.layout.colors.describe(h.mix ? h.mix(k) : node.mix));
      return lines;
    }
    const u = data.units[b.i];
    if (b.r < 0) return [u.l, X.groupName(u.g), `${X.UNIT} ${X.fmtMs(u.ms)}`];
    const s = X.spansOf(b.i).rows[b.r];
    const lines = [s.name, `${X.fmtMs(s.dur)} · from ${X.fmtMs(s.start)} into ${u.l}`];
    lines.push(...X.layout.colors.describe(X.layout.colors.accumulate(new Map(),b.i,b.r)));
    if (s.lane >= 0) lines.push(s.flowStart ? 'Starts a separate logical flow' : 'Within a separate logical flow');
    return lines;
  }

  let drag = null;
  const clicks = [];
  function down(e, px, py) {
    drag = { x: px, y: py, moved: false, sy: scrollY, bar:barAt(px, py) };
  }
  function move(e, px, py) {
    if (drag && (e.buttons & 1)) {
      const dx = px - drag.x, dy = py - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (drag.moved) {
        pan(-dx);
        drag.x = px;
        scrollTo(drag.sy - dy);
        X.hideTip();
        return;
      }
    }
    const b = barAt(px, py);
    root.classList.toggle('on-bar', !!b);
    if (b) X.tip(tipFor(b), px, py); else X.hideTip();
  }
  function up(e, px, py) {
    const d = drag;
    drag = null;
    if (!d || d.moved) return;
    const b = d.bar;
    clicks.push({bar:b, x:px, y:py, time:e.timeStamp});
    if (clicks.length > 2) clicks.shift();
    // In the flame graph a bar picks its name, as the table does; in the flame chart it selects its compilation.
    // Empty space lets both go.
    if (b && b.heavy) {
      if (b.heavy.node.name) X.spans.pick(S.name === b.heavy.node.name ? null : b.heavy.node.name);
    } else if (b) {
      X.select(b.i, { keepWindow: true });
      if (b.r >= 0) {
        spanHi = {unit:b.i,row:b.r};
        X.panelShowSpan(b.i,b.r);
        const raw=X.rawSpans(b.i);
        if (raw) X.spans.pick(raw.names[raw.flat[b.r*5]]);
      }
      request();
    } else if (py > X.contentTop() + AXIS) {
      X.select(null, { keepWindow: true });
      if (S.name !== null) X.spans.pick(null);
    }
  }
  function dbl(e, px, py) {
    // The first click can change selection controls or finish loading a stack.
    // Zoom the bar originally pressed, even if its screen position has changed.
    const first = clicks.length === 2 && clicks[0];
    const b = first && e.timeStamp - first.time < 1500 && Math.hypot(px-first.x, py-first.y) < 5
      ? first.bar : barAt(px, py);
    if (!b) return;
    if (b.heavy) { setWindow(b.heavy.x0 - (b.heavy.x1 - b.heavy.x0) * 0.03, b.heavy.x1 + (b.heavy.x1 - b.heavy.x0) * 0.03, true); return; }
    X.select(b.i, {keepWindow:true});
    zoomToSpan(b.i, Math.max(0, b.r), true);
  }
  function zoomToSpan(unit, row, reveal = false) {
    model();
    if (S.flame !== 'time' || !M.pos.has(unit)) return;
    const raw = X.rawSpans(unit);
    if (!raw || row < 0 || row >= raw.flat.length / 5) return;
    const a = M.nav.start[unit] + raw.flat[row * 5 + 2] / 1000, duration = raw.flat[row * 5 + 3] / 1000;
    spanHi = {unit, row};
    X.nav.set(a - duration * .05, a + duration * 1.05, {animate:true, push:true, focus:{unit, row, reveal}});
  }
  function wheel(e, px) {
    const scale = e.deltaMode === 1 ? ROWH : e.deltaMode === 2 ? Math.max(1, H - X.contentTop() - AXIS) : 1;
    const dx = e.deltaX * scale, dy = e.deltaY * scale;
    if (e.ctrlKey || e.metaKey) { zoomAt(px, Math.exp(dy * 0.004)); return true; }
    if (Math.abs(dx) > Math.abs(dy) || e.shiftKey) { pan(Math.abs(dx) >= Math.abs(dy) ? dx : dy); return true; }
    scrollTo(scrollY + dy);
    X.hideTip();
    return true;
  }
  function heavyBottom() {
    const h=M.heavy;
    return X.contentTop()+AXIS+8+(h.sync.maxDepth+1)*ROWH+12+
      h.tracks.filter(t=>t.rects.length).reduce((sum,t)=>sum+(t.maxDepth+1)*ROWH+4,0);
  }
  function scrollTo(y) {
    const bottom = S.flame === 'time' ? layout().bottom : heavyBottom();
    const max = Math.max(0, bottom - H);
    const v = clamp(y, 0, max);
    if (v !== scrollY) { scrollY = v; request(); }
  }
  function key(e) {
    if (!M) return false;
    const k = e.key.toLowerCase();
    if (k === 'w') zoomAt(W / 2, 0.8);
    else if (k === 's') zoomAt(W / 2, 1.25);
    else if (k === 'a') pan(-(W - LEFT - RIGHT) * 0.15);
    else if (k === 'd') pan((W - LEFT - RIGHT) * 0.15);
    else if (k === 'f') fit(true);
    else return false;
    return true;
  }

  // ---------------------------------------------------------------------------------------------------------

  function render() {
    W = root.clientWidth; H = root.clientHeight;
    if (!W || !H) return;
    canvas.setAttribute('aria-label', (S.tab === 'profile' && S.prof === 'compare') ? 'Comparison flame graph' : focused() ? `${S.prof === 'callers' ? 'Callers' : 'Callees'} of ${S.profileRoot}` : S.flame === 'heavy' ? 'Flame graph' : 'Flame chart');
    model();
    if (S.flame === 'heavy' && M.heavy && M.heavy.sel !== S.sel) M.heavy = null;
    fitHeavy();
    request();
  }
  // Left heavy shows the merged chart where it was left, or all of it once the filters change what it merges.
  function fitHeavy() {
    if (S.flame !== 'heavy' || !M || heavyWin.key === M.key) return;
    heavyWin = { d0: 0, d1: heavyExtent(), key: M.key };
    heavyBack = []; scrollY = 0;
    X.nav.draw();
  }

  X.flame = {
    init, render, move, down, up, dbl, wheel, key,
    back() {
      if (S.flame !== 'heavy' || !heavyBack.length) return false;
      setWindow(...heavyBack.pop(),true,false);return true;
    },
    profileModel() { model();if(!M.heavy || M.heavy.sel!==S.sel)mergeHeavy();return M.heavy; },
    leave() { X.hideTip(); },
    // The window follows a selection through X.nav; left heavy merges again with it under the rest.
    selectionChanged(keepWindow) {
      spanHi = null;
      if (!keepWindow && S.sel !== null) pendingFocus = {unit:S.sel, row:0};
      if (S.flame === 'heavy') { scrollY = 0; heavyBack = []; }
      if (M) M.heavy = null;
      if (S.view === 'flame') request();
    },
    modeChanged() { scrollY = 0; fitHeavy(); request(); },
    // For the overview strip in left heavy.
    drawMini, heavyExtent,
    heavyWindow() { return [heavyWin.d0, heavyWin.d1]; },
    setHeavyWindow(d0, d1, animate) { setWindow(d0, d1, animate); },
    highlightSpan(unit, row) { spanHi = unit === null ? null : { unit, row }; request(); },
    zoomToSpan,
    invalidate() { M = null; },
    // Spans count toward other columns now: their colours, merged again.
    layoutChanged() {
      if (M) { M.heavy=null; M.merged=null; }
      if (S.view === 'flame') request();
    },
  };
})();
