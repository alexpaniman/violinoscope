// The same tree serves navigation, suggestions, search and column grouping.
// Nodes are interned parent first. Preorder ranges let a folded subtree,
// including a very deep stack, be skipped in one step.
(function () {
  'use strict';
  const X=window.TX;
  function* build(review) {
    const {nodes}=review, order=[], size=nodes.length;
    const first=new Uint32Array(size), next=new Uint32Array(size);
    for (let i=size-1;i>0;i--) {
      if (!(i&8191)) yield;
      const n=nodes[i];
      if (!n.datasets) continue;
      const p=n.parent;
      next[i]=first[p.index];
      first[p.index]=i;
      n.last=!next[i];
      n.split=n.depth>0 && n.datasets.length!==p.datasets.length;
      if (n.split || n.fork) p.fork=true;
    }
    const names=new Map();
    let i=first[0], work=0;
    while (i) {
      if (!(++work&8191)) yield;
      const n=nodes[i];
      n.pos=order.length;
      order.push(n);
      // A repeated name in a shared or nested branch is ambiguous. A
      // subtree moving as a whole is a single candidate at its first fork.
      if (review.paths.size>1) {
        const found=names.get(n.name);
        if (n.datasets.length===review.paths.size || n.fork) names.set(n.name,null);
        else if (found===undefined) names.set(n.name,n);
        else if (found) {
          if (found.length===review.paths.size) names.set(n.name,null);
          else if (Array.isArray(found)) found.push(n);
          else names.set(n.name,[found,n]);
        }
      }
      if (first[i]) {i=first[i];continue;}
      while (i) {
        nodes[i].end=order.length;
        if (next[i]) {i=next[i];break;}
        i=nodes[i].parent.index;
      }
    }
    let suggested=null;
    const routes=new Set();
    for (const peers of names.values()) {
      if (!(++work&8191)) yield;
      if (!Array.isArray(peers)) continue;
      const base=peers[0], count=base.end-base.pos;
      // A wrapper may be unique to one input and hide a matching child.
      // Offer the reunion once, never once per descendant travelling with it.
      if (peers.every(n=>n.parent.name===base.parent.name)) continue;
      const used=new Set();
      let ok=true;
      for (const n of peers) {
        if (n.end-n.pos!==count) {ok=false;break;}
        for (const id of n.datasets) {
          if (used.has(id)) {ok=false;break;}
          used.add(id);
        }
        if (!ok) break;
        // Exact subtree equality, independent of the order of siblings.
        // No hash collisions, deep recursion, or full path strings.
        if (n!==base && count>1) {
          const stack=[n];
          for (let j=base.pos+1;j<base.end;j++) {
            if (!(++work&8191)) yield;
            const a=order[j], b=stack[a.parent.depth-base.depth].get(a.name);
            if (!b?.datasets) {ok=false;break;}
            stack[a.depth-base.depth]=b;
          }
        }
        if (!ok) break;
      }
      if (!ok) continue;
      for (const n of peers) {
        n.peers=peers;
        for (let p=n.parent;p && !routes.has(p);p=p.parent) {
          p.fork=true;
          routes.add(p);
        }
      }
      if (!suggested || count>suggested.end-suggested.pos) suggested=base;
    }
    const ids=[...review.paths.keys()];
    const columns=ids.map(id=>[id]);
    const grouped=ids.length>6 ? yield* group(ids,order) : columns;
    return Object.assign(review,{order,suggested,routes,columns,grouped});
  }

  // Only group recordings with identical trees. A search or a fold must
  // never broaden the scope of a mark by hiding a distinguishing branch.
  function* group(ids,rows) {
    const group=new Set(ids), byId=new Map(ids.map(id=>[id,group]));
    let count=1,work=0;
    for (const n of rows) {
      if (!(++work&8191)) yield;
      if (!n.split) continue;
      const parts=new Map();
      for (const id of n.datasets) {
        const all=byId.get(id);
        if (all.size===1) continue;
        if (!parts.has(all)) parts.set(all,new Set());
        parts.get(all).add(id);
      }
      for (const [all,part] of parts) if (part.size<all.size) {
        for (const id of part) {all.delete(id);byId.set(id,part);}
        count++;
      }
      if (count===ids.length) break;
    }
    return Array.from(new Set(byId.values()),members=>[...members]);
  }

  // A standalone query keeps the callers as context. Only expand the
  // routes leading to actual hits. Clearing the query restores the folds.
  function* visible(tree,folds,query,grouped,reveal) {
    const {order,nodes}=tree, rows=[], matches=[];
    let hits,context,exact;
    if (query) {
      ({hits,exact}=yield* X.setupModel.search(tree,query));
      context=new Uint8Array(nodes.length);
      for (let i=nodes.length-1;i>0;i--) {
        if (!(i&16383)) yield;
        if (!nodes[i].datasets) continue;
        if (hits[i] || context[i]) context[nodes[i].parent.index]=1;
      }
    }
    const override=new Map();
    for (const {path,open} of folds.edits.values()) {
      const n=tree.find(path);
      if (n) override.set(n,open);
    }
    function open(n) {
      if (reveal && n.pos<reveal.pos && reveal.pos<n.end) return true;
      if (override.has(n)) return override.get(n);
      if (query) return !!context[n.index];
      // Stop at the first split, unless a known merge needs more context.
      // Otherwise a single recursive function can fill the whole screen.
      return folds.all ?? (!n.depth || tree.routes.has(n) || (n.fork && !n.split && n.name!==n.parent.name));
    }
    const expanded=new Uint8Array(nodes.length);
    let work=0;
    for (let i=0;i<order.length;) {
      if (!(++work&8191)) yield;
      const n=order[i];
      // Expanding a hit also reveals its immediate children, even if none
      // contains the search text. Enter still visits actual matches only.
      if (hits && !context[n.index] && !hits[n.index] && !override.get(n.parent)) {i=n.end;continue;}
      if (hits?.[n.index]) matches.push(rows.length);
      rows.push(n);
      if (i+1<n.end && open(n)) {
        expanded[n.index]=1;
        i++;
      } else i=n.end;
    }
    return {rows,expanded,matches,columns:grouped ? tree.grouped : tree.columns,exact};
  }
  X.setupTree={build,visible};
})();
