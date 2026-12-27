// Setup works on the union of complete recordings. Display roles, group
// splits, and temporary chart filters never change the scope of an edit.
(function () {
  'use strict';
  const X=window.TX;
  const {rulesFor,match,omit}=window.ViolinMatching;

  class Path {
    constructor(parent,name,index) {
      this.parent=parent;
      this.name=name;
      this.index=index;
      this.depth=parent ? parent.depth+1 : -1;
      this.children=null;
    }
    get path() {
      const names=new Array(this.depth+1);
      for (let p=this;p.depth>=0;p=p.parent) names[p.depth]=p.name;
      return names;
    }
    // A chain needs one pointer per path. Allocate a name map only at a fork.
    get(name) {
      const kids=this.children;
      return kids instanceof Map ? kids.get(name) : kids?.name===name ? kids : undefined;
    }
    child(name,nodes) {
      const found=this.get(name);
      if (found) return found;
      const n=new this.constructor(this,name,nodes.length);
      nodes.push(n);
      const first=this.children;
      if (!first) this.children=n;
      else {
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
  }

  class Recorded extends Path {
    constructor(parent,name,index=-1) {
      super(parent,name,index);
      this.dataset=parent?.dataset;
      this.us=0;
    }
  }

  class Destination extends Path {
    constructor(parent,name,index) {
      super(parent,name,index);
      this.datasets=null;
      this.direct=this.more=null;
      this.pos=this.end=-1;
      this.split=this.fork=this.last=false;
      this.peers=null;
    }
    add(source,groups) {
      // Datasets are visited one at a time. Mark a previously unseen
      // ancestor once, including a parent inferred from its children.
      const id=source.dataset;
      for (let n=this;n && n.datasets?.at(-1)!==id;n=n.parent) {
        // Most paths have identical coverage. Intern each distinct set
        // once per input instead of allocating an array per shared call.
        let next=groups.get(n.datasets);
        if (!next) groups.set(n.datasets,next=[...n.datasets,id]);
        n.datasets=next;
      }
      // The common two-recording comparison can have over a million
      // shared paths. Keep those two contributors inline.
      if (!this.direct) this.direct=source;
      else if (!this.more) this.more=source;
      else if (Array.isArray(this.more)) this.more.push(source);
      else this.more=[this.more,source];
    }
    *sources(id) {
      if (this.direct?.dataset===id) yield this.direct;
      if (Array.isArray(this.more)) {
        for (const source of this.more) if (source.dataset===id) yield source;
      } else if (this.more?.dataset===id) yield this.more;
    }
  }

  // An imported translation may already have changed the layout index.
  // Read those original recordings once. Otherwise use path summaries and
  // retain no references to per-unit arrays across later index rebuilds.
  function* original(root,indices) {
    let parents=new Uint32Array(0), work=0;
    for (const i of indices) {
      const u=X.data.units[i], chunk=X.recordedChunk(u.k);
      const f=chunk.trees[i-X.chunkStart(u.k)].rows, length=f.length/5;
      if (parents.length<length) parents=new Uint32Array(length);
      for (let r=0;r<length;r++) {
        if (!(++work&8191)) yield;
        const p=f[5*r+1], parent=p<0 ? root : root.nodes[parents[p]];
        const n=parent.child(chunk.names[f[5*r]],root.nodes);
        parents[r]=n.index;
        n.us+=f[5*r+3];
      }
    }
  }
  function* indexed(root,indices,local) {
    const touched=[], stack=[];
    let work=0;
    for (const i of indices) {
      const {ids,dur}=X.layout.pathsOf(i);
      for (let j=0;j<ids.length;j++) {
        if (!(++work&8191)) yield;
        const id=ids[j];
        if (!local[id]) {
          // A child can precede its caller in a summary. Intern parent first.
          let k=id;
          while (k>=0 && !local[k]) {
            if (!(++work&8191)) yield;
            stack.push(k);
            k=X.layout.path(k).parent;
          }
          let n=k<0 ? root : root.nodes[local[k]-1];
          while (stack.length) {
            if (!(++work&8191)) yield;
            k=stack.pop();
            n=n.child(X.layout.path(k).name,root.nodes);
            local[k]=n.index+1;
            touched.push(k);
          }
        }
        root.nodes[local[id]-1].us+=dur[j];
      }
    }
    // Reuse a single dense path table. Reset only the current recording.
    for (const k of touched) local[k]=0;
  }
  function* source(dataset,changes,datasets) {
    const paths=new Map(), inputs=new Map(datasets.map(id=>[id,[]]));
    for (let i=0;i<X.NU;i++) {
      if ((i&4095)===4095) yield;
      const id=dataset(X.data.units[i]);
      if (!inputs.has(id)) inputs.set(id,[]);
      inputs.get(id).push(i);
    }
    const local=new Uint32Array(X.layout.pathCount);
    for (const [id,indices] of inputs) {
      if (!indices.length) continue;
      const root=new Recorded(null);
      root.dataset=id;
      root.nodes=[];
      paths.set(id,root);
      if (changes(id)) yield* original(root,indices);
      else yield* indexed(root,indices,local);
    }
    return paths;
  }

  // Each recorded path has a destination for its children, even if the
  // path itself is skipped. Explicit rules are keyed by the original path.
  class Mapping {
    constructor(recording,root) {
      this.recording=recording;
      this.root=root;
      this.targets=new Array(recording.nodes.length);
      this.rules=new Map();
      this.renamed=[];
      this.skipped=null;
    }
    parent(source) {return this.targets[source.parent.index] || this.root;}
    // An inherited boundary list and an explicit admission list are
    // equivalent. Store whichever needs fewer path components.
    *matchedFilter(count) {
      const {recording,targets,skipped,rules}=this, boundaries=[];
      const shared=i=>!skipped?.[i] && targets[i]?.datasets?.length===count;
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
  }

  function* project(recordings,config) {
    const paths=new Map(), aliases=[];
    const root=new Destination(null,undefined,0), nodes=[root];
    function resolve(names) {
      let n=root;
      for (const name of names) n=n.child(name,nodes);
      return n;
    }
    for (const [id,recording] of recordings) {
      const groups=new Map([[null,[id]]]), plan=rulesFor(Object.hasOwn(config,id) ? config[id] : null,X.UNIT);
      const mapping=new Mapping(recording,root);
      const {targets,renamed}=mapping;
      const matches=plan && new Array(targets.length), changed=plan && new Uint8Array(targets.length);
      for (const node of recording.nodes) {
        const i=node.index, prev=node.parent.index;
        if ((i&8191)===8191) yield;
        const parent=targets[prev] || root;
        const hit=plan && (matches[i]=match(prev<0 ? plan.root : matches[prev],node.name));
        const rule=hit?.rule;
        if (rule) mapping.rules.set(node,rule);
        if (changed && (rule || omit(hit) || changed[prev])) changed[i]=1;
        if (node.depth && omit(hit)) {
          targets[i]=rule?.promoteTo ? resolve(rule.promoteTo) : parent;
          mapping.skipped ||= new Uint8Array(targets.length);
          mapping.skipped[i]=1;
          continue;
        }
        const dest=targets[i]=rule ? resolve(rule.to) : parent.child(node.name,nodes);
        dest.add(node,groups);
        if (changed?.[i]) renamed.push(i);
      }
      if (renamed.length) aliases.push(mapping);
      paths.set(id,mapping);
    }
    return {paths,nodes,aliases,find:path=>root.find(path)};
  }

  X.pathReview=function(dataset,changes,datasets=[]) {
    let recordings;
    function* steps(config) {
      if (!recordings) recordings=yield* source(dataset,changes,datasets);
      return yield* project(recordings,config);
    }
    const review=config=>X.tasks.finish(steps(config));
    review.steps=steps;
    return review;
  };
})();
