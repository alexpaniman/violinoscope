// Adapt recorded chunks once, before the layout, picker and profiles index them.
(function () {
  'use strict';
  const X=window.TX, {compile,project}=window.ViolinMatching;
  const inputs=X.meta.report?.inputs || [];
  const key='violinoscope.paths.'+JSON.stringify([location.pathname,X.meta.generated,X.UNIT,inputs.map(i=>i.id).sort()]);
  const dataset=u=>u.ds || u.g;
  const datasets=[...new Set(X.data.units.map(dataset))];
  let spec=X.meta.pathMatching || X.meta.report?.pathMatching || {}, plans, cache=new Map();
  function prepare(config) {
    return new Map(Object.entries(config).map(([id,s])=>[id,compile(s,X.UNIT)]));
  }
  try {
    const saved=localStorage.getItem(key);
    if (saved) { const state=JSON.parse(saved);prepare(state);spec=state; }
  } catch (_) {}
  plans=prepare(spec);
  function projector(names) {
    const dictionary=[...names], ids=new Map(names.map((s,i)=>[s,i]));
    return {names:dictionary,tree:(tree,plan)=>project(tree,names,name=>{
      if (!ids.has(name)) {ids.set(name,dictionary.length);dictionary.push(name);}
      return ids.get(name);
    },plan)};
  }
  function chunk(k) {
    const recorded=X.recordedChunk(k);
    if (!recorded || !plans.size) return recorded;
    if (cache.has(k)) return cache.get(k);
    const first=k*X.meta.chunk;
    if (!recorded.trees.some((_,j)=>plans.get(dataset(X.data.units[first+j])))) {cache.set(k,recorded);return recorded;}
    const dict=projector(recorded.names);
    const trees=recorded.trees.map((tree,j)=>dict.tree(tree,plans.get(dataset(X.data.units[first+j]))));
    const result={...recorded,names:dict.names,trees};cache.set(k,result);
    return result;
  }
  // Index the recording as chunks arrive. Switching fills then visits each
  // distinct path once, regardless of the number of compilations in the report.
  const recordings=new Map();
  let filtered=null;
  function index(indexed,c,j,u) {
    const id=dataset(u);
    if (!indexed.has(id)) indexed.set(id,{children:new Map()});
    addTree(indexed.get(id),c.trees[j],c.names,u.g);
  }
  X.on('chunk',k=>{
    filtered=null;
    const c=X.recordedChunk(k);
    c.trees.forEach((_,j)=>index(recordings,c,j,X.data.units[k*X.meta.chunk+j]));
  });
  // Reuse the full index for rule edits. Only the preview follows the duration filter.
  function inRange(range) {
    if (!range) return recordings;
    const [lo,hi]=range;
    if (filtered?.lo===lo && filtered.hi===hi) return filtered.paths;
    const paths=new Map();
    X.data.units.forEach((u,i)=>{
      if (u.ms<lo || u.ms>hi) return;
      const c=X.recordedChunk(Math.floor(i/X.meta.chunk));
      if (c) index(paths,c,i%X.meta.chunk,u);
    });
    filtered={lo,hi,paths};
    return paths;
  }
  function addTree(root,t,names,group) {
    const f=t.rows, stack=[];
    for (let r=0;r<f.length/5;r++) {
      const parent=stack[f[5*r+1]] || root, name=names[f[5*r]];
      let row=parent.children.get(name);
      if (!row) {
        const path=[...(parent.path || []),name];
        row={name,path,key:JSON.stringify(path),groups:new Map(),children:new Map()};
        parent.children.set(name,row);
      }
      stack[r]=row;
      row.groups.set(group,(row.groups.get(group) || 0)+f[5*r+3]);
    }
  }
  function review(config,roles,range=null) {
    const paths=new Map(), presence=new Map(), counts=[0,0,0,0], members=[new Set(),new Set()];
    // A recorded path can occur in multiple display groups in the same input.
    for (const [id,root] of inRange(range)) {
      const spec=Object.hasOwn(config,id) ? config[id] : {};
      const rules=new Map([...(spec.rules || []),...(spec.only ? spec.admitted || [] : [])]
        .map(r=>[JSON.stringify(r.from),r]));
      const entries=new Map();
      paths.set(id,entries);
      function visit(n,parent) {
        const rule=rules.get(n.key), to=rule ? rule.to :
          spec.only && parent.length ? null : [...parent,n.name];
        let sides=0;
        const weights=[0,0];
        for (const [group,us] of n.groups) {
          if (roles[group]==='left') {sides|=1;weights[0]+=us;members[0].add(id);}
          if (roles[group]==='right') {sides|=2;weights[1]+=us;members[1].add(id);}
        }
        const dest=to && JSON.stringify(to);
        // A translation can introduce parents that never had a recorded row.
        // They are present on that side in the projected graph and its counts.
        if (to && sides) for (let depth=to.length;depth>1;depth--) {
          const prefix=depth===to.length ? dest : JSON.stringify(to.slice(0,depth));
          const previous=presence.get(prefix)||0;
          if ((previous & sides)===sides) break;
          presence.set(prefix,previous|sides);
        }
        entries.set(n.key,{from:n.path,parent,to,dest,sides,weights});
        for (const child of n.children.values()) visit(child,to || rule?.promoteTo || parent);
      }
      for (const n of root.children.values()) visit(n,[]);
    }
    const paired=members.every(set=>set.size>0);
    for (const side of presence.values()) counts[side]++;
    for (const entries of paths.values()) for (const row of entries.values()) {
      row.shared=presence.get(row.dest)===3;
      row.unmatched=paired && row.sides!==0 && !!row.to && row.from.length>1 && !row.shared;
    }
    return {paths,members,paired,shared:counts[3],unmatched:paired ? counts[1]+counts[2] : 0};
  }
  async function apply(config) {
    const fresh=prepare(config), oldLayout=X.layout, saved={plans,spec,cache};
    const factors=new Map(X.S.factors);
    const next=oldLayout.rebuild(oldLayout.state(),factors);
    plans=fresh;spec=config;cache=new Map();X.forgetSpans();X.forgetPrepared();
    try {
      for (let k=0;k<X.chunkCount;k++) {
        next.indexChunk(k);
        if (k%2===0) await new Promise(resolve=>setTimeout(resolve,0));
      }
    } catch (error) {
      ({plans,spec,cache}=saved);
      X.S.factors.clear();
      for (const [id,f] of factors) X.S.factors.set(id,f);
      X.forgetSpans();X.forgetPrepared();
      oldLayout.reactivate(next.version);
      throw error;
    }
    try {localStorage.setItem(key,JSON.stringify(config));} catch (_) {X.toast('Download the report to keep these matches.');}
  }
  X.alignment={chunk,review,apply,datasets,get spec(){return spec;}};
})();
