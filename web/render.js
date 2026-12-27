// Shared violin geometry and distribution statistics. The interactive view
// and PNG export use the same prepared columns.
(function () {
  'use strict';
  const HALF = 0.35;
  const BINS = 200;

  function quantile(sorted, q) {
    if (!sorted.length) return NaN;
    const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    const a=sorted.at(lo);
    return a + (sorted.at(hi) - a) * (pos - lo);
  }

  // Gaussian kernel density with Scott's bandwidth (as scipy's gaussian_kde), evaluated through a fine histogram.
  function kde(us) {
    const n = us.length;
    if (n < 3) return null;
    let mean = 0;
    for (const u of us) mean += u;
    mean /= n;
    let v = 0, lo = Infinity, hi = -Infinity;
    for (const u of us) { v += (u - mean) ** 2; if (u < lo) lo = u; if (u > hi) hi = u; }
    const sd = Math.sqrt(v / (n - 1));
    if (sd < 1e-6) return null;
    const bw = sd * Math.pow(n, -0.2);
    const B = 512, a = lo - 4 * bw, b = hi + 4 * bw, step = (b - a) / B;
    const counts = new Float64Array(B);
    for (const u of us) counts[Math.min(B - 1, Math.max(0, Math.floor((u - a) / step)))] += 1;
    const at = (x) => {
      let s = 0;
      const k0 = Math.max(0, Math.floor((x - 5 * bw - a) / step)), k1 = Math.min(B - 1, Math.ceil((x + 5 * bw - a) / step));
      for (let k = k0; k <= k1; k++) {
        if (!counts[k]) continue;
        const d = (x - (a + (k + 0.5) * step)) / bw;
        s += counts[k] * Math.exp(-0.5 * d * d);
      }
      return s;
    };
    const span = hi - lo, g0 = lo - 0.02 * span, g1 = hi + 0.02 * span, N = 220;
    const grid = new Float64Array(N), dens = new Float64Array(N);
    let peak = 0;
    for (let i = 0; i < N; i++) {
      grid[i] = g0 + (g1 - g0) * i / (N - 1);
      dens[i] = at(grid[i]);
      if (dens[i] > peak) peak = dens[i];
    }
    // With a single outlier among millions of equal samples, a very narrow
    // peak can fall between every grid point. Keep the median and dots.
    if (!(peak>0)) return null;
    for (let i = 0; i < N; i++) dens[i] /= peak;
    // The width at a value, read off the outline itself (straight between grid points, as it is drawn), so points
    // placed by it stay inside it.
    const width = (u) => {
      const x = (u - g0) / (g1 - g0) * (N - 1);
      if (!(x > 0)) return dens[0];
      if (x >= N - 1) return dens[N - 1];
      const k = Math.floor(x), f = x - k;
      return dens[k] * (1 - f) + dens[k + 1] * f;
    };
    // Relative height before peak normalization. A shared area scale is
    // essential when subtracting or stacking two different distributions.
    return {grid,dens,width,magnitude:peak/(n*bw)};
  }

  // Skip redundant SVG segments while bounding horizontal error at each
  // knot. Adjacent bands must use the same samples so their edges agree,
  // even where two datasets have very different bandwidths.
  function outlineSamples(grid,curves,pixels) {
    const out=[0], ends=[grid.length-1], tolerance=.06/pixels;
    let a=0;
    while (ends.length) {
      const b=ends.at(-1), span=grid[b]-grid[a];
      let error=tolerance, split=-1;
      for (let j=a+1;j<b;j++) {
        const t=span ? (grid[j]-grid[a])/span : (j-a)/(b-a);
        for (const d of curves) {
          const delta=Math.abs(d[j]-d[a]-(d[b]-d[a])*t);
          if (delta>error) {error=delta;split=j;}
        }
      }
      if (split>=0) ends.push(split);
      else {out.push(b);a=ends.pop();}
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------------------
  // Violins: prepare once per data and view, draw at any size.

  // For nonnegative finite doubles the unsigned bit order is the numeric
  // order. Stable byte passes keep equal observations in recording order
  // and avoid a JavaScript comparison per pair for every visible column.
  const littleEndian=new Uint8Array(new Uint16Array([1]).buffer)[0]===1;
  function sampleOrder(v,indices) {
    const n=indices.length;
    let order=new Uint32Array(n);
    for (let i=0;i<n;i++) order[i]=i;
    if (n<512 || indices.some(i=>v[i]<0 || Object.is(v[i],-0)))
      return order.sort((a,b)=>v[indices[a]]-v[indices[b]]);
    const bytes=new Uint8Array(v.buffer), bucket=new Uint32Array(256);
    let next=new Uint32Array(n);
    for (let pass=0;pass<8;pass++) {
      const offset=littleEndian ? pass : 7-pass;
      bucket.fill(0);
      for (let i=0;i<n;i++) bucket[bytes[8*indices[i]+offset]]++;
      if (bucket[bytes[8*indices[0]+offset]]===n) continue;
      let start=0;
      for (let b=0;b<256;b++) {
        const count=bucket[b];
        bucket[b]=start;
        start+=count;
      }
      for (let i=0;i<n;i++) {
        const j=order[i];
        next[bucket[bytes[8*indices[j]+offset]]++]=j;
      }
      const previous=order;order=next;next=previous;
    }
    return order;
  }

  // Keep the measurements aligned for what-if comparisons. Only observations
  // participate in the distribution and draw buffers. A measured zero counts.
  function distribution(spec, c, key, side, units=spec[key], measured=spec.measured?.cols[c].halves[key]) {
    const v=new Float64Array(units.length), scaled=[], indices=[];
    let changed=!measured;
    for (let i=0; i<units.length; i++) {
      v[i]=spec.value(units[i],c);
      if (!changed && !Object.is(v[i],measured.v[i])) changed=true;
      if (!Number.isFinite(v[i])) continue;
      scaled.push(spec.scale.fwd(v[i]));
      indices.push(i);
    }
    // A what-if curve has no hit targets. Skip unchanged curves and
    // discard the comparison buffer after preparing a changed one.
    if (!changed) return null;
    const count=indices.length, density=kde(scaled);
    // Sorting once yields the unscaled median and, since scales are
    // monotone, the order in which to spread the dots across the curve.
    const order=sampleOrder(v,indices);
    const mid=count>>1, at=i=>v[indices[order[i]]];
    const median=!count ? NaN : count%2 ? at(mid) : (at(mid-1)+at(mid))/2;
    if (measured) return {median,density,side};
    const h={units,v,count,median,density,side,key};
    if (spec.intervals && count) {
      const sorted={length:count,at};
      h.interval=[.1,.25,.75,.9].map(p=>quantile(sorted,p));
    }
    h.samples=count===units.length ? units : new Uint32Array(count);
    if (h.samples!==units) for (let i=0;i<count;i++) h.samples[i]=units[indices[i]];
    h.u=Float64Array.from(scaled);
    if (!density) return h;
    h.w=new Float32Array(count);
    h.q=new Float32Array(count);
    // The base-2 van der Corput sequence gives neighbors different offsets.
    // Use the already computed value at half the rank to reverse the bits.
    for (let rank=1;rank<=count;rank++) {
      const i=order[rank-1], half=rank>>>1;
      h.w[i]=density.width(h.u[i]);
      h.q[i]=((rank&1)+(half ? h.q[order[half-1]] : 0))*.5;
    }
    return h;
  }

  function* distributionSteps(spec) {
    const model={cols:[]};
    const markers=spec.measured ? [] : spec.markers || [];
    for (let c=0; c<spec.columns.length; c++) {
      const key=spec.cache && spec.colKey ? spec.colKey(c) : null;
      if (key!==null && spec.cache.has(key)) { model.cols.push(spec.cache.get(key)); continue; }
      const left=distribution(spec,c,'left',-1), right=distribution(spec,c,'right',1);
      const col={halves:{left,right}};
      if (!spec.measured) col.series=[left,right];
      for (const {units,key} of markers) {
        const samples=[], u=[];
        for (const unit of units) {
          const value=spec.value(unit,c);
          if (!Number.isFinite(value)) continue;
          samples.push(unit);
          u.push(spec.scale.fwd(value));
        }
        col.series.push({key,side:0,samples,u,count:samples.length});
      }
      model.cols.push(col);
      if (key!==null) {
        if (spec.cache.size>=160) spec.cache.delete(spec.cache.keys().next().value);
        spec.cache.set(key,col);
      }
      yield;
    }
    return model;
  }

  // Changing denominators can remove or restore different observations
  // even when the point count stays the same. Never animate between units.
  function sameSamples(previous,next) {
    return next.cols.length===previous.cols.length && next.cols.every((col,c)=>{
      const before=previous.cols[c].series;
      return before.length===col.series.length && col.series.every(({key,samples},j)=>{
        const old=before[j];
        return key===old.key && (samples===old.samples ||
          (samples.length===old.count && samples.every((id,i)=>old.samples[i]===id)));
      });
    });
  }

  // Each side and marker set arrives in unit order. Search those contiguous
  // runs instead of allocating a reverse table for every unit in every phase.
  function hitTargets(count) {
    const unit=new Uint32Array(count), ends=[];
    return {
      x:new Float32Array(count), y:new Float32Array(count), unit, ends,
      indexOf(id) {
        let start=0;
        for (const end of ends) {
          let lo=start, hi=end;
          while (lo<hi) {
            const mid=(lo+hi)>>>1;
            if (unit[mid]<id) lo=mid+1; else hi=mid;
          }
          if (lo<end && unit[lo]===id) return lo;
          start=end;
        }
        return -1;
      },
    };
  }

  function* dotSteps(model,{half,dot,diamond,bare,xOf,yOfU,bottom,scale,rgb}) {
    // Limit coverage to about half of the violin. Missing values must not
    // make rare events harder to see.
    function opacity(h) {
      const g=h.density;
      if (!h.side) return 255;
      if (!g) return 230;
      let area=0;
      for (let i=0; i+1<g.grid.length; i++)
        area+=(g.dens[i]+g.dens[i+1])*.5*half*Math.abs(yOfU(g.grid[i+1])-yOfU(g.grid[i]));
      const cover=h.count*Math.PI*(dot/2)**2/Math.max(1,area);
      return Math.round(255*Math.min(.9,Math.max(.02,.7/cover)));
    }
    const counts=model.cols.map(col=>col.series.reduce((n,h)=>n+h.count,0));
    const total=counts.reduce((sum,n)=>sum+n,0);
    const pos=new Float32Array(2*total), rgba=new Uint8Array(4*total), size=new Float32Array(total), pts=[], runs=[];
    let k=0;
    for (let c=0; c<model.cols.length; c++) {
      const start=k, center=xOf(c), hidden=bare(c), hits=hitTargets(hidden ? 0 : counts[c]);
      let j=0;
      // Keep slots for the hidden 100% column so a scale transition can
      // retain dot identity. Hidden slots never participate in hit testing.
      for (const h of model.cols[c].series) {
        if (!h.count) continue;
        const base=rgb[h.key], alpha=hidden ? 0 : Math.round(opacity(h)*(h.opacity ?? 1));
        // Constant values have a median tick and no density curve. Spread
        // them in recording order along that tick, on their own side.
        // Never jitter the measured value or move a centered marker.
        const spacing=Math.min(dot,.8*half/(h.count+1));
        for (let i=0; i<h.count; i++) {
          const room=h.density ? h.w[i]*half : 0;
          const offset=!h.density ? (i+1)*spacing : room>dot ? dot/2+h.q[i]*(room-dot) : room/2;
          const x=center+(h.offset ? h.offset(i)*half : h.side*offset);
          const y=hidden ? bottom : yOfU(Math.min(scale.hi,Math.max(scale.lo,h.u[i])));
          const color=h.colorOf ? rgb[h.colorOf(h.samples[i])] : base;
          pos[2*k]=x; pos[2*k+1]=y;
          rgba[4*k]=color[0]; rgba[4*k+1]=color[1]; rgba[4*k+2]=color[2]; rgba[4*k+3]=alpha;
          size[k++]=h.side ? dot : -diamond;
          if (!hidden) { hits.x[j]=x; hits.y[j]=y; hits.unit[j++]=h.samples[i]; }
        }
        if (!hidden) hits.ends.push(j);
      }
      if (k>start && !hidden)
        runs.push({start,end:k,left:center-half,right:center+half,radius:Math.max(dot,diamond)/2});
      pts.push(hits);
      yield;
    }
    return {pos,rgba,size,pts,runs};
  }

  function subtreeEnd(columns) {
    const index = new Map(columns.map((c, i) => [c.id, i]));
    const end = columns.map((_, i) => i);
    for (let i=columns.length-1; i>=0; i--) {
      const parent=index.get(columns[i].parent);
      if (parent!==undefined) end[parent]=Math.max(end[parent],end[i]);
    }
    return end;
  }

  window.ExplorerRender = { HALF, BINS, kde, quantile, distribution, distributionSteps, dotSteps, sameSamples, outlineSamples, subtreeEnd };
})();
