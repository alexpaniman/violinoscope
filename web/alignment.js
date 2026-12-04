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
  X.on('chunk',k=>{
    const c=X.recordedChunk(k);
    c.trees.forEach((source,j)=>{
      const u=X.data.units[k*X.meta.chunk+j], id=dataset(u);
      if (!recordings.has(id)) recordings.set(id,{children:new Map()});
      addTree(recordings.get(id),source,c.names,u.g);
    });
  });
  function addTree(root,t,names,group) {
    const f=t.rows, stack=[];
    for (let r=0;r<f.length/5;r++) {
      const parent=stack[f[5*r+1]] || root, name=names[f[5*r]];
      let row=parent.children.get(name);
      if (!row) {
        const path=[...(parent.path || []),name];
        row={name,path,key:JSON.stringify(path),calls:0,us:0,derived:0,groups:new Set(),children:new Map()};
        parent.children.set(name,row);
      }
      stack[r]=row;
      row.groups.add(group);
      if (t.derived?.[r]) row.derived++; else row.calls++;
      row.us+=f[5*r+3];
    }
  }
  function review(config,roles) {
    const paths=new Map(), presence=new Map(), counts=[0,0,0,0], members=[new Set(),new Set()];
    // A recorded path can occur in multiple display groups in the same input.
    for (const [id,root] of recordings) {
      const spec=Object.hasOwn(config,id) ? config[id] : {};
      const rules=new Map([...(spec.rules || []),...(spec.only ? spec.admitted || [] : [])]
        .map(r=>[JSON.stringify(r.from),r.to]));
      const entries=new Map();
      paths.set(id,entries);
      function visit(n,parent) {
        const explicit=rules.has(n.key), to=explicit ? rules.get(n.key) :
          spec.only && parent.length ? null : [...parent,n.name];
        let sides=0;
        for (const group of n.groups) {
          if (roles[group]==='left') {sides|=1;members[0].add(id);}
          if (roles[group]==='right') {sides|=2;members[1].add(id);}
        }
        const dest=to && JSON.stringify(to);
        if (to && n.path.length>1 && sides) presence.set(dest,(presence.get(dest)||0)|sides);
        entries.set(n.key,{from:n.path,to,dest,sides});
        for (const child of n.children.values()) visit(child,to || parent);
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
  function catalog(id,config=null) {
    const plan=compile(config,X.UNIT);
    const root={children:new Map()};
    if (!plan) return recordings.get(id) || root;
    for (let k=0;k<X.chunkCount;k++) {
      const c=X.recordedChunk(k);
      if (!c) continue;
      const dict=projector(c.names);
      c.trees.forEach((source,j)=>{
        if (dataset(X.data.units[k*X.meta.chunk+j])!==id) return;
        addTree(root,dict.tree(source,plan),dict.names,X.data.units[k*X.meta.chunk+j].g);
      });
    }
    return root;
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
  X.alignment={chunk,catalog,review,apply,datasets,get spec(){return spec;}};
})();
