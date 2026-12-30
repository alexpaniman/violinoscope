// The profile and Spans tree share a call tree. Durations are milliseconds,
// color attribution is microseconds on the recording clock. Each async track
// has a separate root, even where it overlaps its causal parent.
(function () {
  'use strict';
  const X = window.TX;
  let overview, selection, summary;

  function addMix(target,source) {
    for (const [part,us] of source) target.set(part,(target.get(part)||0)+us);
  }

  // A sample can contain many frames at precisely the same time. For a
  // main-flow call the raw and clipped endpoints determine the complete
  // attribution. Independent calls also depend on their projection route.
  // The returned map is scratch, consumed before advancing to the next row.
  function attribution(i,raw) {
    const {flat,flow}=raw, mix=new Map(), colors=X.layout.colors;
    let last=-1;
    return r=>{
      if (last>=0 && flow.main[r] && flat[5*r+2]===flat[5*last+2] && flat[5*r+3]===flat[5*last+3] &&
          flow.lo[r]===flow.lo[last] && flow.hi[r]===flow.hi[last]) return mix;
      last=flow.main[r] ? r : -1;
      mix.clear();
      return colors.accumulate(mix,i,r,raw);
    };
  }

  // These sums depend only on recording paths and the filtered set of units.
  // Keep the first-seen order (parents precede children), and the number of
  // observations separately from duration so recorded zeroes survive.
  function* totals(units) {
    const layout=X.layout;
    if (summary?.layout===layout && summary.units===units) return summary;
    const size=layout.pathCount;
    const ids=[], cnt=new Uint32Array(size), seen=new Uint32Array(size);
    const dur=new Float64Array(size), self=new Float64Array(size);
    let flows,work=0;
    for (const i of units) {
      const u=layout.pathsOf(i);
      if ((work+=u.ids.length)>=65536) {work=0;yield;}
      if (u.flows) flows ||= new Uint32Array(size);
      for (let j=0;j<u.ids.length;j++) {
        if (j && !(j&65535)) yield;
        const id=u.ids[j];
        if (!seen[id]++) ids.push(id);
        cnt[id]+=u.cnt[j];
        dur[id]+=u.dur[j];
        self[id]+=u.self[j];
        if (u.flows) flows[id]+=u.flows[j];
      }
    }
    return summary={layout,units,ids,cnt,seen,dur,self,flows};
  }

  // Both profiles and comparisons identify a call by parent and name
  // within one logical track. Use path IDs when summaries are available.
  // Their parents are always visited first. A raw call on that same path
  // must find the same node, even when it came from an overlapping unit.
  const noChildren=new Map();
  function callIndex(nodes,make) {
    const byPath=[];
    function child(parent,name,part,id) {
      const p=nodes[parent];
      if (p.kids===noChildren) {
        const k=nodes.length, node=make(parent,name,part,id);
        node.kids=noChildren;
        p.kids=[k];
        nodes.push(node);
        return k;
      }
      if (Array.isArray(p.kids)) {
        const first=p.kids[0], previous=nodes[first].name;
        if (previous===name) return first;
        p.kids=new Map([[previous,first]]);
      }
      let k=p.kids.get(name);
      if (k===undefined) {
        k=nodes.length;
        p.kids.set(name,k);
        const node=make(parent,name,part,id);
        node.kids=noChildren;
        nodes.push(node);
      }
      return k;
    }
    function recorded(id) {
      if (byPath[id]!==undefined) return byPath[id];
      const path=X.layout.path(id);
      return byPath[id]=child(path.parent<0 ? 0 : byPath[path.parent],path.name,undefined,id);
    }
    // Regular calls already have a unique ID per parent and name, even
    // in a unit with overlaps. Separate tracks merge relative to their
    // own root, so only those rows need a per-occurrence parent lookup.
    function* calls(i,raw,track,visit) {
      const {flat,flow,names}=raw, n=flat.length/5;
      const parents=flow.asyncRows.length ? new Uint32Array(n) : null;
      for (let r=0;r<n;r++) {
        if (r && !(r&8191)) yield;
        const id=X.layout.pathOfRow(i,r);
        if (!flow.root[r]) {
          visit(recorded(id),r);
          continue;
        }
        const name=names[flat[5*r]];
        const parent=flow.start[r] ? track(name,r) : parents[flat[5*r+1]];
        parents[r]=child(parent,name,X.layout.partOfRow(i,r),id);
        visit(parents[r],r);
      }
    }
    return {recorded,calls};
  }

  // Most synchronous leaves have a single owner. Delay allocating a
  // color map until there is another contributor or a tooltip.
  class Call {
    constructor(name,part,parent,p,id) {
      this.name=name;this.part=part;this.parent=parent;
      this.depth=p.depth+1;this.async=p.async;
      // Separate tracks merge relative to their own root. The remaining
      // paths share stable recording IDs across every view and selection.
      this.path=!p.async && id!==undefined ? String(id) : p.path+'|'+name.length+':'+name;
      this.dur=this.n=this.self=this.singleUs=0;
      this.ownPart=-1;this.singlePart=-1;this.parts=null;
    }
    contribute(part,us) {
      if (!this.parts && (!this.singleUs || this.singlePart===part)) {
        this.singlePart=part;
        this.singleUs+=us;
      } else {
        const mix=this.parts ||= this.mix;
        mix.set(part,(mix.get(part)||0)+us);
      }
    }
    get mix() {
      return this.parts || (this.singleUs ? new Map([[this.singlePart,this.singleUs]]) : new Map());
    }
    // Reading a single-color child must leave it in the compact form.
    eachPart(visit) {
      if (this.parts) this.parts.forEach(visit);
      else if (this.singleUs) visit(this.singleUs,this.singlePart);
    }
    get solidPart() {
      return this.singleUs && !this.parts ? this.singlePart : undefined;
    }
  }

  function* build(units) {
    const roots = X.TRACKS.map((_,k) => 1+k);
    let deepest=0;
    const nodes = [0,...roots].map(k => ({name:'', part:-1, parent:-1, depth:-1, async:k>0,
      kids:new Map(), dur:0, n:0, self:0, path:k ? '~'+k : ''}));
    const {calls,recorded}=callIndex(nodes,(parent,name,part,id)=>{
      const node=new Call(name,part ?? X.layout.partOfPath(id),parent,nodes[parent],id);
      deepest=Math.max(deepest,node.depth);
      if (part===undefined) node.ownPart=X.layout.colors.mainPart(X.layout.path(id).selfPattern);
      return node;
    });

    // In a nested synchronous recording, a path's own time has one
    // ownership pattern. Sum once per path, then propagate colors from
    // children to parents. This also handles repeated and zero-length calls.
    const remaining=[], nested=[];
    for (const i of units) {
      if (!X.hasSpans(i)) continue;
      if (X.layout.ready && X.layout.pathsOf(i).nestedFlow) nested.push(i);
      else remaining.push(i);
    }
    const loaded=remaining.length+nested.length;
    if (nested.length===units.length && units===X.profileScope().units) {
      const t=yield* totals(units);
      let seen=0;
      for (const id of t.ids) {
        if ((++seen&8191)===0) yield;
        const node=nodes[recorded(id)];
        node.dur=t.dur[id];
        node.self=t.self[id];
        node.n=t.cnt[id];
      }
    } else for (const i of nested) {
      const u=X.layout.pathsOf(i);
      for (let j=0; j<u.ids.length; j++) {
        if ((j&8191)===8191) yield;
        const node=nodes[recorded(u.ids[j])];
        node.dur+=u.dur[j];
        node.self+=u.self[j];
        node.n+=u.cnt[j];
      }
    }
    for (let k=nodes.length-1; k>roots.length; k--) {
      if ((k&16383)===0) yield;
      const node=nodes[k];
      if (node.self>0) node.contribute(node.ownPart,node.self);
      if (node.parent>0) {
        const parent=nodes[node.parent];
        if (node.parts) for (const [part,us] of node.parts) parent.contribute(part,us);
        else if (node.singleUs) parent.contribute(node.singlePart,node.singleUs);
      }
      node.self/=1000;
      node.dur/=1000;
    }

    // For overlapping calls the parent mix is independent of its children.
    // Attribute each interval exactly, after the disjoint sums are complete.
    let work=0;
    for (const i of remaining) {
      const raw=X.rawSpans(i), {tree,flat,flow}=raw;
      if ((work+=flat.length/5)>=8192) {work=0;yield;}
      const track=(name,r)=>1+X.trackIndex.get(tree.tracks?.[r] ?? name);
      const mix=attribution(i,raw);
      yield* calls(i,raw,track,(k,r)=>{
        const node=nodes[k];
        node.dur+=flat[5*r+3]/1000;
        node.self+=flow.selfUs[r]/1000;
        if (!tree.derived?.[r]) node.n++;
        for (const [part,us] of mix(r)) node.contribute(part,us);
      });
    }
    for (const root of [0,...roots]) for (const k of nodes[root].kids.values()) nodes[root].dur+=nodes[k].dur;
    if (loaded<units.length) X.prefetchChunks();
    return {nodes,roots,deepest,loaded,all:units.length};
  }

  // Keep the full view and at most one selection. Opening a selected unit
  // should never require merging every recording first.
  function* treeSteps(unit=null) {
    const key=JSON.stringify([X.layout.version,X.chunksLoaded(),unit===null ? X.profileScope().key : unit]);
    if (unit!==null) {
      if (selection?.key!==key) selection={key,...(yield* build([unit]))};
      return selection;
    }
    if (overview?.key!==key) overview={key,...(yield* build(X.profileScope().units))};
    return overview;
  }

  // Aggregate names only when the flat profile is requested.
  let flat;
  function* nameSteps() {
    const key=JSON.stringify([X.layout.version,X.profileScope().key]);
    if (flat?.key===key) return flat.rows;
    const units=X.profileScope().units;
    const {byPath,size}=yield* X.layout.nameIndex();
    const t=yield* totals(units);
    const entries=new Array(size), rows=[];
    const first=new Uint32Array(size), next=new Uint32Array(byPath.length);
    const groupIndex=new Map(X.data.groups.map((g,k)=>[g.id,k]));
    const grouped=X.data.groups.map(()=>[]);
    for (const i of units) grouped[groupIndex.get(X.data.units[i].g)].push(i);
    function row(id) {
      const k=byPath[id];
      if (!entries[k]) {
        entries[k]={name:X.layout.path(id).name,part:-1,partTime:0,parts:null,partList:null,
          n:0,flowN:0,self:0,total:0,groups:null,callers:0,callees:0,async:false,mixed:false};
        rows.push(entries[k]);
      }
      return entries[k];
    }
    let work=0;
    for (const id of t.ids) {
      if ((++work&16383)===0) yield;
      const r=row(id), p=X.layout.path(id).parent;
      if (p>=0) {
        next[id]=first[byPath[p]];
        first[byPath[p]]=id+1;
      }
      r.n+=t.cnt[id]; r.flowN+=t.flows?.[id] || 0;
      r.total+=t.dur[id]; r.self+=t.self[id];
    }
    // Visit all paths from a caller together. A callee counts once for
    // that caller even across recursive, repeated or overlapping paths.
    const last=new Uint32Array(size);
    for (let from=0;from<size;from++) for (let k=first[from];k;k=next[k-1]) {
      if ((++work&65535)===0) yield;
      const to=byPath[k-1];
      if (last[to]===from+1) continue;
      last[to]=from+1;
      entries[from].callees++;
      entries[to].callers++;
    }
    // Visit each name once per dataset, even when it occurs in every unit.
    last.fill(0);
    for (let group=0;group<grouped.length;group++) {
      const single=new Set([group]);
      for (const i of grouped[group]) {
        const {ids}=X.layout.pathsOf(i);
        if ((work+=ids.length)>=65536) {work=0;yield;}
        for (let j=0;j<ids.length;j++) {
          const k=byPath[ids[j]];
          if (last[k]===group+1) continue;
          last[k]=group+1;
          const r=entries[k];
          if (!r.groups) r.groups=single;
          else {
            if (r.groups.size===1) r.groups=new Set(r.groups);
            r.groups.add(group);
          }
        }
      }
    }
    // A name can contribute to several phases. Keep the primary color
    // and order by attributed self time, including observed zeroes.
    for (let id=0;id<t.seen.length;id++) if (t.seen[id]) {
      if ((id&32767)===0) yield;
      const part=X.layout.partOfPath(id);
      if (part<0) continue;
      const r=entries[byPath[id]];
      if (r.part<0) r.part=part;
      const score=t.self[id]+t.seen[id]*1e-9;
      if (r.part===part) r.partTime+=score;
      else {
        r.parts ||= new Map();
        r.parts.set(part,(r.parts.get(part)||0)+score);
      }
    }
    for (const r of rows) {
      if ((++work&16383)===0) yield;
      r.async=r.flowN>0; r.mixed=r.async && r.flowN<r.n;
      r.total/=1000; r.self/=1000;
      if (r.parts) {
        r.partList=[[r.part,r.partTime],...r.parts].sort((a,b)=>b[1]-a[1]).map(([p])=>p);
        r.part=r.partList[0];r.parts=null;
      }
    }
    flat={key,rows};
    return rows;
  }

  // The caller and callee graphs use the same parent-first indices as
  // the full profile. Each flow has a synthetic root at depth -1.
  function direction(name) {
    const nodes=[], roots=[];
    function child(parent,name,part) {
      const known=parent.kids.get(name);
      if (known!==undefined) return nodes[known];
      const node={id:nodes.length,name,part,depth:parent.depth+1,dur:0,self:0,n:0,flowN:0,kids:new Map()};
      parent.kids.set(name,nodes.length);
      nodes.push(node);
      return node;
    }
    function root(name,part) {
      const parent={name:'',part:-1,depth:-1,kids:new Map()};
      if (nodes.length) roots.push(nodes.length);
      nodes.push(parent);
      return child(parent,name,part);
    }
    const head=root(name,-1);
    return {nodes,roots,head,root,child};
  }

  // Within each flow, count outermost occurrences of the name. Boundaries preserve causal relationships through
  // origin links, and start independent callee graphs; their overlapping durations never divide a parent's width.
  let focusCache = null;
  function* focusSteps(name, unit=null) {
    const key=JSON.stringify([name,unit,X.profileScope().key,X.layout.version,X.chunksLoaded()]);
    if (focusCache?.key === key) return focusCache.value;
    const count = (n, dur, self, async, derived) => { n.dur += dur; n.self += self; if (!derived) n.n++; if (async && !derived) n.flowN++; n.async = n.flowN > 0; n.mixed = n.async && n.flowN < n.n; };
    const up=direction(name), down=direction(name);
    const callers=up.head, callees=down.head;
    const flows = new Map(), origins = new Set();
    const units=unit===null ? X.profileScope().units : [unit], all=units.length;
    const nested=[], other=[];
    for (const i of units) if (X.hasSpans(i)) {
      if (X.layout.ready && X.layout.pathsOf(i).nestedFlow) nested.push(i);
      else other.push(i);
    }
    const loaded=nested.length+other.length;
    if (nested.length) {
      // Outermost occurrences of a name in a synchronous stack are
      // determined by the path alone. The same sums serve both directions.
      const {nodes}=yield* (nested.length===all ? treeSteps(unit) : build(nested));
      function add(target,source) {
        target.dur+=source.dur;
        target.self+=source.self;
        target.n+=source.n;
        addMix(target.mix ||= new Map(),source.mix);
      }
      const below=[];
      for (let k=1; k<nodes.length; k++) {
        if ((k&8191)===0) yield;
        const source=nodes[k];
        if (source.depth<0) continue;
        const parent=below[source.parent];
        if (parent) {
          const target=below[k]=down.child(parent,source.name,source.part);
          add(target,source);
        } else if (source.name===name) {
          below[k]=callees;
          callers.part=callees.part=source.part;
          add(callees,source);
          let target=callers;
          add(target,source);
          for (let j=source.parent; j>0; j=nodes[j].parent) {
            target=up.child(target,nodes[j].name,nodes[j].part);
            add(target,source);
          }
        }
      }
    }
    let work=0, dictionary, present;
    for (const i of other) {
      const raw=X.rawSpans(i);
      if ((work+=raw.flat.length)>=40960) {work=0;yield;}
      const {flat:f,flow,names} = raw, rows = f.length/5;
      // The dictionary is shared by a whole part. A name can have more
      // than one ID, and need not occur in every unit in that part.
      if (dictionary!==names) {
        dictionary=names;
        present=names.includes(name);
      }
      if (!present) continue;
      let mix, at;
      const parent = r=>f[r*5+1], nm = r=>names[f[r*5]], part = r=>X.layout.partOfRow(i,r);
      for (let r = 0; r < rows; r++) {
        if (r && !(r&8191)) yield;
        if (nm(r)!==name) continue;
        let inner = false;
        for (let p = parent(r); p >= 0 && flow.root[p] === flow.root[r] && !inner; p = parent(p)) inner = nm(p)===name;
        if (inner) continue;
        mix ||= attribution(i,raw);
        at ||= new Uint32Array(rows);
        const dur = f[r*5+3]/1000, async = flow.root[r] > 0;
        callers.part = callees.part = part(r);
        const parts=mix(r);
        let c=callers;
        for (let q=r;;) {
          count(c,dur,flow.selfUs[r]/1000,async,raw.tree.derived?.[r]);
          addMix(c.mix ||= new Map(),parts);
          q=parent(q);
          if (q<0 || flow.root[q]!==flow.root[r]) break;
          c=up.child(c,nm(q),part(q));
        }
        const origin = parent(flow.root[r]);
        if (origin >= 0) origins.add(nm(origin));
        count(callees,dur,flow.selfUs[r]/1000,async,raw.tree.derived?.[r]);
        addMix(callees.mix ||= new Map(),parts);
        at[r]=callees.id;
        for (let q = r + 1; q < rows && parent(q) >= r; q++) {
          if (!(q&8191)) yield;
          let d;
          if (flow.start[q]) {
            const pathNames = [];
            for(let p=q; p>=r; p=parent(p)) pathNames.push(nm(p));
            const path = JSON.stringify(pathNames.reverse());
            if (!flows.has(path)) flows.set(path,down.root(nm(q),part(q)));
            d = flows.get(path);
          } else d = down.child(down.nodes[at[parent(q)]], nm(q), part(q));
          count(d,f[q*5+3]/1000,flow.selfUs[q]/1000,flow.root[q]>0,raw.tree.derived?.[q]);
          addMix(d.mix ||= new Map(),mix(q));
          at[q]=d.id;
        }
      }
    }
    if (loaded < all) X.prefetchChunks();
    const graph=({nodes,roots,head})=>({nodes,roots,dur:head.dur});
    const value={callers:graph(up),callees:graph(down),origins:[...origins],loaded,all};
    focusCache = {key, value};
    return value;
  }

  X.on('layout',()=>{
    overview=selection=focusCache=flat=null;
    if (summary?.layout!==X.layout) summary=null;
  });
  X.profile={treeSteps,nameSteps,focusSteps,callIndex,
    tree:unit=>X.tasks.finish(treeSteps(unit)),
    focusTree:(name,unit)=>X.tasks.finish(focusSteps(name,unit)),
    names:()=>X.tasks.finish(nameSteps())};
})();
