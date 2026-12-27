// The waterfall uses recorded preorder, including the original parents of
// independent flows. Its rows never change when Setup changes path matching.
(function () {
  'use strict';
  const X=window.TX;
  const heights=[], counts=[], trees=new Map(), toggled=new Map();
  let level=Infinity;

  function depths({flat,flow}) {
    if (!flow.asyncRows.length) return flow.depth;
    // A flow's chart depth restarts at zero. The waterfall stays indented.
    const n=flat.length/5;
    if (flow.asyncRows.length<n/16) {
      const depth=flow.depth.slice();
      for (const r of flow.asyncRows) depth[r]=1+depth[flat[5*r+1]];
      return depth;
    }
    const depth=n<=65536 ? new Uint16Array(n) : new Uint32Array(n);
    for (let r=1;r<n;r++) depth[r]=1+depth[flat[5*r+1]];
    return depth;
  }
  // Merely scrolling needs neither a subtree table nor a second depth
  // per span. Read a few visible depths directly from their flow roots.
  function treeOf(i) {
    if (trees.has(i)) return trees.get(i);
    const raw=X.recordedSpans(i);
    if (!raw) return null;
    const {flat,tree,flow}=raw, n=flat.length/5;
    let depth,ends,levels;
    const t={...raw,links:tree.links || [],n,
      hasChildren:r=>r+1<n && flat[5*r+6]===r,
      depthAt(r) {
        if (depth) return depth[r];
        let d=flow.depth[r];
        while (flow.root[r]) {
          r=flat[5*flow.root[r]+1];
          d+=flow.depth[r]+1;
        }
        return d;
      },
      get depth() {return depth ||= depths(raw);},
      through(limit) {
        if (levels?.limit!==limit) levels=levelRows(this.depth,limit);
        return levels;
      },
      // Recorded rows are in preorder. The first subsequent row with
      // a parent before r is the exclusive end of its subtree.
      end(r) {
        if (!r) return n;
        if (ends?.has(r)) return ends.get(r);
        let q=r+1, hi=n;
        const limit=Math.min(n,r+257);
        while (q<limit && flat[5*q+1]>=r) q++;
        if (q<limit || q===n) return q;
        // Descendants are contiguous. For a wide subtree, probe parents
        // instead of visiting all its leaves. Bound ancestry walks on a
        // deep chain by falling back to a scan of the remaining interval.
        while (q<hi) {
          const mid=(q+hi)>>>1;
          let p=mid;
          for (let d=0;p>r && d<64;d++) p=flat[5*p+1];
          if (p>r) {
            while (q<hi && flat[5*q+1]>=r) q++;
            break;
          }
          if (p===r) q=mid+1; else hi=mid;
        }
        (ends ||= new Map()).set(r,q);
        return q;
      },
    };
    if (trees.size>=512) trees.delete(trees.keys().next().value);
    trees.set(i,t);
    return t;
  }
  // The first collapse can leave most trees fully visible. Their recorded
  // height is sufficient until a level actually hides some of their rows.
  function height(i) {
    if (heights[i]!==undefined) return heights[i];
    const raw=X.recordedSpans(i);
    if (!raw) return 0;
    return heights[i]=raw.flow.asyncRows.length ? byLevel(i,raw).length-1 : raw.flow.mainDepth;
  }
  function byLevel(i,raw) {
    if (counts[i]) return counts[i];
    raw ||= X.recordedSpans(i);
    const depth=trees.get(i)?.depth || depths(raw);
    // Flow depths restart at each asynchronous root. Its rows may add
    // levels beyond the deepest main call in the recorded waterfall.
    let max=raw.flow.mainDepth;
    for (const r of raw.flow.asyncRows) max=Math.max(max,depth[r]);
    // The final count includes the root, so 65,536 rows need 32 bits.
    const totals=depth.length<=65535 ? new Uint16Array(max+1) : new Uint32Array(max+1);
    for (let r=0;r<depth.length;r++) totals[depth[r]]++;
    for (let d=1;d<totals.length;d++) totals[d]+=totals[d-1];
    return counts[i]=totals;
  }
  function changeLevel(units,action) {
    if (action==='none') level=0;
    else if (action==='all') level=Infinity;
    else {
      let deepest=0;
      for (const i of units) deepest=Math.max(deepest,height(i));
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
    return t.hasChildren(r) && (t.depthAt(r)===level)!==!!toggled.get(i)?.has(r);
  }

  // A level can hide every other row. Count visible rows in small
  // blocks so arbitrary scroll jumps scan at most one block.
  function levelRows(depth,limit) {
    const block=256, offsets=new Uint32Array(Math.ceil(depth.length/block)+1);
    let length=0;
    for (let k=1;k<offsets.length;k++) {
      const end=Math.min(depth.length,k*block);
      for (let r=(k-1)*block;r<end;r++) length+=depth[r]<=limit;
      offsets[k]=length;
    }
    function at(j) {
      let lo=0, hi=offsets.length-1;
      while (lo+1<hi) {
        const mid=(lo+hi)>>>1;
        if (offsets[mid]<=j) lo=mid; else hi=mid;
      }
      let r=lo*block, skip=j-offsets[lo];
      while (depth[r]>limit || skip-- > 0) r++;
      return r;
    }
    function before(r) {
      const k=Math.floor(r/block);
      let n=offsets[k];
      for (let i=k*block;i<r;i++) n+=depth[i]<=limit;
      return n;
    }
    return {limit,length,at,before};
  }

  const all={at:i=>i,before:r=>r}, rootOnly={at:i=>i,before:r=>Math.min(r,1)};
  // Splice whole subtrees into or out of the default level. Each part
  // reads either the filtered rows or the full preorder. Rebuilding the
  // splice list costs time proportional to the explicit toggles.
  function foldedRows(t,through,exceptions) {
    const base=through===Infinity ? all : through===0 ? rootOnly : t.through(through);
    if (!exceptions) return base;
    const parts=[];
    let cursor=0,expandedUntil=0,length=0;
    function append(source,end) {
      const first=source.before(cursor), count=source.before(end)-first;
      if (count) parts.push({source,offset:first-length,end:length+count});
      length+=count;
      cursor=end;
    }
    function include(end) {
      if (cursor<expandedUntil) append(all,Math.min(end,expandedUntil));
      if (cursor<end) append(base,end);
    }
    for (const r of [...exceptions].sort((a,b)=>a-b)) {
      if (r<cursor) continue;
      include(r+1);
      if (t.depthAt(r)===through) expandedUntil=t.end(r);
      else cursor=t.end(r);
    }
    include(t.n);
    function at(j) {
      let lo=0, hi=parts.length;
      while (lo<hi) {
        const mid=(lo+hi)>>>1;
        if (parts[mid].end<=j) lo=mid+1; else hi=mid;
      }
      const {source,offset}=parts[lo];
      return source.at(j+offset);
    }
    return {length,at};
  }

  // A snapshot keeps its own level and explicit exceptions. This lets the
  // next view find the same top row even when folding changes its index.
  function index(nav) {
    const {units}=nav, through=level, offsets=new Float64Array(units.length+1), visible=new Map();
    function collect(i,exceptions) {
      const rows=foldedRows(treeOf(i),through,exceptions);
      visible.set(i,rows);
      return rows;
    }
    for (let k=0;k<units.length;k++) {
      const i=units[k];
      let count;
      if (toggled.has(i)) count=collect(i,toggled.get(i)).length;
      else if (through===0) count=1;
      else if (through===Infinity || through>=height(i)) count=X.spanCount(i) || 1;
      else count=byLevel(i)[through];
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
      return {unit,row:rowsOf(unit)?.at(local) ?? local};
    }
    function indexOf(i,row) {
      const k=nav.pos.get(i);
      if (k===undefined || row<0) return -1;
      const offset=offsets[k], rows=rowsOf(i);
      if (!rows) return offset+row<offsets[k+1] ? offset+row : -1;
      let lo=0,hi=rows.length;
      while (lo<hi) {
        const mid=(lo+hi)>>>1;
        if (rows.at(mid)<row) lo=mid+1; else hi=mid;
      }
      return lo<rows.length && rows.at(lo)===row ? offset+lo : -1;
    }
    return {nav,offsets,n:offsets[units.length],at,indexOf};
  }

  function criticalIntervals(t, r, collapsed) {
    const cache = t.criticalRows ??= new Map();
    const index = 2*r + Number(collapsed);
    if (!cache.has(index)) {
      if (cache.size>=512) cache.delete(cache.keys().next().value);
      cache.set(index,computeCriticalIntervals(t,r,collapsed));
    }
    return cache.get(index);
  }
  function computeCriticalIntervals(t, r, collapsed) {
    // A fully covered open parent delegates the whole highlight to its
    // children. This avoids collecting every child of a very wide row.
    if (!collapsed && t.flow.selfUs[r]===0) return [];
    const cp = X.criticalPath(t.tree, t.flow), f = t.flat, a = f[r*5+2], b = a+f[r*5+3];
    const spans=[];
    function clip(segments) {
      let lo=0, hi=segments.length;
      while (lo<hi) {
        const mid=(lo+hi)>>>1;
        if (segments[mid][1]<=a) lo=mid+1; else hi=mid;
      }
      for (let j=lo;j<segments.length && segments[j][0]<b;j++)
        spans.push([Math.max(a,segments[j][0]),Math.min(b,segments[j][1])]);
    }
    const root=t.flow.root[r];
    clip(cp.segments.get(root) || []);
    if (collapsed) {
      const end=t.end(r);
      for (const [fr,segments] of cp.segments) if (fr>r && fr<end) clip(segments);
      const merged = [];
      for (const v of spans.sort((a,b)=>a[0]-b[0])) {
        const last = merged[merged.length-1];
        if (last && v[0] <= last[1]) last[1] = Math.max(last[1],v[1]); else merged.push(v);
      }
      return merged;
    }
    if (!t.hasChildren(r)) return spans;
    // Show exclusive segments on open rows, leaving children to carry their own highlights.
    // A wide parent can have hundreds of thousands of children. Walk
    // them in place, sorting row IDs only for unordered recordings.
    let order;
    if (t.flow.timeOrder) {
      order=[];
      for (let q=r+1;q<t.n && f[5*q+1]===r;q=t.end(q)) if (!t.flow.start[q]) order.push(q);
      order.sort((x,y)=>f[x*5+2]-f[y*5+2]);
    }
    const out = [];
    let j=0, child=order ? order[j] : r+1;
    for (const [a,b] of spans) {
      let at = a;
      while (child<t.n && f[5*child+1]===r) {
        const start=f[5*child+2];
        if (start>=b) break;
        if (!t.flow.start[child]) {
          if (start>at) out.push([at,start]);
          at=Math.max(at,start+f[5*child+3]);
          if (at>=b) break;
        }
        child=order ? order[++j] : t.end(child);
      }
      if (at < b) out.push([at,b]);
    }
    return out;
  }
  X.waterfall={treeOf,toggle,changeLevel,folded,index,criticalIntervals};
})();
