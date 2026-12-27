(function install(staged,previous) {
  'use strict';
  const X = window.TX,
    data = X.data,
    meta = X.meta;
  const V = window.ViolinTree;
  const index = staged?.index || X.traceIndex(X.NU);
  let reuse=previous && index.reuseFrom(previous);
  const {paths, routes, units, patterns, variants, routesByName, derivedRoutes, observed} = index;
  const preview = X.selectorPreview(index);
  let indexed = staged?.index ? X.NU : 0, ready = false, resumed = false, starting;

  // Loading builds the active index incrementally. A rules edit builds a
  // separate index without changing any observable view until commit().
  function* indexSteps(k,chunk) {
    const first = X.chunkStart(k), last = X.chunkStart(k+1);
    if (!Array.isArray(chunk?.trees) || chunk.trees.length !== last-first || !Array.isArray(chunk.names))
      throw Error('Invalid span data in part ' + (k+1));
    for (let i=first;i<last;i++) {
      if (i!==first) yield;
      if (!units[i]) yield* index.addSteps(i,chunk.trees[i-first],chunk.names,reuse);
    }
    if (indexed<X.NU) {
      indexed+=last-first;
      if (indexed===X.NU) {reuse=null;yield* index.finishSteps();}
    }
  }
  async function indexChunk(k,chunk,publish) {
    const steps=indexSteps(k,chunk), result=X.tasks.batch(steps);
    if (!result.done) await X.tasks.prepare(steps,null,result);
    // The chunk loader coalesces concurrent requests for the same part.
    // Publish a complete part before any view can read its raw spans.
    publish?.();
    if (indexed===X.NU && !ready) {
      starting ||= X.tasks.prepare(start());
      try { await starting; } finally { starting=null; }
    }
  }

  const M=window.ViolinMeasurements;
  const {EMPTY,lengthOf}=M;
  const ROOT2=X.ROOT2;
  let tree = null,
    version = 0,
    metrics = new Map(),
    plans = new Map();
  const rootKey = () => paths[0].name,
    normal = (id) => (id === X.ROOT ? rootKey() : id);
  const node = (id) => tree.get(normal(id)),
    isRoot = (id) => normal(id) === rootKey() || id === ROOT2,
    isRest = V.isRest;
  const label = (id) => tree.label(normal(id)),
    spanName = (id) => (node(id)?.span === V.GAP ? 'Not covered by spans' : node(id)?.span || label(id));
  const treeOf = (id) => (tree.analysis.get(isRest(id) ? id.slice(6) : normal(id)) === rootKey() ? 1 : 2);
  const analysisOf = (id) => tree.analysis.get(isRest(id) ? id.slice(6) : normal(id));
  const parentOf = (id) => {
    if (isRest(id)) return id.slice(6);
    let p = tree.parents.get(normal(id));
    while (p && p !== ROOT2 && node(p)?.hidden) p = tree.parents.get(p);
    return p ?? null;
  };
  const modelParent = (id) => (isRest(id) ? id.slice(6) : tree.parents.get(normal(id)));
  function shown(id) {
    id = normal(id);
    if (id === rootKey()) return true;
    if (isRest(id)) return !!node(id)?.rest && shown(id.slice(6)) && !!node(id)?.open;
    const n = node(id);
    if (!n || n.hidden) return false;
    for (let p = modelParent(id); p && p !== ROOT2; p = modelParent(p))
      if (!node(p).open) return false;
    return true;
  }
  function kids(id) {
    const out = [];
    for (const child of tree.displayOrder(normal(id))) {
      if (isRest(child)) { if (!node(id)?.hidden) out.push(child); }
      else if (!node(child).hidden) out.push(child);
      else if (node(child).open) out.push(...kids(child));
    }
    return out;
  }
  let analysisCache=new Map(), prior=new Map();
  function cacheMeasurements(next) {
    if (!next) return;
    ({analyses:analysisCache,alternate:prior,metrics,plans}=next);
    for (const [id, value] of nodeCache) {
      const source = isRest(id) ? metrics.get(id.slice(6))?.own : metrics.get(normal(id))?.iv;
      if (value.iv !== source || (!isRest(id) && value.count !== metrics.get(normal(id))?.count)) nodeCache.delete(id);
    }
    availabilityCache.clear();
  }
  function intervals(i, id) {
    id = normal(id);
    return isRest(id) ? metrics.get(id.slice(6))?.own[i] || EMPTY : metrics.get(id)?.iv[i] || EMPTY;
  }
  const msOf = (id) =>
    isRest(id)
      ? Float64Array.from(units, (_, i) => lengthOf(intervals(i, id)) / 1000)
      : metrics.get(normal(id))?.ms || new Float64Array(X.NU);
  const nodeCache = new Map(),
    measurementIds = new WeakMap();
  let nextMeasurement = 1;
  const availabilityCache = new Map();
  function availability(id) {
    id = isRest(id) ? id.slice(6) : normal(id);
    if (availabilityCache.has(id)) return availabilityCache.get(id);
    const n = node(id);
    let values;
    if (id===rootKey() || n?.span===V.GAP) values = new Uint8Array(X.NU).fill(1);
    else if (n?.group!==undefined) {
      values = new Uint8Array(X.NU);
      for (const child of n.children) {
        const mask = availability(child.id);
        for (let i=0; i<mask.length; i++) values[i] |= mask[i];
      }
    } else values = observed(plans.get(analysisOf(id))?.present.get(id) || EMPTY);
    availabilityCache.set(id,values);
    return values;
  }
  function measurementKey(id) {
    const iv = isRest(id) ? metrics.get(id.slice(6))?.own : metrics.get(normal(id))?.iv;
    if (!iv) return id;
    // Equal intervals can still mean a recorded zero on one side and a
    // missing observation on the other. Both affect cached statistics.
    const mask = availability(id), previous = measurementIds.get(iv);
    if (!previous || (previous.mask !== mask && !mask.every((v,i)=>v===previous.mask[i])))
      measurementIds.set(iv, {id:nextMeasurement++,mask});
    else previous.mask = mask;
    return measurementIds.get(iv).id;
  }
  function nodeData(id) {
    if (nodeCache.has(id)) return nodeCache.get(id);
    const d = {
      iv: isRest(id) ? metrics.get(id.slice(6)).own : metrics.get(normal(id)).iv,
      ms: msOf(id),
      count: metrics.get(id)?.count || new Int32Array(X.NU),
    };
    nodeCache.set(id, d);
    return d;
  }
  function matchedRoutes(id) {
    const plan = plans.get(analysisOf(id)),
      n = node(id);
    if (n?.group !== undefined) return n.children.flatMap((c) => matchedRoutes(c.id));
    return plan?.matches.get(normal(id)) || [];
  }
  // Resolve the relevant routes once per phase, even when comparing
  // thousands of distinct queries for that phase.
  function derivedTest(id) {
    if (!derivedRoutes.size) return null;
    const routes=matchedRoutes(isRest(id) ? id.slice(6) : id).filter(r=>derivedRoutes.has(r));
    if (!routes.length) return null;
    return cohort=>routes.some(r=>cohort.some(i=>derivedRoutes.get(r).has(i)));
  }
  const independent = (id) => matchedRoutes(id).length > 0 && matchedRoutes(id).every((r) => routes[r].independent);
  const flowOf = (id) => matchedRoutes(id).some((r) => routes[r].independent || paths[routes[r].path]?.flow);
  const dependency = (id) => matchedRoutes(id).some((r) => paths[routes[r].path]?.dependency);
  function expandable(id) {
    const n = node(id);
    if (!n || isRest(id)) return false;
    return n.group !== undefined || n.children.length > 0 || !!n.rest ||
      matchedRoutes(normal(id)).some(r => routes[r].hasChildren);
  }
  function hiddenCandidates(id, query = '') {
    id = normal(id);
    const q = query.toLowerCase();
    const hidden = tree.children(id).filter(n => n.hidden).map(n => n.id);
    if (node(id)?.span && !node(id).rest) hidden.push(V.rest(id));
    const rows = [];
    let totals;
    for (const child of hidden) {
      const text = label(child);
      if (!text.toLowerCase().includes(q)) continue;
      totals ||= id === ROOT2 ? data.units.map(u => u.ms) : msOf(id);
      const ms = msOf(child);
      let sum = 0, n = 0;
      for (let i = 0; i < X.NU; i++) if (totals[i] > 0) {
        sum += ms[i] / totals[i];
        n++;
      }
      rows.push({id:child, label:text, share:n ? sum / n : 0});
    }
    return rows;
  }
  const blockedBy = (id) => plans.get(analysisOf(id))?.blocked.get(id) || null;
  function hiddenImpact(id) {
    return tree
      .children(normal(id))
      .some(
        (n) =>
          n.hidden &&
          (node(id)?.group !== undefined ||
            matchedRoutes(n.id).some(
              (r) =>
                routes[r].parent >= 0 && plans.get(analysisOf(n.id)).owners[routes[r].parent] !== modelParent(n.id),
            )),
      );
  }
  function skippedAbove(id) {
    const out = [];
    for (let p = modelParent(id); p && p !== ROOT2; p = modelParent(p)) {
      if (!node(p).hidden) break;
      out.unshift(p);
    }
    return out;
  }
  const factors = () => X.S?.factors || new Map();
  let scenario;
  function whatIf() {
    return scenario ||= window.ViolinScenario({
      tree, index, analyses:analysisCache, independent, columns:data.columns,
    });
  }
  // A split report can show the first raw spans before the other chunks arrive.
  let colors=X.phaseColors();
  let partOfRoute=()=>-1;
  function displayColumns(includeClosed = false) {
    const cols = [];
    function visitChildren(owner, parent, depth, second) {
      for (const id of tree.displayOrder(owner)) {
        if (isRest(id)) {
          cols.push({id, label:label(id), parent, depth, merged:false, second, analysis:analysisOf(owner)});
          continue;
        }
        visit(node(id),parent,depth,second);
      }
    }
    function visit(n,parent,depth,second) {
      if (n.hidden) {
        if (n.open) for (const c of n.children) visit(c,parent,depth,second);
        return;
      }
      cols.push({id:n.id, label:label(n.id), parent, depth, merged:n.group !== undefined,
        async:flowOf(n.id), dependency:dependency(n.id), independent:independent(n.id), second, analysis:analysisOf(n.id)});
      if (n.open || includeClosed) visitChildren(n.id,n.id,depth+1,second);
    }
    visitChildren(rootKey(),X.ROOT,1,false);
    const N1 = cols.length;
    tree.state.projections.forEach(n => visit(n,ROOT2,1,true));
    return {cols,N1};
  }
  // Summary fields, including the recorded span ID (unit.s), never
  // become measured data. Only the waterfall tooltip needs a whole row.
  function partitionOf(i) {
    const n=data.partition.length-1, result=new Float64Array(n+1);
    result[n]=1;
    if (units[i].L>0) for (let k=0; k<n; k++) {
      const share=data.measuredColumns[k].ms[i]*1000/units[i].L;
      const parent=data.columnIndex.get(data.columns[k].parent) ?? n;
      result[k]+=share;
      result[parent]-=share;
    }
    for (let k=0; k<=n; k++) result[k]=Math.max(0,result[k]);
    return result;
  }
  let families = new Map(), datasetDurations;
  const impactCache = new WeakMap();
  function impact(id) {
    const ms = metrics.get(id)?.ms;
    if (!ms) return 0;
    if (!impactCache.has(ms)) {
      if (!datasetDurations) {
        const ids=new Map(), durations=[];
        const datasetOf=Uint32Array.from(data.units,u=>{
          const dataset=u.ds ?? u.g;
          if (!ids.has(dataset)) {ids.set(dataset,ids.size);durations.push(0);}
          const id=ids.get(dataset);
          durations[id]+=u.ms;
          return id;
        });
        datasetDurations={datasetOf,durations};
      }
      const {datasetOf,durations}=datasetDurations, totals=new Float64Array(durations.length);
      for (let i=0;i<ms.length;i++) if (ms[i]) totals[datasetOf[i]]+=ms[i];
      let best=0;
      for (let g=0;g<totals.length;g++) if (durations[g]>0) best=Math.max(best,totals[g]/durations[g]);
      impactCache.set(ms,best);
    }
    return impactCache.get(ms);
  }
  const familyOf = id => families.get(isRest(id) ? id.slice(6) : id);
  // Phase preparation touches only this layout's private state. A staged
  // recording can yield here without leaking its new columns to any view.
  function* prepare(measured) {
    if (measured===undefined) measured=yield* M.update(tree,index,analysisCache,prior);
    cacheMeasurements(measured);
    const {cols,N1} = displayColumns();
    families = X.phaseFamilies([...tree.state.main.children,...tree.state.projections],impact);
    for (const c of cols) c.family = familyOf(c.id);
    const partition = [...cols.slice(0,N1).map(c => c.label), 'Under no violin'];
    const measuredColumns = [];
    for (const c of cols) {
      measuredColumns.push(nodeData(c.id));
      // Prepare cold presence masks one column at a time while the new
      // layout is still private. Rendering can then read them directly.
      if (!ready) {availability(c.id);yield;}
    }
    // The plan already knows every route's owner. Only configured nodes
    // need a second mapping to the closest visible ancestor. Parents come
    // first. "Rest" colors exclusive time, never an entire recorded call.
    const at = new Map(cols.map((c,k)=>[c.id,k])), visible=new Map();
    for (const id of tree.nodes.keys())
      visible.set(id,at.get(id) ?? visible.get(modelParent(id)) ?? -1);
    const {owners}=plans.get(rootKey());
    partOfRoute=r=>visible.get(owners[r]) ?? -1;
    const visibleOwner=id=>at.get(V.rest(id)) ?? visible.get(id) ?? -1;
    colors=X.phaseColors({units,routes,patterns,mainId:rootKey(),analyses:analysisCache,visible:visibleOwner});
    return {columns:cols,partition,measuredColumns};
  }
  function apply(prepared=X.tasks.finish(prepare())) {
    Object.assign(data,prepared);
    version++;
    // A previous picker scope closes over its measurements, including all
    // assigned intervals. An edit invalidates it even if no picker reopens.
    author=null;
    scenario=null;
    X.reindex();
    X.tokens();
    save();
    X.emit('layout');
  }
  const saved = () => window.EXPLORER_LAYOUT || null,
    storeKey = () => `violinoscope.tree.${rootKey()}`;
  function save() {
    try {
      localStorage.setItem(storeKey(), JSON.stringify({ base: saved()?.saved || null, layout: tree.state }));
    } catch (_) {}
  }
  function replace(next) {
    tree = next;
    if (X.S) X.S.factors.clear();
    return true;
  }
  function load(s) {
    return replace(new V.Tree(rootKey(),index.containment,V.migrate(rootKey(), s)));
  }
  function fresh() {
    replace(new V.Tree(rootKey(),index.containment));
  }
  let recovery = '';
  function* start() {
    if (!meta.unit) X.UNIT = paths[0].name;
    let own = null, prepared;
    try {
      own = JSON.parse(localStorage.getItem(storeKey()) || 'null');
    } catch (_) {}
    resumed = !meta.report && !!own?.layout && own.base === (saved()?.saved || null);
    if (resumed) {
      try { load(own.layout); prepared=yield* prepare(); }
      catch (_) { resumed = false; }
    }
    if (!resumed) try {
      load(saved()?.layout);
      prepared=yield* prepare();
    } catch (error) {
      // A structurally valid saved layout can still conflict on this recording.
      // Keep that preset intact and open a separate, usable empty layout.
      resumed = false;
      recovery = error.message;
      fresh();
      prepared=yield* prepare();
    }
    ready = true;
    apply(prepared);
  }
  async function commit(publish,check) {
    if (!staged || indexed!==X.NU || ready) throw Error('The new trace index is incomplete.');
    // Users may continue editing during preparation. Recheck the revision
    // before publishing, so a late edit or undo cannot be overwritten.
    let prepared;
    for (;;) {
      const current=X.layout.version;
      tree=new V.Tree(rootKey(),index.containment,X.layout.state());
      prepared=await X.tasks.prepare(prepare(),check);
      check?.();
      if (X.layout.version===current) break;
    }
    version = X.layout.version;
    resumed = X.layout.resumed;
    publish();
    ready = true;
    X.layout = layout;
    apply(prepared);
  }
  const history=X.history.layout;
  // Factor changes participate in the same undo sequence, but do not
  // replace the measured layout, invalidate profiles or touch saved presets.
  const snapshot = () => ({layout:JSON.stringify(tree.state), factors:JSON.stringify([...factors()])});
  function applyFactors() {
    X.emit('scenario');
  }
  function restore(value, previous) {
    const same = value.layout === previous?.layout;
    if (!same) load(JSON.parse(value.layout));
    if (X.S) X.S.factors = new Map(JSON.parse(value.factors));
    if (same) applyFactors();
    else apply();
  }
  function stepHistory(direction) {
    const target=history[direction];
    if (!target) return false;
    const before = snapshot();
    try { restore(target.value,before); }
    catch (error) {
      // Earlier edits may conflict with paths introduced by a Setup rule.
      restore(before);
      X.toast?.(error.message);
      return false;
    }
    history.step(direction,before);
    X.emit('history', { edit: false });
    return true;
  }
  function change(fn, action = fn.name, measured) {
    return (...args) => {
      const before = snapshot();
      try {
        const result = fn(...args);
        const after = snapshot();
        if (after.layout === before.layout) {
          if (after.factors === before.factors) return result;
          applyFactors();
        } else {
          tree.refresh();
          for (const id of factors().keys()) if (!tree.nodes.has(id)) factors().delete(id);
          V.validate(rootKey(),tree.state);
          apply(X.tasks.finish(prepare(measured)));
        }
        history.record(before);
        X.emit('history', { edit: true, action });
        return result;
      } catch (error) {
        restore(before);
        throw error;
      }
    };
  }
  function check() {
    V.validate(rootKey(), tree.state);
    for (let i=0; i<X.NU; i++) {
      if (Math.abs(partitionOf(i).reduce((a,b)=>a+b,0)-1)>1e-8) throw Error('Time is not conserved');
      for (const col of data.measuredColumns)
        if (!Number.isFinite(col.ms[i]) || col.ms[i]<0) throw Error('Invalid timing');
    }
    for (const plan of plans.values())
      for (const n of plan.all) {
        const d = metrics.get(n.id);
        for (let i = 0; i < X.NU; i++) {
          const kids = n.children.reduce((sum, c) => sum + metrics.get(c.id).ms[i], 0);
          if (kids > d.ms[i] + 1e-7) throw Error('Children overlap or exceed their parent');
        }
      }
    return true;
  }
  const suggestName = (ids, source=tree) => {
    const names = ids.map((id) => V.picked(id) || source.label(normal(id)));
    let s = names[0] || 'Group';
    for (const n of names) while (!n.startsWith(s)) s = s.slice(0, -1);
    return s.trim().length >= 3 ? s.trim() : names[0] || 'Group';
  };
  const canMerge = (a, b) =>
    a !== b &&
    node(a) &&
    node(b) &&
    !isRest(a) &&
    !isRest(b) &&
    !isRoot(a) &&
    !isRoot(b) &&
    treeOf(a) === treeOf(b) &&
    !(node(a).span && node(a).span === node(b).span) &&
    !tree.inside(a, b) &&
    !tree.inside(b, a);
  function destinations(id) {
    if (!node(id) || isRoot(id) || isRest(id)) return [];
    return [{ id: ROOT2, label: 'Projections' }, ...tree.nodes.values()]
      .filter(
        (n) =>
          n.id !== id &&
          !tree.inside(n.id, id) &&
          modelParent(id) !== n.id &&
          (!independent(id) || n.id === ROOT2 || treeOf(n.id) === 2) &&
          (n.id === ROOT2 || !node(id).span || !tree.children(n.id).some((c) => c.span === node(id).span)),
      )
      .map((n) => ({ id: n.id, label: n.label || label(n.id) }));
  }
  function add(ids, parent) {
    return tree.add(ids, normal(parent || rootKey()));
  }
  // Measure edits against a private tree. Until publication every
  // view, undo, and export sees the old tree and its matching measurements.
  function revisionGuard() {
    const revision=version, source=tree;
    return ()=>{
      if (X.layout!==layout || source!==tree || revision!==version)
        throw Error('The layout changed while preparing violins. Try again.');
    };
  }
  function* measureDraft(draft,action,install,check) {
    const measured=yield* M.update(draft,index,analysisCache,prior);
    return ()=>{check();change(install,action,measured)(draft);};
  }
  function* suggestionSteps() {
    const check=revisionGuard();
    const state=yield* layout.author.suggestSteps();
    if (!state.main.children.length) return null;
    check();
    const draft=new V.Tree(rootKey(),index.containment,state);
    const commit=yield* measureDraft(draft,'load',replace,check);
    return {state,commit};
  }
  function* additionSteps(parent,selected,group) {
    const check=revisionGuard();
    const branches=yield* layout.author.selectedSteps(parent,selected);
    if (!branches.length) return;
    if (group || tree.get(parent)?.group!==undefined) yield* index.containment.prepare();
    check();
    const draft=new V.Tree(rootKey(),index.containment,tree.state);
    const {roots}=draft.addBranches(parent,branches);
    if (group) draft.merge(roots,suggestName(roots,draft));
    return yield* measureDraft(draft,'add',next=>{tree=next;},check);
  }
  function addRoutes(parent,selected,group=false,cancelled) {
    const steps=additionSteps(normal(parent),selected,group);
    if (!cancelled) return X.tasks.finish(steps)?.();
    const publish=commit=>{if (!cancelled()) commit?.();};
    const first=X.tasks.batch(steps);
    if (first.done) return publish(first.value);
    return X.tasks.prepare(steps,cancelled,first).then(publish);
  }
  function merge(ids, name) {
    if (ids.some((id) => V.picked(id) !== null)) ids = add(ids, ROOT2);
    return tree.merge(ids, name);
  }
  function moveTo(id, parent, before = null) {
    parent = normal(parent);
    if (!isRest(id) && independent(id) && parent !== ROOT2 && treeOf(parent) === 1)
      throw Error('Independent work belongs in Projections');
    return tree.move(id, parent, before);
  }
  let sampleKey, samples, author;
  const layout = {
    indexChunk, derivedTest, partitionOf, suggestionSteps,
    rebuild(aliases) {
      if (!aliases) return install({},index);
      const renamed=index.relabel(aliases);
      return renamed && install({index:renamed});
    },
    get author() {
      // apply() invalidates the plan and previews. Only changing the
      // compared units or replacing this index invalidates raw timings.
      const key=JSON.stringify([X.viewKey(),X.S.sel]);
      if (sampleKey!==key) {
        samples=X.pickerSamples(index);
        sampleKey=key;
        author=null;
      }
      return author ||= X.phaseAuthoring({tree,index,plans,analysisCache,msOf,root:rootKey(),label,samples});
    },
    stats: () => ({
      paths: paths.length,
      routes: routes.length,
      patterns: patterns.length,
      variants: variants.length,
      mainSlices: units.reduce((s, u) => s + u.slices.length / 3, 0),
      projectionSlices: units.reduce((s, u) => s + u.projectionSlices.length / 3, 0),
    }),
    get ready() {
      return ready;
    },
    get version() {
      return version;
    },
    get second() {
      return tree.state.projections.length > 0;
    },
    get resumed() { return resumed; },
    get recovery() { return recovery; },
    get saved() {
      return saved();
    },
    get canUndo() {
      return !!history.undo;
    },
    rootKey: () => (ready ? rootKey() : null),
    progress: () => [X.chunksLoaded(), X.chunkCount],
    label,
    spanName,
    availability,
    spanNames: (id) => (node(id)?.span ? node(id).sources || [spanName(id)] : tree.frontier(id).flatMap((n) => n.sources || [spanName(n.id)])),
    state: () => JSON.parse(JSON.stringify(tree.state)),
    load: change(load),
    // A named preset owns its edit history. Undo must never autosave an edit
    // from the previous preset into this one, even if the two trees are equal.
    resetHistory() { history.clear(); X.emit('history',{edit:false}); },
    fresh: change(fresh),
    reset: change(() => load(saved()?.layout)),
    shown,
    isHidden: id => !!node(id)?.hidden,
    parentOf,
    modelParent,
    treeOf,
    sourceKey: (id) => node(id)?.span || id,
    kids,
    displayColumns,
    displayOrder: id => tree.displayOrder(normal(id)),
    configuredChildren: (id) => tree.children(normal(id)).map((n) => n.id),
    hiddenCandidates,
    hiddenImpact,
    blockedBy,
    open: (id) => !!node(id)?.open,
    isMerged: (id) => node(id)?.group !== undefined,
    isRest,
    size: (id) => (node(id)?.span ? 1 : tree.frontier(id).length),
    members: (id) => (node(id)?.group !== undefined ? tree.children(id).map((n) => n.id) : [id]),
    restsOf: (id) => (node(id)?.span ? [V.rest(normal(id))] : []),
    addable: (id) => !isRest(id) && (!!node(id) || id === ROOT2),
    expandable,
    hasConfiguredChildren: id => !!(node(id)?.children.length || node(id)?.rest),
    setDepth: change((limit) => {
      function visit(n, depth) {
        if (n.hidden && !n.open) return;
        if (!n.hidden && (n.children.length || n.rest)) n.open = depth < limit;
        for (const child of n.children) visit(child, depth + (n.hidden ? 0 : 1));
      }
      tree.state.main.children.forEach(n => visit(n, 1));
      tree.state.projections.forEach(n => visit(n, 1));
    }),
    expand: change((id) => {
      if (node(id)) node(id).open = true;
    }),
    collapse: change((id) => {
      if (node(id) && !isRoot(id)) node(id).open = false;
    }),
    add: change(add),
    addSubtree: change((parent,branch) => tree.addBranches(normal(parent),[branch]).added),
    addRoutes,
    hide: change((id) => tree.hide(normal(id))),
    unskip: change((id) => tree.reveal(id)),
    skippedAbove,
    lifts: (id) => node(id)?.group !== undefined && node(id).open,
    remove: change((ids) => {
      for (const id of ids) tree.remove(id);
    }),
    clearChildren: change((id) => tree.clear(normal(id))),
    ungroup: change((id) => {
      if (node(id)?.group !== undefined) {
        node(id).open = true;
        tree.remove(id);
      }
    }),
    addGroup: change((ids, parent, name) => {
      const added = add(ids, parent);
      return tree.merge(added, name);
    }),
    merge: change(merge),
    canMerge,
    suggestName,
    copyOver: change((id, before = null) => {
      const copy = tree.duplicate(id);
      if (copy && before) tree.move(copy, ROOT2, before);
      return copy;
    }),
    move: change((id, next, after) => {
      const parent = modelParent(next),
        list = tree.children(parent),
        index = list.findIndex((n) => n.id === next);
      return moveTo(id, parent, after ? list[index + 1]?.id : next);
    }),
    transfer: change(moveTo),
    selectionRoots: ids => tree.selectionRoots(ids),
    // A drag is one history entry, including copies dropped on Projections.
    dropSelection: change((ids, parent, before = null) => {
      parent = normal(parent);
      const roots = tree.selectionRoots(ids), moving = new Set(roots);
      if (!roots.length) return null;
      if (moving.has(before)) {
        const order = tree.displayOrder(parent,true);
        before = order.slice(order.indexOf(before)).find(id => !moving.has(id)) ?? null;
      }
      let first;
      for (const id of roots) {
        const copy = parent === ROOT2 && treeOf(id) === 1;
        const placed = copy ? tree.duplicate(id) : id;
        if (!copy || before !== null) moveTo(placed,parent,before);
        first ??= placed;
      }
      return first;
    }, 'transfer'),
    destinations,
    familyOf,
    colorChoice: id => node(id)?.color || 'auto',
    setColor: change((id, hue) => {
      const n=node(id);
      if (!n || isRoot(id) || isRest(id)) return;
      if (hue==='auto') { delete n.color; return; }
      if (![...V.phaseHues,'none'].includes(hue)) throw Error('Unknown phase color');
      // An explicit choice replaces any overlapping color overrides in this branch.
      for (const other of tree.nodes.values()) if (other.color &&
        (tree.inside(id,other.id) || tree.inside(other.id,id))) delete other.color;
      n.color=hue;
    }),
    rename: change((id, name) => {
      if (isRest(id)) return;
      const n = node(id);
      if (n) {
        if (n.group !== undefined) n.group = name.trim() || n.group;
        else if (name.trim() && name.trim() !== n.span) n.name = name.trim();
        else delete n.name;
      }
    }),
    candidates: (id, query) => preview(tree, plans, normal(id), query),
    msOf,
    segmentCount:(unit,id)=>intervals(unit,id).length/2,
    sig: measurementKey,
    async: flowOf,
    independent,
    dependency,
    hasName: name => routesByName.has(name),
    get pathCount() { return paths.length; },
    get hasMainChildren() { return index.childrenOf(0).some(id=>!paths[id].independent); },
    nameIndex:index.nameIndex,
    path: (p) => paths[p],
    pathsOf: (i) => units[i],
    pathOfRow: (i,r) => routes[units[i]?.rowRoute[r]]?.path,
    partOfPath: (p) => partOfRoute(paths[p]?.mainRoute),
    get colors() { return colors; },
    partOfRow: (i, r) => partOfRoute(units[i]?.rowRoute[r]),
    setFactor: change((id, f) => {
      if (!tree.nodes.has(id) || !Number.isFinite(f) || f < 0 || !X.S) return;
      if (f === 1) X.S.factors.delete(id);
      else X.S.factors.set(id, f);
    }, 'what-if'),
    clearFactors: change(() => X.S?.factors.clear(), 'what-if'),
    project: fs => X.tasks.finish(whatIf().projectSteps(fs)),
    projectSteps: fs => whatIf().projectSteps(fs),
    scenarioKey: fs => whatIf().scenarioKey(fs),
    scenarioActive: fs => !!whatIf().scenarioKey(fs),
    breakdownSteps: () => whatIf().breakdownSteps(factors()),
    // Materialize all units only for an explicit synchronous measurement.
    breakdown() {
      const result=X.tasks.finish(layout.breakdownSteps()), rows=units.map(()=>new Map());
      const read=result.reader();
      X.tasks.finish(read(units.keys(),(i,k,v)=>rows[i].set(k,v)));
      return {...result,rows};
    },
    undo: () => stepHistory('undo'),
    redo: () => stepHistory('redo'),
    check,
  };
  // A staged rebuild only accepts recording parts. Its views, edits and
  // history become accessible together when commit() publishes the layout.
  if (staged) return {indexSteps,commit};
  X.layout=layout;
})();
