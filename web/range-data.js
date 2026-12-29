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

  // Column keys are dense, but a duration bin may touch very few of
  // them. Reuse one accumulator and save just the non-empty entries.
  function accumulator(size) {
    const slots=new Uint32Array(size), keys=new Uint32Array(size), sums=new Float64Array(size);
    let used=0;
    function add(k,value) {
      const j=slots[k];
      if (j<used && keys[j]===k) sums[j]+=value;
      else {
        slots[k]=used;
        keys[used]=k;
        sums[used++]=value;
      }
    }
    function take() {
      const result={keys:keys.slice(0,used),sums:sums.slice(0,used)};
      used=0;
      return result;
    }
    return {add,take};
  }

  // Cache the unsmoothed phase totals by side. Switching from two charts
  // to one can change which bins have enough samples to stand alone.
  function* collect(rc,units,read,buffer) {
    const cells=Array.from({length:rc.NB},()=>({items:[],n:0,logs:0,lo:Infinity,hi:0}));
    const proj=X.proj();
    let work=0;
    for (const i of units) {
      const ms=proj ? X.totalMs(i,false) : data.units[i].ms, l=rc.log(ms);
      const cell=cells[rc.bin(l)];
      cell.items.push(i);
      cell.n++;
      cell.logs+=l;
      cell.lo=Math.min(cell.lo,ms);
      cell.hi=Math.max(cell.hi,ms);
      if (!(++work&16383)) yield;
    }
    for (const cell of cells) {
      if (!cell.n) continue;
      yield* read(cell.items,(_,k,v,total)=>{
        if (total>0) buffer.add(k,v/total);
      });
      cell.items=null;
      Object.assign(cell,buffer.take());
    }
    return cells;
  }

  // Close a group once it has enough units. Attach sparse trailing
  // observations to the last group before computing means and slopes.
  const FEW=5;
  function* bucketShares(rc,breakdown,sides,buffer) {
    const P=breakdown.labels.length, NB=rc.NB, at=rc.bin;
    const groups=[];
    let cur;
    for (let b=0;b<NB;b++) {
      for (const side of sides) {
        const c=side.cells[b];
        if (!c.n) continue;
        cur ||= {b0:b,b1:b,n:0,logs:0,lo:Infinity,hi:0,cells:[]};
        cur.cells.push(c);
        cur.b1=b;cur.n+=c.n;cur.logs+=c.logs;
        cur.lo=Math.min(cur.lo,c.lo);cur.hi=Math.max(cur.hi,c.hi);
      }
      if (cur && cur.n>=FEW) {groups.push(cur);cur=null;}
    }
    if (cur && groups.length) {
      const g=groups.at(-1);
      g.cells.push(...cur.cells);
      g.b1=cur.b1;g.n+=cur.n;g.logs+=cur.logs;
      g.lo=Math.min(g.lo,cur.lo);g.hi=Math.max(g.hi,cur.hi);
    } else if (cur) groups.push(cur);
    let work=0;
    const groupOf=new Int32Array(NB).fill(-1);
    for (let j=0;j<groups.length;j++) {
      const g=groups[j];
      groupOf.fill(j,g.b0,g.b1+1);
      if (g.cells.length===1) {
        g.keys=g.cells[0].keys;
        g.sums=g.cells[0].sums;
        continue;
      }
      for (const {keys,sums} of g.cells) for (let i=0;i<keys.length;i++) {
        buffer.add(keys[i],sums[i]);
        if (!(++work&65535)) yield;
      }
      Object.assign(g,buffer.take());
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
    const mean = yield* X.partSeriesSteps(xs,groups,grid,P);
    yield;
    return { grid, mean, wide, support, breakdown, value:rc.value };
  }
  // Rank a branch by its strongest showing on either side. Use one cut
  // and a stable order for both plots, including paths unique to one side.
  function* breakdownSteps(rc,limit) {
    const {panels}=rc;
    const breakdown=yield* X.layout.breakdownSteps();
    const {labels,ids,branches,tops,none}=breakdown;
    let buffer,read;
    for (const panel of panels) if (!panel.source) {
      buffer ||= accumulator(labels.length);
      for (const side of panel.groups) if (!side.cells) {
        read ||= breakdown.reader();
        side.cells=yield* collect(rc,side.units,read,buffer);
      }
      panel.source=yield* bucketShares(rc,breakdown,panel.groups,buffer);
    }
    const measures=panels.map(panel=>panel.source.mean);
    // Keep the scorer stable across resizes so partitionSteps can reuse
    // its cut for a different label budget.
    rc.ranking ||= measures.length===1 ? measures[0] :
      {score:ks=>Math.max(measures[0].score(ks),measures[1].score(ks))};
    const nameOf=p=>p.other ? 'Other' : p.kind==='remainder' ? 'Other of '+labels[p.node]
      : p.kind==='own' ? labels[p.node]+': own time' : labels[p.node];
    const shown=yield* X.partitionSteps(rc.ranking,branches,tops,none,limit);
    const parts=[];
    for (const part of shown) {
      if (part.silent) continue;
      // The breakdown can split a configured violin into recorded steps.
      // Those steps still belong to the same colored branch as their owner.
      let owner=part.node ?? -1;
      while (owner>=ids.length) owner=branches.parent[owner];
      const hue=owner<0 ? null : X.layout.familyOf(ids[owner]) ?? null;
      const path=[];
      if (!part.other) for (let k=part.node;k>=0 && path.length<4;k=branches.parent[k]) path.unshift(labels[k]);
      parts.push({...part,label:nameOf(part),path,hue});
    }
    // Keep the original partition order. The alternate order places
    // families by their first appearance in the layout on either side.
    const byColor=parts.slice().sort((a,b)=>(a.node ?? Infinity)-(b.node ?? Infinity));
    const order=new Map();
    for (const {hue} of byColor) if (!order.has(hue)) order.set(hue,order.size);
    byColor.sort((a,b)=>order.get(a.hue)-order.get(b.hue));
    for (const panel of panels) {
      const curves=new Map(parts.map(p=>[p,panel.source.mean.values(p.ks)]));
      panel.bands={parts,byColor,curves};
    }
    orderBands(rc,rc.groupColors);
  }

  // Reorder only the displayed curves. Neither the cut nor the sampled
  // shares depend on the way bands are stacked.
  function orderBands(rc,groupColors=true) {
    rc.groupColors=groupColors;
    for (const panel of rc.panels) {
      if (!panel.bands) continue;
      const dom=panel.source;
      const parts=groupColors ? panel.bands.byColor : panel.bands.parts;
      const series=parts.map(part=>panel.bands.curves.get(part));
      const mean=Array.from(dom.grid,(_,j)=>Float64Array.from(series,values=>values[j]));
      const cum=mean.map(row=>{
        const values=[0];
        for (const v of row) values.push(values.at(-1)+v);
        return values;
      });
      panel.dom={...dom,mean,sourceMean:dom.mean,parts,cum};
    }
  }
  X.rangeData={distribution,breakdownSteps,orderBands};
})();
