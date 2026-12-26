// Name containment for explicit group edits. Paths are immutable after
// indexing. A layout can change or be discarded while this index survives.
(function () {
  'use strict';
  const X=window.TX;
  X.nameContainment=function(paths,nameIndex) {
    let ready;
    function* prepare() {
      if (ready) return ready;
      const names=yield* nameIndex();
      const graph=yield* build(paths,names);
      return ready=queries(names.idOf,graph);
    }
    const current=()=>ready || X.tasks.finish(prepare());
    return {prepare,has:(a,b)=>current().has(a,b),outermost:members=>current().outermost(members)};
  };

  // Each recorded path contributes at most two edges, even across a
  // long chain of independent ancestors. Index zero ends a linked list.
  function* build(paths,{size,byPath}) {
    const capacity=paths.length*2+1;
    const adjacency=()=>({head:new Uint32Array(size),next:new Uint32Array(capacity)});
    const forward=adjacency(), reverse=adjacency();
    const source=new Uint32Array(capacity), target=new Uint32Array(capacity);
    let edges=0;
    function edge(parent,child) {
      if (parent<0) return;
      const a=byPath[parent], b=byPath[child];
      if (a===b) return;
      const k=++edges;
      source[k]=a;target[k]=b;
      forward.next[k]=forward.head[a];forward.head[a]=k;
      reverse.next[k]=reverse.head[b];reverse.head[b]=k;
    }
    const main=new Int32Array(paths.length);
    for (let i=0;i<paths.length;i++) {
      if (i && !(i&32767)) yield;
      const {parent,independent}=paths[i];
      main[i]=independent ? (parent<0 ? -1 : main[parent]) : i;
      if (parent<0) continue;
      if (!independent || paths[parent].independent) edge(parent,i);
      if (!independent && paths[parent].independent) edge(main[parent],i);
    }

    // Kosaraju's two passes collapse mutually recursive names. Keep the
    // stack explicit for very deep recordings. Budget high fan-out too.
    const visited=new Uint8Array(size), order=new Uint32Array(size), stack=[];
    let at=0, work=0;
    for (let i=0;i<size;i++) {
      if (visited[i]) continue;
      stack.push(i);
      while (stack.length) {
        if (!(++work&65535)) yield;
        const v=stack.pop();
        if (v<0) {order[at++]=~v;continue;}
        if (visited[v]) continue;
        visited[v]=1;
        stack.push(~v);
        for (let k=forward.head[v];k;k=forward.next[k]) {
          if (!(++work&65535)) yield;
          if (!visited[target[k]]) stack.push(target[k]);
        }
      }
    }
    const component=new Int32Array(size).fill(-1);
    let count=0;
    while (at) {
      if (!(++work&65535)) yield;
      const v=order[--at];
      if (component[v]>=0) continue;
      stack.push(v);component[v]=count;
      while (stack.length) {
        for (let k=reverse.head[stack.pop()];k;k=reverse.next[k]) {
          if (!(++work&65535)) yield;
          const w=source[k];
          if (component[w]<0) {component[w]=count;stack.push(w);}
        }
      }
      count++;
    }

    // Only the forward graph of components survives. Count, prefix and
    // fill backwards so offsets delimit the children of each component.
    const offsets=new Uint32Array(count+1);
    for (let k=1;k<=edges;k++) {
      if (!(k&65535)) yield;
      const a=component[source[k]];
      if (a!==component[target[k]]) offsets[a]++;
    }
    for (let i=1;i<=count;i++) offsets[i]+=offsets[i-1];
    const children=new Uint32Array(offsets[count]);
    for (let k=1;k<=edges;k++) {
      if (!(k&65535)) yield;
      const a=component[source[k]], b=component[target[k]];
      if (a!==b) children[--offsets[a]]=b;
    }
    return {component,offsets,children};
  }

  function queries(idOf,{component,offsets,children}) {
    const group=name=>component[idOf(name)], cache=new Map();
    const words=Math.ceil((offsets.length-1)/32);
    const marked=(bits,v)=>bits[v>>>5] & (1<<(v&31));
    function descendants(stack) {
      const covered=new Uint32Array(words);
      while (stack.length) {
        const v=stack.pop();
        for (let k=offsets[v];k<offsets[v+1];k++) {
          const child=children[k];
          if (marked(covered,child)) continue;
          covered[child>>>5]|=1<<(child&31);
          if (offsets[child]<offsets[child+1]) stack.push(child);
        }
      }
      return covered;
    }
    function has(name,other) {
      const a=group(name), b=group(other);
      if (name===other || a===undefined || b===undefined) return false;
      if (a===b) return true;
      if (offsets[a]===offsets[a+1]) return false;
      // All-name previews reuse the same callers. Bound cached reachability
      // independently of the number of candidate names in a recording.
      if (!cache.has(a)) {
        const covered=descendants([a]);
        if (cache.size*covered.byteLength>=8*1024*1024) cache.delete(cache.keys().next().value);
        cache.set(a,covered);
      }
      return !!marked(cache.get(a),b);
    }
    function outermost(members) {
      if (members.length<32) return members.filter(name=>!members.some(other=>
        group(other)!==group(name) && has(other,name)));
      const starts=new Set(members.map(group));
      starts.delete(undefined);
      const covered=descendants([...starts]);
      return members.filter(name=>group(name)===undefined || !marked(covered,group(name)));
    }
    return {has,outermost};
  }
})();
