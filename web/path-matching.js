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
  // Link endpoints must survive in their own right. Only after resolving
  // links can we map hidden rows to an ancestor for Timeline coloring.
  function finish(tree,rows,rawIndex,tracks,derived) {
    const links=[];
    for (let j=0;j<(tree.links?.length || 0);j+=3) {
      const a=rawIndex[tree.links[j]], b=rawIndex[tree.links[j+1]];
      if (a>=0 && b>=0) links.push(a,b,tree.links[j+2]);
    }
    for (let r=1;r<rawIndex.length;r++) if (rawIndex[r]<0) rawIndex[r]=rawIndex[tree.rows[5*r+1]];
    return {rows,links,rawIndex,derived,tracks};
  }
  const omit=(rule,only)=>rule?.skip || (only && !rule?.target);

  // With no new ancestors, the retained rows stay in recording order.
  // A skipped flow boundary passes to its first retained descendants.
  function promote(tree,names,intern,matches,only,removed) {
    const f=tree.rows, n=matches.length, rows=new Array(5*(n-removed));
    const rawIndex=new Int32Array(n), boundary=new Uint32Array(n), tracks=[];
    for (let k=0;k<5;k++) rows[k]=f[k];
    let j=5;
    for (let r=1;r<n;r++) {
      const i=5*r, rule=matches[r], p=f[i+1], flow=f[i+4]&1 ? r : boundary[p];
      if (omit(rule,only)) {
        // A negative entry encodes the surviving parent until links have
        // been remapped. It also distinguishes a skip from row zero.
        rawIndex[r]=rawIndex[p]<0 ? rawIndex[p] : ~rawIndex[p];
        boundary[r]=flow;
        continue;
      }
      const id=rawIndex[r]=j/5;
      if (flow) tracks[id]=names[f[5*flow]];
      rows[j++]=rule?.target ? intern(rule.target.at(-1)) : f[i];
      rows[j++]=rawIndex[p]<0 ? ~rawIndex[p] : rawIndex[p];
      rows[j++]=f[i+2];
      rows[j++]=f[i+3];
      rows[j++]=flow ? f[5*flow+4] : f[i+4];
    }
    return finish(tree,rows,rawIndex,tracks);
  }
  function project(tree,names,intern,plan) {
    const f=tree.rows, n=f.length/5;
    if (!plan || !n) return tree;
    const matches=new Array(n);
    let matched=false, sameParents=true, removed=0;
    for (let r=0;r<n;r++) {
      const p=f[5*r+1];
      matches[r]=(p<0 ? plan.root : matches[p])?.children.get(names[f[5*r]]);
      const rule=matches[r];
      if (r && omit(rule,plan.only)) removed++;
      if (!rule?.target && !rule?.skip) continue;
      matched=true;
      // Check the projected ancestors, including earlier skips and renames.
      // Only a move outside this chain can require a virtual ancestor.
      const target=rule.target || rule.promoteTo;
      if (sameParents && target) {
        let j=target.length-(rule.skip ? 1 : 2);
        for (let q=p;q>=0;q=f[5*q+1]) {
          if (q && omit(matches[q],plan.only)) continue;
          if ((matches[q]?.target?.at(-1) ?? names[f[5*q]])!==target[j--]) {
            sameParents=false;
            break;
          }
        }
        if (j!==-1) sameParents=false;
      }
    }
    if (!matched && !plan.only) return tree;
    if (sameParents) {
      if (removed) return promote(tree,names,intern,matches,plan.only,removed);
      // Occurrence-specific renames keep row IDs, links and flow geometry.
      // Track indices still use the recorded name of an async flow root.
      let rows,tracks;
      for (let r=1;r<n;r++) if (matches[r]?.target) {
        const name=matches[r].target.at(-1), before=names[f[5*r]];
        if (name===before) continue;
        rows ||= f.slice();
        rows[5*r]=intern(name);
        if (f[5*r+4]&1) (tracks ||= [])[r]=before;
      }
      return rows ? {rows,links:tree.links,tracks,timingSource:tree} : tree;
    }
    return relocate(tree,names,intern,plan,matches);
  }

  // Moves can create ancestors that have no occurrence in the recording.
  // Build them separately for each flow and each actual parent occurrence.
  function relocate(tree,names,intern,plan,matches) {
    const f=tree.rows, n=matches.length;
    const retained=new Array(n), flows=new Int32Array(n), virtual=[];
    const root={name:names[f[0]],raw:0,depth:0,start:f[2],end:f[2]+f[3],kids:[],flow:0};
    retained[0]=root;
    let changed=false;
    function child(p,name,raw,flow,start,end) {
      const node={p,name,raw,flow,start,end,depth:p.depth+1,kids:[]};
      if (raw<0) virtual.push(node);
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
      if (omit(rule,plan.only)) {retained[r]=parent;changed=true;continue;}
      const start=f[5*r+2];
      retained[r]=child(parent,name,r,flow,start,Math.round((start+f[5*r+3])*1000)/1000);
      changed ||= parent!==retained[p] || name!==names[f[5*r]];
    }
    if (!changed) return tree;
    function children(node) {
      if (!node.virtual) return node.kids;
      const kids=[];
      for (const k of node.kids) {
        if (k.raw>=0) kids.push(k);
        else for (const part of k.parts) kids.push(part);
      }
      return kids;
    }
    // Resolve virtual children before their parents. Each derived ancestor
    // covers only the union of its children, never the gaps between calls.
    for (let i=virtual.length-1;i>=0;i--) {
      const node=virtual[i], kids=children(node);
      kids.sort((a,b)=>a.start-b.start || a.raw-b.raw);
      const parts=node.parts=[];
      for (const k of kids) {
        let group=parts.at(-1);
        if (!group || k.start>group.end) {
          group={name:node.name,raw:-1,flow:node.flow,start:k.start,end:k.end,kids:[]};
          parts.push(group);
        }
        group.kids.push(k);group.end=Math.max(group.end,k.end);
      }
    }
    const rows=[], rawIndex=new Int32Array(n).fill(-1), derived=[],tracks=[];
    // An iterative preorder handles arbitrarily deep recordings and targets.
    const pending=[root], parents=[-1], parentFlows=[0];
    while (pending.length) {
      const node=pending.pop(), parent=parents.pop(), parentFlow=parentFlows.pop();
      const r=rows.length/5, raw=node.raw, flow=node.flow;
      const flags=raw>=0 ? f[5*raw+4] : 0;
      const boundary=flow!==parentFlow && flow>0;
      rows.push(intern(node.name),parent,node.start,raw>=0 ? f[5*raw+3] :
        Math.round((node.end-node.start)*1000)/1000,boundary ? (f[5*flow+4]|1) : flags&~1);
      if (boundary) tracks[r]=names[f[5*flow]];
      if (raw<0) derived[r]=1; else rawIndex[raw]=r;
      const kids=children(node);
      for (let k=kids.length-1;k>=0;k--) {
        pending.push(kids[k]);parents.push(r);parentFlows.push(flow);
      }
    }
    return finish(tree,rows,rawIndex,tracks,derived);
  }
  window.ViolinMatching={compile,project};
})();
