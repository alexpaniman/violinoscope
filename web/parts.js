// Coarsen a partition without duplicating or losing any of its buckets.
(function () {
  'use strict';
  const X = window.TX;
  // Sum cubic coefficients, rather than materializing a grid value for every call path.
  // Slopes belong to individual paths: interpolating their sum would change the result.
  X.partSeriesSteps = function* (xs, groups, grid, count) {
    const offsets = new Uint32Array(count + 1);
    // One dense duration bin can contain every path in the trace.
    // Yield by entry, including while building the sparse index.
    let work=0;
    for (const group of groups) for (const k of group.keys()) {
      offsets[k+1]++;
      if (!(++work&65535)) yield;
    }
    for (let k=0;k<count;k++) {
      offsets[k+1]+=offsets[k];
      if (!(k&262143) && k) yield;
    }
    const cursor = offsets.slice(), bins = new Uint32Array(offsets[count]), ys = new Float64Array(bins.length), slopes = new Float64Array(bins.length);
    for (let b=0;b<groups.length;b++) for (const [k,value] of groups[b]) {
      const at=cursor[k]++;
      bins[at]=b;
      ys[at]=value;
      if (!(++work&65535)) yield;
    }
    const h = xs.slice(1).map((x, b) => x - xs[b]);
    for (let k = 0; k < count; k++) for (let at = offsets[k]; at < offsets[k + 1]; at++) {
      if (at && !(at&65535)) yield;
      const b = bins[at], y = ys[at];
      const before = at > offsets[k] && bins[at - 1] === b - 1 ? ys[at - 1] : 0;
      const after = at + 1 < offsets[k + 1] && bins[at + 1] === b + 1 ? ys[at + 1] : 0;
      const left = b ? (y - before) / h[b - 1] : 0, right = b + 1 < xs.length ? (after - y) / h[b] : 0;
      if (!b) slopes[at] = right;
      else if (b === xs.length - 1) slopes[at] = left;
      else if (left * right > 0) {
        const a = 2 * h[b] + h[b - 1], c = h[b] + 2 * h[b - 1];
        slopes[at] = (a + c) / (a / left + c / right);
      }
    }
    // Every path uses the same sampling points. Compute the cubic basis
    // and each knot's range of influence once for the entire chart.
    const n=xs.length, size=grid.length;
    const left=new Uint32Array(size), right=new Uint32Array(size);
    const a=new Float64Array(size), b=new Float64Array(size), c=new Float64Array(size), d=new Float64Array(size);
    const start=new Uint32Array(n).fill(size), end=new Uint32Array(n);
    for (let j=0, lo=0; j<size && n; j++) {
      const x=grid[j];
      if (x<=xs[0] || x>=xs[n-1]) {
        left[j]=right[j]=x<=xs[0] ? 0 : n-1;
        a[j]=1;
      } else {
        while (xs[lo+1]<=x) lo++;
        left[j]=lo;
        right[j]=lo+1;
        const t=(x-xs[lo])/h[lo], t2=t*t, t3=t2*t;
        a[j]=2*t3-3*t2+1;
        b[j]=(t3-2*t2+t)*h[lo];
        c[j]=-2*t3+3*t2;
        d[j]=(t3-t2)*h[lo];
      }
      start[left[j]]=Math.min(j,start[left[j]]);
      start[right[j]]=Math.min(j,start[right[j]]);
      end[left[j]]=end[right[j]]=j+1;
    }

    // Share scratch buffers between synchronous evaluations. Candidate
    // scores never need to retain all 240 samples of every recorded path.
    const y=new Float64Array(n), m=new Float64Array(n);
    let first, last;
    function collect(ks) {
      y.fill(0);
      m.fill(0);
      first=size;
      last=0;
      const length=ks ? ks.length : count;
      for (let i=0;i<length;i++) {
        const k=ks ? ks[i] : i;
        const lo=offsets[k], hi=offsets[k+1];
        for (let at=lo; at<hi; at++) {
          const knot=bins[at];
          y[knot]+=ys[at];
          m[knot]+=slopes[at];
          first=Math.min(first,start[knot]);
          last=Math.max(last,end[knot]);
        }
        // An endpoint with zero value can still have a one-sided slope.
        if (n>1 && lo<hi) {
          if (bins[lo]===1) m[0]+=ys[lo]/h[0];
          if (bins[hi-1]===n-2) m[n-1]-=ys[hi-1]/h[n-2];
        }
      }
    }
    const sample=j=>a[j]*y[left[j]]+b[j]*m[left[j]]+c[j]*y[right[j]]+d[j]*m[right[j]];
    const total=new Float64Array(size);
    if (count>=65536) yield;
    collect(null);
    for (let j=first; j<last; j++) total[j]=sample(j);
    const share=j=>total[j]>0 ? Math.max(0,sample(j))/total[j] : 0;
    function score(ks) {
      if (ks.length===1 && offsets[ks[0]]===offsets[ks[0]+1]) return 0;
      collect(ks);
      let sum=0, peak=0;
      for (let j=first; j<last; j++) {
        const v=share(j);
        sum+=v;
        peak=Math.max(peak,v);
      }
      return Math.max(sum/Math.max(1,size),peak/2);
    }
    function values(ks) {
      collect(ks);
      const series=new Float64Array(size);
      for (let j=first; j<last; j++) series[j]=share(j);
      return series;
    }
    // A tooltip asks for one point at a time. Only its two adjacent
    // knots and the endpoint corrections can contribute.
    function contribution(k,j) {
      const l=left[j], r=right[j];
      const lo=offsets[k], hi=offsets[k+1];
      if (lo===hi || bins[lo]>r || bins[hi-1]<l) return 0;
      let v=0;
      for (let at=lo; at<hi && bins[at]<=r; at++) {
        if (bins[at]===l) v+=a[j]*ys[at]+b[j]*slopes[at];
        else if (bins[at]===r) v+=c[j]*ys[at]+d[j]*slopes[at];
      }
      if (l===0 && bins[lo]===1) v+=b[j]*ys[lo]/h[0];
      if (r===n-1 && bins[hi-1]===n-2) v-=d[j]*ys[hi-1]/h[n-2];
      return v;
    }
    function valueAt(ks,j) {
      if (!(total[j]>0)) return 0;
      let v=0;
      if (typeof ks==='number') v=contribution(ks,j);
      else for (let i=0;i<ks.length;i++) v+=contribution(ks[i],j);
      return Math.max(0,v)/total[j];
    }
    return {length:size, values, score, valueAt};
  };

  // Score only branches that can appear at this size. Keep their split offers
  // while the user drags the corner. All sizes use the same sequence of splits.
  function* partitions(mean, branches, tops, none) {
    const offers = new Map();
    const roots = [...tops, none];
    // Each branch occupies a contiguous range in preorder. Walk back
    // through the parent links so even a deep stack needs no recursion.
    const {parent,first:child,next}=branches, n=parent.length;
    const order=new Uint32Array(n),start=new Uint32Array(n),end=new Uint32Array(n);
    let length=0;
    for (const root of roots) {
      let k=root;
      while (true) {
        start[k]=length;
        order[length++]=k;
        if (!(length&16383)) yield;
        if (child[k]) {k=child[k];continue;}
        end[k]=length;
        while (k!==root && !next[k]) {k=parent[k];end[k]=length;}
        if (k===root) break;
        k=next[k];
      }
    }

    function piece(node, kind, ks) {
      if (mean.score) return {node,kind,ks,score:mean.score(ks)};
      const series = mean.map(row => ks.reduce((s,k) => s+row[k],0));
      let sum = 0, peak = 0;
      for (const value of series) { sum += value; peak = Math.max(peak,value); }
      return {node, kind, ks, score:Math.max(sum/Math.max(1,series.length),peak/2)};
    }
    // Every whole branch, including a child in a tooltip, uses a read-only
    // view of the same preorder. Never copy a subtree to describe its parent.
    const under=node=>order.subarray(start[node],end[node]);
    const branch=node=>piece(node,'whole',under(node));
    function remainder(parent, items) {
      if (items.length === 1) return items[0];
      const ks=new Uint32Array(items.reduce((n,item)=>n+item.ks.length,0));
      let offset=0;
      for (const item of items) {ks.set(item.ks,offset);offset+=item.ks.length;}
      return {...piece(parent,'remainder',ks),components:items,other:parent === null};
    }
    function* split(band) {
      let p = band;
      const zeros = [];
      while (true) {
        let items = p.components;
        if (!items) {
          if (p.kind !== 'whole' || !child[p.node]) return null;
          const own=piece(p.node,'own',[p.node]), head=child[p.node];
          // A wrapper has the same series as its only child. Do not copy
          // and score the entire remaining stack once at every depth.
          if (!own.score && !next[head]) {
            zeros.push(own);
            p={kind:'whole',node:head};
            continue;
          }
          items = [own];
          let work=0;
          for (let k=head;k;k=next[k]) {
            items.push(branch(k));
            // Three children can still cover millions of paths.
            work+=end[k]-start[k];
            if (work>=65536 || !(items.length&2047)) {work=0;yield;}
          }
        }
        const live = [];
        for (const item of items) (item.score > 0 ? live : zeros).push(item);
        if (live.length === 1) { p = live[0]; continue; }
        if (!live.length) return null;
        const best = live.reduce((a,b) => a.score >= b.score ? a : b);
        const rest = remainder(p.node,live.filter(q => q !== best));
        // A last sibling can use the same slot as the anonymous remainder.
        const score = Math.min(best.score,rest.score) * (rest.kind === 'remainder' ? 1 : 1.2);
        return {score, pieces:live[0] === best ? [best,rest] : [rest,best], zeros};
      }
    }

    // A detail is either a single node's own time or a child's complete
    // branch. Remainders contain only whole branches and own-time pieces.
    function* detailSteps(part) {
      const details=[];
      for (const p of part.components || [part]) {
        details.push(p.node);
        if (!(details.length & 8191)) yield;
        if (p.kind==='whole') for (let k=child[p.node];k;k=next[k]) {
          details.push(child[k] ? under(k) : k);
          if (!(details.length & 8191)) yield;
        }
      }
      return details;
    }

    if (length>=65536) yield;
    const rootParts = roots.map(branch), liveRoots = rootParts.filter(p => p.score > 0);
    if (length>=65536) yield;
    const first = liveRoots.length ? remainder(null,liveRoots) : null;
    return function* cut(limit) {
      const silent = rootParts.filter(p => !p.score), bands = first ? [first] : [];
      while (bands.length < limit) {
        let index = -1, best = null;
        for (const [i,band] of bands.entries()) {
          if (!offers.has(band)) offers.set(band,yield* split(band));
          const offer = offers.get(band);
          if (offer && (!best || offer.score > best.score)) { best = offer; index = i; }
        }
        if (!best || best.score < .15/limit) break;
        for (const item of best.zeros) silent.push(item);
        bands.splice(index,1,...best.pieces);
        yield;
      }
      const result=[];
      for (const part of bands) result.push({...part,details:yield* detailSteps(part)});
      for (const part of silent) result.push({...part,silent:true});
      return result;
    };
  }
  const cuts = new WeakMap();
  X.partitionSteps = function* (mean, branches, tops, none, limit=14) {
    let entry = cuts.get(mean);
    if (!entry || entry.branches !== branches || entry.tops !== tops || entry.none !== none) {
      entry = {branches,tops,none,cut:yield* partitions(mean,branches,tops,none)};
      cuts.set(mean,entry);
    }
    return yield* entry.cut(limit);
  };
})();
