// Allocate a recording to definitions, independently of visibility, filters,
// selected units, colors and storage. All internal intervals are ordered,
// disjoint [start,end) pairs in microseconds on the unit's own clock.
(function () {
  'use strict';
  // Two lists of intervals in order, apart from each other, as one.
  function unite(a, b) {
    const out = [];
    let i = 0,
      j = 0;
    while (i < a.length || j < b.length) {
      let x, y;
      if (j >= b.length || (i < a.length && a[i] <= b[j])) {
        x = a[i];
        y = a[i + 1];
        i += 2;
      } else {
        x = b[j];
        y = b[j + 1];
        j += 2;
      }
      if (out.length && x <= out[out.length - 1]) out[out.length - 1] = Math.max(out[out.length - 1], y);
      else out.push(x, y);
    }
    return out;
  }
  const EMPTY = Object.freeze([]),
    lengthOf = (iv) => {
      let n = 0;
      for (let j = 0; j < iv.length; j += 2) n += iv[j + 1] - iv[j];
      return n;
    };
  const append = (iv, a, b) => {
    if (b <= a) return;
    if (iv.length && a <= iv[iv.length - 1]) iv[iv.length - 1] = Math.max(iv[iv.length - 1], b);
    else iv.push(a, b);
  };
  function uniteAll(lists) {
    let level = lists;
    while (level.length > 1) {
      const next = [];
      for (let k=0; k<level.length; k+=2) next.push(k+1 < level.length ? unite(level[k],level[k+1]) : level[k]);
      level = next;
    }
    return level[0] || EMPTY;
  }

  // IDs and selector scope determine the measurements. Row order and
  // labels must not invalidate an otherwise identical analysis.
  function keyOf(tree,members) {
    return JSON.stringify(members.map(n=>[n.id,n.span,n.group!==undefined,n.scope,n.sources,tree.parents.get(n.id)])
      .sort(([a],[b])=>a<b ? -1 : a>b ? 1 : 0));
  }

  // Resolve the exclusive winner of every active pattern. Occurrence counts
  // use the actual matching routes, including observations with zero duration.
  function* assign(tree,index,analysis) {
    const {routes,patterns}=index;
    const main=analysis===tree.unit;
    const plan=yield* tree.planSteps(routes,analysis);
    const positions=new Map(plan.all.map((n,k)=>[n.id,k]));
    const ownedPatterns=new Int32Array(patterns.length).fill(-1);
    const independentPatterns=new Uint8Array(patterns.length);
    const countOwners=new Int32Array(routes.length).fill(-1);
    for (let p=0;p<patterns.length;p++) {
      if ((p&16383)===0) yield;
      const r=patterns.resolve(plan,p);
      const id=r>=0 ? plan.owners[r] : main ? tree.unit : null;
      if (r>=0 && routes[r].independent) independentPatterns[p]=1;
      ownedPatterns[p]=positions.get(id) ?? -1;
    }
    for (const r of routes) {
      if ((r.id&16383)===0) yield;
      const id=plan.owners[r.id], n=id && tree.get(id);
      if (n && !(main && r.independent) && (n.sources ? n.sources.includes(r.name) : n.span===r.name))
        countOwners[r.id]=positions.get(id);
    }
    return {plan,positions,ownedPatterns,countOwners,
      hasIndependent:independentPatterns.includes(1),independentAt:p=>independentPatterns[p],
      ownerAt:p=>ownedPatterns[p],eachOwner:visit=>ownedPatterns.forEach(visit)};
  }

  // Standalone projection roots do not subtract from one another. Keep a
  // sparse list of matching patterns, deduplicated across recursive calls.
  // The highest-priority matching route determines whether time is fixed.
  function* standalone(tree,index,node) {
    const {routes,routesByName,patterns,units}=index;
    const selected=(node.sources || [node.span]).flatMap(name=>routesByName.get(name) || []).map(r=>routes[r]);
    const plan=yield* tree.planSteps(routes,node.id,null,selected);
    const picker=yield* patterns.pickerSteps();
    const patternIds=Uint32Array.from(picker.matching(selected));
    const independent=new Set();
    if (selected.some(r=>r.independent)) for (const p of patternIds) {
      if (routes[patterns.resolve(plan,p)].independent) independent.add(p);
    }
    const n=units.length, iv=Array(n);
    return {plan,patternIds,matched:plan.matches.get(node.id),
      details:[{iv,own:iv,count:new Int32Array(n),ms:new Float64Array(n)}],
      hasIndependent:!!independent.size,independentAt:p=>independent.has(p),
      ownerAt:p=>patterns.resolve(plan,p)>=0 ? 0 : -1,
      eachOwner:visit=>{for (const p of patternIds) visit(0,p);}};
  }

  // Invert the sparse lists for this batch only. Index zero ends a chain.
  // This costs one head per route/pattern and one link per actual match.
  function targets(batch,key,length) {
    const size=1+batch.reduce((n,a)=>n+a[key].length,0);
    const head=new Uint32Array(length), next=new Uint32Array(size), columns=new Array(size);
    let k=0;
    for (const a of batch) for (const id of a[key]) {
      columns[++k]=a;
      next[k]=head[id];
      head[id]=k;
    }
    return {head,next,columns};
  }
  function* measureStandalone(index,batch) {
    // The uncovered selector is virtual. It has no recorded row to visit.
    const gap=batch.some(a=>a.matched.some(r=>index.routes[r].path<0));
    const byPattern=(gap || index.units.some(u=>!u.nestedFlow)) && targets(batch,'patternIds',index.patterns.length);
    const byRoute=targets(batch,'matched',index.routes.length);
    for (let i=0;i<index.units.length;i++) {
      const u=index.units[i], {nestedFlow,rowRoute}=u;
      if (nestedFlow && !gap) {
        // Sorted synchronous calls already give the exact union. A parent
        // with thousands of children still contributes just one interval.
        for (let j=0;j<rowRoute.length;j++) {
          if (j && !(j&65535)) yield;
          for (let k=byRoute.head[rowRoute[j]];k;k=byRoute.next[k]) {
            const d=byRoute.columns[k].details[0];
            append(d.iv[i] ||= [],nestedFlow.lo[j],nestedFlow.hi[j]);
            d.count[i]++;
          }
        }
      } else {
        const slices=u.projectionSlices;
        for (let j=0;j<slices.length;j+=3) {
          if (j && !(j&65535)) yield;
          const p=slices[j+2];
          for (let k=byPattern.head[p];k;k=byPattern.next[k]) {
            const d=byPattern.columns[k].details[0];
            append(d.iv[i] ||= [],slices[j],slices[j+1]);
          }
        }
        yield* index.routeSteps(u,(r,count)=>{
          for (let k=byRoute.head[r];k;k=byRoute.next[k]) byRoute.columns[k].details[0].count[i]+=count;
        });
      }
      for (const a of batch) {
        const d=a.details[0];
        d.ms[i]=lengthOf(d.iv[i] ||= EMPTY)/1000;
      }
      if ((i&31)===31) yield;
    }
  }

  // An owner change affects exclusive time. Only the symmetric difference
  // of its ancestor chains gains or loses inclusive time.
  function* changes(before,after) {
    const own=new Set(), coverage=new Set(), count=new Set();
    const previous=new Map(before?.plan.all.map((n,k)=>[n.id,before.details[k]]) || []);
    for (const n of after.plan.all) if (!previous.has(n.id)) {
      own.add(n.id); coverage.add(n.id); count.add(n.id);
    }
    if (before) {
      const owner=(a,k)=>k<0 ? null : a.plan.all[k].id;
      // Many distinct paths transfer time between the same two owners.
      // A repeated pair has the same two ancestor chains, even after a
      // move. Include the unowned slot at index zero.
      const compared=new Int32Array(after.plan.all.length+1).fill(-2);
      for (let p=0; p<after.ownedPatterns.length; p++) {
        if ((p&32767)===0) yield;
        const from=before.ownedPatterns[p], to=after.ownedPatterns[p];
        if (compared[to+1]===from) continue;
        compared[to+1]=from;
        const now=owner(after,to), old=owner(before,from);
        if (now!==old) { if (now) own.add(now); if (old) own.add(old); }
        const a=after.plan.ancestors.get(now) || EMPTY, b=before.plan.ancestors.get(old) || EMPTY;
        for (const id of a) if (!b.includes(id)) coverage.add(id);
        for (const id of b) if (!a.includes(id)) coverage.add(id);
      }
      for (let r=0; r<after.countOwners.length; r++) {
        if ((r&32767)===0) yield;
        if (after.countOwners[r]===-1 && before.countOwners[r]===-1) continue;
        const now=owner(after,after.countOwners[r]), old=owner(before,before.countOwners[r]);
        if (now!==old) { if (now) count.add(now); if (old) count.add(old); }
      }
    }
    return {own,coverage,count,previous};
  }

  // Keep the inner scan synchronous, including for a single huge unit.
  // Its caller bounds the batch and yields between batches.
  function collect(slices, first, last, target, owned, touched) {
    for (let j=first; j<last; j+=3) {
      const k=target[slices[j+2]];
      if (k<0) continue;
      if (!owned[k]) {owned[k]=[];touched.push(k);}
      append(owned[k],slices[j],slices[j+1]);
    }
  }
  function* measure(index,analysis,main,before,after) {
    const {plan,positions,ownedPatterns,countOwners}=after;
    const {units,routeSteps}=index, n=units.length;
    const dirty=yield* changes(before,after);
    const children=plan.all.map(node=>node.children.map(c=>positions.get(c.id)));
    const columns=set=>plan.all.map(node=>set.has(node.id));
    const own=columns(dirty.own), coverage=columns(dirty.coverage), count=columns(dirty.count);
    const details=after.details=[];
    let cells=0;
    for (const [k,node] of plan.all.entries()) {
      // Initializing thousands of mostly empty columns can cost more
      // than collecting their observations. Yield during allocation too.
      if ((cells+=n)>=524288) {cells=0;yield;}
      const old=dirty.previous.get(node.id);
      const exclusive=own[k] ? Array(n).fill(EMPTY) : old.own;
      // Only a freshly allocated leaf can share both interval lists.
      // Never write into a previous result, even if its values agree.
      const leaf=own[k] && !children[k].length && !(main && node.id===analysis);
      details.push({
        own:exclusive,
        iv:coverage[k] ? (leaf ? exclusive : Array(n)) : old.iv,
        ms:coverage[k] ? new Float64Array(n) : old.ms,
        count:count[k] ? new Int32Array(n) : old.count,
      });
    }
    // New leaves usually cover only a few units. Feed each nonempty
    // interval list directly to its parent, instead of visiting the
    // product of added leaves and units. Branches remain child-first.
    const owned=new Array(plan.all.length), touched=[];
    const parents=new Array(plan.all.length), branches=[];
    const direct=k=>own[k] && details[k].iv===details[k].own;
    for (let k=plan.all.length-1;k>=0;k--) {
      if (!coverage[k] || direct(k)) continue;
      const root=main && plan.all[k].id===analysis;
      const inputs=[], fixed=[];
      if (!root) for (const child of children[k]) {
        if (direct(child)) parents[child]=inputs;
        else fixed.push(details[child].iv);
      }
      branches.push({d:details[k],root,inputs,fixed});
    }
    // Resolve changed destinations once per pattern. Millions of slices
    // can reuse a handful of patterns. Keep the full assignment for undo.
    let target=ownedPatterns;
    if (before && dirty.own.size) {
      target=ownedPatterns.slice();
      for (let p=0;p<target.length;p++) {
        if (p && !(p&65535)) yield;
        if (target[p]>=0 && !own[target[p]]) target[p]=-1;
      }
    }
    for (let i=0; i<n; i++) {
      const u=units[i];
      if (dirty.own.size) {
        const slices=main ? u.slices : u.projectionSlices;
        const batch=65536*3;
        for (let j=0; j<slices.length; j+=batch) {
          if (j) yield;
          collect(slices,j,Math.min(j+batch,slices.length),target,owned,touched);
        }
        for (const k of touched) {
          const d=details[k], iv=owned[k];
          d.own[i]=iv;
          if (direct(k)) {
            d.ms[i]=lengthOf(iv)/1000;
            parents[k]?.push(iv);
          }
          owned[k]=null;
        }
        touched.length=0;
      }
      for (const {d,root,inputs,fixed} of branches) {
        if (!root) {
          if (d.own[i].length) inputs.push(d.own[i]);
          for (const cells of fixed) if (cells[i].length) inputs.push(cells[i]);
        }
        const iv=root ? (u.L>0 ? [0,u.L] : EMPTY) : uniteAll(inputs);
        inputs.length=0;
        d.iv[i]=iv;
        d.ms[i]=lengthOf(iv)/1000;
      }
      if (dirty.count.size) yield* routeSteps(u,(r,occurrences)=>{
        const k=countOwners[r];
        if (k>=0 && count[k]) details[k].count[i]+=occurrences;
      });
      if ((i&31)===31) yield;
    }
  }

  // Prepare a complete replacement. A failed or interrupted edit never
  // mutates cached interval arrays or publishes a partially filled column.
  function* update(tree,index,previous,prior) {
    const groups=new Map();
    for (const node of tree.nodes.values()) {
      const id=tree.analysis.get(node.id);
      if (!groups.has(id)) groups.set(id,[]);
      groups.get(id).push(node);
    }
    let changed=previous.size!==groups.size;
    const analyses=new Map(), alternate=new Map(), metrics=new Map(), plans=new Map(), batch=[];
    for (const [id,members] of groups) {
      const key=keyOf(tree,members), old=previous.get(id);
      let result=old;
      if (key!==old?.key) {
        changed=true;
        // Keep one previous allocation for modified analyses that are still
        // present. An immediate undo/redo can reuse the immutable intervals
        // and their display caches. History itself owns no measurements.
        if (old) alternate.set(id,old);
        const cached=prior.get(id);
        if (key===cached?.key) result=cached;
        else if (id!==tree.unit && members.length===1 && members[0].span) {
          result={key,...(yield* standalone(tree,index,members[0]))};
          batch.push(result);
          yield;
        } else {
          result={key,...(yield* assign(tree,index,id))};
          // A projection that gained children needs its first dense plan.
          yield* measure(index,id,id===tree.unit,old?.patternIds ? null : old,result);
        }
      }
      analyses.set(id,result);
      plans.set(id,result.plan);
      result.plan.all.forEach((node,k)=>metrics.set(node.id,result.details[k]));
    }
    if (batch.length) yield* measureStandalone(index,batch);
    if (tree.nodes.size>1) yield* index.preparePresence();
    return changed ? {analyses,alternate,metrics,plans} : null;
  }

  window.ViolinMeasurements={update,EMPTY,lengthOf};
})();
