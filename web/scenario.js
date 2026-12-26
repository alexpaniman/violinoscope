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
      const nodes = [], children = [], positions = new Map(), leaf=Object.freeze([]);
      const add = (id, text, parent) => {
        const at = nodes.length;
        if (id !== null) positions.set(id, at);
        nodes.push({ id, label: text, parent });
        children.push(leaf);
        if (parent>=0) {
          if (children[parent]===leaf) children[parent]=[at];
          else children[parent].push(at);
        }
        return at;
      };
      for (const [id] of tree.nodes) if (tree.analysis.get(id) === tree.unit)
        add(id, tree.label(id), positions.get(tree.parents.get(id)) ?? -1);
      // Each recorded path has just one main route. Resolve its ancestry
      // on demand and never use a synthetic string as a layout ID.
      const detail = new Int32Array(routes.length).fill(-1);
      function recorded(r) {
        if (detail[r] >= 0) return detail[r];
        const owner = main.owners[r], chain = [];
        let parent = positions.get(owner);
        while (r >= 0 && main.owners[r] === owner && !main.selected[r] && routes[r].path >= 0) {
          if (detail[r] >= 0) { parent = detail[r]; break; }
          chain.push(r);
          r = routes[r].parent;
        }
        while (chain.length) {
          const route = chain.pop();
          parent = detail[route] = add(null, routes[route].name, parent);
        }
        return parent;
      }
      const patternOwn = new Uint32Array(patterns.length);
      let p=0;
      for (const r of patterns.details(main,ownedPatterns)) {
        const owner = main.all[ownedPatterns[p]].id;
        patternOwn[p++]=r<0 ? positions.get(owner) : recorded(r);
        if ((p&8191)===0) yield;
      }
      const none = add(null, 'Outside the included spans', -1);
      return {nodes, children, tops:[0], none, patternOwn};
    }

    let structure, breakdownCache;
    function* breakdownSteps(fs) {
      const key = scenarioKey(fs);
      if (breakdownCache?.key === key) return breakdownCache;
      structure ||= yield* composition();
      const {patternOwn} = structure, scenario = key ? yield* projectSteps(fs) : null;
      const rows = [];
      for (const u of units) {
        const row = new Map();
        yield* jointSteps(u, (p,q,us) => {
          if (p < 0) return;
          const at = patternOwn[p];
          const duration = scenario ? us * scenario.weight(p,q) : us;
          row.set(at, (row.get(at) || 0) + duration / u.L);
        });
        rows.push(row);
        if ((rows.length&255)===0) yield;
      }
      return (breakdownCache = {key, ...structure, rows});
    }
    return {projectSteps, scenarioKey, breakdownSteps};
  };
})();
