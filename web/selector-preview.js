// Flat, all-name previews for report scripts. The interactive picker
// evaluates only the rows it displays and can also add whole branches.
(function () {
  'use strict';
  const X = window.TX, V = window.ViolinTree, ROOT2 = X.ROOT2;
  X.selectorPreview = function (index) {
    const {paths, routes, units, patterns, variants, routesByName, pickerIndex, eachDuration} = index;
    // A trace and its weights outlive any number of edits. Only the result
    // for a particular allocation depends on the configured tree.
    const previewWeights = new Map(), previewSums = new Map(), previews = new WeakMap();
    function build(tree, plans, parent) {
      const main = tree.analysis.get(parent) === tree.unit,
        analysis = tree.analysis.get(parent),
        current = plans.get(analysis);
      let scope = parent;
      while (tree.get(scope)?.group !== undefined) scope = tree.parents.get(scope);
      const reachableNames = new Set(), reachable = new Uint8Array(routes.length);
      const inScope = new Set([...tree.nodes.keys()].filter(id => tree.inside(id, scope)));
      for (const r of routes) {
        if (main && r.independent) continue;
        if (scope === ROOT2) {
          reachableNames.add(r.name);
          continue;
        }
        reachable[r.id] = inScope.has(current?.owners[r.id]) || (r.parent >= 0 && reachable[r.parent]);
        if (reachable[r.id]) reachableNames.add(r.name);
      }
      const existing = new Set(
        parent === ROOT2
          ? []
          : tree
              .children(parent)
              .filter((n) => n.span)
              .map((n) => n.span),
      );
      if (!previewWeights.has(main)) {
        const weights = new Float64Array(patterns.length);
        for (const u of units) eachDuration(u,main,(p,us)=>{weights[p]+=us;});
        previewWeights.set(main, weights);
      }
      const weights = previewWeights.get(main),
        rows = [];
      // Independent single-name projections and an empty unit tree need no trial layout per name.
      // Sum each name once per interval pattern, preserving union semantics through recursion/overlap.
      const simple = parent === ROOT2 || (parent === tree.unit && !tree.get(parent).children.length);
      if (simple && !previewSums.has(main)) previewSums.set(main,patterns.byName(weights));
      const unitTotal = units.reduce((s,u)=>s+u.L,0);
      const ownerOf=(plan,p)=>{
        const r=patterns.resolve(plan,p);
        return r>=0 ? plan.owners[r] : main ? tree.unit : null;
      };
      const baseOwners = !simple ? Array.from(patterns.keys(),p=>ownerOf(current,p)) : null;
      // Refining this scope's remainder does not take time from another phase.
      // Hidden and collapsed selectors still own time, just like visible ones.
      const remainingOwners = new Set();
      for (let id = parent; id && id !== ROOT2; id = tree.parents.get(id)) remainingOwners.add(id);
      const parentNodes = new Set([...tree.nodes.keys()].filter(id => tree.inside(id, parent)));
      const inParent = owner=>parentNodes.has(owner);
      const baseTotal = !simple ? baseOwners.reduce((sum,owner,p)=>sum+(inParent(owner)?weights[p]:0),0) : 0;
      // Reuse one isolated trial tree. Each preview changes only its new leaf's name.
      const trial = simple ? null : new V.Tree(tree.unit, paths, tree.state);
      const scratch = simple ? null : {owners:current.owners.slice(),selected:current.selected.slice(),guards:current.guards.slice(),touched:[]};
      // The flat, all-name preview is also used by report scripts. When
      // hundreds of thousands of names occur on just one terminal path,
      // their addition cannot reassign descendants or change another base.
      // Many such selectors can be evaluated against the same plan.
      const topGroup=tree.get(parent)?.group!==undefined && tree.parents.get(parent)===tree.unit;
      let direct=!simple && main && !variants.length && (parent===tree.unit || topGroup);
      let bases;
      if (direct && topGroup) {
        bases=[...tree.bases(parent)];
        trial.captureScope(parent);
        const captured=trial.bases(parent);
        direct=bases.length===captured.size && bases.every(name=>captured.has(name));
      }
      const configured=direct && new Set(current.all.flatMap(n=>n.span ? n.sources || [n.span] : []));
      function terminal(name) {
        const ids=routesByName.get(name);
        if (ids.length!==1 || configured.has(name)) return;
        const r=routes[ids[0]];
        if (r.path<0 || r.independent || paths[r.path].kids.length) return;
        // A new group base can enter from outside the group. A descendant
        // of a base must already be inside it. All existing bases are stable.
        const enters=!topGroup || inParent(current.owners[r.id]) || !bases.some(base=>tree.contains.has(base,name));
        let sum=0,total=baseTotal,counted=false;
        if (enters) for (const p of pickerIndex().matching([r])) {
          if (!weights[p]) continue;
          if (patterns.find(p,id=>id===r.id || current.selected[id])!==r.id) continue;
          const previous=baseOwners[p];
          sum+=weights[p];
          if (!inParent(previous)) total+=weights[p];
          if (previous && !remainingOwners.has(previous)) counted=true;
        }
        return {sum,total,counted};
      }
      let previewId;
      for (const name of reachableNames) {
        if (existing.has(name) || name === tree.get(parent)?.span) continue;
        if (simple) {
          const sum=previewSums.get(main).get(name)||0;
          const source=tree.get(scope)?.span;
          if (sum || (source && tree.contains.has(source,name)))
            rows.push({id:V.pick(name),label:name===V.GAP?'Not covered by spans':name,share:unitTotal ? sum/unitTotal : 0,counted:false});
          continue;
        }
        const quick=direct && terminal(name);
        if (quick) {
          const {sum,total,counted}=quick, source=tree.get(scope)?.span;
          if (sum || (source && tree.contains.has(source,name)))
            rows.push({id:V.pick(name),label:name,share:total ? sum/total : 0,counted});
          continue;
        }
        if (previewId) { trial.get(previewId).span = name; trial.refresh(); trial.captureScope(parent); }
        else previewId = trial.create(name, parent);
        const id = previewId, context = analysis;
        let plan;
        const changedNames=new Set([name]);
        // Only membership changes to existing group bases affect selectors outside the new name's subtree.
        for(let g=parent;tree.get(g)?.group!==undefined;g=tree.parents.get(g)) {
          const before=tree.bases(g),after=trial.bases(g);
          for(const n of before)if(!after.has(n))changedNames.add(n);
          for(const n of after)if(!before.has(n))changedNames.add(n);
        }
        const picker=pickerIndex(), touched=picker.touched(changedNames);
        try {
          plan = trial.plan(routes, context, current, picker.changed(changedNames,current), scratch);
        } catch (_) {
          continue;
        }
        let sum = 0,
          total = baseTotal,
          counted = false;
        for (const pattern of touched)
          if (weights[pattern]) {
            const owner=ownerOf(plan,pattern);
            const previous=baseOwners[pattern];
            if (previous && previous !== owner && !remainingOwners.has(previous)) counted = true;
            if (owner === id) sum += weights[pattern];
            if(inParent(baseOwners[pattern]))total-=weights[pattern];
            if(owner===id||inParent(owner))total+=weights[pattern];
          }
        const source = tree.get(scope)?.span;
        if (!sum && !(source && tree.contains.has(source,name))) continue;
        rows.push({
          id: V.pick(name),
          label: name === V.GAP ? 'Not covered by spans' : name,
          share: total ? sum / total : 0,
          counted,
        });
      }
      rows.sort((a, b) => a.counted - b.counted || b.share - a.share || a.label.localeCompare(b.label));
      return rows;
    }
    return function candidates(tree, plans, parent, query = '') {
      if (parent !== ROOT2 && !tree.get(parent)) return [];
      if (!previews.has(plans)) previews.set(plans, new Map());
      const rows = previews.get(plans);
      if (!rows.has(parent)) rows.set(parent, build(tree, plans, parent));
      const q = query.trim().toLowerCase();
      return rows.get(parent).filter(r => r.label.toLowerCase().includes(q));
    };
  };
})();
