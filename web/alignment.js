// Adapt recorded chunks once, before the layout, picker and profiles index them.
(function () {
  'use strict';
  const X=window.TX, {compile,projectSteps}=window.ViolinMatching;
  const inputs=X.meta.report?.inputs || [];
  const key='violinoscope.paths.'+JSON.stringify([location.pathname,X.meta.generated,X.UNIT,inputs.map(i=>i.id).sort()]);
  const dataset=u=>u.ds || u.g;
  const groups=new Map();
  for (const u of X.data.units) {
    const id=dataset(u);
    if (!groups.has(id)) groups.set(id,new Set());
    groups.get(id).add(u.g);
  }
  const datasets=[...groups.keys()];
  const isGrouped=id=>groups.get(id)?.size>1;
  // Rule scope follows the dataset assignments even when a duration filter
  // removes every visible unit on one side.
  function scope(roles) {
    const members=[new Set(),new Set()];
    for (const [id,fills] of groups) for (const g of fills) {
      if (roles[g]==='left') members[0].add(id);
      if (roles[g]==='right') members[1].add(id);
    }
    return {members,paired:members.every(side=>side.size>0)};
  }
  const initial=X.meta.pathMatching || X.meta.report?.pathMatching || {};
  let active=projection(initial), applying=false;
  try {
    const saved=JSON.parse(localStorage.getItem(key) || 'null');
    // A regenerated report can have the same location and timestamp.
    if (saved && JSON.stringify(saved.base)===JSON.stringify(initial)) active=projection(saved.rules);
  } catch (_) {}
  const sparseNameLimit=8;
  function projector(names) {
    // A skip or filter can keep the entire original dictionary. For a
    // small number of new names, cache just the requested lookups.
    let dictionary=names, complete=false;
    const ids=new Map();
    function intern(name) {
      if (ids.has(name)) return ids.get(name);
      if (!complete && ids.size>=sparseNameLimit) {
        for (let i=0;i<names.length;i++) ids.set(names[i],i);
        complete=true;
      }
      let id=complete ? ids.get(name) ?? -1 : names.indexOf(name);
      if (id<0) {
        if (dictionary===names) dictionary=names.slice();
        id=dictionary.push(name)-1;
      }
      ids.set(name,id);
      return id;
    }
    return {get names(){return dictionary;},steps:(tree,plan)=>projectSteps(tree,names,intern,plan)};
  }
  // A dictionary can be shared only when every dataset makes the same
  // leaf renames. Nested exceptions, filtering or moving a path require
  // the normal occurrence-by-occurrence projection.
  function dictionaryChanges(config) {
    const changes=new Map();
    let first=true;
    for (const id of datasets) {
      const {only,rules=[]}=Object.hasOwn(config,id) ? config[id] : {};
      if ((only && config[id].subtrees?.length!==0) || (!first && rules.length!==changes.size)) return null;
      const seen=new Set();
      for (const {from,to} of rules) {
        const source=from.at(-1), name=to?.at(-1);
        if (!to || from.length!==to.length || from.slice(0,-1).some((part,i)=>part!==to[i]) ||
            seen.has(source) || source===name) return null;
        seen.add(source);
        if (first) changes.set(source,{from,name});
        else {
          const other=changes.get(source);
          if (other?.name!==name || other.from.length!==from.length || other.from.some((part,i)=>part!==from[i])) return null;
        }
      }
      first=false;
    }
    for (const {from,name} of changes.values())
      if (changes.has(name) || from.slice(0,-1).some(part=>changes.has(part))) return null;
    return changes;
  }
  function projection(spec) {
    const plans=new Map(), cache=new Map();
    for (const [id,rules] of Object.entries(spec)) {
      const plan=compile(rules,X.UNIT);
      if (plan) plans.set(id,plan);
    }
    let dictionary=plans.size ? null : new Map();
    function* prepare(k,recorded) {
      if (!plans.size) return recorded;
      if (dictionary) {
        // Most global edits rename one symbol. Search the name table
        // directly, and share parts in which no changed symbol occurs.
        let names=recorded.names;
        if (dictionary.size<=sparseNameLimit) {
          for (const [source,{name}] of dictionary)
            for (let i=recorded.names.indexOf(source);i>=0;i=recorded.names.indexOf(source,i+1)) {
              if (names===recorded.names) names=names.slice();
              names[i]=name;
            }
          if (names===recorded.names) return recorded;
        } else names=names.map(name=>dictionary.get(name)?.name ?? name);
        const result={...recorded,names};
        cache.set(k,result);
        return result;
      }
      const first=X.chunkStart(k), trees=recorded.trees.slice();
      let dict;
      for (let j=0;j<trees.length;j++) {
        const plan=plans.get(dataset(X.data.units[first+j]));
        if (!plan) continue;
        if (dict) yield;
        dict ||= projector(recorded.names);
        trees[j]=yield* dict.steps(trees[j],plan);
      }
      if (!dict) return recorded;
      const result={...recorded,names:dict.names,trees};
      cache.set(k,result);
      return result;
    }
    return {spec,prepare,
      changes:id=>plans.has(id),chunk:k=>cache.get(k) || X.recordedChunk(k),
      get samePaths(){return !!dictionary;},useDictionary(names){dictionary=names;}};
  }

  // The badge uses the committed path IDs, without building any editor objects.
  // Descendants and virtual ancestors already have their own projected IDs.
  function presence(roles,range) {
    const mask=new Uint8Array(X.layout.pathCount);
    let sides=0, unmatched=0, shared=0;
    for (let i=0;i<X.NU;i++) {
      const u=X.data.units[i], side=roles[u.g]==='left' ? 1 : roles[u.g]==='right' ? 2 : 0;
      if (!side || (range && (u.ms<range[0] || u.ms>range[1]))) continue;
      sides|=side;
      const ids=X.layout.pathsOf(i).ids;
      for (let j=0;j<ids.length;j++) mask[ids[j]]|=side;
    }
    if (sides===3) for (let i=1;i<mask.length;i++) {
      if (mask[i]===3) shared++;
      else if (mask[i]) unmatched++;
    }
    return {unmatched,shared};
  }

  const review=X.pathReview(dataset,id=>active.changes(id));
  async function apply(config,progress,signal) {
    if (!X.layout.ready || applying) throw Error('Wait for the current update to finish.');
    const fresh=projection(config);
    // Cancel by unwinding the entire staged update. A partially prepared
    // chunk must never count towards a completed index.
    const check=()=>signal?.throwIfAborted();
    applying=true;
    try {
      // Yield before work so the progress message paints even on small reports.
      await X.yieldTask();
      check();
      const aliases=active.samePaths && dictionaryChanges(config);
      const named=aliases && X.layout.rebuild(aliases);
      const next=named || X.layout.rebuild();
      if (named) fresh.useDictionary(aliases);
      // Share one task budget across parts. Awaiting a resolved promise
      // per small part can otherwise starve input for the entire recording.
      function* update() {
        let nextUpdate=performance.now()+200;
        for (let k=0;k<X.chunkCount;k++) {
          if (k) yield;
          const chunk=yield* fresh.prepare(k,X.recordedChunk(k));
          if (!named) {
            if (X.chunkCount===1) progress?.('Indexing updated paths…');
            yield* next.indexSteps(k,chunk);
          }
          if (progress && performance.now()>=nextUpdate) {
            progress('Updating paths · '+Math.round((k+1)*100/X.chunkCount)+'%');
            nextUpdate=performance.now()+250;
          }
        }
      }
      await X.tasks.prepare(update(),check);
      progress?.('Updating phase measurements…');
      await next.commit(()=>{active=fresh;},check);
      try {localStorage.setItem(key,JSON.stringify({base:initial,rules:config}));}
      catch (_) {X.toast('Download the report to keep these matches.');}
    } finally {applying=false;}
  }
  X.alignment={chunk:k=>active.chunk(k),prepareChunk:(k,c)=>X.tasks.prepare(active.prepare(k,c)),
    review,scope,presence,apply,datasets,isGrouped,get spec(){return active.spec;}};
})();
