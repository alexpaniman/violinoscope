// The path editor needs one immutable index of recorded names and durations,
// and one projected tree per draft. A path is identified by its parent and
// name. Only materialize full name arrays when a rule or label needs them.
(function () {
  'use strict';
  const X=window.TX;
  const {rulesFor,match,omit,derivedSteps}=window.ViolinMatching;
  const noDatasets=Object.freeze([]);
  class Path {
    constructor(parent,name) {
      this.parent=parent;
      this.name=name;
      this.depth=parent ? parent.depth+1 : -1;
    }
    get path() {
      if (!this.names) {
        const names=new Array(this.depth+1);
        for (let p=this;p.depth>=0;p=p.parent) names[p.depth]=p.name;
        this.names=names;
      }
      return this.names;
    }
  }
  class Recorded extends Path {
    constructor(parent,name) {
      super(parent,name);
      this.children=null;
      this.index=-1;
      this.group=null;
      this.total=0;
      this.groups=null;
    }
    // Most sampled stacks are chains. Allocate a name map only where a
    // path branches. The singleton also supports lookup for imported rules.
    get(name) {
      const kids=this.children;
      return kids instanceof Map ? kids.get(name) : kids?.name===name ? kids : undefined;
    }
    child(name) {
      const found=this.get(name);
      if (found) return found;
      const n=new Recorded(this,name);
      if (!this.children) this.children=n;
      else {
        const first=this.children;
        if (!(first instanceof Map)) this.children=new Map([[first.name,first]]);
        this.children.set(name,n);
      }
      return n;
    }
    find(path) {
      let n=this;
      for (const name of path) {
        n=n.get(name);
        if (!n) return;
      }
      return n;
    }
    local(id) {
      const lookup=this.lookup;
      return lookup ? (lookup instanceof Map ? lookup.get(id) : lookup[id])-1 : id;
    }
    count(group,us) {
      this.group ??= group;
      if (this.group===group) this.total+=us;
      else {
        this.groups ||= new Map();
        this.groups.set(group,(this.groups.get(group)||0)+us);
      }
    }
  }
  class Destination extends Path {
    constructor(parent,name,index) {
      super(parent,name);
      this.index=index;
      this.children=null;
      this.mask=0;
      this.fullMask=0;
      this.datasets=noDatasets;
      this.left=0;
      this.right=0;
      this.weight=0;
      this.bar=null;
    }
    // A chain stores just its next ID. The chart and ancestor pass
    // request child lists as they visit nodes.
    get kids() {
      const children=this.children;
      return typeof children==='number' ? [children] : children;
    }
  }
  class Entry {
    constructor(source,parent,dest,rule) {
      this.source=source;
      this.parent=parent;
      this.dest=dest;
      this.rule=rule;
    }
    get from() {return this.source.path;}
    get to() {return this.dest?.path || null;}
  }

  // Keep the destination inherited by the children of each recorded path.
  // A skipped row passes its children on to another parent. Retain the
  // entire mapping when the preview is filtered, since editing a visible
  // path must also rebase rules on descendants outside the duration range.
  class Mapping {
    constructor(recording,rules,root) {
      this.recording=recording;
      this.rules=rules;
      this.root=root;
      this.targets=new Array(recording.nodes.length);
      this.skipped=null;
      this.renamed=[];
    }
    // Both formats describe the same set of recorded paths. Compare the
    // number of path components before materializing any name arrays. A
    // short list of matches can be cheaper than thousands of exclusions.
    *matchedFilter() {
      const {recording,targets,skipped,rules}=this, boundaries=[];
      const shared=i=>!skipped?.[i] && targets[i]?.fullMask===3;
      let explicit=0, inherited=0;
      for (const n of recording.nodes) {
        if ((n.index&8191)===8191) yield;
        if (!n.depth) continue;
        const keep=shared(n.index);
        if (keep && !rules.has(n)) explicit+=n.depth+targets[n.index].depth+2;
        if (keep!==shared(n.parent.index)) {
          inherited+=n.depth+1;
          boundaries.push(n);
        }
      }
      yield;
      if (inherited<=explicit) {
        const subtrees=[];
        for (const n of boundaries) {
          if ((subtrees.length&2047)===2047) yield;
          subtrees.push({from:n.path,keep:shared(n.index)});
        }
        return {subtrees};
      }
      const admitted=[];
      for (const n of recording.nodes) {
        if ((n.index&2047)===2047) yield;
        if (n.depth && shared(n.index) && !rules.has(n))
          admitted.push({from:n.path,to:targets[n.index].path});
      }
      return {admitted};
    }
    *values(selected) {
      const {recording,targets,skipped,rules,root}=this;
      // Without translations or omissions, each destination has one
      // original path in this dataset. A rename needs only that entry.
      if (selected && !skipped && !rules.size) {
        const source=recording.find(selected.path);
        if (source && targets[source.index]===selected)
          yield new Entry(source,targets[source.parent.index] || root,selected);
        return;
      }
      for (let i=0;i<targets.length;i++) {
        if (!targets[i]) continue;
        const dest=skipped?.[i] ? null : targets[i], source=recording.nodes[i];
        // A move also rebases explicit exceptions below the new parent.
        if (selected && dest!==selected && !rules.has(source)) continue;
        yield new Entry(source,targets[source.parent.index] || root,dest,rules.get(source));
      }
    }
  }

  // An imported mapping can already have moved a path. Read those inputs
  // once from the recording. Otherwise reuse the compact unit summaries.
  function* recordedTotals(root,c,j,totals) {
    const f=c.trees[j].rows, byRow=new Uint32Array(f.length/5), touched=[];
    // Keep only integer path IDs per call. Parent rows precede children
    // but siblings from different branches can be interleaved.
    for (let r=0;r<byRow.length;r++) {
      if (r && !(r&8191)) yield;
      const p=f[5*r+1], parent=p<0 ? root : root.nodes[byRow[p]];
      const node=parent.child(c.names[f[5*r]]);
      if (node.index<0) {
        node.index=root.nodes.length;
        root.nodes.push(node);
        totals.push(-1);
      }
      const id=byRow[r]=node.index;
      if (totals[id]<0) {touched.push(id);totals[id]=0;}
      totals[id]+=f[5*r+3];
    }
    const ids=Uint32Array.from(touched), dur=new Float64Array(ids.length);
    for (let k=0;k<ids.length;k++) {
      if (k && !(k&32767)) yield;
      const id=ids[k];
      dur[k]=totals[id];
      totals[id]=-1;
    }
    return {ids,dur};
  }
  // Unit summaries use global path IDs. A recorded dataset has its own
  // parent-first node order, independent of any later rule application.
  // Dense lookup is bounded by the actual set of distinct paths.
  function* addGroup(root,group,touched,totals) {
    const {nodes}=root, pending=[];
    const lookup=root.lookup ||= touched.length*4>=totals.length ? new Uint32Array(totals.length) : new Map();
    const sparse=lookup instanceof Map;
    for (let j=0;j<touched.length;j++) {
      if ((j&8191)===8191) yield;
      const id=touched[j];
      // Zero is the absent sentinel. A child can start before its caller
      // on irregular recordings, so create any missing ancestors first.
      let k=id, node=root;
      while (k>=0) {
        const code=sparse ? lookup.get(k) : lookup[k];
        if (code) {node=nodes[code-1]; break;}
        pending.push(k);
        k=X.layout.path(k).parent;
      }
      while (pending.length) {
        k=pending.pop();
        node=node.child(X.layout.path(k).name);
        node.index=nodes.length;
        nodes.push(node);
        if (sparse) lookup.set(k,nodes.length);
        else lookup[k]=nodes.length;
      }
      node.count(group,totals[id]);
      totals[id]=-1;
    }
  }

  function* source(dataset,changes) {
    const paths=new Map(), rows=new Array(X.NU), inputs=new Map();
    for (let i=0;i<X.NU;i++) {
      if ((i&4095)===4095) yield;
      const u=X.data.units[i], id=dataset(u);
      if (!inputs.has(id)) inputs.set(id,new Map());
      const groups=inputs.get(id);
      if (!groups.has(u.g)) groups.set(u.g,[]);
      groups.get(u.g).push(i);
    }
    // A long recording can revisit the same function millions of times.
    // Sum by integer ID first, then resolve each distinct path once per
    // group. -1 distinguishes a missing path from an observed zero.
    const totals=new Float64Array(X.layout.pathCount).fill(-1);
    for (const [id,groups] of inputs) {
      const root=new Recorded(null);
      root.nodes=[];
      paths.set(id,root);
      const translated=changes(id), original=translated ? [] : null;
      // Imported rules use raw source indices directly. Others may share
      // a global ID with another dataset but have different local indices.
      root.lookup=null;
      for (const [group,indices] of groups) {
        const touched=[];
        let work=0;
        for (const i of indices) {
          const u=X.data.units[i];
          const {ids,dur}=translated
            ? yield* recordedTotals(root,X.recordedChunk(u.k),i-X.chunkStart(u.k),original)
            : X.layout.pathsOf(i);
          for (let j=0;j<ids.length;j++) {
            if (j && !(j&32767)) yield;
            const k=ids[j];
            if (translated) root.nodes[k].count(group,dur[j]);
            else {
              if (totals[k]<0) {touched.push(k);totals[k]=0;}
              totals[k]+=dur[j];
            }
          }
          rows[i]={ids,dur,root};
          if ((work+=ids.length)>=32768) {work=0;yield;}
        }
        if (!translated) yield* addGroup(root,group,touched,totals);
      }
    }
    return {paths,rows};
  }
  function* inRange(recordings,roles,[lo,hi]) {
    // Keep presence separate from elapsed time so a zero is observable.
    const totals=new Map();
    for (const root of recordings.paths.values()) {
      const n=root.nodes.length;
      totals.set(root,{seen:new Uint8Array(n),left:new Float64Array(n),right:new Float64Array(n)});
    }
    for (let i=0;i<X.NU;i++) {
      if ((i&127)===127) yield;
      const u=X.data.units[i];
      const bit=roles[u.g]==='left' ? 1 : roles[u.g]==='right' ? 2 : 0;
      if (!bit || u.ms<lo || u.ms>hi) continue;
      const {ids,dur,root}=recordings.rows[i];
      const {seen,left,right}=totals.get(root);
      const times=bit===1 ? left : right;
      for (let j=0;j<ids.length;j++) {
        if (j && !(j&32767)) yield;
        const k=root.local(ids[j]);
        seen[k]|=bit;
        times[k]+=dur[j];
      }
    }
    return totals;
  }

  // Path totals alone cannot say whether moved calls overlapped. Revisit
  // only units containing a move that can introduce a derived parent.
  function* addDerived(rows,moves,roles,range) {
    let work=0;
    for (let i=0;i<rows.length;i++) {
      if (work>=16384) { work=0; yield; }
      const {root,ids}=rows[i], move=moves.get(root);
      const u=X.data.units[i], side=roles[u.g];
      work++;
      if (!move || (side!=='left' && side!=='right') || (range && (u.ms<range[0] || u.ms>range[1]))) continue;
      work+=ids.length;
      let j=0;
      while (j<ids.length && !move.affected[root.local(ids[j])]) j++;
      if (j===ids.length) continue;
      const chunk=X.recordedChunk(u.k), tree=chunk.trees[i-X.chunkStart(u.k)];
      work+=tree.rows.length/5;
      yield* derivedSteps(tree,chunk.names,move.plan,(target,depth,us)=>{
        move.parents.get(target)[depth][side]+=us;
      });
    }
  }
  function* project(recordings,config,roles,groups,range) {
    const paths=new Map(), aliases=[], counts=[0,0,0,0], members=[new Set(),new Set()];
    const moves=new Map();
    const root=new Destination(null,undefined,0), nodes=[root];
    // Most paths belong to one dataset. Share those singleton lists and
    // allocate a private list only for paths present in several datasets.
    const single=new Map(), both=recordings.paths.size===2 && [...recordings.paths.keys()].sort();
    function include(n,id) {
      if (!n.datasets.length) n.datasets=single.get(id);
      else if (!n.datasets.includes(id)) {
        if (both) n.datasets=both;
        else if (n.datasets.length===1) n.datasets=[n.datasets[0],id];
        else n.datasets.push(id);
      }
    }
    function child(parent,name,create=true) {
      const kids=parent.children;
      const i=kids instanceof Map ? kids.get(name) : kids!==null && nodes[kids].name===name ? kids : undefined;
      if (i!==undefined || !create) return nodes[i];
      const n=new Destination(parent,name,nodes.length);
      nodes.push(n);
      if (kids===null) parent.children=n.index;
      else {
        if (!(kids instanceof Map)) parent.children=new Map([[nodes[kids].name,kids]]);
        parent.children.set(name,n.index);
      }
      return n;
    }
    function resolve(names,create=false) {
      let n=root;
      for (const name of names) {
        n=child(n,name,create);
        if (!n) return;
      }
      return n;
    }
    let virtual=false;
    for (const [id,recording] of recordings.paths) {
      single.set(id,[id]);
      const spec=Object.hasOwn(config,id) ? config[id] : {};
      const rules=new Map(), plan=rulesFor(spec,X.UNIT);
      const mapping=new Mapping(recording,rules,root), samples=groups?.get(recording);
      const {targets,renamed}=mapping;
      const matches=plan && new Array(targets.length), changed=plan && new Uint8Array(targets.length);
      if (spec.rules?.length || spec.only && spec.admitted?.length) virtual=true;
      // The source index always interns a parent before its children. A
      // skipped span hands its children the translated parent, or promoteTo.
      for (const node of recording.nodes) {
        if ((node.index&8191)===8191) yield;
        const prev=node.parent.index;
        const parent=targets[prev] || root;
        const hit=plan && (matches[node.index]=match(prev<0 ? plan.root : matches[prev],node.name));
        const rule=hit?.rule;
        if (rule) rules.set(node,rule);
        const dest=node.depth>0 && omit(hit) ? null : rule ? resolve(rule.to,true) : child(parent,node.name);
        if (changed && (rule || !dest || changed[prev])) changed[node.index]=1;
        targets[node.index]=dest || (rule?.promoteTo ? resolve(rule.promoteTo,true) : parent);
        if (hit?.moved) {
          const to=dest ? dest.parent : targets[node.index];
          let ancestor=parent;
          while (ancestor.depth>to.depth) ancestor=ancestor.parent;
          if (ancestor!==to) {
            if (!moves.has(recording)) moves.set(recording,{plan,affected:new Uint8Array(targets.length),parents:new Map()});
            const move=moves.get(recording), chain=[];
            move.affected[node.index]=1;
            for (let n=to;n.depth>=0;n=n.parent) chain[n.depth]=n;
            move.parents.set(hit.target || hit.promoteTo,chain);
          }
        }
        if (!dest) {
          mapping.skipped ||= new Uint8Array(targets.length);
          mapping.skipped[node.index]=1;
          continue;
        }
        // A matched-path filter captures the whole comparison, even if a
        // temporary duration filter hides all recordings from one side.
        let mask=0;
        function add(group,us) {
          if (roles[group]==='left') {mask|=1;if (!samples) dest.left+=us;}
          if (roles[group]==='right') {mask|=2;if (!samples) dest.right+=us;}
        }
        add(node.group,node.total);
        if (node.groups) for (const [group,us] of node.groups) add(group,us);
        dest.fullMask|=mask;
        if (samples) {
          mask=samples.seen[node.index];
          dest.left+=samples.left[node.index];
          dest.right+=samples.right[node.index];
        }
        if (!mask) continue;
        if (mask&1) members[0].add(id);
        if (mask&2) members[1].add(id);
        dest.mask|=mask;
        include(dest,id);
        if (changed?.[node.index]) renamed.push(node.index);
      }
      if (renamed.length) aliases.push(mapping);
      paths.set(id,mapping);
    }
    if (moves.size) yield* addDerived(recordings.rows,moves,roles,range);
    // Propagate presence separately. A measured zero still has a path.
    for (let i=nodes.length-1;i>=0;i--) {
      if ((i&8191)===8191) yield;
      const n=nodes[i];
      const kids=(virtual || i===0) && n.kids;
      if (kids) for (const j of kids.values()) {
        const c=nodes[j];
        n.mask|=c.mask;
        n.fullMask|=c.fullMask;
        for (const id of c.datasets) include(n,id);
        if (i===0) {n.left+=c.left;n.right+=c.right;}
      }
      if (!both && n.datasets.length>1) n.datasets.sort();
      if (n.depth>0 && n.mask) counts[n.mask]++;
    }
    const paired=members.every(set=>set.size>0);
    return {paths,nodes,aliases,find:resolve,members,paired,counts,shared:counts[3],unmatched:paired ? counts[1]+counts[2] : 0};
  }

  X.pathReview=function(dataset,changes) {
    let recordings,filtered,filterKey;
    function* steps(config,roles,range=null) {
      if (!recordings) recordings=yield* source(dataset,changes);
      const key=range && JSON.stringify([range,roles]);
      if (key!==filterKey) {
        filtered=range ? yield* inRange(recordings,roles,range) : null;
        filterKey=key;
      }
      return yield* project(recordings,config,roles,filtered,range);
    }
    const review=(...args)=>X.tasks.finish(steps(...args));
    review.steps=steps;
    return review;
  };
})();
