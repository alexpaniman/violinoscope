// Project exact recorded paths into a shared tree. The recording is immutable.
(function () {
  'use strict';
  function trie() { return {children:new Map(),target:null}; }
  // Both the draft and the applied projection walk this trie. Explicit
  // translations take precedence over the inherited subtree filter.
  const excluded={keep:false};
  const omit=rule=>rule?.skip || (rule?.keep===false && !rule.target);
  function match(parent,name) {
    return parent?.children?.get(name) ?? (parent?.keep===false ? excluded : undefined);
  }
  function rulesFor(spec,unit) {
    if (!spec) return null;
    if (spec.subtrees!==undefined && (!spec.only || spec.admitted!==undefined || !Array.isArray(spec.subtrees)))
      throw Error('Choose a single format for the matched path filter.');
    if (!spec.only && !spec.rules?.length) return null;
    const root=trie();
    const valid=(p,min=2)=>Array.isArray(p) && p.length>=min && p[0]===unit &&
      p.every(name=>typeof name==='string' && name.trim());
    const nodes=[root];
    function source(from) {
      if (!valid(from)) throw Error('Each path must start at the unit and end at a span.');
      let n=root;
      for (const name of from) {
        if (!n.children.has(name)) {
          const child=trie();
          n.children.set(name,child);
          nodes.push(child);
        }
        n=n.children.get(name);
      }
      return n;
    }
    // An explicit admission list starts closed. An inherited filter starts
    // open at the unit and changes only at the given recorded paths.
    const branches=spec.only && spec.subtrees;
    root.keep=!spec.only || !!branches;
    for (const {from,keep} of branches || []) {
      const n=source(from);
      if (typeof keep!=='boolean' || n.keep!==undefined) throw Error('Invalid matched subtree.');
      n.keep=keep;
    }
    let changesPaths=!root.keep || !!branches?.length;
    const rules=[...(spec.rules || []),...(spec.only ? spec.admitted || [] : [])];
    for (const rule of rules) {
      const {from,to,promoteTo}=rule, n=source(from);
      if (to!==null && !valid(to)) throw Error('Each path must start at the unit and end at a span.');
      if (promoteTo!==undefined && (to!==null || !valid(promoteTo,1))) throw Error('Only a skipped span can specify a parent for its children.');
      if (n.rule) throw Error('A recorded path has two destinations.');
      n.rule=rule;
      n.target=to;
      n.skip=to===null;
      n.promoteTo=promoteTo;
      changesPaths ||= to===null || from.length!==to.length || from.some((s,i)=>s!==to[i]);
    }
    for (const n of nodes) for (const c of n.children.values()) c.keep ??= n.keep;
    // Whether the target introduces a different parent depends only on
    // this exact recorded path. Resolve it once, including ancestor skips
    // and renames. A moved ancestor also forces the occurrence slow path.
    for (const n of nodes) if (n.rule && (n.target || n.promoteTo)) {
      const {from}=n.rule, target=n.target || n.promoteTo;
      let ancestor=root, j=0;
      for (let k=0;k<from.length-1;k++) {
        ancestor=ancestor.children.get(from[k]);
        if (k && omit(ancestor)) continue;
        if ((ancestor.target?.at(-1) ?? from[k])!==target[j++]) {n.moved=true;break;}
      }
      if (j!==target.length-(n.skip ? 0 : 1)) n.moved=true;
    }
    return {root,changesPaths};
  }
  function compile(spec,unit) {
    const plan=rulesFor(spec,unit);
    return plan?.changesPaths ? plan : null;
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

  // With no new ancestors, the retained rows stay in recording order.
  // A skipped flow boundary passes to its first retained descendants.
  function promote(tree,names,intern,matches,removed) {
    const f=tree.rows, n=matches.length, rows=new Array(5*(n-removed));
    const rawIndex=new Int32Array(n), boundary=new Uint32Array(n), tracks=[];
    for (let k=0;k<5;k++) rows[k]=f[k];
    let j=5;
    for (let r=1;r<n;r++) {
      const i=5*r, rule=matches[r], p=f[i+1], flow=f[i+4]&1 ? r : boundary[p];
      if (omit(rule)) {
        // A negative entry encodes the surviving parent until links have
        // been remapped. It also distinguishes a skip from row zero.
        rawIndex[r]=rawIndex[p]<0 ? rawIndex[p] : ~rawIndex[p];
        boundary[r]=flow;
        continue;
      }
      const id=rawIndex[r]=j/5;
      if (flow) tracks[id]=names[f[5*flow]];
      const name=rule?.target?.at(-1);
      rows[j++]=name && name!==names[f[i]] ? intern(name) : f[i];
      rows[j++]=rawIndex[p]<0 ? ~rawIndex[p] : rawIndex[p];
      rows[j++]=f[i+2];
      rows[j++]=f[i+3];
      rows[j++]=flow ? f[5*flow+4] : f[i+4];
    }
    return finish(tree,rows,rawIndex,tracks);
  }
  function matchTree(tree,names,plan) {
    const f=tree.rows, n=f.length/5;
    const matches=new Array(n);
    let matched=false, sameParents=true, removed=0;
    for (let r=0;r<n;r++) {
      const p=f[5*r+1];
      const hit=matches[r]=match(p<0 ? plan.root : matches[p],names[f[5*r]]);
      if (r && omit(hit)) removed++;
      if (hit?.rule) matched=true;
      if (hit?.moved) sameParents=false;
    }
    return {matches,matched,sameParents,removed};
  }
  function project(tree,names,intern,plan) {
    const f=tree.rows, n=f.length/5;
    if (!plan || !n) return tree;
    const {matches,matched,sameParents,removed}=matchTree(tree,names,plan);
    if (!matched && !removed) return tree;
    if (sameParents) {
      if (removed) return promote(tree,names,intern,matches,removed);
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
    const moved=relocate(tree,names,matches);
    return moved ? flatten(tree,names,intern,moved) : tree;
  }

  // Moves can create ancestors that have no occurrence in the recording.
  // Build them separately for each flow and each actual parent occurrence.
  function relocate(tree,names,matches) {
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
          if (!groups.has(key)) {
            const group=child(parent,target[j],-1,flow,Infinity,-Infinity);
            group.target=target;
            groups.set(key,group);
          }
          parent=groups.get(key);
        }
        name=target.at(-1);
      }
      if (omit(rule)) {retained[r]=parent;changed=true;continue;}
      const start=f[5*r+2];
      retained[r]=child(parent,name,r,flow,start,Math.round((start+f[5*r+3])*1000)/1000);
      changed ||= parent!==retained[p] || name!==names[f[5*r]];
    }
    if (!changed) return null;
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
    return {root,children,virtual};
  }
  const duration=node=>Math.round((node.end-node.start)*1000)/1000;
  // Setup already has the measured occurrences. The only additional
  // contribution is the union of each derived parent's child intervals.
  function derivedDurations(tree,names,plan,add) {
    const {matches,sameParents}=matchTree(tree,names,plan);
    if (sameParents) return;
    const moved=relocate(tree,names,matches);
    if (!moved) return;
    for (const n of moved.virtual) for (const part of n.parts) add(n.target,n.depth,duration(part));
  }
  function flatten(tree,names,intern,{root,children}) {
    const f=tree.rows, rows=[], rawIndex=new Int32Array(f.length/5).fill(-1), derived=[],tracks=[];
    // An iterative preorder handles arbitrarily deep recordings and targets.
    const pending=[root], parents=[-1], parentFlows=[0];
    while (pending.length) {
      const node=pending.pop(), parent=parents.pop(), parentFlow=parentFlows.pop();
      const r=rows.length/5, raw=node.raw, flow=node.flow;
      const flags=raw>=0 ? f[5*raw+4] : 0;
      const boundary=flow!==parentFlow && flow>0;
      rows.push(intern(node.name),parent,node.start,raw>=0 ? f[5*raw+3] : duration(node),
        boundary ? (f[5*flow+4]|1) : flags&~1);
      if (boundary) tracks[r]=names[f[5*flow]];
      if (raw<0) derived[r]=1; else rawIndex[raw]=r;
      const kids=children(node);
      for (let k=kids.length-1;k>=0;k--) {
        pending.push(kids[k]);parents.push(r);parentFlows.push(flow);
      }
    }
    return finish(tree,rows,rawIndex,tracks,derived);
  }
  window.ViolinMatching={compile,project,rulesFor,match,omit,derivedDurations};
})();
