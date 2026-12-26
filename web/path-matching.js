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
  function* finish(tree,rows,rawIndex,tracks,derived) {
    const links=[];
    for (let j=0;j<(tree.links?.length || 0);j+=3) {
      if (j && !(j&65535)) yield;
      const a=rawIndex[tree.links[j]], b=rawIndex[tree.links[j+1]];
      if (a>=0 && b>=0) links.push(a,b,tree.links[j+2]);
    }
    for (let r=1;r<rawIndex.length;r++) {
      if (!(r&65535)) yield;
      if (rawIndex[r]<0) rawIndex[r]=rawIndex[tree.rows[5*r+1]];
    }
    return {rows,links,rawIndex,derived,tracks};
  }

  // With no new ancestors, the retained rows stay in recording order.
  // A skipped flow boundary passes to its first retained descendants.
  const allocate=n=>n>=65536 ? new Float64Array(5*n) : new Array(5*n);
  function* promote(tree,names,intern,matches,removed) {
    const f=tree.rows, n=matches.length, rows=allocate(n-removed);
    const rawIndex=new Int32Array(n), boundary=new Uint32Array(n), tracks=[];
    for (let k=0;k<5;k++) rows[k]=f[k];
    let j=5;
    for (let r=1;r<n;r++) {
      if (!(r&32767)) yield;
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
    return yield* finish(tree,rows,rawIndex,tracks);
  }
  function* matchTree(tree,names,plan) {
    const f=tree.rows, n=f.length/5;
    const matches=new Array(n);
    let matched=false, sameParents=true, removed=0;
    for (let r=0;r<n;r++) {
      if (r && !(r&32767)) yield;
      const p=f[5*r+1];
      const hit=matches[r]=match(p<0 ? plan.root : matches[p],names[f[5*r]]);
      if (r && omit(hit)) removed++;
      if (hit?.rule) matched=true;
      if (hit?.moved) sameParents=false;
    }
    return {matches,matched,sameParents,removed};
  }
  function* projectSteps(tree,names,intern,plan) {
    const f=tree.rows, n=f.length/5;
    if (!plan || !n) return tree;
    const {matches,matched,sameParents,removed}=yield* matchTree(tree,names,plan);
    if (!matched && !removed) return tree;
    if (sameParents) {
      if (removed) return yield* promote(tree,names,intern,matches,removed);
      // Occurrence-specific renames keep row IDs, links and flow geometry.
      // Track indices still use the recorded name of an async flow root.
      let rows,tracks;
      for (let r=1;r<n;r++) {
        if (!(r&32767)) yield;
        if (!matches[r]?.target) continue;
        const name=matches[r].target.at(-1), before=names[f[5*r]];
        if (name===before) continue;
        if (!rows) {
          rows=allocate(n);
          for (let j=0;j<f.length;j++) {
            if (j && !(j&262143)) yield;
            rows[j]=f[j];
          }
        }
        rows[5*r]=intern(name);
        if (f[5*r+4]&1) (tracks ||= [])[r]=before;
      }
      return rows ? {rows,links:tree.links,tracks,timingSource:tree} : tree;
    }
    const moved=yield* relocate(tree,names,matches);
    return moved ? yield* flatten(tree,names,intern,matches,removed,moved) : tree;
  }

  // Keep the original row numbers, including skipped rows. A negative
  // parent ~v identifies a virtual ancestor until its time intervals have
  // been resolved. Only those ancestors need explicit child lists here.
  function* relocate(tree,names,matches) {
    const f=tree.rows, n=matches.length;
    const parents=new Int32Array(n), flows=new Uint32Array(n), virtual=[];
    const groups=new Map();
    const nameOf=r=>r<0 ? virtual[~r].name : matches[r]?.target?.at(-1) ?? names[f[5*r]];
    parents[0]=-1;
    let changed=false;
    for (let r=1;r<n;r++) {
      if (!(r&16383)) yield;
      const p=f[5*r+1], flow=flows[r]=f[5*r+4]&1 ? r : flows[p];
      const retained=p && omit(matches[p]) ? parents[p] : p;
      const rule=matches[r], target=rule?.target || rule?.promoteTo;
      let parent=retained;
      if (target) {
        // Find the deepest common ancestor *occurrence*. Identical names
        // from another call must never capture this span.
        const depth=rule.skip ? target.length : target.length-1, ancestry=[];
        for (let at=parent;at;at=at<0 ? virtual[~at].parent : parents[at]) ancestry.push(at);
        let j=1;
        parent=0;
        while (j<depth && ancestry.length && nameOf(ancestry.at(-1))===target[j]) {
          parent=ancestry.pop();
          j++;
        }
        for (;j<depth;j++) {
          if (!(j&4095)) yield;
          const name=target[j], key=parent+'/'+flow+'/'+name;
          let id=groups.get(key);
          if (id===undefined) {
            id=~virtual.length;
            groups.set(key,id);
            virtual.push({name,depth:j,target,parent,flow,at:r,kids:[]});
            if (parent<0) virtual[~parent].kids.push(id);
          }
          parent=id;
        }
      }
      parents[r]=parent;
      if (omit(rule)) {changed=true;continue;}
      if (parent<0) virtual[~parent].kids.push(r);
      if (parent!==retained || (target && target.at(-1)!==names[f[5*r]])) changed=true;
    }
    if (!changed) return null;
    const parts=yield* intervals(f,virtual);
    return {parents,flows,virtual,parts};
  }

  // Resolve inner groups first. Each connected interval is a projected
  // occurrence with ID n + part index, covering no gaps between calls.
  function* intervals(f,virtual) {
    const n=f.length/5, parts=[];
    const start=r=>r<n ? f[5*r+2] : parts[r-n].start;
    const end=r=>r<n ? Math.round((f[5*r+2]+f[5*r+3])*1000)/1000 : parts[r-n].end;
    const order=(a,b)=>start(a)-start(b) || (a<n ? a : -1)-(b<n ? b : -1);
    for (let i=virtual.length-1;i>=0;i--) {
      if (!(i&4095) && i) yield;
      const group=virtual[i], kids=[];
      for (const id of group.kids) {
        if (id>=0) kids.push(id);
        else {
          const child=virtual[~id];
          for (let j=child.first;j<child.limit;j++) {
            if (!(kids.length&16383) && kids.length) yield;
            kids.push(n+j);
          }
        }
        if (!(kids.length&16383) && kids.length) yield;
      }
      group.kids=kids.length<=8192 ? kids.sort(order) :
        yield* window.TX.rows.sortSteps(Uint32Array.from(kids),order);
      group.first=parts.length;
      let part;
      for (let j=0;j<group.kids.length;j++) {
        if (j && !(j&16383)) yield;
        const r=group.kids[j], a=start(r), b=end(r);
        if (!part || a>part.end) {
          part={group,start:a,end:b,from:j};
          parts.push(part);
        }
        part.end=Math.max(part.end,b);
        part.to=j+1;
      }
      group.limit=parts.length;
    }
    return parts;
  }
  const duration=part=>Math.round((part.end-part.start)*1000)/1000;
  // Setup has the recorded durations already. Preview only the additional
  // ancestors, using exactly the intervals that Apply will materialize.
  function* derivedSteps(tree,names,plan,add) {
    const {matches,sameParents}=yield* matchTree(tree,names,plan);
    if (sameParents) return;
    const moved=yield* relocate(tree,names,matches);
    if (!moved) return;
    for (let j=0;j<moved.parts.length;j++) {
      if (j && !(j&16383)) yield;
      const part=moved.parts[j];
      add(part.group.target,part.group.depth,duration(part));
    }
  }
  // A reversed insertion pass preserves sibling order without allocating
  // a node or child array per call. A virtual group takes the position of
  // its first contributing row. Zero terminates each list (the root is
  // never a child). Follow parents on the way back up, even on deep stacks.
  function* flatten(tree,names,intern,matches,removed,{parents,flows,virtual,parts}) {
    const f=tree.rows, n=matches.length, size=n+parts.length;
    const first=new Uint32Array(size), next=new Uint32Array(size);
    function prepend(p,r) {
      next[r]=first[p];
      first[p]=r;
      if (r<n) parents[r]=p; else parts[r-n].parent=p;
    }
    let g=virtual.length;
    for (let r=n-1;r>0;r--) {
      if (!(r&16383)) yield;
      if (parents[r]>=0 && !omit(matches[r])) prepend(parents[r],r);
      while (g && virtual[g-1].at===r) {
        const node=virtual[--g];
        if (node.parent<0) continue;
        for (let j=node.limit-1;j>=node.first;j--) {
          if (!(j&32767) && j) yield;
          prepend(node.parent,n+j);
        }
      }
    }
    for (let j=0;j<parts.length;j++) {
      if (j && !(j&16383)) yield;
      const {group,from,to}=parts[j];
      for (let k=to-1;k>=from;k--) {
        if (k && !(k&32767)) yield;
        prepend(n+j,group.kids[k]);
      }
    }

    const dest=new Int32Array(size).fill(-1), tracks=[];
    const rows=allocate(size-removed), derived=new Uint8Array(size-removed);
    const parentOf=id=>id<n ? parents[id] : parts[id-n].parent;
    const flowOf=id=>id<n ? flows[id] : parts[id-n].group.flow;
    let id=0;
    for (let r=0;r<size-removed;r++) {
      if (r && !(r&16383)) yield;
      const part=id<n ? null : parts[id-n], p=parentOf(id), flow=flowOf(id);
      const boundary=flow>0 && flow!==flowOf(p);
      const name=part ? part.group.name : matches[id]?.target?.at(-1);
      const flags=part ? 0 : f[5*id+4];
      rows[5*r]=name ? intern(name) : f[5*id];
      rows[5*r+1]=p<0 ? -1 : dest[p];
      rows[5*r+2]=part ? part.start : f[5*id+2];
      rows[5*r+3]=part ? duration(part) : f[5*id+3];
      rows[5*r+4]=boundary ? (f[5*flow+4]|1) : flags&~1;
      if (boundary) tracks[r]=names[f[5*flow]];
      if (part) derived[r]=1;
      dest[id]=r;
      if (first[id]) id=first[id];
      else {
        while (id && !next[id]) id=parentOf(id);
        id=next[id];
      }
    }
    return yield* finish(tree,rows,dest.subarray(0,n),tracks,derived);
  }
  window.ViolinMatching={compile,projectSteps,rulesFor,match,omit,derivedSteps};
})();
