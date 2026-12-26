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
  const { chartSteps, phaseStrip, phaseStripSteps, timeIndex, sampleRows, visibleRows } = X.flameGeometry;
  X.flameWindow = {
    zoom(d0, d1, fraction, factor, extent) {
      const span = d1 - d0, at = d0 + fraction * span, size = X.clamp(span * factor, 1e-6, extent * 1.2);
      return [at - fraction * size, at + (1 - fraction) * size];
    },
    pan(d0, d1, fraction) { const d = fraction * (d1 - d0); return [d0 + d, d1 + d]; },
  };
  const P=X.flamePaint, {rowHeight:ROWH,axisHeight:AXIS,shade,barText}=P;
  const LEFT = 16, RIGHT = 20, ROWS = 8, ASYNC_HEAD = 12, TRACK_HEAD = 15;
  const INDEX_ROWS=2048, WIDE_ROWS=262144;

  let root, canvas, ctx, W = 0, H = 0;
  let timeline=null, profile=null;
  let win = null;            // the stretch on screen, in display units: the shared one by time, heavyWin in left heavy
  let heavyWin = { d0: 0, d1: 1 }, heavyBack = [];
  const focused = () => S.tab === 'profile' && ['callers', 'callees'].includes(S.prof);
  const profileKey = () => (S.tab === 'profile' && S.prof === 'compare') ? 'compare' : focused() ? `${S.prof}|${S.profileRoot}` : 'flame';
  let scrollY = 0, dirty = 0, hot = null, spanHi = null, pendingFocus = null;

  function init() {
    root = $('flame');
    canvas = $('flame-canvas');
    ctx = X.chartContext(canvas);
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
  // Timeline geometry depends only on the visible recordings and clock.
  // Selecting a profile or changing its focus never computes these lanes.
  function* modelSteps() {
    const nav=X.nav.model();
    if (nav===timeline?.nav) return timeline;
    if (nav.viewKey!==timeline?.nav.viewKey) scrollY=0;
    const units=nav.units, large=[];
    const [left,right]=X.nav.win();
    const lane=S.timeline==='unit' ? ()=>0 : X.flameGeometry.laneAllocator();
    const lines = [], lineOf = new Uint32Array(X.NU), trackDepths = Array.from({length:X.TRACKS.length}, () => []);
    let visited=0;
    for (const i of units) {
      if (!(++visited&4095)) yield;
      const d = nav.start[i], e = d + data.units[i].ms, k=lane(d,e);
      const line=lines[k] ||= {units:[],raw:[],d0:[],d1:[],spanStart:[],spanEnd:[],disjoint:[],reach:[],depth:ROWS};
      const [start,end]=X.spanExtent(i), count=X.spanCount(i);
      // Prepare dense units in this window before the first paint. Very
      // large threads also need prefix ends ready for a jump or pan.
      if (count>=WIDE_ROWS || (count>=INDEX_ROWS && d+start<=right && d+end>=left))
        large.push([line,line.units.length,count>=WIDE_ROWS]);
      lineOf[i]=k+1;
      line.units.push(i); line.d0.push(d); line.d1.push(e);
      line.spanStart.push(d+start); line.spanEnd.push(d+end);
      line.disjoint.push(X.hasSpans(i));
      line.reach.push(Math.max(line.reach.at(-1) ?? -Infinity, d + end));
      line.depth = Math.max(line.depth, X.mainDepthOf(i)+1);
      if (X.TRACKS.length) X.trackDepthsOf(i)?.forEach((lanes, k) => lanes.forEach((depth, lane) => {
        trackDepths[k][lane] = Math.max(trackDepths[k][lane] || 0, depth);
      }));
    }
    const heading=lines.length>1 ? TRACK_HEAD : 0;
    let height=0;
    for (const line of lines) {
      line.offset=height+heading;
      height=line.offset+line.depth*ROWH+4;
      line.enter = new Float64Array(line.units.length);
      for (let j = line.units.length - 1; j >= 0; j--) {
        if (!(++visited&16383)) yield;
        line.enter[j] = Math.min(line.enter[j+1] ?? Infinity, line.spanStart[j]);
        // A separate raster pass is safe when no other recording on the line can paint
        // over it. Include asynchronous tails and events before the unit root.
        line.disjoint[j] &&= (line.reach[j-1] ?? -Infinity)<=line.spanStart[j] &&
          (line.enter[j+1] ?? Infinity)>=line.spanEnd[j];
      }
    }
    return timeline={nav,lines,lineOf,trackDepths,heading,height,large};
  }
  const timeModel=()=>X.tasks.finish(modelSteps());

  // A single thread can occupy the whole recording. Build its row index
  // cooperatively before painting. Reordering units leaves it unchanged.
  const largeIndices=new WeakMap();
  function* timelineSteps() {
    const {large}=yield* modelSteps();
    for (const [line,j,wide] of large) {
      const sp=X.recordedSpans(line.units[j]);
      if (!largeIndices.has(sp.tree)) {
        const index=yield* X.flameGeometry.timeIndexSteps(sp.flat,sp.flow,wide);
        largeIndices.set(sp.tree,index);
        yield;
      }
      sp.index=largeIndices.get(sp.tree);
      line.raw[j]=sp;
    }
    large.length=0;
  }

  const profileUnit=()=>S.prof!=='compare' && S.sel!==null && X.unitVisible(data.units[S.sel]) && X.hasSpans(S.sel)
    ? S.sel : null;
  // Every profile uses the same layout for its synchronous tree and
  // separate tracks. Only the source and duration metric differ.
  function* mergeHeavy() {
    const comparison=S.tab==='profile' && S.prof==='compare';
    let tree, total, info;
    if (comparison) {
      const c=X.comparison.selection(), count=c.independent ? c.groups.length : c.pairs.length;
      tree=yield* X.comparison.pathSteps();
      total=0;
      for (const k of tree.nodes[0].kids.values()) total+=tree.nodes[k].weight || 0;
      info={comparison:c,unit:null,units:count,all:count};
    } else {
      const unit=profileUnit();
      const source=yield* (focused() ? X.profile.focusSteps(S.profileRoot,unit) : X.profile.treeSteps(unit));
      tree=focused() ? source[S.prof] : source;
      total=focused() ? tree.dur : tree.nodes[0].dur;
      const {nodes}=tree;
      info={unit,units:source.loaded,all:source.all,dur:k=>nodes[k].dur,self:k=>nodes[k].self,
        inner:k=>nodes[k].dur-nodes[k].self,n:k=>nodes[k].n};
      if (focused()) Object.assign(info,{focus:S.profileRoot,direction:S.prof,origins:source.origins});
    }
    const {nodes,roots}=tree;
    total ||= 1;
    const weight=comparison ? k=>nodes[k].weight || 0 : info.dur;
    const chart=k=>chartSteps(nodes,k,weight,1/total);
    const sync=yield* chart(0), tracks=[];
    for (const root of roots) tracks.push(yield* chart(root));
    return {...info,nodes,sync,tracks,total,sel:S.sel,extent:tracks.reduce((width,t)=>Math.max(width,t.width),1)};
  }
  const sourceKey=()=>JSON.stringify([X.layout.version,X.viewKey(),profileKey(),S.sel,profileUnit()]);
  function* profileSteps(key) {
    if (profile?.key!==key) {
      cancelAnimationFrame(anim);
      hot=null;
      profile=yield* mergeHeavy();
      profile.key=key;
      heavyWin={d0:0,d1:profile.extent};
      heavyBack=[];
      scrollY=0;
    }
    if (!profile.comparison && S.slabColors.profile==='through') {
      yield* phaseStripSteps(profile.sync,profile);
      for (const track of profile.tracks) yield* phaseStripSteps(track,profile);
    }
    yield* X.nav.miniSteps(profile.sync,profile.extent);
    return profile;
  }
  function profileModel() {
    const key=sourceKey();
    return profile?.key===key ? profile : X.tasks.finish(profileSteps(key));
  }

  // Quantize only the tint, to the resolution of an 8-bit channel. The
  // comparison, tooltip and bar widths retain the exact measurements.
  let baseLine, faster, slower;
  function heavyColor(node,T) {
    if(node.value) {
      const ratio=node.value.speed;
      if(Number.isNaN(ratio) || ratio===1) return T.line;
      if (baseLine!==T.line) {baseLine=T.line;faster=[];slower=[];}
      const colors=ratio>1 ? faster : slower;
      const i=Math.min(256,Math.round(Math.abs(Math.log2(ratio))*128));
      return colors[i] ||= X.mix(T.line,ratio>1 ? '#249077' : '#cd6448',i/256);
    }
    if (node.depth===0 && !node.async) return T.flameRoot;
    return T.cols[node.part] ?? T.unowned;
  }

  // The overview strip in left heavy: the merged chart in miniature.
  function drawMini(c, w, h, T) {
    const hv=profileModel();
    const strip=!hv.comparison && S.slabColors.profile==='through' ? phaseStrip(hv.sync,hv) : null;
    P.mini(c,w,h,hv.sync,hv.extent,heavyColor,T,strip);
  }

  // ---------------------------------------------------------------------------------------------------------
  // The window.

  // Everything: all of the time shown, or all of the merged chart.
  function fit(animate) {
    if (S.flame === 'heavy') setWindow(0, heavyExtent(), animate);
    else X.nav.fitAll();
  }
  function heavyExtent() {
    return profileModel().extent;
  }

  // By time the shared stretch moves, and both views follow; left heavy has its own.
  let anim = 0;
  function setWindow(d0, d1, animate, remember = animate) {
    if (S.flame === 'time') { X.nav.set(d0, d1, { animate, push: animate }); return; }
    cancelAnimationFrame(anim);
    if (remember && (d0 !== heavyWin.d0 || d1 !== heavyWin.d1)) { heavyBack.push([heavyWin.d0, heavyWin.d1]); if (heavyBack.length > 100) heavyBack.shift(); }
    if (!animate) { heavyWin = { d0, d1 }; request(); X.nav.draw(); return; }
    const a = { ...heavyWin }, start = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - start) / 220), e = 1 - Math.pow(1 - k, 3);
      // Glide in log space for the width, so zooming feels even.
      const wa = a.d1 - a.d0, wb = d1 - d0, w = Math.exp(Math.log(wa) + (Math.log(wb) - Math.log(wa)) * e);
      const ca = (a.d0 + a.d1) / 2, cb = (d0 + d1) / 2, c = ca + (cb - ca) * e;
      heavyWin = { d0: c - w / 2, d1: c + w / 2 };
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
    const ns=span*factor;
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
    if (geometry?.model===timeline && geometry.top===top && geometry.height===H && geometry.scroll===scrollY) return geometry;

    const origin=top+6-scrollY;
    let y=origin+timeline.height;
    const depths = timeline.trackDepths, n = depths.map((lanes) => Array.from({length:lanes.length}, (_, k) => lanes[k] || 1).reduce((a, b) => a + b, 0));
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
    return geometry={model:timeline,top,height:H,scroll:scrollY,bottom:y+scrollY+12,origin,lanes};
  }

  function paint() {
    if (S.view!=='flame' || X.viewLoader.busy) return;
    if (S.flame==='time') timeModel();
    else profileModel();
    const T = X.T;
    ctx.setTransform(...X.toView(X.fitCanvas(canvas, W, H, X.layerView(root, W, H))));
    ctx.clearRect(0, 0, W, H);
    sync();
    const x0 = LEFT, x1 = W - RIGHT, span = win.d1 - win.d0, scale = (x1 - x0) / span;
    const X_ = (d) => x0 + (d - win.d0) * scale;
    const top = X.contentTop() + AXIS;
    hot = { bars: [], strips: [], ticks: [], profiles: [] };
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, top, W, H - top);
    ctx.clip();
    ctx.font = `500 11px ${X.SANS}`;
    ctx.textBaseline = 'middle';
    if (S.flame === 'heavy') paintHeavy(top, T);
    else {
      let L = layout(top);
      if (pendingFocus) {
        const {unit, row} = pendingFocus;
        const line=timeline.lines[timeline.lineOf[unit]-1], sp=line && X.recordedSpans(unit);
        if (sp && row < sp.flat.length / 5) {
          const fr = sp.flow.root[row];
          let y = L.origin+line.offset+sp.flow.depth[row]*ROWH;
          if (fr > 0) {
            const track = X.trackIndex.get(sp.names[sp.flat[fr * 5]]), lane = sp.flat[fr * 5 + 4] >>> 10;
            const tr = L.lanes?.tracks[track];
            if (tr) y = tr.y0 + (tr.offsets[lane] + sp.flow.depth[row]) * L.lanes.h;
          }
          if (!pendingFocus.reveal || y < L.top || y + ROWH > H) {
            scrollY = clamp(scrollY + y - (L.top + 6 + timeline.heading), 0, Math.max(0, L.bottom - H));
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
    ctx.fillStyle=T.bg;ctx.fillRect(0,top-AXIS,W,AXIS);
    P.axisLine(ctx,LEFT,W-RIGHT,top,T);
    if (S.flame === 'heavy') {
      const h=profile;
      P.durationTicks(ctx,h.total,win.d0,win.d1,LEFT,W-RIGHT,top,W-4);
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
    const labels = X.runLabels(timeline.nav, win.d0, win.d1, W - LEFT - RIGHT);
    for (const { d, label } of X.clockTicks(timeline.nav, win.d0, win.d1, W - LEFT - RIGHT, labels)) {
      const x = X_(d);
      ctx.fillRect(Math.round(x), top - 5, 1, 5);
      tickLabel(label, x, top - 8);
    }
    ctx.font = `500 11px ${X.SANS}`;
    ctx.fillStyle = T.ink;
    for (const l of labels) ctx.fillText(l.text, LEFT + l.x, top - 8);
    // A folded idle stretch is only a break in the axis; where one run ends and the next begins, a line through it.
    for (const g of timeline.nav.gaps) {
      const x = X_((g.d0 + g.d1) / 2);
      if (x < LEFT || x > W - RIGHT) continue;
      breakMark(x, top - 0.5, T);
    }
    ctx.fillStyle = T.line;
    for (const d of timeline.nav.breaks) {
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
    for (const d of timeline.nav.breaks) {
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
    // Independent tracks draw below the main lanes. While those tracks
    // are visible, their calls can come from any lane in the recording.
    const {lines,heading}=timeline, asyncVisible=L.lanes && L.lanes.head<H;
    let first=0, end=lines.length;
    if (!asyncVisible) while (first<end) {
      const mid=(first+end)>>>1, line=lines[mid];
      if (L.origin+line.offset+line.depth*ROWH<L.top) first=mid+1; else end=mid;
    }
    for (let k=first;k<lines.length;k++) {
      const line=lines[k], y0=L.origin+line.offset;
      if (!asyncVisible && y0-heading>H) break;
      if (heading && y0>=L.top && y0-heading<H) {
        ctx.fillStyle = T.muted;
        ctx.font = `400 10.5px ${X.SANS}`;
        ctx.fillText(`Concurrent lane ${k+1}`, xL, y0-4);
        ctx.font = `500 11px ${X.SANS}`;
      }
      if (asyncVisible || y0<=H) paintLine({line,y0,depth:line.depth}, L.lanes, X_, scale, T, xL, xR, L.top);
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
      const a = pos(links[k]), b = pos(links[k + 1]);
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
    const {width,height,pixels,units,density,offset,y0}=strip, selected=S.sel;
    let previous=0, opacity=1;
    // Runs are already disjoint and aligned to device pixels. Building a
    // Path2D with tens of thousands of rectangles can cost more than the
    // entire sample scan, especially on deep stacks with frequent changes.
    for (let d=0;d<height;d++) {
      const row=d*width;
      for (let x=0;x<width;) {
        const sample=pixels[row+x], start=x++, fade=selected!==null && units[row+start]!==selected;
        if (selected===null || !sample) while (x<width && pixels[row+x]===sample) x++;
        else while (x<width && pixels[row+x]===sample && (units[row+x]!==selected)===fade) x++;
        if (!sample) continue;
        if (sample!==previous) {
          const color=Math.abs(sample);
          ctx.fillStyle=color===ROOT_FILL ? root : color===NEUTRAL_FILL ? T.unowned : T.cols[color-FIRST_PHASE];
          previous=sample;
        }
        const alpha=(fade ? .4 : 1)*(sample<0 ? .3 : 1);
        if (opacity!==alpha) ctx.globalAlpha=opacity=alpha;
        ctx.fillRect((start-offset)/density,y0+d*ROWH,(x-start)/density,ROWH-1);
      }
    }
    ctx.globalAlpha=1;
    const marks=strip.outlines;
    if (marks) {
      ctx.strokeStyle=T.ink;ctx.lineWidth=1.5;
      for (let j=0;j<marks.length;j+=3) ctx.strokeRect(marks[j],marks[j+1],marks[j+2],ROWH-2.5);
    }
  }
  function sampleUnit(strip,sp,i,start,stop,a,scale,edges) {
    const {width,density,offset,first,last}=strip, {flat,flow}=sp;
    const pxPerUs=scale*density/1000, origin=a*density+offset;
    const through=S.slabColors.timeline === 'through';
    if (through) X.layout.colors.sampleMain(i,(start+.5-origin)/pxPerUs,1/pxPerUs,strip.owners,start,stop);
    // At low zoom look up only visible samples. Keep every outline when a
    // name is selected, even if another event fills the same pixel.
    let rows;
    // Scanning a short stack costs less than building thousands of indexes
    // on the first zoom. Keep chronological tick selection on unordered input.
    const count=flow.root.length;
    if (S.name===null && (count>=INDEX_ROWS || flow.timeOrder) &&
        count>Math.max(96,4*(last-first)*(stop-start))) {
      sp.index ||= timeIndex(flat,flow);
      if (sp.index.disjoint) rows=sampleRows(sp.index,flat,origin,pxPerUs,first,last,start,stop);
    }
    for (let j=0,n=rows ? rows.length : flow.root.length;j<n;j++) {
      const r=rows ? rows[j] : j;
      const d=flow.depth[r];
      if (flow.root[r] || d<first || d>=last) continue;
      const begin=flat[r*5+2], dur=flat[r*5+3], sx=origin+begin*pxPerUs, bw=dur*pxPerUs;
      const x0=Math.ceil(sx-.5), x1=Math.ceil(sx+bw-.5);
      if (x1-x0>3*density) edges.add(d,x0,x1,strip.y0+(d-first)*ROWH,ROWH-1);
      let left=Math.max(start,x0), right=Math.min(stop,x1);
      const tick=right<=left;
      if (tick) {
        // Keep isolated subpixel events visible. A real sample takes precedence in a shared pixel.
        left=Math.floor(sx+bw/2);
        if (left<start || left>=stop) continue;
        const pos=(d-first)*width+left;
        if (S.name===null && strip.pixels[pos] && strip.units[pos]===i) continue;
        right=left+1;
      }
      const match=S.name!==null && sp.names[flat[r*5]]===S.name;
      if (match) {
        (strip.outlines ||= []).push((sx-offset)/density+.75,strip.y0+(d-first)*ROWH+.75,
          Math.max(1,bw/density-1.5));
      }
      const opacity=S.name===null || match ? 1 : -1;
      const base=(d-first)*width, neutral=d===0 ? ROOT_FILL : NEUTRAL_FILL;
      const colorStart=origin+flow.lo[r]*pxPerUs, colorEnd=origin+flow.hi[r]*pxPerUs;
      const part=through || d===0 ? -1 : X.layout.partOfRow(i,X.alignedRow(i,r));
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

  // A directed link can end at a span hidden behind another event in
  // the same pixel. Resolve those endpoints directly from the recording.
  function framePosition(out,sp,r,l,lanes,a,scale,xL,xR,top) {
    const {flat,flow,names}=sp;
    const sx=a+flat[5*r+2]*scale/1000, bw=flat[5*r+3]*scale/1000, ex=sx+bw;
    if (ex<xL || sx>xR) return false;
    const fr=flow.root[r], depth=flow.depth[r];
    if (fr) {
      const lane=flat[fr*5+4]>>>10, track=X.trackIndex.get(names[flat[fr*5]]);
      const tr=lanes?.tracks[track];
      if (!tr || tr.offsets[lane]===undefined) return false;
      const flowRow=tr.offsets[lane]+depth;
      out.row=1+l.depth+tr.base+flowRow;
      out.y=tr.y0+flowRow*lanes.h;
      out.h=lanes.h-(lanes.h>=6 ? 1 : 0);
    } else {
      out.row=1+depth;
      out.y=l.y0+depth*ROWH;
      out.h=ROWH-1;
    }
    out.async=!!fr;
    out.depth=depth+Number(!!fr);
    out.sx=sx; out.ex=ex; out.bw=bw;
    return out.y+out.h>=top && out.y<=H;
  }

  function paintLine(l, lanes, X_, scale, T, xL, xR, top) {
    const line = l.line;
    const firstDepth=Math.max(0,Math.floor((top-l.y0)/ROWH)), lastDepth=Math.ceil((H-l.y0)/ROWH);
    const [lo, end] = visible(line);
    // Multiple subpixel spans on one row can share a physical pixel.
    const lastPx = new Float64Array(1 + l.depth + (lanes ? lanes.total : 0)).fill(-1);
    const root = T.flameRoot;
    const dim = S.name !== null, through = S.slabColors.timeline === 'through';
    const edges=P.frameEdges(ctx), {density,offset,pixel,css,snap}=edges;
    let strip, asyncTicks;
    function ensureStrip() {
      if (!strip) {
        strip=prepareStrip(l,firstDepth,Math.min(l.depth,lastDepth),density,offset);
        hot.strips.push(strip);
      }
      return strip;
    }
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
      const sp = line.raw[j] ||= X.recordedSpans(i);
      if (compact) {
        // An event narrower than one device pixel can still stand alone in that pixel.
        const left=stop>start ? start : Math.floor(spanStart*density+offset);
        const right=stop>start ? stop : left+1;
        if (left>=0 && right<=canvas.width && firstDepth<lastDepth && lastDepth>0 && firstDepth<l.depth) {
          sampleUnit(ensureStrip(),sp,i,left,right,a,scale,edges);
        }
        if (!sp.flow.asyncRows.length || !lanes || lanes.head>=H) continue;
      }
      // With a compilation selected the others recede, as in the Timeline.
      const fade = S.sel !== null && !sel ? 0.4 : 1;
      if (sel) {
        ctx.fillStyle = T.sel;
        ctx.globalAlpha = 0.07;
        ctx.fillRect(a - 2, l.y0 - 2, w + 4, (sp ? sp.flow.mainDepth + 1 : ROWS) * ROWH + 3);
        ctx.globalAlpha = 1;
      }
      if (sp) {
        const s={}, {flat:f,names,flow}=sp;
        const ticks=!compact && line.disjoint[j];
        if (sel && w>60 && sp.tree.links?.length) {
          flows={links:sp.tree.links, pos(r) {
            if (framePosition(s,sp,r,l,lanes,a,scale,xL,xR,top))
              return {x0:s.sx,x1:s.ex,y:s.y+s.h/2};
          }};
        }
        const rows=compact ? sp.flow.asyncRows : visibleRows(sp,a,scale,firstDepth,lastDepth,xL,xR,density,offset);
        for (const r of rows) {
          // A single wide thread may still contain millions of tiny calls.
          // On an entirely subpixel level no wider sibling can cover a
          // tick or carry text. Keep one color and hit ID per device pixel.
          if (ticks && !flow.root[r] && flow.depth[r] && sp.index.widths[flow.depth[r]]*scale*density<1000) {
            const x=Math.floor((a+f[r*5+2]*scale/1000)*density+offset);
            if (x<0 || x>=canvas.width) continue;
            ensureStrip();
            const pos=(flow.depth[r]-firstDepth)*strip.width+x;
            const part=through ? -1 : X.layout.partOfRow(i,X.alignedRow(i,r));
            const match=dim && names[f[r*5]]===S.name;
            if (match || (spanHi?.unit===i && spanHi.row===r))
              (strip.outlines ||= []).push(css(x)+.75,l.y0+flow.depth[r]*ROWH+.75,1);
            strip.pixels[pos]=(dim && !match ? -1 : 1)*(part<0 ? NEUTRAL_FILL : FIRST_PHASE+part);
            strip.units[pos]=i; strip.rows[pos]=r;
            continue;
          }
          if (!framePosition(s,sp,r,l,lanes,a,scale,xL,xR,top)) continue;
          const {sx,ex,bw,async,row,y,h}=s;
          s.dur=f[r*5+3]/1000; s.name=names[f[r*5]];
          if (bw*density < 1) { const px = Math.floor(sx*density+offset); if (px === lastPx[row]) continue; lastPx[row] = px; }
          if (through && compact && !dim && async && bw*density<1) {
            const x=(Math.floor(sx*density+offset)-offset)/density;
            (asyncTicks ||= new Path2D()).rect(x,y,1/density,h);
            hot.bars.push({i,r,x0:x,x1:x+1/density,y0:y,y1:y+Math.max(h,3)});
            continue;
          }
          if (async) flushTicks();
          // Separate logical flows are hollow; ordinary descendants keep their nesting within that flow.
          const part = through ? -1 : X.layout.partOfRow(i,X.alignedRow(i,r));
          const color = s.depth === 0 ? root : part >= 0 ? T.cols[part] : async && through ? T.faint : T.unowned;
          const hollow = async && bw >= 4 && h >= 5, fill = hollow ? shade(T,color) : color;
          if (dim || fade !== 1) ctx.globalAlpha = (dim && s.name !== S.name ? 0.3 : 1) * fade;
          const x0=pixel(sx), x1=pixel(ex);
          edges.add(row-1,x0,x1,y,h);
          const start=Math.max(css(x0),xL), stop=Math.min(css(x1),xR);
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
              extend(Math.min(stop,snap(a+lo*scale/1000)),fill);
              extend(Math.min(stop,snap(a+hi*scale/1000)),hollow ? shade(T,T.cols[part]) : T.cols[part]);
            },sp);
            extend(stop,fill);
            if (until>from) {ctx.fillStyle=paint;ctx.fillRect(from,y,until-from,h);}
          } else if (bw<1) {
            ctx.fillStyle=fill;ctx.fillRect(sx,y,Math.max(1/density,bw),h);
          }
          if (hollow) { ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.strokeRect(sx + 0.6, y + 0.6, Math.max(1, bw - 1.2), h - 1.2); }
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
            if (t) barText(ctx,t,tx,y+h/2,fill);
          }
          if (dim || fade !== 1) ctx.globalAlpha = 1;
          if ((dim && s.name === S.name) || (spanHi && spanHi.unit === i && spanHi.row === r)) {
            ctx.strokeStyle = T.ink; ctx.lineWidth = 1.5;
            ctx.strokeRect(sx + 0.75, y + 0.75, Math.max(1, bw - 1.5), h - 1.5);
          }
          hot.bars.push({ i, x0: sx, x1: ex, y0: y, y1: y + Math.max(h, 3), r });
        }
      } else {
        // A unit's root is known from the summary before any phases exist.
        // Prefetch owns sequential loading. Selecting one of these roots
        // promotes its chunk without starting a transfer for every bar.
        ctx.globalAlpha = fade;
        ctx.fillStyle = root;
        edges.add(0,pixel(a),pixel(b),l.y0,ROWH-1);
        ctx.fillRect(snap(a),l.y0,Math.max(1,snap(b)-snap(a)),ROWH-1);
        hot.bars.push({ i, x0: a, x1: b, y0: l.y0, y1: l.y0 + ROWS * ROWH, r: -1 });
        ctx.globalAlpha = 1;
      }
      if (sel) { ctx.strokeStyle = T.sel; ctx.lineWidth = 2; ctx.strokeRect(a - 1, l.y0 - 1, w + 2, ROWH + 1); }
    }
    flushTicks();
    if (strip) paintStrip(strip,T,root);
    edges.draw(T.bg);
  }

  function paintHeavy(top, T) {
    if (profile.comparison && !profile.units) {
      ctx.fillStyle=T.muted;ctx.fillText('No matching queries in this selection.',LEFT,top+18);return;
    }
    heavyBlock(profile.sync, profile.tracks, top + 8 - scrollY, T);
  }

  // The compiler's chart and, below a rule, each asynchronous track's, in the flame chart's order; returns where
  // they end.
  function heavyBlock(sync, tracks, y0, T) {
    const rows = Math.max(1, sync.maxDepth + 1);
    heavyRows(sync,y0,T);
    let y = y0 + rows * ROWH;
    const shown = tracks.filter((t) => t.rects.length);
    if (shown.length) {
      ctx.fillStyle = T.grid;
      ctx.fillRect(LEFT, Math.round(y + 6) - 0.5, W - LEFT - RIGHT, 1);
      y += 12;
      for (const t of shown) {
        const r = t.maxDepth + 1;
        heavyRows(t,y,T);
        y += r * ROWH + 4;
      }
    }
    return y;
  }

  function heavyRows(chart, y0, T) {
    const xL=LEFT, xR=W-RIGHT, h=profile;
    const strip=!h.comparison && S.slabColors.profile==='through' ? phaseStrip(chart,h) : null;
    hot.profiles.push({chart,y0,xL,unit:(win.d1-win.d0)/(xR-xL),start:win.d0});
    P.rows(ctx,chart,{d0:win.d0,d1:win.d1,xL,xR,y0,top:X.contentTop()+AXIS,bottom:H}, {
      color:heavyColor,strip,selected:h.comparison ? null : S.name,dim:h.comparison ? S.name : null,
      label:node=>!h.comparison && node.depth===0 && !node.async && !h.focus
        ? (h.unit!==null ? data.units[h.unit].l : X.nUnits(h.units))+' · '+X.fmtMs(h.total) : node.name,
    },T);
  }

  // ---------------------------------------------------------------------------------------------------------
  // Pointer and keys.

  function barAt(px, py) {
    if (!hot) return null;
    for (const {chart,y0,xL,unit,start} of hot.profiles) {
      const line=chart.levels[Math.floor((py-y0)/ROWH)];
      const heavy=X.flameGeometry.frameAt(line,start+(px-xL)*unit,unit*.5);
      if (heavy) return {heavy};
    }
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
      const node = b.heavy.node, k = b.heavy.k, h = profile, root = node.depth === 0 && !node.async;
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
      lines.push(n===0 && dur>0 ? 'Derived from child intervals' : h.units > 1 ? `${X.fmtInt(n)} spans, ${X.round3(n / h.units)} per ${X.UNIT} · ${X.fmtMs(dur / h.units)} each` : `${X.fmtInt(n)} ${n === 1 ? 'span' : 'spans'}`);
      if (h.focus) {
        lines.push(`${h.direction === 'callers' ? 'Callers of' : 'Callees of'} ${h.focus}`);
        if (h.origins.length && root) lines.push(`Flow started by ${h.origins.join(', ')}`);
      }
      lines.push(...X.layout.colors.describe(node.mix));
      return lines;
    }
    const u = data.units[b.i];
    if (b.r < 0) return [u.l, X.groupName(u.g), `${X.UNIT} ${X.fmtMs(u.ms)}`];
    const raw=X.recordedSpans(b.i), f=raw.flat, offset=b.r*5;
    const s={name:raw.names[f[offset]],dur:f[offset+3]/1000,start:f[offset+2]/1000,lane:raw.flow.root[b.r]>0 ? 0 : -1,flowStart:raw.flow.start[b.r]};
    const lines = [s.name, `${X.fmtMs(s.dur)} · from ${X.fmtMs(s.start)} into ${u.l}`];
    lines.push(...X.layout.colors.describe(X.layout.colors.accumulate(new Map(),b.i,b.r,raw)));
    if (s.lane >= 0) lines.push(s.flowStart ? 'Starts a separate logical flow' : 'Within a separate logical flow');
    return lines;
  }

  let drag = null;
  const clicks = [];
  function down(px, py) {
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
        X.timeline.highlightSpan(b.i,b.r);
        const raw=X.recordedSpans(b.i);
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
    if (S.flame!=='time' || !timeModel().lineOf[unit]) return;
    const raw = X.recordedSpans(unit);
    if (!raw || row < 0 || row >= raw.flat.length / 5) return;
    const a = timeline.nav.start[unit] + raw.flat[row * 5 + 2] / 1000, duration = raw.flat[row * 5 + 3] / 1000;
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
    const h=profile;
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
    if (X.viewLoader.busy) return false;
    if (S.flame==='time' ? !timeline : !profile) return false;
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
    if (X.viewLoader.busy) return;
    W = root.clientWidth; H = root.clientHeight;
    if (!W || !H) return;
    canvas.setAttribute('aria-label', (S.tab === 'profile' && S.prof === 'compare') ? 'Comparison flame graph' : focused() ? `${S.prof === 'callers' ? 'Callers' : 'Callees'} of ${S.profileRoot}` : S.flame === 'heavy' ? 'Flame graph' : 'Flame chart');
    if (S.flame==='time') timeModel();
    else profileModel();
    request();
  }

  X.flame = {
    init, render, move, down, up, dbl, wheel, key,
    cancel() { drag=null; clicks.length=0; },
    back() {
      if (X.viewLoader.busy || S.flame !== 'heavy' || !heavyBack.length) return false;
      setWindow(...heavyBack.pop(),true,false);return true;
    },
    profileModel, profileSteps, timelineSteps, profileUnit, sourceKey,
    leave() { X.hideTip(); },
    // The window follows a selection through X.nav; left heavy merges again with it under the rest.
    selectionChanged(keepWindow) {
      spanHi = null;
      if (!keepWindow && S.sel !== null) pendingFocus = {unit:S.sel, row:0};
      if (S.flame==='heavy') hot=null;
      profile=null;
      if (S.view === 'flame') request();
    },
    modeChanged() { cancelAnimationFrame(anim); hot=null; scrollY=0; },
    // For the overview strip in left heavy.
    drawMini, heavyExtent,
    heavyWindow() { return [heavyWin.d0, heavyWin.d1]; },
    setHeavyWindow(d0, d1, animate) { setWindow(d0, d1, animate); },
    highlightSpan(unit, row) { spanHi = unit === null ? null : { unit, row }; request(); },
    zoomToSpan,
    // Spans count toward other columns now: their colours, merged again.
    layoutChanged() {
      profile=null;
      if (S.flame==='heavy') hot=null;
      if (S.view === 'flame') request();
    },
  };
})();
