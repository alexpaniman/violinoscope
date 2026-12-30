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
    for (const group of groups) for (const k of group.keys) {
      offsets[k+1]++;
      if (!(++work&65535)) yield;
    }
    for (let k=0;k<count;k++) {
      offsets[k+1]+=offsets[k];
      if (!(k&262143) && k) yield;
    }
    const Bin=groups.length<=256 ? Uint8Array : Uint32Array;
    const cursor=offsets.slice(), bins=new Bin(offsets[count]);
    const ys=new Float64Array(bins.length), slopes=new Float64Array(bins.length);
    for (let b=0;b<groups.length;b++) {
      const {keys,sums,n}=groups[b];
      for (let j=0;j<keys.length;j++) {
        const at=cursor[keys[j]]++;
        bins[at]=b;
        ys[at]=sums[j]/n;
        if (!(++work&65535)) yield;
      }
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

    // A branch occupies a slice of the common preorder. During a split
    // retain only node IDs and scores. A wide level can have hundreds of
    // thousands of children, but very few will need individual labels.
    const under=k=>order.subarray(start[k],end[k]);
    const one=new Uint32Array(1);
    function rate(k,own=false) {
      if (!own && child[k]) return mean.score(under(k));
      one[0]=k;
      return mean.score(one);
    }
    function item(parent,k,score) {
      return k===parent ? {node:k,kind:'own',ks:[k],score}
        : {node:k,kind:'whole',ks:under(k),score};
    }
    // Children of a remainder belong to one parent. The parent's own
    // ID represents just its own time. Other IDs cover complete branches.
    function* group(parent,nodes,scores) {
      if (nodes.length===1) return item(parent,nodes[0],scores[0]);
      let length=0;
      for (const k of nodes) length+=k===parent ? 1 : end[k]-start[k];
      const ks=new Uint32Array(length);
      let offset=0;
      for (let i=0;i<nodes.length;i++) {
        const k=nodes[i];
        if (k===parent || !child[k]) ks[offset++]=k;
        else {ks.set(under(k),offset);offset+=end[k]-start[k];}
        if (i && !(i&16383)) yield;
      }
      return {node:parent,kind:'remainder',other:parent===null,ks,score:mean.score(ks),nodes,scores};
    }
    function* split(part) {
      const silent=[];
      let {node,nodes,scores}=part;
      if (part.kind==='own') return null;
      while (!nodes) {
        const head=child[node];
        if (!head) return null;
        const own=rate(node,true);
        if (!own) silent.push(node);
        // A wrapper has the same series as its only child. A deep chain
        // needs just one pass, without scoring every remaining subtree.
        if (!own && !next[head]) {
          node=head;
          if (!(silent.length&8191)) yield;
          continue;
        }
        nodes=own ? [node] : [];
        scores=own ? [own] : [];
        let work=0, siblings=0;
        for (let k=head;k;k=next[k]) {
          const s=rate(k);
          if (s>0) {nodes.push(k);scores.push(s);}
          else for (let j=start[k];j<end[k];j++) {
            silent.push(order[j]);
            if (!(silent.length&65535)) yield;
          }
          work+=end[k]-start[k];
          if (work>=65536 || !(++siblings&2047)) {work=0;yield;}
        }
        if (!nodes.length || nodes.length===1 && nodes[0]===node) return null;
        if (nodes.length===1) {node=nodes[0];nodes=null;}
      }
      let top=0;
      for (let i=1;i<scores.length;i++) if (scores[i]>scores[top]) top=i;
      const best=item(node,nodes[top],scores[top]);
      const withoutTop=xs=>{const out=xs.slice();out.splice(top,1);return out;};
      const rest=yield* group(node,withoutTop(nodes),withoutTop(scores));
      // A last sibling can use the same slot as the anonymous remainder.
      const score=Math.min(best.score,rest.score)*(rest.kind==='remainder' ? 1 : 1.2);
      return {score,pieces:top===0 ? [best,rest] : [rest,best],silent};
    }

    function* detailSteps(part,expand) {
      const details=[];
      for (const node of part.nodes || [part.node]) {
        details.push(node);
        if (!(details.length & 8191)) yield;
        if (part.kind!=='whole' && node===part.node) continue;
        // A detail is either own time or a complete subtree. Open only
        // branches that cross a requested boundary, reusing preorder slices.
        for (let i=start[node]+1;i<end[node];) {
          const k=order[i], whole=child[k] && !expand?.[k];
          details.push(whole ? under(k) : k);
          i=whole ? end[k] : i+1;
          if (!(details.length & 8191)) yield;
        }
      }
      return details;
    }

    const live=[],scores=[],unused=[];
    for (const k of roots) {
      if (end[k]-start[k]>=65536) yield;
      const score=rate(k);
      if (score>0) {live.push(k);scores.push(score);}
      else unused.push({ks:under(k),silent:true});
    }
    const first=live.length ? yield* group(null,live,scores) : null;
    return function* cut(limit,expand) {
      const silent=unused.slice(), bands=first ? [first] : [];
      while (bands.length < limit) {
        let index = -1, best = null;
        for (const [i,band] of bands.entries()) {
          if (!offers.has(band)) offers.set(band,yield* split(band));
          const offer = offers.get(band);
          if (offer && (!best || offer.score > best.score)) { best = offer; index = i; }
        }
        if (!best || best.score < .15/limit) break;
        if (best.silent.length) silent.push({ks:best.silent,silent:true});
        bands.splice(index,1,...best.pieces);
        yield;
      }
      const result=[];
      for (const part of bands) result.push({...part,details:yield* detailSteps(part,expand)});
      return result.concat(silent);
    };
  }
  const cuts = new WeakMap();
  X.partitionSteps = function* (mean, branches, tops, none, limit=14, expand) {
    let entry = cuts.get(mean);
    if (!entry || entry.branches !== branches || entry.tops !== tops || entry.none !== none) {
      entry = {branches,tops,none,cut:yield* partitions(mean,branches,tops,none)};
      cuts.set(mean,entry);
    }
    return yield* entry.cut(limit,expand);
  };
})();
