// The editor groups exact projected paths. Rules always address the original recording.
(function () {
  'use strict';
  const X=window.TX, key=JSON.stringify;
  const inside=(path,ancestor)=>path.length>=ancestor.length && ancestor.every((name,i)=>name===path[i]);
  function graph(review) {
    const nodes=[], byPath=new Map();
    function node(path) {
      const id=key(path);
      if (byPath.has(id)) return byPath.get(id);
      const parent=path.length ? node(path.slice(0,-1)) : null;
      const n={path,id,name:path.at(-1),depth:path.length-1,kids:new Map(),mask:0,
        datasets:new Set(),weights:[0,0],index:nodes.length,parent};
      nodes.push(n);byPath.set(id,n);
      if (parent) parent.kids.set(n.name,n.index);
      return n;
    }
    node([]);
    for (const [dataset,paths] of review.paths) for (const {to,sides,weights} of paths.values()) {
      if (!to || !sides) continue;
      const n=node(to);
      n.mask|=sides;n.datasets.add(dataset);
      for (let i=0;i<2;i++) n.weights[i]+=weights[i];
    }
    // Virtual ancestors have no recorded duration. Give them room for their children.
    for (let i=nodes.length-1;i>=0;i--) {
      const n=nodes[i], childWeight=[0,0], recorded=n.mask;
      for (const child of n.kids.values()) {
        const c=nodes[child];
        n.mask|=c.mask;
        for (const id of c.datasets) n.datasets.add(id);
        for (let j=0;j<2;j++) childWeight[j]+=c.weights[j];
      }
      for (let j=0;j<2;j++) if (!(recorded & (1<<j))) n.weights[j]=childWeight[j];
      // Zero-duration paths also need a selectable rectangle and a search entry.
      n.weight=Math.max(0.001,n.weights[0]+n.weights[1]);
      n.datasets=new Set([...n.datasets].sort());
      n.kids=new Map([...n.kids].sort(([a],[b])=>a<b?-1:a>b?1:0));
    }
    const root=nodes[0];
    const total=[...root.kids.values()].reduce((v,i)=>v+nodes[i].weight,0);
    const chart=X.flameGeometry.chartTree(nodes,0,i=>nodes[i].weight,1/(total||1));
    return {nodes,byPath,chart,totalMs:root.weights.reduce((a,b)=>a+b,0)/1000,bars:new Map(chart.rects.map(r=>[r.node.id,r]))};
  }
  function chain(a,b) {
    if (!a || !b || a.depth<1 || b.depth<1) return [];
    if (inside(a.path,b.path)) [a,b]=[b,a];
    if (!inside(b.path,a.path)) return [];
    const result=[];
    for (let n=b;n!==a;n=n.parent) result.unshift(n);
    return [a,...result];
  }
  function canMerge(selection,target) {
    if (!selection.length || !target || target.depth<1) return false;
    const top=selection[0], leaf=selection.at(-1);
    return target.depth>=top.depth && inside(target.path,top.parent.path) &&
      !inside(target.path,top.path) && target.mask!==leaf.mask;
  }
  function configFor(config,id) {
    return Object.hasOwn(config,id) ? config[id] : {};
  }
  function put(config,id,value) {
    const next={...config,[id]:value};
    if (!value.rules?.length && !value.only) delete next[id];
    return next;
  }
  function move(config,review,leaf,to) {
    let next=config;
    for (const id of leaf.datasets) {
      const spec=configFor(config,id), paths=review.paths.get(id);
      const rules=new Map((spec.rules||[]).map(r=>[key(r.from),r]));
      const admitted=new Map((spec.admitted||[]).map(r=>[key(r.from),r]));
      const parent=leaf.path.slice(0,-1);
      const rebase=path=>[...(to || parent),...path.slice(leaf.path.length)];
      // Descendants inherit their parent's translation. Rewrite only explicit
      // exceptions, including an entry that creates a virtual ancestor.
      for (const [k,r] of paths) {
        const rule=rules.get(k);
        if (rule?.promoteTo && inside(rule.promoteTo,leaf.path))
          rules.set(k,{...rule,promoteTo:rebase(rule.promoteTo)});
        if (!r.to || !inside(r.to,leaf.path)) continue;
        const isLeaf=r.to.length===leaf.path.length;
        if (!isLeaf && !rules.has(k) && !admitted.has(k)) continue;
        const dest=to===null && isLeaf ? null : rebase(r.to);
        if (key(dest)===r.dest) continue;
        const record={from:r.from,to:dest};
        // Skipping a translated node keeps its children under the displayed parent.
        if (!dest && key(parent)!==key(r.parent)) record.promoteTo=parent;
        if (isLeaf || rules.has(k)) {rules.set(k,record);admitted.delete(k);}
        else admitted.set(k,record);
      }
      const value={...spec,rules:[...rules.values()]};
      if (spec.only) value.admitted=[...admitted.values()];
      next=put(next,id,value);
    }
    return next;
  }
  function strict(config,id,only,roles) {
    const spec={...configFor(config,id),only};delete spec.admitted;
    if (only) {
      const r=X.alignment.review({...config,[id]:{...spec,only:false}},roles);
      const explicit=new Set((spec.rules||[]).map(r=>key(r.from)));
      spec.admitted=[...(r.paths.get(id)||[])].filter(([k,r])=>r.shared && !explicit.has(k))
        .map(([,r])=>({from:r.from,to:r.to}));
    }
    return put(config,id,spec);
  }
  X.setupModel={graph,chain,canMerge,move,strict,configFor,put};
})();
