// Shared Timeline navigation: recorded clocks with folded idle gaps, or complete units concatenated in start order.
// S.tw and the overview use display time; neither arrangement changes recordings or filters. The Profile's
// flamegraph uses the same overview to navigate its own merged time axis.
(function () {
  'use strict';
  const X = window.TX, S = X.S, data = X.data;
  const { $, clamp } = X;
  const MIN_WINDOW_MS = 1e-4;
  const shortScreen = matchMedia('(max-height:380px)');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const stripHeight = () => shortScreen.matches ? 26 : 40;
  const fitSlot = 46;

  let M = null, canvas, drawn = 0;
  // Only the time views need display coordinates. Before first opening
  // them, remember jumps as unit IDs, including the ones Back can visit.
  const back = [], jumps = [], historyLimit=40;
  const viewId=()=>X.viewKey()+'|'+S.timeline;
  let jumpView;

  // Time and merged profiles use independent windows. Both interpolate the
  // center linearly and the width in log space, then land on the exact bounds.
  function windowMotion() {
    let frame;
    function cancel() {
      if (frame!==undefined) cancelAnimationFrame(frame);
      frame=undefined;
    }
    function move(from,to,update) {
      cancel();
      if (!from || reducedMotion.matches || (from[0]===to[0] && from[1]===to[1])) {
        update(to,false);
        return;
      }
      const start=performance.now();
      const startCenter=(from[0]+from[1])/2, endCenter=(to[0]+to[1])/2;
      const width=Math.log(from[1]-from[0]), delta=Math.log(to[1]-to[0])-width;
      function step(now) {
        const t=clamp((now-start)/220,0,1);
        if (t===1) {frame=undefined;update(to,false);return;}
        const e=1-(1-t)**3, half=Math.exp(width+delta*e)/2, center=startCenter+(endCenter-startCenter)*e;
        frame=requestAnimationFrame(step);
        update([center-half,center+half],true);
      }
      frame=requestAnimationFrame(step);
    }
    return {move,cancel};
  }
  const motion=windowMotion();
  X.nav = {windowMotion};
  let chosenOrder=false, orderView;
  X.nav.savedOrder = () => chosenOrder ? S.timeline : X.meta.timeline || S.timeline;
  X.nav.syncOrder = () => {
    if (jumps.length && jumpView!==viewId()) jumps.length=0;
    if (chosenOrder || X.meta.timeline !== 'auto' || X.meta.sampled_cpu) return;
    const key=X.viewKey();
    if (key===orderView) return;
    orderView=key;
    S.timeline=X.M.initialTimeline(X.meta,X.allInView().map(i=>data.units[i]));
  };
  const shown = () => S.view === 'timeline' || S.view === 'flame';
  const heavy = () => S.view === 'flame' && S.flame === 'heavy';
  // What the strip spans and shows, and moving it: time, or the merged chart in left heavy.
  const range = () => heavy() ? [0, X.flame.heavyExtent()] : all();
  const current = () => heavy() ? X.flame.heavyWindow() : X.nav.win();
  const move = (a, b, opts) => heavy() ? X.flame.setHeavyWindow(a, b, opts && opts.animate) : X.nav.set(a, b, opts);
  X.nav.height = () => (shown() ? stripHeight() + 12 : 0);
  // The controls stay measurable while the strip is hidden during a cold
  // build. Reserve the same space here as in init() for Fit.
  X.nav.miniSteps=(chart,extent)=>X.flameGeometry.miniSteps(chart,extent,Math.max(1,$('controls').clientWidth-fitSlot),stripHeight());

  // The compilations in view, run by run in the order they ran, and where each starts in display time (start[i]).
  // A new set starts on all of it, or on the selected compilation.
  const model = X.nav.model = () => {
    const viewKey = viewId(), key = `${viewKey}|${X.chunksLoaded()}`;
    if (M && M.key === key) return M;
    // Newly loaded tails can change bounds and folds, never recording order.
    const same=M?.viewKey===viewKey;
    const units = same ? M.units : X.allInView().slice().sort((a, b) => X.runOf(a) - X.runOf(b) || data.units[a].at - data.units[b].at);
    const fold = X.timeFold(units), pos = same ? M.pos : new Map();
    const start = fold.start || new Float64Array(data.units.length).fill(NaN);
    let dMin = Infinity, dMax = -Infinity, run = null, nextRun = 0;
    units.forEach((i, k) => {
      if (!run || run.run !== X.runOf(i)) run = fold.runs[nextRun++];
      const d = fold.start ? start[i] : (start[i] = run.toD(data.units[i].at));
      if (!same) pos.set(i, k);
      const [lo, hi] = X.spanExtent(i);
      dMin = Math.min(dMin, d + lo);
      dMax = Math.max(dMax, d + hi);
    });
    if (!units.length) { dMin = 0; dMax = 1; }
    // A pending zoom uses the old coordinate system, including its dataset bounds.
    motion.cancel();
    const previous = M;
    M = { key, viewKey, units, pos, start, runs: fold.runs, gaps: fold.gaps, breaks: fold.breaks, boundaries:fold.boundaries, dMin, dMax };
    if (same) {
      // Newly loaded tails can change both the bounds and folded gaps. Keep a zoom on the same real times;
      // a view showing everything follows the expanded bounds instead.
      const remap = (w) => w.map((d) => {
        if (S.timeline === 'unit' && previous.units.length) {
          let lo = 0, hi = previous.units.length;
          while (lo < hi) { const mid = (lo + hi) >>> 1; if (previous.boundaries[mid] <= d) lo = mid + 1; else hi = mid; }
          const i = previous.units[Math.max(0, lo - 1)];
          return d - previous.start[i] + M.start[i];
        }
        const oldRun = previous.runs.findLast((r) => r.d0 <= d) || previous.runs[0];
        const newRun = oldRun && M.runs.find((r) => r.run === oldRun.run);
        return newRun ? newRun.toD(oldRun.toR(d)) : d;
      });
      if (S.tw) S.tw = S.tw[0] <= previous.dMin && S.tw[1] >= previous.dMax ? null : remap(S.tw);
      for (let k = 0; k < back.length; k++) back[k] = remap(back[k]);
    } else {
      back.length = 0;
      S.tw = null;
      if (jumpView===viewKey) for (const i of jumps) if (pos.has(i)) {
        if (S.tw) back.push(S.tw);
        S.tw=extent(i);
      }
      if (!S.tw && pos.has(S.sel)) S.tw=extent(S.sel);
    }
    jumps.length=0;
    return M;
  };

  function all() {
    const m = model(), pad = (m.dMax - m.dMin) * 0.005 || 1;
    return [m.dMin - pad, m.dMax + pad];
  }
  // A compilation's stretch, its asynchronous tail included.
  function extent(i) {
    const [lo, hi] = X.spanExtent(i), a = M.start[i] + lo, b = M.start[i] + hi;
    const pad = (b - a) * 0.04 || MIN_WINDOW_MS / 2;
    return [a - pad, b + pad];
  }

  X.nav.win = () => { model(); if (!S.tw) S.tw = all(); return S.tw; };
  X.nav.unitBreaks = (a, b, pixels) => {
    const m = model(), bounds = m.boundaries, out = [];
    if (!bounds) return out;
    let lo = 0, hi = bounds.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (bounds[mid] < a) lo = mid + 1; else hi = mid; }
    const min = (b-a) / pixels * 12;
    for (let j = Math.max(1, lo); j < bounds.length && bounds[j] <= b; j++) {
      if ((bounds[j+1] ?? m.dMax) - bounds[j] >= min && bounds[j] - (out.at(-1) ?? -Infinity) >= min) out.push(bounds[j]);
    }
    return out;
  };

  // Show d0..d1, gliding there when asked to: the width in log space so a zoom feels even. `unit` tells the views
  // whose stretch it is, so the Timeline can bring its rows up.
  // A jump (opts.push: a double-click, a compilation picked, F) remembers where it left, so Back or Esc returns there.
  // While gliding, the views hear `animating`, and settle only at the end.
  X.nav.set = (d0, d1, opts) => {
    const m = model(), whole = m.dMax - m.dMin || 1;
    const span = clamp(d1 - d0, Math.max(whole * 1e-8, MIN_WINDOW_MS), whole * 1.05);
    const a = clamp(d0, m.dMin - whole * 0.025, m.dMax + whole * 0.025 - span), to = [a, a + span];
    const from = S.tw;
    if (opts && opts.push && from && (Math.abs(from[0] - to[0]) > span * 1e-3 || Math.abs(from[1] - to[1]) > span * 1e-3)) {
      back.push(from.slice());
      if (back.length > historyLimit) back.shift();
    }
    motion.move(opts?.animate && from,to,(bounds,animating)=>{
      S.tw=bounds;
      changed(animating ? {animating:true} : opts);
    });
  };
  function changed(opts) {
    X.emit('window', opts || {});
    if (!drawn) drawn = requestAnimationFrame(() => { drawn = 0; draw(); });
  }

  X.nav.showUnit = (i) => {
    const key=viewId();
    if (!timeView() && M?.viewKey!==key) {
      if (jumpView!==key) jumps.length=0;
      jumpView=key;
      jumps.push(i);
      if (jumps.length>historyLimit+1) jumps.shift();
      return;
    }
    if (model().pos.has(i)) X.nav.set(...extent(i), {animate:timeView(),unit:i,push:true});
  };
  // Both time views share the same recorded clock. A search jump moves
  // the window just like a double click, without picking the occurrence.
  X.nav.showSpan = (unit,row,reveal=false) => {
    const nav=model();
    if (!nav.pos.has(unit)) return;
    const raw=X.recordedSpans(unit);
    if (row<0 || (raw ? row>=raw.flat.length/5 : row!==0)) return;
    const start=nav.start[unit]+(raw ? raw.flat[row*5+2]/1000 : 0);
    const duration=raw ? raw.flat[row*5+3]/1000 : data.units[unit].ms;
    const pad=Math.max(duration*.05,1e-3);
    X.nav.set(start-pad,start+duration+pad,{animate:true,push:true,focus:{unit,row,reveal}});
  };
  X.nav.fitAll = () => move(...range(),{animate:true,push:true});
  X.nav.arrange = (mode) => {
    if (!['unit', 'wall'].includes(mode) || X.meta.sampled_cpu) return;
    chosenOrder=true;
    if (mode===S.timeline) return;
    motion.cancel();
    S.timeline = mode;
    model();
    X.render();
    changed(S.sel === null ? {} : {unit:S.sel});
  };
  // Back to where the time views were before the last jump; false when there is nowhere to go back to.
  const timeView = () => S.view === 'timeline' || (S.view === 'flame' && S.flame === 'time');
  X.nav.back = () => {
    if (!timeView() || !back.length) return false;
    const w = back.pop();
    X.nav.set(w[0], w[1], { animate: true });
    return true;
  };

  // ---------------------------------------------------------------------------------------------------------
  // The strip: every compilation where it ran, one after another down it in its group's colour, a line where one
  // run ends and the next begins, the selected one marked, and the stretch on screen left clear.

  function place() {
    const el = $('overview');
    el.hidden = !shown() || X.viewLoader.busy;
    if (el.hidden) return;
    const c = $('controls');
    $('ov-fit').title='Fit the whole chart (F). Press Esc to return to the previous range.';
    el.style.top = `${c.offsetTop + c.offsetHeight + 12}px`;
    draw();
  }
  X.nav.place = place;

  let strip = null, marker, before, after, frame;
  function draw() {
    if (!shown() || X.viewLoader.busy) return;
    const T = X.T, w = canvas.parentElement.clientWidth, h = stripHeight(), vv = window.visualViewport;
    if (!w) return;
    const scale=(window.devicePixelRatio || 1)*(vv ? clamp(vv.scale,1,4) : 1);
    const [a0,b0]=range(), xOf=d=>(d-a0)/(b0-a0)*w;
    const isHeavy=heavy(), m=isHeavy ? X.flame.profileModel() : model();
    // The mini chart shows the whole recording. Zoom moves only its viewport overlay.
    if (!strip || strip.model!==m || strip.theme!==T || strip.width!==w || strip.height!==h || strip.scale!==scale ||
        strip.start!==a0 || strip.end!==b0 || (isHeavy && strip.colors!==S.slabColors.profile)) {
      const g=X.chartContext(canvas);
      g.setTransform(...X.toView(X.fitCanvas(canvas,w,h,{x:0,y:0,w,h,s:scale})));
      g.clearRect(0,0,w,h);
      g.fillStyle=T.raised;
      g.beginPath();g.roundRect(0,0,w,h,6);g.fill();
      if (isHeavy) X.flame.drawMini(g,w,h,T);
      else {
        const n=m.units.length;
        g.fillStyle=T.line;
        for (const d of m.breaks) g.fillRect(Math.round(xOf(d)),0,1,h);
        m.units.forEach((i,k)=>{
          const u=data.units[i];
          g.fillStyle=T[X.sideKey(u.g)] || T.ink;
          g.fillRect(xOf(m.start[i]),3+k/Math.max(1,n-1)*(h-8),Math.max(1,u.ms/(b0-a0)*w),2);
        });
      }
      strip={model:m,theme:T,width:w,height:h,scale,start:a0,end:b0,colors:S.slabColors.profile};
    }
    const selected=!isHeavy && S.sel!==null && m.pos.has(S.sel);
    marker.style.display=selected ? '' : 'none';
    if (selected) marker.setAttribute('x',Math.round(xOf(m.start[S.sel])));
    const [d0, d1] = current(), a = xOf(d0), b = xOf(d1);
    before.setAttribute('width',clamp(a,0,w));
    after.setAttribute('x',clamp(b,0,w));
    after.setAttribute('width',clamp(w-b,0,w));
    const showFrame=a>.5 || b<w-.5;
    $('ov-fit').disabled=Math.abs(a)<=.5 && Math.abs(b-w)<=.5;
    frame.style.display=showFrame ? '' : 'none';
    if (showFrame) {
      frame.setAttribute('x',Math.max(0,a)+.75);
      frame.setAttribute('width',Math.max(1.5,Math.min(w,b)-Math.max(0,a)-1.5));
      frame.setAttribute('height',h-1.5);
    }
  }
  X.nav.draw = draw;

  X.nav.init = () => {
    canvas = $('overview-canvas');
    // Keep drag handles reachable at the right edge of narrow charts.
    $('overview').style.marginRight=fitSlot+'px';
    marker=$('ov-selection'); before=$('ov-before'); after=$('ov-after'); frame=$('ov-window');
    let drag = null;
    const at = (e) => {
      const r = canvas.getBoundingClientRect(), [a0, b0] = range();
      return { d: a0 + clamp((e.clientX - r.left) / r.width, 0, 1) * (b0 - a0), px: (b0 - a0) / r.width };
    };
    // Dragging picks a new stretch, as in other tools; while zoomed in, dragging an edge of the stretch moves it.
    canvas.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button!==0) return;
      const [a0, b0] = range(), p = at(e), w = current(), near = 6 * p.px, whole = w[0] <= a0 + p.px && w[1] >= b0 - p.px;
      const which = whole ? 'new' : Math.abs(p.d - w[0]) <= near ? 'a' : Math.abs(p.d - w[1]) <= near ? 'b' : 'new';
      drag = { which, d: p.d, win: w.slice(), id:e.pointerId };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (drag?.id!==e.pointerId) return;
      const p = at(e), dd = p.d - drag.d;
      if (drag.which === 'a') move(Math.min(p.d, drag.win[1] - p.px), drag.win[1]);
      else if (drag.which === 'b') move(drag.win[0], Math.max(p.d, drag.win[0] + p.px));
      else if (Math.abs(dd) > 2 * p.px) move(Math.min(drag.d, p.d), Math.max(drag.d, p.d));
    });
    canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=e=>{
      if (drag?.id===e.pointerId) drag=null;
    };
    canvas.addEventListener('dblclick',X.nav.fitAll);
    $('ov-fit').onclick=X.nav.fitAll;
    // Rebuilding display coordinates touches every unit. Coalesce arrivals
    // for both time views. The final layout event always paints immediately.
    let update;
    X.on('chunk',()=>{
      if (update || !timeView() || X.layout.ready) return;
      update=setTimeout(()=>{
        update=null;
        if (timeView() && !X.layout.ready) X.render();
      },250);
    });
  };
})();
