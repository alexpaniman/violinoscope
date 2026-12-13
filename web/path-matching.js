// Project exact recorded paths into a shared tree. The recording is immutable.
(function () {
  'use strict';
  function trie() { return {children:new Map(),target:null}; }
  function compile(spec,unit) {
    if (!spec || (!spec.only && !spec.rules?.length)) return null;
    const root=trie();
    let changesPaths=false;
    const rules=[...(spec.rules || []),...(spec.only ? spec.admitted || [] : [])];
    for (const {from,to,promoteTo} of rules) {
      const valid=(p,min=2)=>Array.isArray(p) && p.length>=min && p[0]===unit &&
        p.every(name=>typeof name==='string' && name.trim());
      if (!valid(from) || (to!==null && !valid(to))) throw Error('Each path must start at the unit and end at a span.');
      if (promoteTo!==undefined && (to!==null || !valid(promoteTo,1))) throw Error('Only a skipped span can specify a parent for its children.');
      let n=root;
      for (const name of from) {
        if (!n.children.has(name)) n.children.set(name,trie());
        n=n.children.get(name);
      }
      if (n.target || n.skip) throw Error('A recorded path has two destinations.');
      n.target=to;
      n.skip=to===null;
      n.promoteTo=promoteTo;
      changesPaths ||= to===null || from.length!==to.length || from.some((s,i)=>s!==to[i]);
    }
    return changesPaths || spec.only ? {root,only:!!spec.only} : null;
  }
  function project(tree,names,intern,plan) {
    const f=tree.rows, n=f.length/5;
    if (!plan || !n) return tree;
    const matches=new Array(n);
    let matched=false;
    for (let r=0;r<n;r++) {
      const p=f[5*r+1];
      matches[r]=(p<0 ? plan.root : matches[p])?.children.get(names[f[5*r]]);
      if (matches[r]?.target || matches[r]?.skip) matched=true;
    }
    if (!matched && !plan.only) return tree;
    const retained=new Array(n), flows=new Int32Array(n);
    const root={name:names[f[0]],raw:0,depth:0,start:f[2],end:f[2]+f[3],kids:[],flow:0};
    retained[0]=root;
    let changed=false;
    function child(p,name,raw,flow,start,end) {
      const node={p,name,raw,flow,start,end,depth:p.depth+1,kids:[]};
      p.kids.push(node);
      return node;
    }
    for (let r=1;r<n;r++) {
      const p=f[5*r+1], flow=flows[r]=f[5*r+4]&1 ? r : flows[p];
      let parent=retained[p], name=names[f[5*r]];
      const rule=matches[r], target=rule?.target || rule?.promoteTo;
      if (target) {
        const depth=rule.skip ? target.length : target.length-1;
        // Find the deepest common ancestor *occurrence*. Identical names from
        // another call must never capture this span.
        const ancestry=[];
        for (let at=parent;at;at=at.p) ancestry[at.depth]=at;
        let j=1;
        while (j<depth && ancestry[j]?.name===target[j]) j++;
        parent=ancestry[j-1];
        for (;j<depth;j++) {
          const key=JSON.stringify([flow,target[j]]);
          const groups=parent.virtual ||= new Map();
          if (!groups.has(key)) groups.set(key,child(parent,target[j],-1,flow,Infinity,-Infinity));
          parent=groups.get(key);
        }
        name=target.at(-1);
      }
      if (rule?.skip || (!target && plan.only)) {retained[r]=parent;changed=true;continue;}
      const start=f[5*r+2];
      retained[r]=child(parent,name,r,flow,start,Math.round((start+f[5*r+3])*1000)/1000);
      changed ||= parent!==retained[p] || name!==names[f[5*r]];
    }
    if (!changed) return tree;
    // A derived ancestor covers only the union of its children. Separate
    // disjoint intervals so a gap can never become measured work.
    function components(node) {
      const kids=node.kids.flatMap(k=>k.raw<0 ? components(k) : [k]);
      kids.sort((a,b)=>a.start-b.start || a.raw-b.raw);
      const out=[];
      for (const k of kids) {
        let group=out.at(-1);
        if (!group || k.start>group.end) {
          group={...node,start:k.start,end:k.end,kids:[]};
          out.push(group);
        }
        group.kids.push(k);group.end=Math.max(group.end,k.end);
      }
      return out;
    }
    const rows=[], rawIndex=new Int32Array(n).fill(-1), derived=[],tracks=[];
    function write(node,parent,parentFlow) {
      const r=rows.length/5, raw=node.raw, flow=node.flow;
      const flags=raw>=0 ? f[5*raw+4] : 0;
      const boundary=flow!==parentFlow && flow>0;
      rows.push(intern(node.name),parent,node.start,raw>=0 ? f[5*raw+3] :
        Math.round((node.end-node.start)*1000)/1000,boundary ? (f[5*flow+4]|1) : flags&~1);
      if (boundary) tracks[r]=names[f[5*flow]];
      if (raw<0) derived[r]=1; else rawIndex[raw]=r;
      const kids=raw<0 ? node.kids : node.kids.flatMap(k=>k.raw<0 ? components(k) : [k]);
      for (const k of kids) write(k,r,flow);
    }
    write(root,-1,0);
    const links=[];
    for (let j=0;j<(tree.links?.length || 0);j+=3) {
      const a=rawIndex[tree.links[j]], b=rawIndex[tree.links[j+1]];
      if (a>=0 && b>=0) links.push(a,b,tree.links[j+2]);
    }
    // Hidden recorded rows inherit their nearest visible ancestor's attribution.
    for (let r=1;r<n;r++) if (rawIndex[r]<0) rawIndex[r]=rawIndex[f[5*r+1]];
    return {rows,links,rawIndex,derived,tracks};
  }
  window.ViolinMatching={compile,project};
})();
