// Browse recorded paths below a selector. The scope is independent of the
// chosen side, search string and expanded rows. A path is admitted by its
// recorded caller, not by the phase that currently owns its time.
(function () {
  'use strict';
  const X=window.TX, V=window.ViolinTree;
  const compare=(a,b)=>a<b ? -1 : a>b ? 1 : 0;
  const label=name=>name===V.GAP ? 'Not covered by spans' : name;

  X.pickerScopeSteps=function* ({tree,index,parent,plan,seen,selectionSteps}) {
    const {routes,routesByName,patterns,comparePaths}=index;
    const projection=parent===X.ROOT2, owner=tree.get(parent);
    const group=owner?.group!==undefined, main=tree.analysis.get(parent)===tree.unit;
    const anchors=new Set(plan?.present.get(parent) || []);
    if (group) {
      const bases=tree.bases(parent);
      for (const member of tree.frontier(parent))
        for (const r of plan.present.get(member.id) || [])
          if (bases.has(routes[r].name)) anchors.add(r);
    }
    const configured=new Set((plan?.all || []).flatMap(n=>n.span ? n.sources || [n.span] : []));
    const existing=new Map();
    for (const child of tree.children(parent))
      if (child.span) for (const name of child.sources || [child.span]) existing.set(name,child.id);

    // -1 is the virtual projection root. -2 means outside the scope.
    const n=routes.length, anchor=new Int32Array(n).fill(-2), mask=new Uint8Array(n);
    const allowed=new Uint8Array(n), first=new Int32Array(n+1).fill(-1), next=new Int32Array(n);
    for (const {id,path,parent:p,name,independent} of routes) {
      if (id && !(id&16383)) yield;
      if (main && independent) continue;
      const source=path<0 ? p : id;
      const sides=seen[0].recorded[source] | (seen[1].recorded[source]<<1);
      if (!sides) continue;
      const container=p>=0 && anchor[p]!==-2, atAnchor=group && anchors.has(id);
      if (!container && !atAnchor && !anchors.has(p) && !(projection && p<0)) continue;
      anchor[id]=anchors.has(id) ? id : container ? anchor[p] : p;
      mask[id]=sides;
      allowed[id]=!atAnchor && !existing.has(name) && owner?.span!==name;
    }
    const addedId=r=>existing.get(routes[r].name) ?? (plan?.selected[r] ? plan.owners[r] : null);
    // Adding a name can change a group's base. Check names that also occur
    // outside the group against the whole selection before filtering sides.
    if (group) {
      const outside=new Set(), eligible=new Map();
      for (const r of routes) {
        if (r.id && !(r.id&16383)) yield;
        if (!mask[r.id] && !anchors.has(r.id) && (!main || !r.independent) &&
          (seen[0].recorded[r.id] || seen[1].recorded[r.id])) outside.add(r.name);
      }
      for (let r=0;r<n;r++) {
        if (r && !(r&8191)) yield;
        if (!allowed[r] || !outside.has(routes[r].name)) continue;
        const name=routes[r].name;
        if (!eligible.has(name)) {
          const candidate=yield* selectionSteps(parent,name);
          eligible.set(name,!candidate.error && candidate.selection.every(id=>mask[id]));
          yield;
        }
        if (!eligible.get(name)) allowed[r]=2;
      }
    }
    // Parent-before-child route IDs let us link retained descendants and
    // prune out-of-scope leaves without allocating a row per recorded path.
    for (let r=n-1;r>=0;r--) {
      if (!(r&65535)) yield;
      if (!mask[r]) continue;
      if (allowed[r]===2) {
        allowed[r]=0;
        if (first[r]<0 && !addedId(r)) {mask[r]=0;continue;}
      }
      const p=routes[r].parent, slot=mask[p] ? p : n;
      next[r]=first[slot];
      first[slot]=r;
    }

    // A projection may outlive its caller. Only the time when both are
    // present counts in "In parent". Overlapping calls on one route count once.
    const totals=duration=>patterns.byRoute(duration,projection ? null : anchor);
    const left=totals(seen[0].duration);
    yield;
    const right=totals(seen[1].duration);
    const picker=yield* patterns.pickerSteps();
    function eachPattern(r,visit) {
      // Main-flow slices are already clipped. Only a scoped projection
      // with missing ancestors needs an explicit intersection.
      if (main || projection || !patterns.guarded) {
        picker.forRoute(r,visit);
        return;
      }
      picker.forRoute(r,p=>{
        if (!seen[0].duration[p] && !seen[1].duration[p]) return;
        if (patterns.includes(p,anchor[r])) visit(p);
      });
    }
    function scopePatterns() {
      return picker.matching([...anchors].map(r=>routes[r]));
    }

    // Conflicts belong to the selector name, even if it is eligible on
    // thousands of distinct call paths. Test a configured name only once.
    const conflicts=new Map();
    function* checkSteps(name) {
      const {error}=yield* selectionSteps(parent,name);
      conflicts.set(name,error);
      yield;
    }
    function conflict(r) {
      const {name}=routes[r];
      if (!allowed[r] || !configured.has(name)) return;
      if (!conflicts.has(name)) X.tasks.finish(checkSteps(name));
      return conflicts.get(name);
    }
    const views=new Map();
    function* forestSteps(side,query='') {
      const needle=query.trim().toLowerCase();
      if (!needle && views.has(side)) return views.get(side);
      const bit=side==null ? 3 : 1<<side;
      // Sampled stacks can repeat a symbol at thousands of call sites.
      // Match the name once, then walk only the newly visible ancestors.
      const matches=needle ? new Uint8Array(n) : null;
      if (matches) {
        function mark(r) {
          matches[r]=2;
          let p=routes[r].parent;
          while (p>=0 && (mask[p]&bit) && !matches[p]) {matches[p]=1;p=routes[p].parent;}
        }
        const found=name=>label(name).toLowerCase().includes(needle);
        // When most names are unique a direct scan can skip the other
        // side and out-of-scope paths before reading any strings.
        if (routesByName.size<n/2) {
          let work=0;
          for (const [name,ids] of routesByName) {
            if (!(++work&8191)) yield;
            if (!found(name)) continue;
            for (const r of ids) {
              if (!(++work&8191)) yield;
              if (mask[r]&bit) mark(r);
            }
          }
        } else {
          for (let r=0;r<n;r++) {
            if (r && !(r&16383)) yield;
            if ((mask[r]&bit) && found(routes[r].name)) mark(r);
          }
        }
      }
      const visible=r=>(mask[r]&bit) && (!matches || matches[r]);
      const match=r=>!matches || matches[r]===2;
      const weight=r=>side==null ? left[r]+right[r] : side===0 ? left[r] : right[r];
      const canPick=r=>!!allowed[r] && !conflict(r);
      const byName=(a,b)=>compare(label(routes[a].name),label(routes[b].name)) ||
        comparePaths(routes[a].path,routes[b].path) ||
        Number(routes[a].independent)-Number(routes[b].independent);
      const order=(a,b)=>weight(b)-weight(a) || byName(a,b);
      function row(r) {
        const name=routes[r].name;
        let c=first[r];
        while (c>=0 && !visible(c)) c=next[c];
        return {route:r,name,label:label(name),match:match(r),existingId:existing.get(name),
          addedId:addedId(r),conflict:conflict(r),pick:canPick(r),hasChildren:c>=0};
      }
      const empty=[];
      function* childSteps(parent=n) {
        if (first[parent]<0) return empty;
        const children=[];
        let visited=0;
        for (let r=first[parent];r>=0;r=next[r]) {
          if (!(++visited&8191)) yield;
          if (visible(r)) children.push(r);
        }
        return children.length<2 ? children : yield* X.rows.sortSteps(children,order);
      }
      // The tree is virtual. Keep just route IDs and indentation until a
      // row is visible. The bulk checkbox covers the entire filtered list.
      function* rowSteps(folds) {
        const ids=[], depths=[], selectable=[], stack=[], levels=[];
        const open=r=>!!needle!==folds.has(r);
        function* push(parent,level) {
          const children=yield* childSteps(parent);
          for (let i=children.length-1;i>=0;i--) {
            if (i && !(i&16383)) yield;
            stack.push(children[i]); levels.push(level);
          }
        }
        let hit, choice;
        yield* push(n,0);
        while (stack.length) {
          if (ids.length && !(ids.length&8191)) yield;
          const r=stack.pop(), depth=levels.pop();
          if (match(r)) {
            hit ??= ids.length;
            const name=routes[r].name;
            if (allowed[r] && configured.has(name) && !conflicts.has(name)) yield* checkSteps(name);
            if (allowed[r] && !conflicts.get(name)) {
              choice ??= ids.length;
              selectable.push(r);
            }
          }
          ids.push(r);depths.push(depth);
          const c=first[r];
          if (c<0 || !open(r)) continue;
          // Sampled stacks often have just one child at each level.
          if (next[c]>=0) yield* push(r,depth+1);
          else if (visible(c)) {stack.push(c);levels.push(depth+1);}
        }
        return {length:ids.length,selectable,first:choice ?? hit,
          slice(a,b) {
            return ids.slice(a,b).map((r,i)=>({...row(r),depth:depths[a+i],open:open(r)}));
          }};
      }
      // The flame graph orders siblings itself. Supply timed paths once
      // in parent-first order, with index 0 reserved for its virtual root.
      function* timedSteps(visit) {
        const slots=new Uint32Array(n);
        let count=0;
        for (let r=0;r<n;r++) {
          if (r && !(r&8191)) yield;
          if (!visible(r)) continue;
          const value=weight(r);
          if (!value) continue;
          const p=routes[r].parent;
          if (mask[p] && !slots[p]) continue;
          const name=routes[r].name;
          if (allowed[r] && configured.has(name) && !conflicts.has(name)) yield* checkSteps(name);
          slots[r]=++count;
          visit(slots[p] || 0,r,value);
        }
      }
      const result={row,rowSteps,weight,canPick,timedSteps,byName,
        children:p=>X.tasks.finish(childSteps(p)),independent:r=>routes[r].independent,label:r=>label(routes[r].name)};
      if (!needle) views.set(side,result);
      return result;
    }
    return {forestSteps,totals,scopePatterns,eachPattern,pickName:r=>allowed[r] ? routes[r].name : null};
  };
})();
