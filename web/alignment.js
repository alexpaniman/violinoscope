// Adapt recorded chunks once, before the layout, picker and profiles index them.
(function () {
  'use strict';
  const X=window.TX, {compile,projectSteps}=window.ViolinMatching;
  const inputs=X.meta.report?.inputs || [];
  const key='violinoscope.paths.'+JSON.stringify([location.pathname,X.meta.generated,X.UNIT,inputs.map(i=>i.id).sort()]);
  const dataset=u=>u.ds || u.g;
  const datasets=X.meta.runs?.length ? X.meta.runs.map(r=>r.id) : [...new Set(X.data.units.map(dataset))];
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
  // Match filters against recorded paths. Apply proven, one-to-one
  // aliases to the final name table once, after any rows are removed.
  function renameNames(names,aliases) {
    if (!aliases?.size) return names;
    if (aliases.size>sparseNameLimit) return names.map(name=>aliases.get(name)?.name ?? name);
    let result=names;
    for (const [source,{name}] of aliases)
      for (let i=names.indexOf(source);i>=0;i=names.indexOf(source,i+1)) {
        if (result===names) result=names.slice();
        result[i]=name;
      }
    return result;
  }
  function projection(spec) {
    const plans=new Map(), cache=new Map();
    for (const [id,rules] of Object.entries(spec)) {
      const plan=compile(rules,X.UNIT);
      if (plan) plans.set(id,plan);
    }
    // Only the recorded index or one made by relabel() knows how to
    // reverse earlier aliases. A full rebuild forgets that mapping, even
    // when removing a filter happens to restore every recorded row.
    let dictionary=null, canRelabel=!plans.size;
    function useDictionary(aliases,filter=false) {
      dictionary=aliases;
      canRelabel=!filter;
      if (!filter) return;
      const keep=({from})=>({from,to:from});
      for (const id of plans.keys()) {
        // Explicit mappings override inherited exclusions. Keep their
        // admissions, but leave the actual rename for the name table.
        const {rules=[],admitted,only,subtrees}=spec[id];
        const selected=admitted ? rules.concat(admitted) : rules;
        plans.set(id,only && compile({only,subtrees,rules:selected.map(keep)},X.UNIT));
      }
    }
    function retainNames(next) {
      // Reuse a proven rename only across a filter edit on the same
      // immutable rules. An explicit admission can translate ancestors
      // too. Every component must agree with the shared dictionary.
      if (!dictionary?.size) return;
      const preserves=({from,to})=>to?.length===from.length &&
        to.every((name,i)=>name===(dictionary.get(from[i])?.name ?? from[i]));
      for (const id of datasets) {
        const value=next.spec[id];
        if (value?.rules!==spec[id]?.rules) return;
        if (value?.only && value.admitted && !value.admitted.every(preserves)) return;
      }
      next.useDictionary(dictionary,true);
    }
    function* prepare(k,recorded) {
      if (!plans.size) return recorded;
      let trees=recorded.trees, dict;
      if (!canRelabel) {
        const first=X.chunkStart(k);
        for (let j=0;j<trees.length;j++) {
          const plan=plans.get(dataset(X.data.units[first+j]));
          if (!plan) continue;
          if (dict) yield;
          dict ||= projector(recorded.names);
          const tree=yield* dict.steps(trees[j],plan);
          if (tree===trees[j]) continue;
          if (trees===recorded.trees) trees=trees.slice();
          trees[j]=tree;
        }
      }
      const names=renameNames(dict?.names || recorded.names,dictionary);
      if (trees===recorded.trees && names===recorded.names) return recorded;
      const result={...recorded,names,trees};
      cache.set(k,result);
      return result;
    }
    return {spec,prepare,useDictionary,retainNames,get canRelabel(){return canRelabel;},
      changes:id=>plans.has(id),chunk:k=>cache.get(k) || X.recordedChunk(k)};
  }

  const review=X.pathReview(dataset,id=>active.changes(id),datasets);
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
      const aliases=active.canRelabel && dictionaryChanges(config);
      const named=aliases && X.layout.rebuild(aliases);
      const next=named || X.layout.rebuild();
      if (named) fresh.useDictionary(aliases);
      else active.retainNames(fresh);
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
    review,apply,datasets,get spec(){return active.spec;}};
})();
