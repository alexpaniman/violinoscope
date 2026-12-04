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
  function catalog(id,config=null) {
    const plan=compile(config,X.UNIT);
    const root={children:new Map()};
    for (let k=0;k<X.chunkCount;k++) {
      const c=X.recordedChunk(k);
      if (!c) continue;
      const dict=plan && projector(c.names), names=dict?.names || c.names;
      c.trees.forEach((source,j)=>{
        if (dataset(X.data.units[k*X.meta.chunk+j])!==id) return;
        const t=plan ? dict.tree(source,plan) : source, f=t.rows, stack=[];
        for (let r=0;r<f.length/5;r++) {
          const p=stack[f[5*r+1]] || root, name=names[f[5*r]];
          if (!p.children.has(name)) p.children.set(name,{name,path:[...(p.path || []),name],calls:0,us:0,derived:0,children:new Map()});
          const row=stack[r]=p.children.get(name);
          if (t.derived?.[r]) row.derived++; else row.calls++;
          row.us+=f[5*r+3];
        }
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
  X.alignment={chunk,catalog,apply,datasets,get spec(){return spec;}};
})();
