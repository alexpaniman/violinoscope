// Run clocks and display coordinates. Each run has its own origin.
// Wall time folds idle gaps. By-unit time concatenates full extents.
(function () {
  'use strict';
  const X=window.TX, {data,meta,M,S}=X;

  const two = (n) => String(n).padStart(2, '0');
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  X.RUNS = meta.runs && meta.runs.length ? meta.runs : [{ id: '', label: '', at: 0, units: data.units.length }];
  const runIndex = new Map(X.RUNS.map((r, k) => [r.id, k]));
  const runsByUnit=Uint32Array.from(data.units,u=>runIndex.get(u.ds) ?? 0);
  X.runOf = (i) => runsByUnit[i];
  // Its input's name, when it started and its label: "Build · 26 Oct 17:19 · run 2".
  X.runTitle = (k) => {
    const r = X.RUNS[k], t = new Date((meta.epoch_ms || 0) + r.at);
    if (meta.sampled_cpu) return [r.id && X.groupName(r.id), 'Sampled CPU time', r.label].filter(Boolean).join(' · ');
    if (S.timeline === 'unit') return [r.id && X.groupName(r.id), 'Concatenated unit time', r.label].filter(Boolean).join(' · ');
    return [r.id && X.groupName(r.id), `${t.getDate()} ${MONTHS[t.getMonth()]} ${two(t.getHours())}:${two(t.getMinutes())}`, r.label]
      .filter(Boolean).join(' · ');
  };

  // Display time, for the views that lay compilations out where they ran: the runs one after another with RUN_GAP
  // between them; within each, real time in busy stretches, and each idle stretch over GAP_MIN shown as GAP_SHOWN,
  // marked. units: by run, then in time order. Each run maps its own times: toD(t) and back, toR(d).
  const GAP_SHOWN = 1500, RUN_GAP = 1500;
  function afterGap(gaps,key,value) {
    let lo=0, hi=gaps.length;
    while (lo<hi) {
      const m=(lo+hi)>>>1;
      if (gaps[m][key]<=value) lo=m+1;
      else hi=m;
    }
    return lo;
  }
  function runFold(run, r0, d0) {
    const gaps = [], base = d0 - r0;
    const toD = (t) => {
      const lo = afterGap(gaps,'r1',t), g = gaps[lo];
      if (g && t > g.r0) return g.d0 + (t - g.r0) / (g.r1 - g.r0) * GAP_SHOWN;
      return t + base - (lo > 0 ? gaps[lo - 1].cut : 0);
    };
    const toR = (d) => {
      const lo = afterGap(gaps,'d1',d), g = gaps[lo];
      if (g && d>g.d0) return g.r0 + (d-g.d0)/GAP_SHOWN * (g.r1-g.r0);
      return d - base + (lo>0 ? gaps[lo-1].cut : 0);
    };
    const fold = (a, b) => {
      const g = { r0: a, r1: b, d0: toD(a) };
      g.d1 = g.d0 + GAP_SHOWN;
      g.cut = (gaps.length ? gaps[gaps.length - 1].cut : 0) + (b - a) - GAP_SHOWN;
      gaps.push(g);
      return g;
    };
    return { run, r0, d0, r1: r0, d1: d0, gaps, toD, toR, fold };
  }
  X.timeFold = (units) => {
    // Pack complete units, including any work before or after the root. Recorded times stay unchanged.
    if (S.timeline === 'unit') {
      const runs = [], start = new Float64Array(data.units.length), boundaries = [];
      let end = 0, cur;
      for (const i of units) {
        const run = X.runOf(i);
        if (!cur || cur.run !== run) {
          cur = {run, r0:end, d0:end, r1:end, d1:end, gaps:[], toD:t=>t, toR:d=>d};
          runs.push(cur);
        }
        const [lo, hi] = X.spanExtent(i);
        boundaries.push(end);
        start[i] = end - lo;
        end = start[i] + Math.max(hi, data.units[i].ms);
        cur.r1 = cur.d1 = end;
      }
      return {runs, start, boundaries, gaps:[], breaks:runs.slice(1).map(r=>r.d0)};
    }
    const runs = [], gaps = [];
    // Root order can differ from the first observed work when a spawned
    // task begins early. Only fold time outside *every* recorded extent.
    if (units.some(i=>X.spanExtent(i)[0]<0)) {
      const first=i=>data.units[i].at+X.spanExtent(i)[0];
      units=units.slice().sort((a,b)=>X.runOf(a)-X.runOf(b) || first(a)-first(b));
    }
    let cur = null, end = 0, d = 0;
    const close = () => { if (cur) { cur.r1 = end; cur.d1 = cur.toD(end); d = cur.d1 + RUN_GAP; } };
    for (const i of units) {
      const u = data.units[i], k = X.runOf(i), [lo, hi] = X.spanExtent(i), start = u.at + lo;
      if (!cur || cur.run !== k) {
        close();
        cur = runFold(k, start, d);
        runs.push(cur);
        end = start;
      } else if (start - end > M.GAP_MIN) gaps.push(cur.fold(end, start));
      end = Math.max(end, u.at + hi);
    }
    close();
    // Where one run ends and the next begins.
    const breaks = runs.slice(1).map((r) => r.d0 - RUN_GAP / 2);
    return { runs, gaps, breaks };
  };

  // Ticks on round values of a duration: 1, 2 or 5 of a power of ten, and minutes and seconds past a second.
  function tickStep(span, count) {
    const raw = span / count;
    if (raw<=1e-5) return [1e-6,2e-6,5e-6,1e-5].find(s=>s>=raw);
    if (raw > 3600000) return X.niceStep(span/3600000,count)*3600000;
    if (raw >= 1000) return [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].map((s) => s * 1000).find((s) => s >= raw) || 3600000;
    return X.niceStep(span, count);
  }
  // Split off whole seconds before adding the epoch. Even a microsecond
  // tick can be finer than the spacing of absolute timestamps in a double.
  const epoch=meta.epoch_ms || 0;
  function clock(t,step) {
    const dec=X.decimals(step/1000), scale=10**dec;
    const relative=t+epoch%1000;
    let sec=Math.floor(relative/1000);
    let fraction=Math.round((relative-sec*1000)*scale/1000);
    if (fraction>=scale) {sec++;fraction=0;}
    const date=new Date(epoch-epoch%1000+sec*1000);
    const base = `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
    return dec ? base+'.'+String(fraction).padStart(dec,'0') : base;
  }
  // Each run's title on a time axis d0..d1 across px pixels: where the run starts, or at the left edge while the
  // run is in view; cut short before the line where it ends, left out without room for it.
  X.runLabels = (fold, d0, d1, px) => {
    const xOf = (d) => (d - d0) / (d1 - d0) * px, out = [];
    fold.runs.forEach((r, k) => {
      if (r.d1 < d0 || r.d0 > d1) return;
      const x = Math.max(0, xOf(r.d0)) + 6, end = k < fold.breaks.length ? Math.min(px, xOf(fold.breaks[k])) : px;
      const text = X.fitText(X.runTitle(r.run), 11, 500, end - x - 10);
      if (text) out.push({ x, w: X.textWidth(text, 11, 500), text, run: r.run });
    });
    return out;
  };
  // Visit only visible, unfolded stretches. A folded interval can represent
  // days of idle time. Never advance the tick cursor through that interval.
  function timeTicks(nav,d0,d1,px,labels,elapsed) {
    if (!(d1>d0) || !(px>0)) return [];
    const step = tickStep(Math.max(1e-6,d1-d0), Math.max(2,px/(elapsed ? 110 : 130)));
    const out = [];
    let last = -Infinity;
    function tick(d,label) {
      const x = (d-d0)/(d1-d0)*px, w = X.textWidth(label,11,400);
      if (x-last<w+18 || labels?.some(l=>x+w+12>l.x && x-8<l.x+l.w)) return;
      last=x;
      out.push({d,label});
    }
    if (S.timeline==='unit') {
      for (const d of X.gridTicks(Math.max(d0,0),d1,step)) tick(d,d===0 ? '0' : X.fmtSpan(d,step));
      return out;
    }
    const origins = new Map();
    if (elapsed) {
      for (const i of nav.units) if (nav.start[i]+data.units[i].ms>=d0) {
        const run=X.runOf(i);
        if (!origins.has(run)) origins.set(run,meta.sampled_cpu ? nav.start[i] : data.units[i].at);
      }
    }
    // Reduce the epoch before doing arithmetic on relative times. Adding
    // a modern timestamp to a sub-millisecond boundary loses precision.
    // Every sub-millisecond step divides a whole millisecond. Floating
    // remainder against an epoch-sized dividend would shift the whole grid.
    const clockOrigin = step<1 ? 0 : -(epoch%step);
    for (const run of nav.runs) {
      if (run.d1<d0 || run.d0>d1) continue;
      const origin=elapsed ? origins.get(run.run) : clockOrigin;
      if (origin===undefined) continue;
      const end=run.toR(Math.min(d1,run.d1));
      let start=run.toR(Math.max(d0,run.d0));
      if (elapsed) start=Math.max(origin,start);
      for (let k=afterGap(run.gaps,'r1',start); start<=end; k++) {
        const gap=run.gaps[k];
        for (const v of X.gridTicks(start,gap ? Math.min(gap.r0,end) : end,step,origin)) {
          const label=elapsed ? (v===origin ? '0' : '+'+X.fmtSpan(v-origin,step)) : clock(v,step);
          tick(run.toD(v),label);
        }
        if (!gap || gap.r1>end) break;
        start=gap.r1;
      }
    }
    return out;
  }
  X.clockTicks = (nav,d0,d1,px,labels) => timeTicks(nav,d0,d1,px,labels,S.timeline==='unit');
  X.elapsedTicks = (nav,d0,d1,px,labels) => timeTicks(nav,d0,d1,px,labels,true);
})();
