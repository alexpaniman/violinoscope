// The waterfall uses recorded preorder, including the original parents of
// independent flows. Its rows never change when Setup changes path matching.
(function () {
  'use strict';
  const X=window.TX;
  const counts=[], trees=new Map(), toggled=new Map();
  let level=Infinity;

  function depths({flat,flow}) {
    if (!flow.asyncRows.length) return flow.depth;
    // A flow's chart depth restarts at zero. The waterfall stays indented.
    const n=flat.length/5, depth=n<=65536 ? new Uint16Array(n) : new Uint32Array(n);
    for (let r=1;r<n;r++) depth[r]=1+depth[flat[5*r+1]];
    return depth;
  }
  // Only visited units need subtree sizes and per-row drawing caches.
  function treeOf(i) {
    if (trees.has(i)) return trees.get(i);
    const raw=X.recordedSpans(i);
    if (!raw) return null;
    const {flat,tree}=raw, size=new Uint32Array(flat.length/5).fill(1);
    for (let r=size.length-1;r>0;r--) size[flat[5*r+1]]+=size[r];
    const t={...raw,links:tree.links || [],depth:depths(raw),size};
    if (trees.size>=512) trees.delete(trees.keys().next().value);
    trees.set(i,t);
    return t;
  }
  // A level button needs the number of visible rows, not their identities.
  // Cache a cumulative count at each depth only on the first depth change.
  function byLevel(i) {
    if (counts[i]) return counts[i];
    const raw=X.recordedSpans(i);
    if (!raw) return null;
    const depth=depths(raw), totals=[];
    for (let r=0;r<depth.length;r++) totals[depth[r]]=(totals[depth[r]] || 0)+1;
    for (let d=1;d<totals.length;d++) totals[d]+=totals[d-1];
    return counts[i]=totals;
  }
  function changeLevel(units,action) {
    if (action==='none') level=0;
    else if (action==='all') level=Infinity;
    else {
      let deepest=0;
      for (const i of units) deepest=Math.max(deepest,(byLevel(i)?.length || 1)-1);
      const current=Math.min(deepest,level);
      level=action==='less' ? Math.max(0,current-1) : current+1>=deepest ? Infinity : current+1;
    }
    toggled.clear();
  }
  function toggle(i,r) {
    const set=toggled.get(i) || new Set();
    if (set.has(r)) set.delete(r); else set.add(r);
    if (set.size) toggled.set(i,set); else toggled.delete(i);
  }
  function folded(i,t,r) {
    return t.size[r]>1 && (t.depth[r]===level)!==!!toggled.get(i)?.has(r);
  }

  // A snapshot keeps its own level and explicit exceptions. This lets the
  // next view find the same top row even when folding changes its index.
  function index(nav) {
    const {units}=nav, through=level, offsets=new Float64Array(units.length+1), visible=new Map();
    function collect(i,exceptions) {
      const t=treeOf(i), rows=[];
      for (let r=0;r<t.size.length;) {
        rows.push(r);
        const closed=(t.depth[r]===through)!==!!exceptions?.has(r);
        r+=closed ? t.size[r] : 1;
      }
      visible.set(i,rows);
      return rows;
    }
    for (let k=0;k<units.length;k++) {
      const i=units[k];
      let count;
      if (toggled.has(i)) count=collect(i,toggled.get(i)).length;
      else if (through===0) count=1;
      else if (through===Infinity) count=X.spanCount(i) || 1;
      else count=byLevel(i)?.[through] ?? (X.spanCount(i) || 1);
      offsets[k+1]=offsets[k]+count;
    }
    function rowsOf(i) {
      if (visible.has(i)) return visible.get(i);
      if (through>0 && through+1<counts[i]?.length) return collect(i);
    }
    function at(j) {
      let lo=0, hi=units.length;
      while (lo+1<hi) {
        const mid=(lo+hi)>>>1;
        if (offsets[mid]<=j) lo=mid; else hi=mid;
      }
      const unit=units[lo], local=j-offsets[lo];
      return {unit,row:rowsOf(unit)?.[local] ?? local};
    }
    function indexOf(i,row) {
      const k=nav.pos.get(i);
      if (k===undefined || row<0) return -1;
      const offset=offsets[k], rows=rowsOf(i);
      if (!rows) return offset+row<offsets[k+1] ? offset+row : -1;
      let lo=0,hi=rows.length;
      while (lo<hi) {
        const mid=(lo+hi)>>>1;
        if (rows[mid]<row) lo=mid+1; else hi=mid;
      }
      return rows[lo]===row ? offset+lo : -1;
    }
    return {nav,offsets,n:offsets[units.length],at,indexOf};
  }
  X.waterfall={treeOf,toggle,changeLevel,folded,index};
})();
