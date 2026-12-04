// Preview edits with the same occurrence ownership rules as a committed layout.
(function () {
  'use strict';
  const X = window.TX,
    V = window.ViolinTree;
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  X.phaseAuthoring = function ({
    tree,
    units,
    paths,
    routes,
    patterns,
    plans,
    analysisCache,
    selects,
    occurrenceRoute,
    pickerIndex,
    msOf,
    root,
    pathKey,
    label,
  }) {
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
    const hasFill = X.sideNames('left') || X.sideNames('right');
    const reference = hasFill
      ? sides
      : [querySamples(X.comparison.align(X.comparison.byQuery(X.allInView()), X.comparison.byQuery([])).groups, 0), []];
    const weights = new Map(),
      previews = new Map(),
      forests = new Map();
    function sideWeights(main) {
      if (!weights.has(main))
        weights.set(
          main,
          reference.map((samples) => {
            const duration = new Float64Array(patterns.length),
              recorded = new Uint8Array(routes.length);
            let total = 0;
            for (const { i, weight } of samples) {
              const u = units[i],
                slices = main ? u.slices : u.projectionSlices;
              for (let j = 0; j < slices.length; j += 3)
                duration[slices[j + 2]] += ((slices[j + 1] - slices[j]) * weight) / 1000;
              for (const r of u.rowRoute) recorded[r] = 1;
              total += (u.L * weight) / 1000;
            }
            return { duration, recorded, total };
          }),
        );
      return weights.get(main);
    }
    const sideUnits=sides.map(samples=>samples.map(s=>s.i));
    let unitsByRoute;
    function availability(present,name) {
      if (!unitsByRoute) {
        unitsByRoute=new Map();
        for (const side of sideUnits) for (const i of side)
          for (const r of new Set(units[i].rowRoute)) {
            if (!unitsByRoute.has(r)) unitsByRoute.set(r,[]);
            unitsByRoute.get(r).push(i);
          }
      }
      const observed=new Uint8Array(units.length);
      if (name===V.GAP) return observed.fill(1);
      for (const r of present) for (const i of unitsByRoute.get(r) || []) observed[i]=1;
      return observed;
    }
    const byPattern = new Map();
    function durations(main) {
      if (byPattern.has(main)) return byPattern.get(main);
      const index = new Map();
      for (const samples of sides) for (const {i} of samples) {
        const unit = units[i], slices = main ? unit.slices : unit.projectionSlices;
        const sums = new Map();
        for (let j=0; j<slices.length; j+=3) {
          const p=slices[j+2];
          sums.set(p,(sums.get(p)||0)+slices[j+1]-slices[j]);
        }
        for (const [p,us] of sums) {
          if (!index.has(p)) index.set(p,[]);
          index.get(p).push(i,us/1000);
        }
      }
      byPattern.set(main,index);
      return index;
    }
    function addPattern(times, index, pattern, factor=1) {
      const entries=index.get(pattern) || [];
      for (let k=0;k<entries.length;k+=2) times[entries[k]]+=entries[k+1]*factor;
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
    function scope(parent) {
      if (forests.has(parent)) return forests.get(parent);
      const projection = parent === X.ROOT2;
      const plan = plans.get(tree.analysis.get(parent));
      const group = tree.get(parent)?.group !== undefined;
      const anchors = new Set(plan?.present.get(parent) || []);
      if (group) {
        const bases = tree.bases(parent);
        for (const member of tree.frontier(parent))
          for (const r of plan.present.get(member.id) || [])
            if (bases.has(routes[r].name)) anchors.add(r);
      }
      const main = tree.analysis.get(parent) === 'main';
      const configuredNames=new Set((plan?.all || []).flatMap(n=>n.span ? n.sources || [n.span] : []));
      const existing = new Map();
      for (const child of tree.children(parent))
        if (child.span) for (const source of child.sources || [child.span]) existing.set(source,child.id);
      const entries = new Map(),
        roots = [];
      const seen = sideWeights(main);
      for (const route of routes) {
        if (main && route.independent) continue;
        if (route.path >= 0 && !seen.some((s) => s.recorded[route.id])) continue;
        const container = entries.get(route.parent);
        const atAnchor=group && anchors.has(route.id);
        if (!container && !atAnchor && !anchors.has(route.parent) && !(projection && route.parent < 0)) continue;
        const name = route.name;
        const row = {
          route: route.id,
          name,
          label: name === V.GAP ? 'Not covered by spans' : name,
          configuredName: configuredNames.has(name),
          existingId: existing.get(name),
          addedId: existing.get(name) ?? (plan?.selected[route.id] ? plan.owners[route.id] : null),
          anchor: anchors.has(route.id) ? route.id : container?.anchor ?? route.parent,
          patterns: [],
          weights: [0,0],
          pick: atAnchor || existing.has(name) || tree.get(parent)?.span === name ? null : V.pick(name),
          children: [],
        };
        entries.set(route.id, row);
        (container?.children || roots).push(row);
      }
      // A recorded route contributes once per interval, even when two instances overlap.
      // A projection may outlive its parent. Only their intersection belongs in this column.
      const scopePatterns=[];
      for (let p=0;p<patterns.length;p++) {
        const left=seen[0].duration[p], right=seen[1].duration[p];
        if (!left && !right) continue;
        const active=new Set(patterns[p].map(occurrenceRoute));
        let inScope=false;
        for (const r of active) {
          if (anchors.has(r)) inScope=true;
          const row=entries.get(r);
          if (!row || (!projection && !active.has(row.anchor))) continue;
          row.patterns.push(p);
          row.weights[0]+=left;
          row.weights[1]+=right;
        }
        if (inScope) scopePatterns.push(p);
      }
      let scopeTimes;
      const values=new Map();
      function recorded(row,mode,stat) {
        const key=JSON.stringify([row.route,mode,stat]);
        if (!values.has(key)) {
          if (mode==='parent' && !projection) scopeTimes ||= patternTimes(main,scopePatterns);
          values.set(key,statistics(parent,patternTimes(main,row.patterns),availability([row.route],row.name),
            null,mode,stat,scopeTimes));
        }
        return values.get(key);
      }
      if (group) {
        // Adding a name can change the base of a union. Keep the whole selection
        // inside the group's recorded branches, including other uses of that name.
        const outside = new Set(routes.filter(r => !entries.has(r.id) && !anchors.has(r.id) &&
          (!main || !r.independent) && seen.some(s => s.recorded[r.id])).map(r => r.name));
        const eligible=new Map();
        function fits(row) {
          if (!row.pick || !outside.has(row.name)) return true;
          if (!eligible.has(row.name)) {
            const candidate=preview(parent,row.name);
            eligible.set(row.name,!candidate.error && candidate.selection.every(r=>entries.has(r)));
          }
          return eligible.get(row.name);
        }
        function scoped(rows) {
          return rows.flatMap(row => {
            row.children = scoped(row.children);
            if (fits(row)) return [row];
            row.pick=null;
            return row.children.length || row.addedId ? [row] : [];
          });
        }
        roots.splice(0, roots.length, ...scoped(roots));
      }
      // Validate selectors against the shared layout above. Browsing only changes the
      // visible routes and their order. A recorded zero still contributes a row.
      const views=new Map();
      function forest(side) {
        if (!views.has(side)) {
          const weight=row=>side==null ? row.weights[0]+row.weights[1] : row.weights[side];
          function visible(row) {
            if (side==null) return true;
            const route=routes[row.route];
            return seen[side].recorded[route.path<0 ? route.parent : route.id];
          }
          function branch(children) {
            return children.filter(visible).sort((a,b)=>weight(b)-weight(a) || compare(a.label,b.label) ||
              compare(pathKey(routes[a.route].path),pathKey(routes[b.route].path)) ||
              Number(routes[a.route].independent)-Number(routes[b.route].independent))
              .map(row=>({...row,children:branch(row.children)}));
          }
          views.set(side,branch(roots));
        }
        return views.get(side);
      }
      // "Covered" means that a phase has already claimed this time inside the
      // picker scope. Time still owned by the scope or its ancestors is available.
      // Part 0 is free. Part 1 is claimed without a unique color. The rest
      // refer to the layout palette, so a folded phase keeps its family.
      let owners,claims;
      function ownership(row,side) {
        if (!owners) {
          const analyses=projection ? [...analysisCache].filter(([id])=>id!=='main').map(([,a])=>a)
            : [analysisCache.get(tree.analysis.get(parent))];
          const ancestors=new Set(plan?.ancestors.get(parent));
          owners=new Uint8Array(patterns.length);
          claims=new Array(patterns.length);
          for (const analysis of analyses) {
            const parts=analysis.plan.all.map(n=>ancestors.has(n.id) ? 0 :
              V.phaseHues.indexOf(X.layout.familyOf(n.id))+2);
            analysis.ownedPatterns.forEach((owner,p)=>{
              const part=parts[owner];
              if (!part) return;
              owners[p]=owners[p] && owners[p]!==part ? 1 : part;
              const id=analysis.plan.all[owner].id;
              claims[p]=claims[p]===undefined || claims[p]===id ? id : null;
            });
          }
        }
        const mix=new Map(), byPhase=new Map();
        for (const p of row.patterns) {
          const owner=owners[p], time=seen[side].duration[p];
          mix.set(owner,(mix.get(owner)||0)+time);
          if (owner && time) byPhase.set(claims[p],(byPhase.get(claims[p])||0)+time);
        }
        const detail=[...byPhase].sort((a,b)=>b[1]-a[1]).slice(0,4)
          .map(([id,time])=>(id===null?'Shared phases':label(id))+' · '+X.fmtPct(time/row.weights[side])).join('\n');
        return {mix,detail};
      }
      const result = {forest,recorded,ownership};
      forests.set(parent, result);
      return result;
    }
    function preview(parent, name, remove = false) {
      const key = JSON.stringify([parent, name, remove]);
      if (previews.has(key)) return previews.get(key);
      const trial = new V.Tree(root, paths, tree.state);
      const analysis = tree.analysis.get(remove ? name : parent);
      const before = analysisCache.get(analysis);
      const main = analysis === 'main';
      let id;
      if (remove) {
        id = name;
        trial.remove(id);
      } else id = trial.create(name, parent);
      const context = parent === X.ROOT2 && !remove ? id : analysis;
      const changed = new Set(remove ? [] : [name]);
      if (remove)
        for (const n of tree.nodes.values()) {
          if (tree.inside(n.id, id) && n.span) for (const source of n.sources || [n.span]) changed.add(source);
        }
      for (let g = parent; tree.get(g)?.group !== undefined; g = tree.parents.get(g)) {
        const old = tree.bases(g),
          updated = trial.bases(g);
        for (const source of old) if (!updated.has(source)) changed.add(source);
        for (const source of updated) if (!old.has(source)) changed.add(source);
      }
      const index = pickerIndex();
      let plan;
      try {
        if (context === 'main' || trial.get(context))
          plan = remove
            ? trial.plan(routes, context)
            : trial.plan(routes, context, before?.plan, index.changed(changed));
      } catch (e) {
        const result={ error: e.message, sides: [], transfers: [], retained: [], routes: [], paths: [] };
        previews.set(key,result);
        return result;
      }
      const present = plan?.present.get(id) || [],
        matches = (remove ? before?.plan : plan)?.matches.get(id) || [];
      const transfers = new Map(),
        retained = new Map(),
        values = [],
        weights = sideWeights(main);
      const presentSet = new Set(present);
      function credit(map, owner, side, ms) {
        if (!map.has(owner)) map.set(owner, [0, 0]);
        map.get(owner)[side] += ms;
      }
      const affected = remove ? new Set([...tree.nodes.keys()].filter((k) => tree.inside(k, id))) : null;
      const beforeId = (p) => before?.plan.all[before.ownedPatterns[p]]?.id ?? null;
      const inParent = (t, owner) => owner != null && (parent === X.ROOT2 || t.inside(owner, parent));
      const ownerOf = (entries) => {
        if (plan) for (const entry of entries) if (selects(plan, entry)) return plan.owners[occurrenceRoute(entry)];
        return main ? root : null;
      };
      const amounts = [0, 0],
        counted = [false, false];
      const parentMs = parent === X.ROOT2 ? null : msOf(parent);
      const denominators = sides.map((samples) =>
        parentMs ? samples.reduce((sum, s) => sum + parentMs[s.i] * s.weight, 0) : 0,
      );
      const selectedPatterns = [], changedParent = [], transferPatterns = new Map(), retainedPatterns = new Map();
      function remember(map,owner,p) {
        if (!map.has(owner)) map.set(owner,[]);
        map.get(owner).push(p);
      }
      for (const p of remove ? patterns.keys() : index.touched(changed)) {
        const previous = beforeId(p),
          next = ownerOf(patterns[p]);
        const kept =
          !remove && next !== id && next && patterns[p].some((entry) => presentSet.has(occurrenceRoute(entry)));
        if ((!remove && next===id) || (remove && affected.has(previous))) selectedPatterns.push(p);
        if (parentMs && !remove) {
          const delta=Number(inParent(trial,next))-Number(inParent(tree,previous));
          if (delta) changedParent.push([p,delta]);
        }
        if (kept) remember(retainedPatterns,next,p);
        if (previous!==next && (remove ? affected.has(previous) : next===id))
          remember(transferPatterns,remove ? next : previous,p);
        for (let side = 0; side < 2; side++) {
          const ms = weights[side].duration[p];
          if (!ms) continue;
          if (parentMs && !remove)
            denominators[side] += (Number(inParent(trial, next)) - Number(inParent(tree, previous))) * ms;
          if ((!remove && next === id) || (remove && affected.has(previous))) amounts[side] += ms;
          if (kept) credit(retained, next, side, ms);
          if (previous === next || (remove ? !affected.has(previous) : next !== id)) continue;
          const other = remove ? next : previous;
          if (other || parent !== X.ROOT2) credit(transfers, other, side, ms);
          if (other && other !== parent && !tree.inside(parent, other)) counted[side] = true;
        }
      }
      for (let side = 0; side < 2; side++) {
        const { recorded, total } = weights[side],
          value = amounts[side];
        const availability = remove ? X.layout.availability(id) : null;
        const observed = remove
          ? sides[side].some((s) => availability[s.i])
          : sides[side].length && (name === V.GAP || present.some((r) => recorded[r]));
        values.push(
          observed
            ? {
                ms: value,
                unit: total ? value / total : 0,
                parent: (parent === X.ROOT2 ? total : denominators[side])
                  ? value / (parent === X.ROOT2 ? total : denominators[side])
                  : 0,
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
      const summaries = new Map();
      let observed, delta;
      const result = {
        display(mode,stat,kind='candidate',owner=null) {
          const key=JSON.stringify([kind,owner,mode,stat]);
          if (!summaries.has(key)) {
            const subset=kind==='candidate' ? selectedPatterns :
              (kind==='retained' ? retainedPatterns : transferPatterns).get(owner) || [];
            const times=patternTimes(main,subset);
            if (!delta && mode==='parent' && changedParent.length) {
              delta=new Float64Array(units.length);
              const index=durations(main);
              for(const [p,factor] of changedParent) addPattern(delta,index,p,factor);
            }
            observed ||= remove ? X.layout.availability(id) : availability(present,name);
            summaries.set(key,statistics(parent,times,observed,delta,mode,stat));
          }
          return summaries.get(key);
        },
        selection: present,
        removing: remove,
        phase: remove ? label(id) : trial.label(id),
        active: sides.map((s) => s.length > 0),
        sides: values,
        transfers: summarize(transfers),
        retained: summarize(retained),
        counted: counted.some(Boolean),
        routes: activeMatches,
        paths: activeMatches.map((r) =>
          routes[r].path < 0 ? 'Not covered by spans' : pathKey(routes[r].path).split('\u0001').join(' › '),
        ),
      };
      previews.set(key, result);
      return result;
    }
    const currentValues = new Map();
    function current(parent, id, mode, stat) {
      const key=JSON.stringify([parent,id,mode,stat]);
      if (!currentValues.has(key))
        currentValues.set(key,statistics(parent,msOf(id),X.layout.availability(id),null,mode,stat));
      return currentValues.get(key);
    }
    function suggestedLayout() {
      const state = suggest(root, paths, units, reference);
      // A higher selector can own a shared name on a second recorded path.
      // Keep only phases with actual attributed time in the selected cohorts.
      const trial = new V.Tree(root, paths, state),
        plan = trial.plan(routes),
        used = new Set();
      const selected = sideWeights(true);
      for (let p = 0; p < patterns.length; p++) {
        if (!selected.some((side) => side.duration[p] > 0)) continue;
        const entry = patterns[p].find((e) => selects(plan, e));
        if (entry === undefined) continue;
        for (const id of plan.ancestors.get(plan.owners[occurrenceRoute(entry)]) || []) used.add(id);
      }
      function prune(n) {
        n.children = n.children.filter((child) => used.has(child.id));
        n.children.forEach(prune);
      }
      prune(state.main);
      return state;
    }
    function selectedBranches(parent,selected) {
      const roots=new Map();
      let found=0;
      // Project the recorded paths onto the picked callers. Equal names share
      // one selector only when they land under the same retained caller.
      function collect(rows,into) {
        for (const row of rows) {
          let children=into;
          if (selected.has(row.route) && row.pick) {
            found++;
            if (!into.has(row.name)) into.set(row.name,{name:row.name,pick:row.pick,children:new Map()});
            children=into.get(row.name).children;
          }
          collect(row.children,children);
        }
      }
      collect(scope(parent).forest(null),roots);
      if (found!==selected.size) throw Error('The available paths changed. Reopen the picker to update the selection.');
      // Recorded weights determine browsing order. New IDs use stable name order.
      const branches=nodes=>[...nodes.values()].sort((a,b)=>compare(a.name,b.name))
        .map(n=>({...n,children:branches(n.children)}));
      return branches(roots);
    }
    return { selectedBranches, ownership:(parent,row,side)=>scope(parent).ownership(row,side), forest:(parent,side)=>scope(parent).forest(side), recorded:(parent,row,mode,stat)=>scope(parent).recorded(row,mode,stat),
      preview, current, suggest: suggestedLayout };
  };

  // Score recorded paths on each filled side before choosing a small set of splits.
  function suggest(root, paths, units, sides) {
    if (!sides.some((s) => s.length)) throw Error('Select a dataset to suggest a layout');
    const profiles = sides.map((samples) => {
      const stats = new Map();
      let total = 0,
        cumulative = 0;
      const durations = samples.map(({ i, weight }) => ({ us: units[i].L, weight })).sort((a, b) => a.us - b.us);
      const slow = durations.find((d) => (cumulative += d.weight) >= 0.9)?.us ?? 0;
      for (const { i, weight } of samples) {
        const u = units[i];
        total += u.L * weight;
        for (let k = 0; k < u.ids.length; k++) {
          let us = 0;
          for (let j = u.mainOff[k]; j < u.mainOff[k + 1]; j++) us += u.mainB[j] - u.mainA[j];
          if (!us) continue;
          const id = u.ids[k];
          if (!stats.has(id)) stats.set(id, { time: 0, peak: 0, large: 0 });
          const s = stats.get(id),
            share = us / u.L;
          s.time += us * weight;
          if (u.L >= slow) s.peak = Math.max(s.peak, share);
          // A large share in at least half of the observations indicates a large median.
          if (share >= 0.08) s.large += weight;
        }
      }
      return { stats, total };
    });
    const rootPath = paths.find((p) => p.parent < 0 && p.name === root);
    const budget = 22,
      scores = new Map();
    function score(id) {
      if (scores.has(id)) return scores.get(id);
      const time = profiles.map((p) => p.stats.get(id)?.time || 0);
      const scale = Math.max(...profiles.map((p) => p.total), 1);
      const change = Math.abs(time[1] - time[0]);
      let value = 0;
      if (sides.every((side) => side.length) && change >= scale * 0.005) {
        const totalChange = Math.abs(profiles[1].total - profiles[0].total);
        value = Math.max(change / scale, (0.1 * change) / Math.max(scale * 0.01, totalChange));
      }
      for (const profile of profiles) {
        const s = profile.stats.get(id);
        if (s) value = Math.max(value, s.time / profile.total, s.peak * 0.32, s.large >= 0.5 ? 0.1 : 0);
      }
      scores.set(id, value);
      return value;
    }
    function split(path, top) {
      // Step through wrappers which contain almost the entire parent.
      let base = path;
      while (true) {
        const children = base.kids
          .filter((k) => score(k) >= 0.025 && paths[k].name !== root)
          .sort((a, b) => score(b) - score(a) || compare(paths[a].name, paths[b].name));
        if (
          !top &&
          children.length === 1 &&
          profiles.every((p) => {
            const parent = p.stats.get(base.id)?.time || 0;
            return !parent || (p.stats.get(children[0])?.time || 0) >= 0.95 * parent;
          })
        ) {
          base = paths[children[0]];
          continue;
        }
        return children.slice(0, 6);
      }
    }
    const main = { id: root, span: root, open: true, children: [] };
    const pending = [{ path: rootPath, node: main, chain: [root], depth: 0 }];
    let count = 0;
    while (pending.length && count < budget) {
      pending.sort((a, b) => score(b.path.id) - score(a.path.id) || compare(a.node.id, b.node.id));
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
