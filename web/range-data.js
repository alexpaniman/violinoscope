// Both sides use exactly the same duration coordinates. The histogram
// only needs unit totals. Phase allocation can finish in the background.
(function () {
  'use strict';
  const X=window.TX, {data,clamp}=X;
  function distribution() {
    const all=X.unitsInView(false), units=all.units;
    let lo=Infinity, hi=-Infinity, zero=false;
    for (const i of units) {
      const ms=data.units[i].ms;
      if (!ms) {zero=true;continue;}
      const v=Math.log10(ms);
      lo=Math.min(lo,v);hi=Math.max(hi,v);
    }
    if (!Number.isFinite(lo)) {lo=0;hi=zero ? 0 : 3;}
    // Keep every positive duration on the logarithmic scale. A separate
    // stop represents measured zeros, including when a handle is dragged.
    const stop=lo-1;
    if (zero) lo=stop;
    const log=ms=>ms>0 ? Math.log10(ms) : stop;
    const value=l=>zero && l<=stop ? 0 : 10**l;
    lo -= 0.03; hi += 0.03;
    const NB=64, bin=l=>clamp(Math.floor((l-lo)/(hi-lo)*NB),0,NB-1);
    const sides=['left','right'].filter(key=>all[key].length);
    const groups=sides.map(side=>({side,units:all[side]}));
    const refs=[];
    for (const [g,list] of all.outlines) refs.push({g,units:list});
    for (const [g,list] of all.markers) refs.push({g,units:list,marker:true});
    for (const group of [...groups,...refs]) {
      const counts=new Uint32Array(NB);
      for (const i of group.units) counts[bin(log(data.units[i].ms))]++;
      group.counts=counts;
    }
    return {lo,hi,zero,stop,log,value,bin,bounds:[value(lo),value(hi)],NB,groups,refs};
  }

  // Parts by time: each histogram bucket's compilations averaged, part by part, and the buckets joined by a curve
  // through them that never overshoots, its shares then scaled to meet 100% again. A bucket of fewer than FEW
  // compilations joins the next until together they have FEW, so no curve runs through one compilation's mix; such
  // joined stretches, and empty ones between buckets, are veiled.
  const FEW = 5;
  function* bucketShares(rc,breakdown,units) {
    const P=breakdown.labels.length, NB=rc.NB;
    const at=rc.bin;
    const n = new Float64Array(NB), logs = new Float64Array(NB);
    const lows = new Float64Array(NB).fill(Infinity), highs = new Float64Array(NB);
    // With a what-if, each column's own time takes its factors, and each unit sits at the time it would take.
    const proj=X.proj(), bins=new Uint8Array(units.length);
    let atUnit=0;
    for (const i of units) {
      const u = data.units[i];
      const ms=proj ? X.totalMs(i,false) : u.ms, l=rc.log(ms), b=at(l);
      n[b]++;
      logs[b] += l;
      lows[b]=Math.min(lows[b],ms);highs[b]=Math.max(highs[b],ms);
      bins[atUnit++]=b;
      if (!(atUnit&16383)) yield;
    }
    const groups = [];
    let cur = null;
    for (let b = 0; b < NB; b++) {
      if (!n[b]) continue;
      if (!cur) cur = { b0: b, b1: b, n: 0, logs: 0, lo: Infinity, hi: 0, sum: new Map() };
      cur.b1 = b; cur.n += n[b]; cur.logs += logs[b];
      cur.lo = Math.min(cur.lo, lows[b]); cur.hi = Math.max(cur.hi, highs[b]);
      if (cur.n >= FEW) { groups.push(cur); cur = null; }
    }
    if (cur && groups.length) {
      const g = groups[groups.length - 1];
      g.b1 = cur.b1; g.n += cur.n; g.logs += cur.logs;
      g.lo = Math.min(g.lo, cur.lo); g.hi = Math.max(g.hi, cur.hi);
    } else if (cur) groups.push(cur);
    const groupOf = new Int32Array(NB).fill(-1);
    groups.forEach((g, k) => { for (let b = g.b0; b <= g.b1; b++) groupOf[b] = k; });
    // Accumulate straight into the final groups. A path seen in just one
    // unit needs one map entry, even for reports with millions of names.
    atUnit=0;
    let work=0;
    for (const i of units) {
      const group = groups[groupOf[bins[atUnit++]]], row = breakdown.rows[i];
      let total = 0;
      for (const value of row.values()) total += value;
      if (total > 0) for (const [p,value] of row)
        group.sum.set(p,(group.sum.get(p) || 0) + value / total / group.n);
      if ((work+=1+row.size)>=8192) { work=0; yield; }
    }
    // Each group at the middle of its compilations' times.
    const xs = groups.map((g) => g.logs / g.n);
    const G = 240, grid = new Float64Array(G), wide = new Uint8Array(G), support = [];
    for (let j = 0; j < G; j++) {
      const x = rc.lo + (rc.hi - rc.lo) * j / (G - 1), g = groups[groupOf[at(x)]];
      grid[j] = x;
      const edge = x < xs[0] ? groups[0] : x > xs[xs.length - 1] ? groups[groups.length - 1] : null;
      wide[j]=g ? +(g.b1>g.b0) : edge ? 2 : 1;
      support.push(g ? {lo:g.lo, hi:g.hi, n:g.n} : edge ? {lo:edge.lo, hi:edge.hi, n:edge.n, edge:true} : null);
    }
    yield;
    const mean = yield* X.partSeriesSteps(xs, groups.map(g => g.sum), grid, P);
    yield;
    return { grid, mean, wide, support, breakdown, value:rc.value };
  }
  // Rank a branch by its strongest showing on either side. Use one cut
  // and a stable order for both plots, including paths unique to one side.
  function* breakdownSteps(rc,limit) {
    const {panels}=rc;
    const breakdown=yield* X.layout.breakdownSteps();
    const {labels,ids,branches,tops,none}=breakdown;
    for (const panel of panels) {
      if (!panel.source) {
        const units=panel.groups.length===1 ? panel.groups[0].units : panel.groups.flatMap(g=>g.units);
        panel.source=yield* bucketShares(rc,breakdown,units);
      }
    }
    const measures=panels.map(panel=>panel.source.mean);
    // Keep the scorer stable across resizes so partitionSteps can reuse
    // its cut for a different label budget.
    rc.ranking ||= measures.length===1 ? measures[0] :
      {score:ks=>Math.max(measures[0].score(ks),measures[1].score(ks))};
    const nameOf=p=>p.other ? 'Other' : p.kind==='remainder' ? 'Other of '+labels[p.node]
      : p.kind==='own' ? labels[p.node]+': own time' : labels[p.node];
    const shown=yield* X.partitionSteps(rc.ranking,branches,tops,none,limit);
    const order=new Map(),parts=[];
    // Use layout order as the tie-breaker, independent of sample counts.
    const live=shown.filter(p=>!p.silent);
    live.sort((a,b)=>(a.node ?? Infinity)-(b.node ?? Infinity));
    for (const part of live) {
      // The breakdown can split a configured violin into recorded steps.
      // Those steps still belong to the same colored branch as their owner.
      let owner=part.node ?? -1;
      while (owner>=ids.length) owner=branches.parent[owner];
      const hue=owner<0 ? null : X.layout.familyOf(ids[owner]) ?? null;
      if (!order.has(hue)) order.set(hue,order.size);
      const path=[];
      if (!part.other) for (let k=part.node;k>=0 && path.length<4;k=branches.parent[k]) path.unshift(labels[k]);
      parts.push({...part,label:nameOf(part),path,hue});
    }
    parts.sort((a,b)=>order.get(a.hue)-order.get(b.hue));
    for (const panel of panels) {
      const dom=panel.source;
      const series=parts.map(part=>dom.mean.values(part.ks));
      const mean=Array.from(dom.grid,(_,j)=>Float64Array.from(series,values=>values[j]));
      const cum=mean.map(row=>{
        const values=[0];
        for (const v of row) values.push(values.at(-1)+v);
        return values;
      });
      panel.dom={...dom,mean,sourceMean:dom.mean,parts,cum};
    }
  }
  X.rangeData={distribution,breakdownSteps};
})();
