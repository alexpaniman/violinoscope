// What-if timing is read-only. Factors change elapsed time on the original
// clock. They never reassign intervals, alter trace statistics or edit a tree.
(function () {
  'use strict';
  const {isRest} = window.ViolinTree;

  // Each pattern has one main owner and at most one owner per projection.
  // Store only matches in the latter list. A complemented slot means that
  // an independent flow won the pattern and its time stays fixed.
  function* ownership(analyses, root, slot, count) {
    const main = analyses.get(root), map = a => a.plan.all.map(n => slot.get(n.id));
    const owner = new Int32Array(count), primary = map(main);
    for (let p=0; p<count; p++) {
      if (p && !(p&65535)) yield;
      owner[p] = primary[main.ownedPatterns[p]];
    }
    const offsets = new Uint32Array(count+1);
    for (const [id,a] of analyses) if (id !== root) {
      a.eachOwner((k,p) => { if (k >= 0) offsets[p+1]++; });
      yield;
    }
    for (let p=0; p<count; p++) offsets[p+1] += offsets[p];
    const other = new Int32Array(offsets[count]), cursor = offsets.slice();
    for (const [id,a] of analyses) if (id !== root) {
      const slots = map(a);
      a.eachOwner((k,p) => {
        if (k >= 0) other[cursor[p]++] = a.independentAt(p) ? ~slots[k] : slots[k];
      });
      yield;
    }
    return {owner, offsets, other};
  }

  window.ViolinScenario = function ({tree, index, analyses, independent, columns}) {
    const {units, patterns, routes, jointSteps} = index;
    function entries(fs) {
      return [...fs].filter(([id, f]) =>
        tree.nodes.has(id) && Number.isFinite(f) && f >= 0 && f !== 1 && !independent(id));
    }
    function scenarioKey(fs) {
      const pairs = entries(fs);
      // Imported IDs may contain punctuation, including commas and equals signs.
      return pairs.length ? JSON.stringify(pairs.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)) : '';
    }

    let cached, allocation;
    function* projectSteps(fs) {
      const key = scenarioKey(fs);
      if (cached?.key === key) return cached.value;
      const active = new Map(entries(fs));
      // The tree is in parent-first order. Map allocation IDs to this order
      // explicitly because a reorder may reuse an earlier measurement plan.
      const ids = [...tree.nodes.keys()], slot = new Map(ids.map((id,k) => [id,k]));
      const parents = Int32Array.from(ids, id => slot.get(tree.parents.get(id)) ?? -1);
      const effective = new Float64Array(ids.length);
      for (let k=0; k<ids.length; k++)
        effective[k] = (active.get(ids[k]) ?? 1) * (parents[k] < 0 ? 1 : effective[parents[k]]);
      allocation ||= yield* ownership(analyses, tree.unit, slot, patterns.length);
      const {owner, offsets, other} = allocation;
      const projection = new Float64Array(patterns.length).fill(1);
      for (let p=0; p<patterns.length; p++) {
        if (p && !(p&65535)) yield;
        for (let k=offsets[p]; k<offsets[p+1]; k++) if (other[k] >= 0) projection[p] *= effective[other[k]];
      }
      const weight = (p,q) => effective[owner[p]] * projection[q];

      const targets = columns.map(c => isRest(c.id) ? ~slot.get(c.id.slice(6)) : slot.get(c.id));
      const total = new Float64Array(units.length), col = new Float64Array(units.length * columns.length);
      const own = new Float64Array(ids.length), inclusive = new Float64Array(ids.length);
      // Multiply once per intersecting interval, then roll exclusive times up
      // the tree. Independent work and raw tails outside the unit keep their
      // measured durations even if they overlap work whose factor is zero.
      function accumulate(p,q,us) {
        const duration = p < 0 ? us : us * weight(p,q);
        if (p >= 0) own[owner[p]] += duration;
        for (let j=offsets[q]; j<offsets[q+1]; j++) {
          const k = other[j];
          if (k < 0) own[~k] += us;
          else own[k] += duration;
        }
      }
      let work=0;
      for (let i=0; i<units.length; i++) {
        own.fill(0);
        yield* jointSteps(units[i], accumulate);
        inclusive.set(own);
        for (let k=ids.length-1; k>0; k--) if (parents[k] >= 0) inclusive[parents[k]] += inclusive[k];
        total[i] = inclusive[0] / 1000;
        for (let k=0; k<targets.length; k++) {
          const target = targets[k];
          col[i * targets.length + k] = (target < 0 ? own[~target] : inclusive[target]) / 1000;
        }
        if ((work+=units[i].ids.length+ids.length)>=65536) {work=0;yield;}
      }
      const value = {total, col, weight};
      cached = {key, value};
      return value;
    }

    // Composition bands can show unconfigured descendants of an owner.
    // Their structure is independent of factors and the selected time range.
    function* composition() {
      const {plan:main, ownedPatterns} = analyses.get(tree.unit);
      // A graph can have a million implicit descendants and just a few
      // named columns. Only columns have IDs. Each route adds at most
      // one label, and no per-path object or child array is needed.
      const ids=[], labels=[], positions=new Map();
      const parent=new Int32Array(tree.nodes.size+routes.length+1);
      for (const [id] of tree.nodes) if (tree.analysis.get(id) === tree.unit) {
        const at=labels.length;
        positions.set(id,at);
        ids.push(id);
        labels.push(tree.label(id));
        parent[at]=positions.get(tree.parents.get(id)) ?? -1;
      }
      const detail=new Int32Array(routes.length).fill(-1), chain=[];
      function recorded(r) {
        if (detail[r]>=0) return detail[r];
        const owner=main.owners[r];
        let k=positions.get(owner);
        while (r>=0 && main.owners[r]===owner && !main.selected[r] && routes[r].path>=0) {
          if (detail[r]>=0) {k=detail[r];break;}
          chain.push(r);
          r=routes[r].parent;
        }
        while (chain.length) {
          const route=chain.pop();
          parent[labels.length]=k;
          k=detail[route]=labels.length;
          labels.push(routes[route].name);
        }
        return k;
      }
      const patternOwn=new Uint32Array(patterns.length);
      let p=0;
      for (const r of patterns.details(main,ownedPatterns)) {
        const owner=main.all[ownedPatterns[p]].id;
        patternOwn[p++]=r<0 ? positions.get(owner) : recorded(r);
        if (!(p&8191)) yield;
      }
      const none=labels.length;
      labels.push('Outside the included spans');
      parent[none]=-1;
      // Reverse insertion preserves the original sibling order. Zero
      // ends each list because the root is never a child.
      const first=new Uint32Array(labels.length), next=new Uint32Array(labels.length);
      for (let k=none-1;k>0;k--) {
        const at=parent[k];
        if (at>=0) {next[k]=first[at];first[at]=k;}
        if (!(k&65535)) yield;
      }
      const branches={parent:parent.subarray(0,labels.length),first,next};
      return {labels,ids,branches,tops:[0],none,patternOwn};
    }

    let structure;
    function* breakdownSteps(fs) {
      structure ||= yield* composition();
      const {patternOwn,labels} = structure, scenario = scenarioKey(fs) ? yield* projectSteps(fs) : null;
      // One scratch row per reader keeps the chart independent of the
      // number of units. Discard a cancelled reader with its unfinished
      // row. The negative sentinel distinguishes absence from a zero share.
      function reader() {
        const values=new Float64Array(labels.length).fill(-1), active=new Uint32Array(labels.length);
        return function* shares(indices,visit) {
          let length=0, unit, work=0;
          function add(p,q,us) {
            if (p<0) return;
            const k=patternOwn[p], duration=scenario ? us*scenario.weight(p,q) : us;
            if (values[k]<0) {active[length++]=k;values[k]=0;}
            values[k]+=duration/unit.L;
          }
          for (const i of indices) {
            unit=units[i];
            if (unit.L>0) yield* jointSteps(unit,add);
            let total=0;
            for (let a=0;a<length;a++) total+=values[active[a]];
            for (let a=0;a<length;a++) {
              const k=active[a];
              visit(i,k,values[k],total);
              values[k]=-1;
              if (a && !(a&16383)) yield;
            }
            if ((work+=1+length)>=8192) { work=0; yield; }
            length=0;
          }
        };
      }
      return {...structure,reader};
    }
    return {projectSteps, scenarioKey, breakdownSteps};
  };
})();
