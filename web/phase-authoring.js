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
    const hasFill = sides.some((samples) => samples.length);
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
    function forest(parent) {
      if (forests.has(parent)) return forests.get(parent);
      let scope = parent;
      while (tree.get(scope)?.group !== undefined) scope = tree.parents.get(scope);
      const projection = scope === X.ROOT2;
      const plan = plans.get(tree.analysis.get(scope));
      const anchors = new Set(plan?.matches.get(scope) || []);
      const main = tree.analysis.get(parent) === 'main';
      const existing = new Map(tree.children(parent).map((n) => [n.span, n.id]));
      const entries = new Map(),
        roots = [];
      const seen = sideWeights(main);
      for (const route of routes) {
        if (main && route.independent) continue;
        if (route.path >= 0 && !seen.some((s) => s.recorded[route.id])) continue;
        const container = entries.get(route.parent);
        if (!container && !anchors.has(route.parent) && !(projection && route.parent < 0)) continue;
        const name = route.name;
        const row = {
          route: route.id,
          name,
          label: name === V.GAP ? 'Not covered by spans' : name,
          existingId: existing.get(name),
          pick: existing.has(name) || tree.get(parent)?.span === name ? null : V.pick(name),
          children: [],
        };
        entries.set(route.id, row);
        (container?.children || roots).push(row);
      }
      const sort = (rows) => rows.sort((a, b) => compare(a.label, b.label) || a.route - b.route);
      for (const row of entries.values()) sort(row.children);
      const result = sort(roots);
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
        return { error: e.message, sides: [], transfers: [], retained: [], routes: [], paths: [] };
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
      for (const p of remove ? patterns.keys() : index.touched(changed)) {
        const previous = beforeId(p),
          next = ownerOf(patterns[p]);
        const kept =
          !remove && next !== id && next && patterns[p].some((entry) => presentSet.has(occurrenceRoute(entry)));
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
      const result = {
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
    function current(parent, id) {
      if (!currentValues.has(id)) {
        const values = msOf(id),
          observed = X.layout.availability(id),
          base = parent === X.ROOT2 ? null : msOf(parent);
        currentValues.set(
          id,
          sides.map((samples) => {
            if (!samples.some((s) => observed[s.i])) return null;
            let ms = 0,
              unit = 0,
              within = 0;
            for (const { i, weight } of samples) {
              ms += values[i] * weight;
              unit += (units[i].L / 1000) * weight;
              within += (base ? base[i] : units[i].L / 1000) * weight;
            }
            return { ms, unit: unit ? ms / unit : 0, parent: within ? ms / within : 0 };
          }),
        );
      }
      return currentValues.get(id);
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
    return { forest, preview, current, suggest: suggestedLayout };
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
