// The editor groups exact projected paths. Rules always address the original recording.
(function () {
  'use strict';
  const X=window.TX;
  const escapeName=s=>s.replaceAll('\\','\\\\').replaceAll('/','\\/');
  const display=path=>path.map(escapeName).join(' / ');
  function parsePath(text) {
    const names=[];
    let name='', escaped=false;
    for (const ch of text) {
      if (escaped) {name+=ch;escaped=false;}
      else if (ch==='\\') escaped=true;
      else if (ch==='/') {names.push(name.trim());name='';}
      else name+=ch;
    }
    names.push(name.trim());
    if (escaped || names.length<2 || names[0]!==X.UNIT || names.some(n=>!n)) return null;
    return names;
  }
  // Captions can fold recursion. Editing always uses the full escaped path.
  function caption(path) {
    const parts=[];
    for (let i=0;i<path.length;) {
      let end=i+1;
      while (end<path.length && path[end]===path[i]) end++;
      parts.push(path[i]+(end>i+1 ? ' ×'+(end-i) : ''));
      i=end;
    }
    return display(parts);
  }
  // For a query across path separators, each child resumes its parent's
  // substring match. Keep only the length of the matched prefix, even
  // when a pasted path contains thousands of components.
  function pathMatcher(query) {
    const failure=new Uint32Array(query.length);
    function advance(k,ch) {
      while (k && ch!==query[k]) k=failure[k-1];
      return ch===query[k] ? k+1 : k;
    }
    for (let j=1;j<query.length;j++) failure[j]=advance(failure[j-1],query[j]);
    return (k,text)=>{
      for (let j=0;j<text.length && k<query.length;j++) k=advance(k,text[j]);
      return k;
    };
  }
  // Parents precede children. An unquoted search can include a whole path.
  function* matching(nodes,q,first=0) {
    const hits=new Uint8Array(nodes.length);
    const match=(q.includes('/') || q.includes('\\')) && pathMatcher(q);
    const progress=match && new Uint32Array(nodes.length);
    for (const n of nodes) {
      if ((n.index&8191)===8191) yield;
      if (n.depth<first) continue;
      if (match && hits[n.parent.index]) {hits[n.index]=1;continue;}
      // The row shows the literal name. Also accept escaped paths copied
      // from the editor, including queries that span multiple components.
      const name=n.name.toLowerCase();
      if (name.includes(q)) {hits[n.index]=1;continue;}
      if (!match) continue;
      const k=n.depth===first ? 0 : match(progress[n.parent.index],' / ');
      progress[n.index]=match(k,name.includes('/') || name.includes('\\') ? escapeName(name) : name);
      if (progress[n.index]===q.length) hits[n.index]=1;
    }
    return hits;
  }
  // Search the original call tree at most once per translated dataset.
  // Renaming a parent can change hundreds of thousands of descendants.
  // Do not materialize or cache a full path string for each one.
  function* search(graph,value) {
    let visited=0;
    // Quoted names address the span itself, wherever it was called.
    // Keep literal slashes and internal quotes, including in an old name.
    if (value.length>=2 && value[0]==='"' && value.at(-1)==='"') {
      const name=value.slice(1,-1), hits=new Uint8Array(graph.nodes.length);
      for (const n of graph.order) {
        if (!(++visited&16383)) yield;
        if (n.name===name) hits[n.index]=1;
      }
      for (const {recording,renamed,targets} of graph.aliases) {
        for (const i of renamed) {
          if (!(++visited&16383)) yield;
          if (recording.nodes[i].name===name) hits[targets[i].index]=1;
        }
      }
      return {hits};
    }
    const q=value.toLowerCase(), hits=yield* matching(graph.nodes,q);
    const path=q.includes('/') && parsePath(value);
    let exact=path && graph.find(path);
    for (const {recording,renamed,targets} of graph.aliases) {
      const raw=yield* matching(recording.nodes,q);
      const source=path && recording.find(path);
      for (const i of renamed) {
        if (!(++visited&16383)) yield;
        if (raw[i]) hits[targets[i].index]=1;
        if (i===source?.index && !exact?.datasets) exact=targets[i];
      }
    }
    if (exact) hits[exact.index]=1;
    return {hits,exact};
  }
  const inside=(path,ancestor)=>path.length>=ancestor.length && ancestor.every((name,i)=>name===path[i]);
  const equal=(a,b)=>a?.length===b.length && inside(a,b);
  function configFor(config,id) {
    return Object.hasOwn(config,id) ? config[id] : {};
  }
  function put(config,id,value) {
    const next={...config,[id]:value};
    if (!value.rules?.length && !value.only) delete next[id];
    return next;
  }
  function* strictSteps(config,id,only,review) {
    const spec={...configFor(config,id),only};
    delete spec.admitted;
    delete spec.subtrees;
    if (only) Object.assign(spec,yield* review.paths.get(id).matchedFilter(review.paths.size));
    return put(config,id,spec);
  }

  // Scope is a subset of the source row. An explicit drag folds a branch
  // onto another recording's branch without joining two calls in one input.
  function canMerge(source,ids,target) {
    if (!source?.depth || !target?.depth || !ids.length) return false;
    if (source.pos<=target.pos && target.pos<source.end) return false;
    return ids.every(id=>source.datasets.includes(id) && !target.datasets.includes(id));
  }
  // Only restore an unambiguous original. An inferred level or a recorded
  // match has no distinct destination, so let the user name one instead.
  function originalPath(leaf,ids) {
    let path;
    for (const id of ids) {
      const sources=leaf.sources(id), source=sources.next().value;
      if (!source || !sources.next().done) return null;
      const candidate=source.path;
      if (path && !equal(path,candidate)) return null;
      path=candidate;
    }
    return equal(path,leaf.path) ? null : path;
  }
  function move(config,review,leaf,to,ids=leaf.datasets) {
    const start=leaf.path, parent=start.slice(0,-1);
    if (!leaf.depth || equal(to,start)) return config;
    const rebase=path=>[...(to || parent),...path.slice(start.length)];
    let next=config;
    for (const id of ids) {
      if (!leaf.datasets.includes(id)) continue;
      const spec=configFor(config,id), paths=review.paths.get(id);
      // The projection retains references to the original rules. Use them
      // as keys so a small edit needn't serialize every saved path.
      const rules=new Map((spec.rules||[]).map(r=>[r,r]));
      const admitted=new Map((spec.admitted||[]).map(r=>[r,r]));
      // Unedited descendants follow their nearest translated ancestor.
      // Rebase explicit exceptions, including those creating a virtual parent.
      function set(source,dest,direct) {
        const k=paths.rules.get(source) || source, record={from:source.path,to:dest};
        const before=paths.parent(source).path;
        const inherited=inside(before,start) ? rebase(before) : before;
        if (!dest && !equal(parent,inherited)) record.promoteTo=parent;
        if (!spec.only && equal(dest,[...inherited,source.name])) rules.delete(k);
        else if (direct || rules.has(k)) {rules.set(k,record);admitted.delete(k);}
        else admitted.set(k,record);
      }
      for (const [source,rule] of paths.rules) {
        if (rule.promoteTo && inside(rule.promoteTo,start))
          rules.set(rule,{...rule,promoteTo:rebase(rule.promoteTo)});
        if (rule.to && rule.to.length>start.length && inside(rule.to,start))
          set(source,rebase(rule.to),false);
      }
      for (const source of leaf.sources(id)) set(source,to,true);
      const value={...spec,rules:[...rules.values()]};
      if (spec.only && !spec.subtrees) value.admitted=[...admitted.values()];
      next=put(next,id,value);
    }
    return next;
  }
  function mergeHere(config,review,target) {
    // All contributors are disjoint, so every move can use the same
    // immutable projection and the whole gesture undoes in one step.
    const to=target.path;
    for (const source of target.peers || []) if (source!==target)
      config=move(config,review,source,to);
    return config;
  }
  X.setupModel={display,caption,parsePath,equal,matching,search,canMerge,originalPath,move,mergeHere,strictSteps,configFor,put};
})();
