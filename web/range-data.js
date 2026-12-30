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
    const refs=Array.from(all.extras,([g,units])=>({g,units}));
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

  // Pool small adjacent samples, but never mix an isolated tail with a
  // faster population across two or more empty duration bins.
  const FEW=5, MAX_STEP=2;
  function* bucketShares(rc,breakdown,sides,buffer) {
    const P=breakdown.labels.length, NB=rc.NB, at=rc.bin;
    const groups=[];
    let cur;
    for (let b=0;b<NB;b++) {
      for (const side of sides) {
        const c=side.cells[b];
        if (!c.n) continue;
        if (cur && b-cur.b1>MAX_STEP) {groups.push(cur);cur=null;}
        cur ||= {b0:b,b1:b,n:0,logs:0,lo:Infinity,hi:0,cells:[]};
        cur.cells.push(c);
        cur.b1=b;cur.n+=c.n;cur.logs+=c.logs;
        cur.lo=Math.min(cur.lo,c.lo);cur.hi=Math.max(cur.hi,c.hi);
      }
      if (cur && cur.n>=FEW) {groups.push(cur);cur=null;}
    }
    if (cur && groups.length && cur.b0-groups.at(-1).b1<=MAX_STEP) {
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
      wide[j]=g ? +(g.b1>g.b0 || g.n<FEW) : edge ? 2 : 1;
      support.push(g ? {lo:g.lo, hi:g.hi, n:g.n} : edge ? {lo:edge.lo, hi:edge.hi, n:edge.n, edge:true} : null);
    }
    yield;
    const mean = yield* X.partSeriesSteps(xs,groups,grid,P);
    yield;
    return { grid, mean, wide, support, breakdown, value:rc.value };
  }
  // Colors can change only at configured nodes. All implicit recorded
  // descendants inherit that color, however deep or wide the trace is.
  function families({ids,branches}) {
    const owner=new Int32Array(ids.length).fill(-1), mixed=new Uint8Array(ids.length);
    const hues=new Map();
    for (let k=1;k<ids.length;k++) {
      const hue=X.layout.familyOf(ids[k]), p=owner[branches.parent[k]];
      if (hue) {
        owner[k]=hues.get(p)===hue ? p : k;
        hues.set(owner[k],hue);
      }
    }
    for (let k=ids.length-1;k>0;k--) {
      const p=branches.parent[k];
      if (p>=0 && (mixed[k] || owner[k]!==owner[p])) mixed[p]=1;
    }
    function family(k) {
      while (k>=ids.length) k=branches.parent[k];
      return owner[k] ?? -1;
    }
    return {family,mixed,hues};
  }

  // A cut can cross configured colors. Keep complete named steps, then
  // pool residuals once per colored branch. Disjoint hover contributions
  // use the same path IDs as the plotted time.
  function* displayParts(shown,{labels,branches,none},{family,mixed,hues}) {
    const parts=[], rest=new Map();
    function residual(f) {
      if (!rest.has(f)) {
        const part={node:Math.max(f,0),family:f,kind:'remainder',other:f<0,details:[],size:0};
        parts.push(part);
        rest.set(f,part);
      }
      return rest.get(f);
    }
    let work=0;
    for (const p of shown) {
      if (p.silent) continue;
      if (p.kind==='whole' && p.node!==0 && p.node!==none && !mixed[p.node]) {
        parts.push({...p,family:family(p.node)});
        continue;
      }
      const base=p.node!==null && !mixed[p.node] ? family(p.node) : null;
      for (const item of p.details) {
        if (!(++work&16383)) yield;
        const leaf=typeof item==='number';
        const part=residual(base ?? family(leaf ? item : item[0]));
        part.size+=leaf ? 1 : item.length;
        part.details.push(item);
      }
    }
    for (const part of parts) {
      if (part.kind==='remainder') {
        const ks=part.ks=new Uint32Array(part.size);
        let at=0;
        for (const item of part.details) {
          if (typeof item==='number') ks[at++]=item;
          else {ks.set(item,at);at+=item.length;}
          if (!(++work&65535)) yield;
        }
      }
      part.hue=hues.get(part.family) ?? null;
      part.path=[];
      for (let k=part.node;k>=0 && part.path.length<4;k=branches.parent[k]) part.path.unshift(labels[k]);
    }
    return parts;
  }

  // Rank a branch by its strongest showing on either side. Use one cut
  // and a stable order for both plots, including paths unique to one side.
  function* breakdownSteps(rc,limit) {
    const {panels}=rc;
    const breakdown=yield* X.layout.breakdownSteps();
    const {labels,branches,tops,none}=breakdown;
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
    const colors=families(breakdown);
    const shown=yield* X.partitionSteps(rc.ranking,branches,tops,none,limit,colors.mixed);
    const parts=yield* displayParts(shown,breakdown,colors);
    // Resolve ties and shade indices in layout order. A band keeps its
    // shade if it moves to make room for a label.
    const familiesByHue=new Map();
    for (const p of parts.sort((a,b)=>a.node-b.node)) {
      if (!familiesByHue.has(p.hue)) familiesByHue.set(p.hue,[]);
      const family=familiesByHue.get(p.hue);
      p.shade=family.length;
      family.push(p);
    }
    const byColor=Array.from(familiesByHue.values()).flat();
    for (const panel of panels) {
      const curves=new Map(), visible=new Set(), names=new Map(), named=new Set();
      for (const p of parts) {
        const values=panel.source.mean.values(p.ks);
        curves.set(p,values);
        if (values.some(v=>v>0)) {
          visible.add(p);
          if (p.kind==='whole') named.add(p.family);
        }
      }
      for (const p of parts) {
        // A sibling may only exist on the other side of a comparison.
        const split=p.kind==='remainder' && (p.other ? visible.size>1 : named.has(p.family));
        names.set(p,(split ? 'Rest of ' : '')+labels[p.node]);
      }
      panel.bands={byColor,curves,visible,names};
    }
    rc.order=null;
    orderBands(rc,rc.groupColors);
  }

  // A resize or reorder reuses the measured curves, even across panels.
  function orderBands(rc,groupColors=false) {
    rc.groupColors=groupColors;
    const {panels,DOMH}=rc;
    if (rc.order?.height!==DOMH) rc.order=X.rangeLayout.plan(panels,DOMH);
    const order=groupColors ? rc.order.grouped : rc.order.relaxed;
    for (const panel of panels) {
      const dom=panel.source, {curves,names,visible}=panel.bands;
      const parts=order.map(p=>({...p,label:names.get(p),visible:visible.has(p)}));
      const series=order.map(part=>curves.get(part));
      const mean=Array.from(dom.grid,(_,j)=>Float64Array.from(series,values=>values[j]));
      const cum=mean.map(row=>{
        const values=[0];
        for (const v of row) values.push(values.at(-1)+v);
        return values;
      });
      const callouts=X.rangeLayout.callouts(order,panel.bands,DOMH);
      panel.dom={...dom,mean,sourceMean:dom.mean,parts,cum,callouts};
    }
  }
  X.rangeData={distribution,breakdownSteps,orderBands};
})();
