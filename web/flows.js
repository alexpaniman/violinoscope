// A flow boundary, its inherited flow, and its role in an elapsed-time breakdown are separate facts.
(function () {
  'use strict';
  const X = window.TX, cache = new WeakMap();

  // Validate before following any parent chain. Use compact clocks only
  // where every endpoint fits exactly, including calls beyond the root.
  function* inspect(rows) {
    if (!rows?.length || rows.length%5) throw Error('A span row must have five fields.');
    let ordered=true, compact=true, separate=false, missingPrerequisites=false;
    for (let j=0; j<rows.length; j+=5) {
      if (j && !(j&65535)) yield;
      const p=rows[j+1], a=rows[j+2], dur=rows[j+3];
      if (!Number.isInteger(p) || (j ? p<0 || p>=j/5 : p!==-1))
        throw Error('Each span must follow its parent.');
      if (!Number.isFinite(a) || !Number.isFinite(dur) || dur<0 || !Number.isFinite(a+dur))
        throw Error('Invalid span time.');
      if (j && a<rows[j-3]) ordered=false;
      if (j && (rows[j+4]&1)) separate=true;
      if (rows[j+4]&8) missingPrerequisites=true;
      if (a<0 || !Number.isInteger(a) || !Number.isInteger(dur) || a+dur>0xffffffff) compact=false;
    }
    return {ordered, separate, missingPrerequisites, Time:compact ? Uint32Array : Float64Array};
  }

  // Subtract the union of synchronous children from each parent's duration.
  // Advancing one cursor per parent handles overlaps without building a list
  // of children per span. Unordered inputs take one extra sort.
  function* selfTimes(rows, ordered, Time) {
    const n=rows.length/5, selfUs=new Time(n), cursor=new Float64Array(n).fill(-Infinity);
    let outsideParent=false, overlappingSiblings=false;
    const order=ordered ? null : yield* X.rows.indexOrder(n,(a,b)=>rows[a*5+2]-rows[b*5+2]);
    const scale=Time===Uint32Array ? 1 : 1000;
    for (let r=0; r<n; r++) {
      if (r && !(r&65535)) yield;
      selfUs[r]=Math.round(rows[r*5+3]*scale);
    }
    for (let j=0; j<n; j++) {
      if (j && !(j&65535)) yield;
      const r=order ? order[j] : j, p=rows[5*r+1];
      if (p<0 || (rows[5*r+4]&1)) continue;
      const start=Math.round(rows[5*p+2]*scale), end=start+Math.round(rows[5*p+3]*scale);
      const a=Math.round(rows[5*r+2]*scale), b=a+Math.round(rows[5*r+3]*scale);
      // Check raw intervals in time order. Only the part inside the
      // parent counts towards coverage, including when a child outlasts it.
      if (a<start || b>end) outsideParent=true;
      if (b<=a) continue;
      if (a<cursor[p]) overlappingSiblings=true;
      selfUs[p]-=Math.max(0,Math.min(end,b)-Math.max(cursor[p],start,a));
      cursor[p]=Math.max(cursor[p],b);
    }
    if (scale!==1) for (let r=0; r<n; r++) {
      if (r && !(r&65535)) yield;
      selfUs[r]/=scale;
    }
    // Keep a single stable permutation for unordered input. Setup and
    // Timeline can visit by time while row IDs keep their original meaning.
    return {selfUs,outsideParent,overlappingSiblings,timeOrder:order};
  }
  // Large inputs can contain just one thread. Yield within each pass,
  // and cache only a complete flow table for the immutable recording.
  X.traceFlowSteps = function* (tree) {
    if (tree.timingSource) return yield* X.traceFlowSteps(tree.timingSource);
    if (cache.has(tree)) return cache.get(tree);
    const f=tree.rows, {ordered,separate,Time,missingPrerequisites}=yield* inspect(f), n=f.length/5, links=tree.links || [];
    const start=new Uint8Array(n), main=new Uint8Array(n);
    // In a single flow all boundary flags and root indices are zero. The
    // exposed arrays are read-only for the lifetime of the recording.
    const root=separate ? new Uint32Array(n) : start, dependency=separate ? new Uint8Array(n) : start;
    const invalid=separate ? new Uint8Array(n) : null;
    const depth=n<=65536 ? new Uint16Array(n) : new Uint32Array(n);
    const lo=new Time(n), hi=new Time(n), extent=[0,0], asyncRows=[];
    let mainDepth=0;
    // Explicit depends_on edges identify a group of dependencies, not the
    // exact suspended interval. A group can also be part of the main flow.
    if (separate) for (let q=0; q<links.length; q+=3) {
      if (q && !(q&65535)) yield;
      const from=links[q], to=links[q+1];
      if (links[q+2]!==1 || from<0 || from>=n || !(f[from*5+4]&1) || (f[from*5+4]&4)) continue;
      if (to>=0 && to<n && f[to*5+1]===from && (f[to*5+4]&1)) dependency[from]=1;
      else invalid[from]=1;
    }
    for (let r=0; r<n; r++) {
      if (r && !(r&65535)) yield;
      const p=f[r*5+1], a=f[r*5+2], b=Math.round((a+f[r*5+3])*1000)/1000;
      extent[0]=Math.min(extent[0],a/1000); extent[1]=Math.max(extent[1],b/1000);
      if (separate) {
        start[r]=Number(p>=0 && !!(f[r*5+4]&1));
        root[r]=p<0 || start[r] ? r : root[p];
        dependency[r]=Number(!!start[r] && !!dependency[r] && !invalid[r]);
      }
      depth[r]=p<0 || start[r] ? 0 : depth[p]+1;
      if (root[r]) asyncRows.push(r);
      else mainDepth=Math.max(mainDepth,depth[r]);
      main[r]=Number(p<0 || (main[p] && (!start[r] || dependency[r])));
      lo[r]=main[r] && p>=0 ? Math.max(a,lo[p]) : a;
      hi[r]=main[r] && p>=0 ? Math.min(b,hi[p]) : b;
    }
    const times=yield* selfTimes(f,ordered,Time);
    const result={root,depth,start,dependency,main,lo,hi,extent,mainDepth,asyncRows,missingPrerequisites,...times};
    cache.set(tree,result);
    return result;
  };
  X.traceFlows=tree=>cache.get(tree.timingSource || tree) || X.tasks.finish(X.traceFlowSteps(tree));
})();
