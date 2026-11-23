// Coarsen a partition without duplicating or losing any of its buckets.
(function () {
  'use strict';
  const X = window.TX;
  // Sum cubic coefficients, rather than materializing a grid value for every call path.
  // Slopes belong to individual paths: interpolating their sum would change the result.
  X.partSeries = (xs, groups, grid, count) => {
    const offsets = new Uint32Array(count + 1);
    for (const group of groups) for (const k of group.keys()) offsets[k + 1]++;
    for (let k = 0; k < count; k++) offsets[k + 1] += offsets[k];
    const cursor = offsets.slice(), bins = new Uint32Array(offsets[count]), ys = new Float64Array(bins.length), slopes = new Float64Array(bins.length);
    groups.forEach((group, b) => { for (const [k, value] of group) { const at = cursor[k]++; bins[at] = b; ys[at] = value; } });
    const h = xs.slice(1).map((x, b) => x - xs[b]);
    for (let k = 0; k < count; k++) for (let at = offsets[k]; at < offsets[k + 1]; at++) {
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
    // An endpoint with zero value can still have a nonzero one-sided slope.
    const aggregate = ks => {
      const y = new Float64Array(xs.length), m = new Float64Array(xs.length);
      for (const k of ks) {
        for (let at = offsets[k]; at < offsets[k + 1]; at++) { y[bins[at]] += ys[at]; m[bins[at]] += slopes[at]; }
        if (xs.length > 1 && offsets[k] < offsets[k + 1]) {
          const a = offsets[k], b = offsets[k + 1] - 1;
          if (bins[a] === 1) m[0] += ys[a] / h[0];
          if (bins[b] === xs.length - 2) m[xs.length - 1] -= ys[b] / h[h.length - 1];
        }
      }
      return Float64Array.from(grid, x => {
        if (!xs.length) return 0;
        if (x <= xs[0]) return y[0];
        if (x >= xs[xs.length - 1]) return y[y.length - 1];
        let lo = 0, hi = xs.length - 1;
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
        const t = (x - xs[lo]) / h[lo], t2 = t * t, t3 = t2 * t;
        return (2*t3-3*t2+1)*y[lo] + (t3-2*t2+t)*h[lo]*m[lo] + (-2*t3+3*t2)*y[hi] + (t3-t2)*h[lo]*m[hi];
      });
    };
    const total = aggregate(offsets.subarray(0, count).keys());
    const cache = new WeakMap();
    const values = ks => {
      if (!cache.has(ks)) cache.set(ks, aggregate(ks).map((v, j) => total[j] > 0 ? Math.max(0, v) / total[j] : 0));
      return cache.get(ks);
    };
    return {length:grid.length, values};
  };

  // Score only branches that can appear at this size. Keep their split offers
  // while the user drags the corner. All sizes use the same sequence of splits.
  function partitions(mean, children, tops, none) {
    const whole = new Map(), offers = new Map();
    const order = [], start = [], end = [];
    function visit(k) {
      start[k] = order.length;
      order.push(k);
      for (const child of children[k] || []) visit(child);
      end[k] = order.length;
    }
    const roots = [...tops, none];
    roots.forEach(visit);

    function piece(node, kind, ks) {
      const series = Array.isArray(mean) ? mean.map(row => ks.reduce((s,k) => s+row[k],0)) : mean.values(ks);
      let sum = 0, peak = 0;
      for (const value of series) { sum += value; peak = Math.max(peak,value); }
      return {node, kind, ks, score:Math.max(sum/Math.max(1,series.length),peak/2)};
    }
    function branch(node) {
      if (!whole.has(node)) whole.set(node,piece(node,'whole',order.slice(start[node],end[node])));
      return whole.get(node);
    }
    function remainder(parent, items) {
      if (items.length === 1) return items[0];
      return {...piece(parent,'remainder',items.flatMap(p => p.ks)),components:items,other:parent === null};
    }
    function split(band) {
      let p = band;
      const zeros = [];
      while (true) {
        let items = p.components;
        if (!items) {
          if (p.kind !== 'whole' || !children[p.node]?.length) return null;
          items = [piece(p.node,'own',[p.node]), ...children[p.node].map(branch)];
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

    const rootParts = roots.map(branch), liveRoots = rootParts.filter(p => p.score > 0);
    const first = liveRoots.length ? remainder(null,liveRoots) : null;
    return function cut(limit) {
      const silent = rootParts.filter(p => !p.score), bands = first ? [first] : [];
      while (bands.length < limit) {
        let index = -1, best = null;
        for (const [i,band] of bands.entries()) {
          if (!offers.has(band)) offers.set(band,split(band));
          const offer = offers.get(band);
          if (offer && (!best || offer.score > best.score)) { best = offer; index = i; }
        }
        if (!best || best.score < .15/limit) break;
        silent.push(...best.zeros);
        bands.splice(index,1,...best.pieces);
      }
      return [...bands,...silent.map(p => ({...p,silent:true}))];
    };
  }
  const cuts = new WeakMap();
  X.coarsenParts = (mean, children, tops, none, limit=14) => {
    let entry = cuts.get(mean);
    if (!entry || entry.children !== children || entry.tops !== tops || entry.none !== none) {
      entry = {children,tops,none,cut:partitions(mean,children,tops,none)};
      cuts.set(mean,entry);
    }
    return entry.cut(limit);
  };
})();
