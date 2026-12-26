// Preview edits with the same occurrence ownership rules as a committed layout.
(function () {
  'use strict';
  const X = window.TX,
    V = window.ViolinTree;
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  // These observations depend on the recording and the compared units.
  // They never depend on which selector currently owns an interval.
  X.pickerSamples = function ({units,routes,patterns,durationSteps:visitDurations,routeSteps}) {
    function querySamples(pairs, side) {
      const groups = pairs.map((pair) => pair[side]).filter((group) => group.length);
      const samples = [];
      for (const group of groups) {
        const weight = 1 / (groups.length * group.length);
        for (const i of group) samples.push({ i, weight });
      }
      return samples;
    }
    const cohort = X.comparison.selection();
    const sides = [0, 1].map((side) => querySamples(cohort.groups, side));
    // An outline-only view still has recorded paths to explore and summarize.
    const hasFill = sides.some(side=>side.length);
    const reference = hasFill
      ? sides
      : [querySamples(X.comparison.align(X.comparison.byQuery(X.allInView()), X.comparison.byQuery([])).groups, 0), []];
    const sideUnits=sides.map(samples=>samples.map(s=>s.i));
    const shared=units.every(u=>u.slices===u.projectionSlices), clocks=new Map();
    function* clockSteps(main) {
      if (shared) main=true;
      if (clocks.has(main)) return clocks.get(main);
      // Count distinct (pattern, unit) pairs while weighting the two sides.
      // Several disjoint intervals can have exactly the same active calls.
      const offsets=new Uint32Array(patterns.length+1), last=new Uint32Array(patterns.length);
      const weights=[];
      let work=0;
      for (const samples of reference) {
        const duration=new Float64Array(patterns.length), recorded=new Uint8Array(routes.length);
        let total=0;
        const mark=r=>{recorded[r]=1;};
        for (const {i,weight} of samples) {
          const u=units[i];
          yield* visitDurations(u,main,(p,us)=>{
            duration[p]+=us*weight/1000;
            if (last[p]!==i+1) {last[p]=i+1;offsets[p]++;}
          });
          yield* routeSteps(u,mark);
          total+=u.L*weight/1000;
          if ((work+=u.ids.length)>=32768) {work=0;yield;}
        }
        weights.push({duration,recorded,total});
      }
      const result={weights,offsets};
      clocks.set(main,result);
      return result;
    }
    function* durationSteps(main) {
      const data=yield* clockSteps(main);
      if (data.times) return data.times;
      // Fill backwards so the ending offsets become the start of each
      // pattern's slice. Keep counts intact until all times are ready so
      // closing the picker mid-pass cannot leave a half-built lookup.
      const offsets=data.offsets.slice(), last=new Uint32Array(patterns.length);
      for (let p=1;p<offsets.length;p++) offsets[p]+=offsets[p-1];
      const Id=units.length<=65536 ? Uint16Array : Uint32Array;
      const ids=new Id(offsets[patterns.length]), us=new Float64Array(ids.length);
      let work=0;
      for (const samples of reference) for (const {i} of samples) {
        yield* visitDurations(units[i],main,(p,t)=>{
          if (last[p]!==i+1) {last[p]=i+1;ids[--offsets[p]]=i;}
          us[offsets[p]]+=t;
        });
        if ((work+=units[i].ids.length)>=32768) {work=0;yield;}
      }
      data.offsets=null;
      return data.times={offsets,ids,us};
    }
    const clock=main=>clocks.get(shared || main) || X.tasks.finish(clockSteps(main));
    const durations=main=>clock(main).times || X.tasks.finish(durationSteps(main));
    return {sides,sideUnits,reference,durations,clockSteps,durationSteps};
  };

  X.phaseAuthoring = function ({tree,index,plans,analysisCache,msOf,root,label,samples}) {
    const {units,routes,patterns,observed,durationSteps}=index;
    const {sides,sideUnits,reference,durations}=samples;
    const previews=new Map(), forests=new Map(), parentTotals=new Map();
    // The cohort and measured layout are fixed for this author. Each trial
    // adjusts its own copy for the patterns that entered or left the parent.
    function parentWeights(id) {
      if (id===X.ROOT2) return null;
      if (!parentTotals.has(id)) {
        const times=msOf(id);
        parentTotals.set(id,sides.map(side=>side.reduce((sum,s)=>sum+times[s.i]*s.weight,0)));
      }
      return parentTotals.get(id).slice();
    }
    function availability(present,name) {
      return name===V.GAP ? new Uint8Array(units.length).fill(1) : observed(present);
    }
    function addPattern(times,{offsets,ids,us},p,factor=1) {
      for (let k=offsets[p];k<offsets[p+1];k++) times[ids[k]]+=us[k]/1000*factor;
    }
    function patternTimes(main, subset) {
      const times=new Float64Array(units.length), index=durations(main);
      for (const p of subset) addPattern(times,index,p);
      return times;
    }
    function statistics(parent,times,available,delta,mode,stat,recordedParent=null) {
      const base=mode==='parent' && parent!==X.ROOT2 ? recordedParent ?? msOf(parent) : null;
      const denominator=mode==='ms' ? null : mode==='share' ? i=>units[i].L/1000 :
        i=>base ? base[i]+(delta?.[i] || 0) : NaN;
      return sideUnits.map(side=>X.phaseStats.summarize(side,mode,stat,i=>times[i],denominator,available).value);
    }
    const scope=parent=>forests.get(parent) || X.tasks.finish(scopeSteps(parent));
    function* scopeSteps(parent) {
      if (forests.has(parent)) return forests.get(parent);
      if (tree.get(parent)?.group!==undefined) yield* index.containment.prepare();
      const projection = parent === X.ROOT2;
      const plan = plans.get(tree.analysis.get(parent));
      const main = tree.analysis.get(parent) === root;
      const {weights:seen}=yield* samples.clockSteps(main);
      const {forestSteps,totals,scopePatterns,eachPattern,pickName}=yield* X.pickerScopeSteps({tree,index,parent,plan,seen,selectionSteps});
      const forest=(side,query)=>X.tasks.finish(forestSteps(side,query));
      let scopeTimes;
      const values=new Map();
      function recorded(row,mode,stat) {
        const key=JSON.stringify([row.route,mode,stat]);
        if (!values.has(key)) {
          if (mode==='parent' && !projection) scopeTimes ||= patternTimes(main,scopePatterns());
          const times=new Float64Array(units.length), durationsByPattern=durations(main);
          eachPattern(row.route,p=>addPattern(times,durationsByPattern,p));
          // Keep nearby rows warm without retaining a result for every
          // path ever scrolled past.
          if (values.size>=1024) values.delete(values.keys().next().value);
          values.set(key,statistics(parent,times,availability([row.route],row.name),null,mode,stat,scopeTimes));
        }
        return values.get(key);
      }
      // "Covered" means that a phase has already claimed this time inside the
      // picker scope. Time still owned by the scope or its ancestors is available.
      // Part 0 is free. Part 1 is claimed without a unique color. The rest
      // refer to the layout palette, so a folded phase keeps its family.
      let owners,claims;
      function ensureOwners() {
        if (!owners) {
          const analyses=projection ? [...analysisCache].filter(([id])=>id!==root).map(([,a])=>a)
            : [analysisCache.get(tree.analysis.get(parent))];
          const ancestors=new Set(plan?.ancestors.get(parent));
          owners=new Uint8Array(patterns.length);
          claims=new Array(patterns.length);
          for (const analysis of analyses) {
            const parts=analysis.plan.all.map(n=>ancestors.has(n.id) ? 0 :
              V.phaseHues.indexOf(X.layout.familyOf(n.id))+2);
            analysis.eachOwner((owner,p)=>{
              const part=parts[owner];
              if (!part) return;
              owners[p]=owners[p] && owners[p]!==part ? 1 : part;
              const id=analysis.plan.all[owner].id;
              claims[p]=claims[p]===undefined || claims[p]===id ? id : null;
            });
          }
        }
      }
      // The palette is bounded. Roll up time once per active color instead
      // of walking every descendant at every depth of the graph.
      function* coverageSteps(side) {
        ensureOwners();
        const colors=new Map(), times=seen[side].duration;
        for (let p=0;p<times.length;p++) if (times[p]) colors.set(owners[p],null);
        const weights=new Float64Array(times.length);
        for (const part of colors.keys()) {
          for (let p=0;p<times.length;p++) weights[p]=owners[p]===part ? times[p] : 0;
          colors.set(part,totals(weights));
          yield;
        }
        return colors;
      }
      function detail(route,side) {
        ensureOwners();
        const byPhase=new Map(), amount=forest(side).weight(route);
        eachPattern(route,p=>{
          const time=seen[side].duration[p];
          if (owners[p] && time) byPhase.set(claims[p],(byPhase.get(claims[p])||0)+time);
        });
        return [...byPhase].sort((a,b)=>b[1]-a[1]).slice(0,4)
          .map(([id,time])=>(id===null?'Shared phases':label(id))+' · '+X.fmtPct(time/amount)).join('\n');
      }
      const result = {forest,forestSteps,recorded,coverageSteps,detail,pickName};
      if (forests.size>=2) forests.delete(forests.keys().next().value);
      forests.set(parent, result);
      return result;
    }
    // Eligibility only needs the selected routes. Never allocate per-unit
    // timings or compute transfers for every match in a broad search.
    const selectionSteps=(parent,name)=>trialSteps(parent,name,false,false);
    const preview=(...args)=>X.tasks.finish(previewSteps(...args));
    function* previewSteps(parent, name, remove = false) {
      const key = JSON.stringify([parent, name, remove]);
      if (previews.has(key)) return previews.get(key);
      const result=yield* trialSteps(parent,name,remove,true);
      // Each visible preview can own a per-unit mask. Scrolling through a
      // long list must not retain one mask for every name ever visited.
      if (previews.size>=256) previews.delete(previews.keys().next().value);
      previews.set(key,result);
      return result;
    }
    let spare;
    function* trialSteps(parent,name,remove,measure) {
      const trial = new V.Tree(root,index.containment,tree.state);
      const analysis = tree.analysis.get(remove ? name : parent);
      const before = analysisCache.get(analysis);
      let id,changed;
      if (remove) {
        id = name;
        trial.remove(id);
      } else {
        id = trial.create(name, parent);
        changed = new Set([name]);
        for (let g = parent; tree.get(g)?.group !== undefined; g = tree.parents.get(g)) {
          const old = tree.bases(g), updated = trial.bases(g);
          for (const source of old) if (!updated.has(source)) changed.add(source);
          for (const source of updated) if (!old.has(source)) changed.add(source);
        }
      }
      const context = parent === X.ROOT2 && !remove ? id : analysis;
      // Borrow one set of dense lookup arrays until this trial is finished.
      // A paused preview must never share mutable owners with another edit.
      const base=remove ? null : before?.plan;
      const scratch=!base ? null : spare?.base===base ? spare : {base,owners:base.owners.slice(),
        selected:base.selected.slice(),guards:base.guards.slice(),touched:[]};
      if (scratch) spare=null;
      let plan;
      try {
        if (context === root || trial.get(context)) {
          const affected=remove ? routes : (yield* patterns.pickerSteps()).changed(changed,base);
          plan=yield* trial.planSteps(routes,context,base,affected,scratch);
        }
      } catch (e) {
        if (scratch) spare=scratch;
        return { error: e.message, sides: [], transfers: [], retained: [], routes: [] };
      }
      const present=plan?.present.get(id) || [];
      const result=measure ? yield* describe({parent,name,id,remove,main:analysis===root,
        trial,plan,before,present,changed}) : {selection:present};
      if (scratch) spare=scratch;
      return result;
    }
    function* describe({parent,name,id,remove,main,trial,plan,before,present,changed}) {
      const matches = (remove ? before?.plan : plan)?.matches.get(id) || [];
      const {weights}=yield* samples.clockSteps(main);
      if (remove) yield* samples.durationSteps(main);
      const transfers = new Map(),
        retained = new Map(),
        values = [];
      const presentSet = new Set(present);
      function credit(map, owner, side, ms) {
        if (!map.has(owner)) map.set(owner, [0, 0]);
        map.get(owner)[side] += ms;
      }
      const affected = remove ? new Set([...tree.nodes.keys()].filter((k) => tree.inside(k, id))) : null;
      const beforeId = (p) => before?.plan.all[before.ownerAt(p)]?.id ?? null;
      const inParent = (t, owner) => owner != null && (parent === X.ROOT2 || t.inside(owner, parent));
      const ownerOf = (p) => {
        const r=plan ? patterns.resolve(plan,p) : -1;
        if (r>=0) return plan.owners[r];
        return main ? root : null;
      };
      const amounts = [0, 0];
      const denominators=parentWeights(parent);
      const selectedPatterns = [], changedParent = [], returned = new Map();
      const touched=remove ? patterns.keys() : patterns.pickerIndex().touched(changed);
      yield;
      let visited=0;
      for (const p of touched) {
        if (!(++visited&8191)) yield;
        const previous = beforeId(p),
          next = ownerOf(p);
        const kept =
          !remove && next !== id && next && patterns.intersects(p,presentSet);
        if (!remove && next===id) selectedPatterns.push(p);
        const delta=denominators && !remove ? Number(inParent(trial,next))-Number(inParent(tree,previous)) : 0;
        if (delta) changedParent.push([p,delta]);
        if (remove && previous!==next && affected.has(previous)) {
          if (!returned.has(next)) returned.set(next,[]);
          returned.get(next).push(p);
        }
        for (let side = 0; side < 2; side++) {
          const ms = weights[side].duration[p];
          if (!ms) continue;
          if (delta) denominators[side]+=delta*ms;
          if ((!remove && next === id) || (remove && affected.has(previous))) amounts[side] += ms;
          if (kept) credit(retained, next, side, ms);
          if (previous === next || (remove ? !affected.has(previous) : next !== id)) continue;
          const other = remove ? next : previous;
          if (other || parent !== X.ROOT2) credit(transfers, other, side, ms);
        }
      }
      for (let side = 0; side < 2; side++) {
        const { recorded, total } = weights[side],
          value = amounts[side];
        const denominator=denominators ? denominators[side] : total;
        const availability = remove ? X.layout.availability(id) : null;
        const observed = remove
          ? sides[side].some((s) => availability[s.i])
          : sides[side].length && (name === V.GAP || present.some((r) => recorded[r]));
        values.push(
          observed
            ? {
                ms: value,
                unit: total ? value / total : 0,
                parent: denominator ? value/denominator : 0,
              }
            : null,
        );
      }
      const summarize = (map) =>
        [...map]
          .map(([owner, ms]) => ({
            owner,
            ms,
            label: owner
              ? owner === parent || tree.children(owner).length
                ? 'Rest of ' + label(owner)
                : label(owner)
              : 'Outside projection',
          }))
          .sort((a, b) => Math.max(...b.ms) - Math.max(...a.ms) || compare(a.label, b.label));
      const activeMatches = matches.filter((r) => routes[r].path < 0 || weights.some((s) => s.recorded[r]));
      return {
        display:displayValues({parent,id,name,main,present,changedParent,
          returned:remove ? returned : null,selectedPatterns}),
        selection: present,
        phase: remove ? label(id) : trial.label(id),
        sides: values,
        transfers: summarize(transfers),
        retained: summarize(retained),
        routes: activeMatches,
      };
    }
    // Keep only the contributions needed for a new statistic. The trial
    // plan and its per-route owner arrays can be discarded after preview.
    function displayValues({parent,id,name,main,present,changedParent,returned,selectedPatterns}) {
      const summaries=new Map();
      let observed,delta;
      return (mode,stat,owner)=>{
        const key=JSON.stringify([mode,stat,owner]);
        if (!summaries.has(key)) {
          const subset=returned ? returned.get(owner) || [] : selectedPatterns;
          const times=patternTimes(main,subset);
          if (!delta && mode==='parent' && changedParent.length) {
            delta=new Float64Array(units.length);
            const index=durations(main);
            for (const [p,factor] of changedParent) addPattern(delta,index,p,factor);
          }
          observed ||= returned ? X.layout.availability(id) : availability(present,name);
          summaries.set(key,statistics(parent,times,observed,delta,mode,stat));
        }
        return summaries.get(key);
      };
    }
    const currentValues = new Map();
    function current(parent, id, mode, stat) {
      const key=JSON.stringify([parent,id,mode,stat]);
      if (!currentValues.has(key))
        currentValues.set(key,statistics(parent,msOf(id),X.layout.availability(id),null,mode,stat));
      return currentValues.get(key);
    }
    function* suggestSteps() {
      const state = yield* suggest(root, index, reference);
      if (!state.main.children.length) return state;
      // A higher selector can own a shared name on a second recorded path.
      // Keep only phases with actual attributed time in the selected cohorts.
      const trial = new V.Tree(root,index.containment,state),
        plan = yield* trial.planSteps(routes),
        used = new Set();
      const visited=new Uint8Array(patterns.length);
      const inspect=(p,us)=>{
        if (us<=0 || visited[p]) return;
        visited[p]=1;
        const r=patterns.resolve(plan,p);
        if (r<0) return;
        for (const id of plan.ancestors.get(plan.owners[r]) || []) used.add(id);
      };
      let work=0;
      for (const side of reference) for (const {i} of side) {
        yield* durationSteps(units[i],true,inspect);
        if (used.size===plan.ancestors.size) return state;
        if ((work+=units[i].ids.length)>=32768) {work=0;yield;}
      }
      function prune(n) {
        n.children = n.children.filter((child) => used.has(child.id));
        n.children.forEach(prune);
      }
      prune(state.main);
      return state;
    }
    function* selectedSteps(parent,selected) {
      const {pickName}=yield* scopeSteps(parent);
      const roots=new Map(), picked=new Map();
      let count=0, visited=0;
      // Project the recorded paths onto the picked callers. Equal names share
      // one selector only when they land under the same retained caller.
      function collect(route,depth=0) {
        V.checkSize(count,depth);
        if (picked.has(route)) return picked.get(route);
        const name=pickName(route);
        if (!name) throw Error('The available paths changed. Reopen the picker to update the selection.');
        let p=routes[route].parent;
        while (p>=0 && !selected.has(p)) p=routes[p].parent;
        const into=p<0 ? roots : collect(p,depth+1);
        if (!into.has(name)) {
          // Check the collapsed selectors, not the number of recorded paths.
          V.checkSize(++count);
          into.set(name,{name,pick:true,children:new Map()});
        }
        const children=into.get(name).children;
        picked.set(route,children);
        return children;
      }
      for (const route of selected) {
        if (!(++visited&4095)) yield;
        collect(route);
      }
      // Recorded weights determine browsing order. New IDs use stable name order.
      function branches(nodes,depth) {
        if (!nodes.size) return [];
        V.checkSize(count,depth);
        return [...nodes.values()].sort((a,b)=>compare(a.name,b.name))
          .map(n=>({...n,children:branches(n.children,depth+1)}));
      }
      return branches(roots,parent===V.ROOT2 ? 0 : 1);
    }
    function* preparePicker(parent,showValues) {
      const prepared=yield* scopeSteps(parent);
      if (showValues) {
        // A root-only layout hasn't needed a presence index yet. Build it
        // here so the first visible timing cell never has to block on it.
        yield* index.preparePresence();
        yield* samples.durationSteps(tree.analysis.get(parent)===root);
      }
      return prepared;
    }
    return {selectedSteps,preparePicker,
      forest:(parent,side,query)=>scope(parent).forest(side,query),
      recorded:(parent,row,mode,stat)=>scope(parent).recorded(row,mode,stat),
      preview, previewSteps, current, suggestSteps, suggest:()=>X.tasks.finish(suggestSteps()) };
  };

  // Score recorded paths on each filled side before choosing a small set of splits.
  function* suggest(root, {paths, units, childrenOf}, sides) {
    if (!sides.some((s) => s.length)) throw Error('Select a dataset to suggest a layout');
    // Path IDs are contiguous. Accumulate scores without allocating an
    // object per path, or a new array for every sibling comparison.
    const scores=new Float64Array(paths.length);
    const profiles = [];
    for (const samples of sides) {
      const time=new Float64Array(paths.length), large=new Float64Array(paths.length);
      let total = 0,
        cumulative = 0;
      const durations = yield* X.rows.sortSteps(samples.map(({ i, weight }) => ({ us: units[i].L, weight })),(a,b)=>a.us-b.us);
      const slow = durations.find((d) => (cumulative += d.weight) >= 0.9)?.us ?? 0;
      let work=0;
      for (const { i, weight } of samples) {
        const u = units[i];
        total += u.L * weight;
        for (let k = 0; k < u.ids.length; k++) {
          if (!(++work&65535)) yield;
          const us = u.mainUs[k];
          if (!us) continue;
          const id = u.ids[k];
          const share = us / u.L;
          time[id] += us * weight;
          if (u.L >= slow) scores[id]=Math.max(scores[id],share*.32);
          // A large share in at least half of the observations indicates a large median.
          if (share >= 0.08) large[id] += weight;
        }
      }
      if (total>0) for (let id=0;id<time.length;id++) {
        if (id && !(id&65535)) yield;
        scores[id]=Math.max(scores[id],time[id]/total,large[id]>=.5 ? .1 : 0);
      }
      profiles.push({time,total});
    }
    const rootPath = paths.find((p) => p.parent < 0 && p.name === root);
    const budget = 22;
    if (sides.every(side=>side.length)) {
      const [left,right]=profiles, scale=Math.max(left.total,right.total,1);
      const delta=Math.max(scale*.01,Math.abs(right.total-left.total));
      for (let id=0;id<scores.length;id++) {
        if (id && !(id&65535)) yield;
        const change=Math.abs(right.time[id]-left.time[id]);
        if (change>=scale*.005)
          scores[id]=Math.max(scores[id],change/scale,.1*change/delta);
      }
    }
    const rank=(a,b)=>scores[b]-scores[a] || compare(paths[a].name,paths[b].name);
    function split(path, top) {
      // Step through wrappers which contain almost the entire parent.
      let base = path;
      while (true) {
        const kids = childrenOf(base.id);
        const children = kids.filter(k=>scores[k]>=.025 && paths[k].name!==root);
        // A flat trace can have thousands of short calls and no single
        // standout. Give both sides space even when all scores tie.
        if (top && !children.length) {
          const picked=new Set();
          for (const {time} of profiles) {
            const measured=kids.filter(k=>time[k]>0 && paths[k].name!==root);
            for (const k of X.rows.ordered(measured,rank).slice(0,3)) picked.add(k);
          }
          const rest=kids.filter(k=>scores[k]>0 && paths[k].name!==root && !picked.has(k));
          return [...picked,...X.rows.ordered(rest,rank).slice(0,6-picked.size)].sort(rank);
        }
        if (
          !top &&
          children.length === 1 &&
          profiles.every((p) => {
            const parent = p.time[base.id];
            return !parent || p.time[children[0]] >= 0.95 * parent;
          })
        ) {
          base = paths[children[0]];
          continue;
        }
        return X.rows.ordered(children,rank).slice(0,6);
      }
    }
    const main = { id: root, span: root, open: true, children: [] };
    const pending = [{ path: rootPath, node: main, chain: [root], depth: 0 }];
    let count = 0;
    while (pending.length && count < budget) {
      pending.sort((a, b) => scores[b.path.id] - scores[a.path.id] || compare(a.node.id, b.node.id));
      const { path, node, chain, depth } = pending.shift();
      if (depth === 4) continue;
      for (const k of split(path, depth === 0)) {
        const name = paths[k].name;
        if (chain.includes(name) || count === budget) continue;
        const names = [...chain, name];
        const recorded = [];
        for (let at = k; at >= 0; at = paths[at].parent) recorded.push(paths[at].name);
        let id = 'suggest:' + JSON.stringify(recorded.reverse());
        if (id === root) id = 'suggest:' + id;
        const child = { id, span: name, open: true, children: [] };
        node.children.push(child);
        count++;
        pending.push({ path: paths[k], node: child, chain: names, depth: depth + 1 });
      }
    }
    return { v: 7, unit: root, main, projections: [] };
  }
})();
