// The editor groups exact projected paths. Rules always address the original recording.
(function () {
  'use strict';
  const X=window.TX, key=JSON.stringify;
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
  // Labels can fold recursion. Editing and accessible names use the full,
  // escaped path so a label can never become a recorded key.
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
  const presence=['','Left','Right','Both'];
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
  // Parents precede children. Propagate matching paths to descendants.
  function* matching(nodes,q,first=0) {
    const hits=new Uint8Array(nodes.length);
    const match=(q.includes('/') || q.includes('\\')) && pathMatcher(q);
    const progress=match && new Uint32Array(nodes.length);
    for (const n of nodes) {
      if ((n.index&8191)===8191) yield;
      if (n.depth<first) continue;
      if (hits[n.parent.index]) {hits[n.index]=1;continue;}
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
      for (const n of graph.items) {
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
        if (i===source?.index && !exact?.mask) exact=targets[i];
      }
    }
    if (exact) hits[exact.index]=1;
    return {hits,exact};
  }
  const inside=(path,ancestor)=>path.length>=ancestor.length && ancestor.every((name,i)=>name===path[i]);
  // Keep a recorded zero ahead of a missing observation in either order.
  function durationOrder(side,ascending) {
    const sign=ascending ? 1 : -1;
    if (side==='total') return (a,b)=>sign*((a.left+a.right)-(b.left+b.right)) || a.index-b.index;
    const mask=side==='left' ? 1 : 2;
    return (a,b)=>Number(!!(b.mask&mask))-Number(!!(a.mask&mask)) ||
      sign*(a[side]-b[side]) || a.index-b.index;
  }
  const byDuration=durationOrder('total',false);
  // Determine the requested path's rank in the same pass as filtering.
  // A pasted full path can land far below the initial viewport.
  function* pathRows(graph,value,narrow,compare,reveal) {
    if (!value && !narrow && !reveal) {
      const results=yield* X.rows.orderedSteps(graph.items.slice(),compare,0,64);
      return {results,cursor:0,match:null};
    }
    const {hits,exact}=value ? yield* search(graph,value) : {};
    const target=reveal || exact;
    let found=false, rank=0, visited=0;
    const rows=[];
    for (const n of graph.items) {
      if (!(++visited&16383)) yield;
      if ((narrow && n.mask===3) || (hits && !hits[n.index])) continue;
      rows.push(n);
      if (n===target) found=true;
      else if (target && compare(n,target)<0) rank++;
    }
    const cursor=found ? rank : 0;
    const results=yield* X.rows.orderedSteps(rows,compare,Math.max(0,cursor-32),cursor+64);
    return {results,cursor,match:found ? target : null};
  }
  function* graph(review,suggest) {
    const {nodes,find,counts}=review,items=[];
    let longest=null;
    // Keep an entry for a zero-duration observation. Ignore paths that
    // belong only to inactive groups, including their virtual ancestors.
    for (const n of nodes) {
      if ((n.index&16383)===16383) yield;
      n.weight=n.mask ? Math.max(.001,n.left+n.right) : 0;
      n.bar=null;
      if (n.depth<=0 || !n.mask) continue;
      items.push(n);
      // Use the table's default ranking, independent of searches and
      // sort changes. Inclusive times of nested paths are not additive.
      if (review.paired && n.mask!==3 && (!longest || byDuration(n,longest)<0)) longest=n;
    }
    const root=nodes[0];
    let total=0;
    if (root.kids) for (const i of root.kids.values()) total+=nodes[i].weight;
    const order=(a,b)=>nodes[a].name<nodes[b].name ? -1 : nodes[a].name>nodes[b].name ? 1 : 0;
    const chart=yield* X.flameGeometry.chartSteps(nodes,0,i=>nodes[i].weight,1/(total||1),order);
    for (let i=0;i<chart.rects.length;i++) {
      if ((i&16383)===16383) yield;
      const bar=chart.rects[i];
      bar.node.bar=bar;
    }
    const suggestions=suggest && counts[1] && counts[2] ? yield* possiblePairs(items,counts) : null;
    return {nodes,root,find,chart,items,longest,suggestions,aliases:review.aliases,totalMs:(root.left+root.right)/1000};
  }
  // Suggest only one exact name on each side, with no shared or recursive
  // alternatives. The smaller side bounds the scratch space for the join.
  function* possiblePairs(items,counts) {
    const candidates=new Map(), pairs=new Map(), sources=[];
    const side=counts[1]<=counts[2] ? 1 : 2;
    let visited=0;
    for (const n of items) {
      if ((++visited&16383)===0) yield;
      if (n.mask===side) candidates.set(n.name,candidates.has(n.name) ? null : n);
    }
    for (const n of items) {
      if ((++visited&16383)===0) yield;
      if (n.mask===side) continue;
      const source=candidates.get(n.name);
      if (!source) continue;
      if (n.mask===3 || pairs.has(source)) {
        pairs.delete(pairs.get(source));
        pairs.delete(source);
        candidates.set(n.name,null);
      } else {
        pairs.set(source,n);
        pairs.set(n,source);
      }
    }
    // Review by duration on the right, matching the table's sort order.
    // Default to the left path. The reader can reverse the direction.
    for (const n of pairs.keys()) if (n.mask===2) sources.push(n);
    return {pairs,sources:X.rows.ordered(sources,byDuration)};
  }
  function chain(a,b) {
    if (!a || !b || a.depth<1 || b.depth<1) return [];
    if (a.depth>b.depth) [a,b]=[b,a];
    const result=[];
    for (let n=b;n.depth>=a.depth;n=n.parent) result.push(n);
    return result.at(-1)===a ? result.reverse() : [];
  }
  function canMerge(selection,target,branch=target) {
    if (!selection.length || !target?.mask || target.depth<1) return false;
    const top=selection[0], leaf=selection.at(-1);
    if (target.depth<top.depth || target.mask===leaf.mask) return false;
    while (branch.depth>top.depth) branch=branch.parent;
    return branch.parent===top.parent && branch!==top;
  }
  // The graph is in preorder. Reuse the ancestor at the selected depth
  // for its whole branch instead of climbing a deep stack for every row.
  function* destinations(graph,selection) {
    const choices=[];
    let branch, visited=0;
    for (const {node} of graph.chart.rects) {
      if (!(++visited&16383)) yield;
      if (node.depth<=selection[0].depth) branch=node;
      if (canMerge(selection,node,branch)) choices.push(node);
    }
    return choices;
  }
  // Same-name destinations first, then duration. Cache the allowed
  // branches for this selection across changes to the search field.
  function destinationSearch(graph,selection) {
    const name=selection.at(-1).name;
    const compare=(a,b)=>Number(b.name===name)-Number(a.name===name) || byDuration(a,b);
    let choices;
    return function* (q) {
      choices ||= yield* destinations(graph,selection);
      const hits=q && (yield* matching(graph.nodes,q,selection[0].depth));
      const rows=[];
      let visited=0;
      for (const n of choices) {
        if (!(++visited&16383)) yield;
        if (!hits || hits[n.index]) rows.push(n);
      }
      return {results:yield* X.rows.orderedSteps(rows,compare,0,64),available:choices.length};
    };
  }
  function configFor(config,id) {
    return Object.hasOwn(config,id) ? config[id] : {};
  }
  // Rules are indexed by their original path. Ordering, omitted defaults
  // and object property order must not turn an unchanged draft into an edit.
  const sameTarget=(a,b)=>a===b || (!!a && !!b &&
    a.keep===b.keep && key(a.to)===key(b.to) && key(a.promoteTo)===key(b.promoteTo));
  function sameSet(a=[],b=[]) {
    if (a===b) return true;
    if (a.length!==b.length) return false;
    const lookup=new Map(a.map(r=>[key(r.from),r]));
    return b.every(r=>sameTarget(lookup.get(key(r.from)),r));
  }
  function compare(saved,draft) {
    const rows=[], edits=[], counts=new Map();
    for (const id of new Set([...Object.keys(draft),...Object.keys(saved)])) {
      const current=configFor(draft,id), old=configFor(saved,id), start=edits.length;
      const previous=new Map((old.rules || []).map(r=>[key(r.from),r]));
      for (const [i,r] of (current.rules || []).entries()) {
        const path=key(r.from), before=previous.get(path);
        const row={id,i,r,before,changed:!sameTarget(r,before)};
        previous.delete(path);
        rows.push(row);
        if (row.changed) edits.push(row);
      }
      for (const before of previous.values()) edits.push({id,before,changed:true});
      if (!!current.only!==!!old.only || (current.only && (!!current.subtrees!==!!old.subtrees ||
          !sameSet(current.subtrees || current.admitted,old.subtrees || old.admitted))))
        edits.push({id,filter:current.only ? (old.only ? 'updated' : 'enabled') : 'disabled',changed:true});
      if (edits.length>start) counts.set(id,edits.length-start);
    }
    return {rows,edits,counts};
  }
  function put(config,id,value) {
    const next={...config,[id]:value};
    if (!value.rules?.length && !value.only) delete next[id];
    return next;
  }
  function move(config,review,leaf,to) {
    let next=config;
    const selected=review.find(leaf.path);
    for (const id of leaf.datasets) {
      const spec=configFor(config,id), paths=review.paths.get(id);
      const rules=new Map((spec.rules||[]).map(r=>[key(r.from),r]));
      const admitted=new Map((spec.admitted||[]).map(r=>[key(r.from),r]));
      const parent=leaf.path.slice(0,-1);
      const rebase=path=>[...(to || parent),...path.slice(leaf.path.length)];
      // Descendants inherit their parent's translation. Rewrite only explicit
      // exceptions, including an entry that creates a virtual ancestor.
      for (const [k,rule] of rules) if (rule.promoteTo && inside(rule.promoteTo,leaf.path))
        rules.set(k,{...rule,promoteTo:rebase(rule.promoteTo)});
      for (const r of paths.values(selected)) {
        if (!r.dest) continue;
        const isLeaf=r.dest===selected;
        if (!isLeaf && (!r.rule || !inside(r.to,leaf.path))) continue;
        const k=key(r.from);
        const dest=to===null && isLeaf ? null : rebase(r.to);
        if (key(dest)===key(r.to)) continue;
        const record={from:r.from,to:dest};
        // Skipping a translated node keeps its children under the displayed parent.
        if (!dest && key(parent)!==key(r.parent.path)) record.promoteTo=parent;
        // A rename back to the inherited path no longer needs a rule.
        // Strict matching can still need that explicit admission.
        if (!spec.only && dest && key(dest)===key([...r.parent.path,r.source.name])) rules.delete(k);
        else if (isLeaf || rules.has(k)) {rules.set(k,record);admitted.delete(k);}
        else admitted.set(k,record);
      }
      const value={...spec,rules:[...rules.values()]};
      if (spec.only && !spec.subtrees) value.admitted=[...admitted.values()];
      next=put(next,id,value);
    }
    return next;
  }
  function* strictSteps(config,id,only,review) {
    const spec={...configFor(config,id),only};
    delete spec.admitted;
    delete spec.subtrees;
    if (only) Object.assign(spec,yield* review.paths.get(id).matchedFilter());
    return put(config,id,spec);
  }
  X.setupModel={graph,durationOrder,display,caption,parsePath,matching,pathRows,presence,chain,canMerge,destinationSearch,move,strictSteps,configFor,put,compare};
})();
