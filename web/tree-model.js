// A tree of persistent identities, explicit name selectors and preset-owned scopes.
(function () {
  'use strict';
  const GAP = '@uncovered',
    ROOT2 = '~two',
    clone = (x) => JSON.parse(JSON.stringify(x));
  const rest = (id) => '~rest:' + id,
    isRest = (id) => typeof id === 'string' && id.startsWith('~rest:');
  const pick = (name) => '~pick:' + encodeURIComponent(name);
  const picked = (id) => (typeof id === 'string' && id.startsWith('~pick:') ? decodeURIComponent(id.slice(6)) : null);
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const phaseHues = ['teal','violet','gold','rose','olive','cyan','mauve','coral'];
  const noGuards = Object.freeze([]);
  function checkSize(count, depth=0) {
    if (count>20000) throw Error('A layout can have up to 20,000 nodes. Filter the paths or select fewer spans.');
    if (depth>150) throw Error('A layout can be up to 150 levels deep. Select fewer nested spans.');
  }

  function validate(unit, value) {
    if (!value || value.v !== 7 || value.unit !== unit || !value.main || !Array.isArray(value.projections))
      throw Error('Invalid tree layout');
    if (Object.keys(value).some((k) => !['v', 'unit', 'main', 'projections', 'nextId'].includes(k)))
      throw Error('Unexpected layout state');
    if(value.nextId!==undefined && (!Number.isSafeInteger(value.nextId) || value.nextId<1))throw Error('Invalid identity counter');
    const ids = new Set();
    let count = 0;
    function visit(n, depth) {
      checkSize(++count,depth);
      if (
        !n ||
        typeof n.id !== 'string' ||
        !n.id ||
        ids.has(n.id) ||
        n.id === ROOT2 ||
        (n.id === '_all' && n.id !== unit) ||
        isRest(n.id) ||
        picked(n.id) !== null
      )
        throw Error('Duplicate or invalid violin identity');
      ids.add(n.id);
      if (
        Number(Object.hasOwn(n, 'span')) + Number(Object.hasOwn(n, 'group')) !== 1 ||
        typeof (n.span ?? n.group) !== 'string' ||
        !(n.span ?? n.group)
      )
        throw Error('A violin needs one span name or a group name');
      if (n.span !== undefined && (!n.span || /[\u0000-\u0003]/.test(n.span))) throw Error('Invalid span name');
      if (n.color !== undefined && (n.id === unit || ![...phaseHues,'none'].includes(n.color))) throw Error('Invalid phase color');
      if (n.name !== undefined && typeof n.name !== 'string') throw Error('Invalid violin label');
      for(const [key,kind] of [['scope','group'],['sources','span']])
        if(n[key]!==undefined && (n[kind]===undefined || !Array.isArray(n[key]) || !n[key].length ||
          n[key].some(x=>typeof x!=='string'||!x) || new Set(n[key]).size!==n[key].length))throw Error('Invalid selector '+key);
      if (!Array.isArray(n.children)) throw Error('A violin needs a child list');
      for (const key of ['hidden', 'open', 'rest'])
        if (n[key] !== undefined && typeof n[key] !== 'boolean') throw Error('Invalid display flag');
      if (n.restIndex !== undefined && (!n.span || !Number.isSafeInteger(n.restIndex) || n.restIndex < 0))
        throw Error('Invalid Rest position');
      if (n.group !== undefined && n.rest) throw Error('Groups do not have Rest rows');
      const names = new Set(), sources = new Set();
      for (const child of n.children) {
        visit(child, depth + 1);
        if (!child.span) continue;
        if (names.has(child.span)) throw Error('This span is already at this level');
        names.add(child.span);
        for (const name of child.sources || [child.span]) {
          if (sources.has(name)) throw Error('Two violins at this level select the same source');
          sources.add(name);
        }
      }
      if(n.scope) {
        const frontier=c=>c.span?c.sources||[c.span]:c.children.flatMap(frontier);
        const members=new Set(n.children.flatMap(frontier));
        if(n.scope.some(name=>!members.has(name)))throw Error('Group scope must name a declared member');
      }
      const allowed = new Set(['id', 'span', 'group', 'name', 'children', 'hidden', 'open', 'rest','restIndex','scope','sources','color']);
      if (Object.keys(n).some((k) => !allowed.has(k))) throw Error('Unexpected layout state');
    }
    visit(value.main, 0);
    value.projections.forEach((n) => visit(n, 0));
    if (value.main.id !== unit || value.main.span !== unit || value.main.hidden || (value.main.sources && (value.main.sources.length!==1 || value.main.sources[0]!==unit))) throw Error('The unit root is fixed');
    return clone(value);
  }

  const containmentCache = new WeakMap();
  class Tree {
    constructor(unit, paths, value) {
      this.unit = unit;
      this.paths = paths;
      this.state = value
        ? validate(unit, value)
        : { v: 7, unit, main: { id: unit, span: unit, open: true, children: [] }, projections: [] };
      this.refresh();
    }
    // Only an explicit merge needs transitive containment. In particular,
    // opening a preset should not build a graph of every recorded name.
    get contains() {
      const paths=this.paths;
      if (containmentCache.has(paths)) return containmentCache.get(paths);
      const edges = new Map();
      const edge = (from,to) => { if(from!==to)(edges.get(from)||edges.set(from,new Set()).get(from)).add(to); };
      for (const p of paths) {
        let q = p.parent;
        if(q>=0&&(!p.independent||paths[q].independent))edge(paths[q].name,p.name);
        // Reachability supplies the transitive edges. Bridge a mixed-flow path
        // across its independent ancestors without connecting independent work
        // back to the main flow.
        if(!p.independent&&q>=0&&paths[q].independent) {
          while(q>=0&&paths[q].independent)q=paths[q].parent;
          if(q>=0)edge(paths[q].name,p.name);
        }
      }
      // Condense recursive names first; a large cycle shares one reachability query.
      const ids=new Map();
      for (const p of paths) if (!ids.has(p.name)) ids.set(p.name,ids.size);
      const forward=[], reverse=[];
      for (const [source,children] of edges) {
        const i=ids.get(source);
        forward[i]=[];
        for (const target of children) {
          const j=ids.get(target);
          forward[i].push(j);
          (reverse[j] ||= []).push(i);
        }
      }
      const visited=new Uint8Array(ids.size), order=[];
      for(let i=0;i<ids.size;i++)if(!visited[i]) {
        const stack=[i];
        while(stack.length) {
          const v=stack.pop();
          if(v<0){order.push(~v);continue;}
          if(visited[v])continue;
          visited[v]=1;stack.push(~v);
          for(const w of forward[v] || [])if(!visited[w])stack.push(w);
        }
      }
      const component=new Int32Array(ids.size).fill(-1);
      let count=0;
      for(const v of order.reverse())if(component[v]<0) {
        const stack=[v];component[v]=count;
        while(stack.length)for(const w of reverse[stack.pop()] || [])if(component[w]<0){component[w]=count;stack.push(w);}
        count++;
      }
      // Leaves need no adjacency list, closure or per-name wrapper.
      const graph=[], closure=new Map();
      forward.forEach((list,i)=>list.forEach(j=>{
        if(component[i]!==component[j]) (graph[component[i]] ||= new Set()).add(component[j]);
      }));
      const group=name=>component[ids.get(name)];
      function has(name,other) {
        const from=group(name), to=group(other);
        if (name===other || from===undefined || to===undefined) return false;
        if (from===to) return true;
        if (!graph[from]) return false;
        if (!closure.has(from)) {
          const seen=new Set(), stack=[from];
          while(stack.length) for(const v of graph[stack.pop()]) if(!seen.has(v)) {
            seen.add(v);
            if (graph[v]) stack.push(v);
          }
          closure.set(from,seen);
        }
        return closure.get(from).has(to);
      }
      function outermost(members) {
        // The small common case shares cached reachability with previews.
        if (members.length<32) return members.filter(name=>!members.some(other=>
          group(other)!==group(name) && has(other,name)));
        // For a large merge visit descendants once. Members in the same
        // recursive component remain peers, regardless of traversal order.
        const covered=new Uint8Array(count), stack=[...new Set(members.map(group))];
        while (stack.length) for (const child of graph[stack.pop()] || []) if (!covered[child]) {
          covered[child]=1;
          if (graph[child]) stack.push(child);
        }
        return members.filter(name=>!covered[group(name)]);
      }
      const contains={has,outermost};
      containmentCache.set(paths,contains);
      return contains;
    }
    refresh() {
      this.nodes = new Map();
      this.parents = new Map();
      this.depth = new Map();
      this.analysis = new Map();
      const walk = (n, parent, depth, analysis) => {
        this.nodes.set(n.id, n);
        this.parents.set(n.id, parent);
        this.depth.set(n.id, depth);
        this.analysis.set(n.id, analysis);
        n.children.forEach((c) => walk(c, n.id, depth + 1, analysis));
      };
      // Every analysis is keyed by its actual root. A projection may be named
      // "main" in an imported layout without colliding with the unit tree.
      walk(this.state.main, null, 0, this.unit);
      this.state.projections.forEach((n) => walk(n, ROOT2, 1, n.id));
      this.baseCache = new Map();
      this.signatureCache = new Map();
    }
    get(id) {
      return this.nodes.get(isRest(id) ? id.slice(6) : id);
    }
    children(id) {
      return id === ROOT2 ? this.state.projections : this.get(id)?.children || [];
    }
    inside(id, parent) {
      for (let p = id; p != null; p = this.parents.get(p) ?? null) if (p === parent) return true;
      return false;
    }
    label(id) {
      if (id === ROOT2) return 'Projections';
      if (isRest(id)) return 'Rest of ' + this.label(id.slice(6));
      const n = this.get(id);
      return n?.name || n?.group || (n?.span === GAP ? 'Not covered by spans' : n?.span) || picked(id) || id;
    }
    frontier(id) {
      const out = [];
      const visit = (n) => {
        if (n.span) out.push(n);
        else n.children.forEach(visit);
      };
      this.children(id).forEach(visit);
      return out;
    }
    bases(id) {
      if (this.baseCache.has(id)) return this.baseCache.get(id);
      // Scope belongs to the preset, never to the union of loaded recordings.
      // Unscoped groups are unions of their declared members. A human merge
      // can capture a narrower scope once; export/import preserves that choice.
      const names = new Set(this.frontier(id).flatMap((n) => n.sources || [n.span]));
      const declared = this.get(id).scope;
      const base = new Set(declared ? declared.filter(name=>names.has(name)) : names);
      this.baseCache.set(id, base);
      return base;
    }
    signature(id) {
      if (this.signatureCache.has(id)) return this.signatureCache.get(id);
      const n = this.get(id),
        key = n.span ? 's:' + JSON.stringify(n.sources || [n.span]) : 'g:' + JSON.stringify([...this.bases(id)].sort());
      const parent = this.parents.get(id),
        value = (parent && parent !== ROOT2 ? this.signature(parent) + '/' : '') + key;
      this.signatureCache.set(id, value);
      return value;
    }
    rank(id) {
      const n = this.get(id);
      if (id === this.unit) return 0;
      let extra = 1;
      for (let p = this.parents.get(id); p && p !== ROOT2; p = this.parents.get(p)) {
        const parent = this.get(p);
        if (parent.span) return this.rank(p) + extra;
        if (!(n.sources || [n.span]).some(name=>this.bases(p).has(name))) extra++;
      }
      return extra;
    }
    // Structural edits may choose a new scope; loading/reordering/hiding never does.
    captureScope(id) {
      for(let p=id;p && p!==ROOT2;p=this.parents.get(p)) {
        const n=this.get(p);
        if(!n || n.span)break;
        const members=[...new Set(this.frontier(p).flatMap(n=>n.sources || [n.span]))];
        n.scope=members.length>1 ? this.contains.outermost(members) : members;
        if(!n.scope.length || n.scope.length===members.length)delete n.scope;
      }
      this.baseCache.clear();
      this.signatureCache.clear();
    }
    reserveIds() {
      let k = this.state.nextId || 1;
      for (const id of this.nodes.keys()) {
        if (!/^n[1-9]\d*$/.test(id)) continue;
        const next = Number(id.slice(1)) + 1;
        if (Number.isSafeInteger(next)) k = Math.max(k, next);
      }
      this.state.nextId = k;
    }
    takeId() {
      if (this.state.nextId === Number.MAX_SAFE_INTEGER) throw Error('Layout identity counter exhausted');
      return 'n' + this.state.nextId++;
    }
    create(span, parent) {
      return this.add([pick(span)],parent)[0];
    }
    detach(id) {
      const p = this.parents.get(id),
        list = this.children(p),
        at = list.findIndex((n) => n.id === id);
      if (at >= 0) return list.splice(at, 1)[0];
      return null;
    }
    addBranches(parent, branches) {
      if (parent !== ROOT2 && !this.nodes.has(parent)) throw Error('Unknown destination');
      let added=0;
      // Reusing a path must also reuse a combined selector. Index each
      // sibling list once, including additions made earlier in this edit.
      const bySource=new Map();
      const merge=(children,row,group) => {
        if (!bySource.has(children)) {
          const names=new Map();
          for (const child of children) if (child.span) {
            for (const name of child.sources || [child.span]) if (!names.has(name)) names.set(name,child);
          }
          bySource.set(children,names);
        }
        const names=bySource.get(children);
        let n=names.get(row.name);
        if (!n && group) {
          const member=this.get(row.addedId);
          if (member?.span && this.inside(member.id,group.id) && (member.sources || [member.span]).includes(row.name)) n=member;
          else if (!row.pick) throw Error('This caller cannot be added to the group scope');
        }
        if (!n) {
          if (!added) this.reserveIds();
          checkSize(this.nodes.size + ++added);
          n={id:this.takeId(),span:row.name,children:[]};
          children.push(n);
          names.set(row.name,n);
        }
        if (n.hidden) delete n.hidden;
        if (row.children.length) {
          n.open=true;
          for (const child of row.children) merge(n.children,child);
        }
        return n.id;
      };
      const destination=this.get(parent);
      const roots=branches.map(branch=>merge(this.children(parent),branch,destination?.group !== undefined ? destination : null));
      if (this.get(parent)) this.get(parent).open=true;
      this.refresh();
      if (added && this.get(parent)?.group !== undefined) this.captureScope(parent);
      return {added,roots:[...new Set(roots)]};
    }
    add(ids, parent) {
      const out = [], children=this.children(parent);
      let existing=null, added=0;
      for (const id of ids) {
        if (isRest(id)) {
          const n = this.get(id);
          if (n?.span) n.rest = true;
          continue;
        }
        if (this.nodes.has(id)) {
          this.get(id).hidden = false;
          out.push(id);
          continue;
        }
        const name = picked(id);
        if (name===null) continue;
        if (parent!==ROOT2 && !this.nodes.has(parent)) throw Error('Unknown destination');
        // Independent projections may intentionally select the same name.
        if (parent!==ROOT2 && !existing) existing=new Map(children.map(n=>[n.span,n]));
        let n=existing?.get(name);
        if (n) n.hidden=false;
        else {
          if (!added) this.reserveIds();
          checkSize(this.nodes.size + ++added);
          n={id:this.takeId(),span:name,children:[]};
          children.push(n);
          existing?.set(name,n);
        }
        out.push(n.id);
      }
      if (this.get(parent)) this.get(parent).open = true;
      if (added) {
        this.refresh();
        this.captureScope(parent);
      }
      return out;
    }
    hide(id) {
      if (isRest(id)) {
        const n = this.get(id);
        if (n) n.rest = false;
      } else if (id !== this.unit && this.get(id)) this.get(id).hidden = true;
    }
    reveal(id) {
      if (isRest(id)) {
        const n = this.get(id);
        if (n?.span) n.rest = true;
      } else if (this.get(id)) this.get(id).hidden = false;
    }
    remove(id, dissolve = true) {
      if (isRest(id)) {
        this.hide(id);
        return;
      }
      const n = this.get(id);
      if (!n || id === this.unit) return;
      this.reserveIds();
      const parent = this.parents.get(id),
        list = this.children(parent);
      let at = list.findIndex((c) => c.id === id);
      let promoted = [];
      if (n.group !== undefined && n.open && dissolve) {
        const bases = this.bases(id);
        const keep = (c) => {
          if (c.span) return (c.sources || [c.span]).some(name => bases.has(name));
          c.children = c.children.filter(keep);
          return c.children.length > 0;
        };
        promoted = n.children.filter(keep);
      }
      const order = this.displayOrder(parent, true);
      list.splice(at, 1);
      const inserted = [];
      for (const child of promoted) {
        if (parent !== ROOT2 && child.span && list.some((x) => x.span === child.span)) continue;
        list.splice(at++, 0, child);
        inserted.push(child.id);
      }
      order.splice(order.indexOf(id), 1, ...inserted);
      this.setRestIndex(parent, order);
      this.refresh();
      this.captureScope(parent);
    }
    clear(id) {
      this.reserveIds();
      if (this.get(id)) {
        this.get(id).children = [];
        delete this.get(id).scope;
        this.get(id).rest = false;
        delete this.get(id).restIndex;
        this.get(id).open = true;
      } else if (id === ROOT2) this.state.projections = [];
      this.refresh();
      if(this.get(id)?.group!==undefined)this.captureScope(this.parents.get(id));
    }
    common(ids) {
      for (let p = this.parents.get(ids[0]); p != null; p = this.parents.get(p) ?? null)
        if (ids.every((id) => this.inside(id, p) || (p === ROOT2 && this.analysis.get(id) !== this.unit))) return p;
      return ROOT2;
    }
    displayOrder(parent, keepHiddenRest = false) {
      const n = this.get(parent), ids = this.children(parent).map(c => c.id);
      if (n?.span && (n.rest || (keepHiddenRest && n.restIndex !== undefined)))
        ids.splice(n.restIndex ?? ids.length, 0, rest(parent));
      return ids;
    }
    setRestIndex(parent, ids) {
      const n = this.get(parent), k = ids.indexOf(rest(parent));
      if (k < 0 || !n) return;
      if (k === ids.length-1) delete n.restIndex; else n.restIndex = k;
    }
    move(id, parent, before = null) {
      if (parent !== ROOT2 && (!this.nodes.has(parent) || isRest(parent))) throw Error('Unknown destination');
      if (isRest(id) && (!this.get(parent)?.rest || id !== rest(parent))) throw Error('Rest stays within its parent');
      if (isRest(before) && before !== rest(parent)) throw Error('Choose a position in the destination');
      if (!this.get(id) || id === this.unit || (!isRest(id) && (id === parent || this.inside(parent,id))))
        throw Error('Choose a destination outside this subtree');
      const previousParent = isRest(id) ? parent : this.parents.get(id);
      if (previousParent === parent && before === id) return id;
      const order = this.displayOrder(parent,true).filter(k => k !== id);
      const atBefore = order.indexOf(before);
      order.splice(atBefore < 0 ? order.length : atBefore, 0, id);
      if (isRest(id)) { this.setRestIndex(parent, order); return id; }
      const n = this.get(id),
        same = parent === ROOT2 ? null : this.children(parent).find((c) => c.id !== id && c.span && c.span === n.span);
      if (same) throw Error('This span is already at that level');
      if (previousParent !== parent) this.setRestIndex(previousParent,this.displayOrder(previousParent,true).filter(k=>k!==id));
      this.detach(id);
      this.setRestIndex(parent,order);
      const list = this.children(parent), at = order.filter(k=>!isRest(k)).indexOf(id);
      list.splice(at < 0 ? list.length : at, 0, n);
      n.hidden = false;
      if (previousParent !== parent && this.get(parent)) this.get(parent).open = true;
      this.refresh();
      if(previousParent!==parent) { this.captureScope(previousParent); this.captureScope(parent); }
      return id;
    }
    selectionRoots(ids) {
      const picked = new Set(ids), roots = [];
      const visit = n => {
        if (n.id !== this.unit && picked.has(n.id)) roots.push(n.id);
        else n.children.forEach(visit);
      };
      visit(this.state.main);
      this.state.projections.forEach(visit);
      return roots;
    }
    merge(ids, name) {
      ids = this.selectionRoots(ids);
      if (!ids.length) return null;
      const names = ids.map((id) => this.get(id).span).filter(Boolean);
      if (new Set(names).size !== names.length) throw Error('This span is already selected at the merged level');
      if (ids.some((id) => this.analysis.get(id) === this.unit) && ids.some((id) => this.analysis.get(id) !== this.unit))
        throw Error('Merge within one analysis');
      this.reserveIds();
      const parent = this.common(ids),
        node = { id: this.takeId(), group: name || this.label(ids[0]), open: true, children: ids.map(id=>this.get(id)) };
      // Replace the first selected branch in display order. Rest can be between two picks.
      let anchor = ids[0];
      while (this.parents.get(anchor) !== parent) anchor = this.parents.get(anchor);
      const picked = new Set(ids), previousParents = new Set(ids.map(id => this.parents.get(id)));
      const order = this.displayOrder(parent,true);
      order.splice(order.indexOf(anchor),0,node.id);
      const remaining = order.filter(id => !picked.has(id));
      for (const previous of previousParents) if (previous !== parent)
        this.setRestIndex(previous,this.displayOrder(previous,true).filter(id => !picked.has(id)));
      for (const previous of previousParents) {
        const children=this.children(previous);
        let end=0;
        for (const child of children) if (!picked.has(child.id)) children[end++]=child;
        children.length=end;
      }
      const at = remaining.filter(id => !isRest(id)).indexOf(node.id);
      this.children(parent).splice(at,0,node);
      this.setRestIndex(parent,remaining);
      if (this.get(parent)) this.get(parent).open = true;
      this.refresh();
      for(const previous of previousParents)this.captureScope(previous);
      this.captureScope(node.id);
      return node.id;
    }
    duplicate(id, parent = ROOT2) {
      if (parent !== ROOT2 && (!this.nodes.has(parent) || isRest(parent))) throw Error('Unknown destination');
      if (!this.get(id) || id === this.unit || isRest(id)) return null;
      const n = clone(this.get(id));
      this.reserveIds();
      const assign = (node) => {
        node.id = this.takeId();
        node.children.forEach(assign);
      };
      assign(n);
      n.hidden = false;
      this.children(parent).push(n);
      this.refresh();
      return n.id;
    }
    // Compile a selector lookup and an owner for each actual call route. Recursion re-enters the upper selector.
    plan(...args) {
      const steps=this.planSteps(...args);
      let step;
      do {step=steps.next();} while (!step.done);
      return step.value;
    }
    *planSteps(routes, analysis = this.unit, previous = null, changedRoutes = routes, scratch = null) {
      if (scratch) {
        let reset=0;
        for (const r of scratch.touched) {
          if (!(++reset&8191)) yield;
          scratch.owners[r]=previous.owners[r];scratch.selected[r]=previous.selected[r];scratch.guards[r]=previous.guards[r];
        }
        scratch.touched.length=0;
      }
      const root = analysis === this.unit ? this.unit : analysis;
      const all = [...this.nodes.values()].filter((n) => this.analysis.get(n.id) === analysis),
        byName = new Map(),
        ancestors = new Map();
      for (const n of all) {
        const chain = [];
        for (let p = n.id; p && p !== ROOT2; p = this.parents.get(p)) chain.push(p);
        ancestors.set(n.id, chain);
        if (n.span)for(const name of n.sources || [n.span])
          (byName.get(name) || byName.set(name, []).get(name)).push(n.id);
      }
      for (const ids of byName.values())
        ids.sort((a, b) => this.rank(a) - this.rank(b) || compare(this.signature(a), this.signature(b)));
      // A standalone selector has no inherited scope. Only its matching
      // routes are queried, even on a report with millions of other routes.
      const sparse=!previous && changedRoutes!==routes;
      const owners = scratch?.owners || (previous ? Object.create(previous.owners) : sparse ? [] : new Array(routes.length)),
        matches = new Map(all.map((n) => [n.id, []])),
        present = new Map(all.map((n) => [n.id, []])),
        blocked = new Map(),
        selected = scratch?.selected || (previous ? Object.create(previous.selected) : sparse ? [] : new Uint8Array(routes.length)),
        guards = scratch?.guards || (previous ? Object.create(previous.guards) : sparse ? [] : new Array(routes.length));
      let visited=0;
      for (const route of changedRoutes) {
        if ((++visited&4095)===0) yield;
        // Previews only query selected routes. Skip inherited-only rows and
        // obtain their owner from the nearest route with a configured selector.
        const selectors=byName.get(route.name);
        if (previous && !selectors) continue;
        if (scratch) scratch.touched.push(route.id);
        selected[route.id] = 0;
        guards[route.id] = noGuards;
        let parent = route.parent;
        if (previous) while (parent >= 0 && !byName.has(routes[parent].name)) parent = routes[parent].parent;
        const inherited = parent < 0 ? (analysis === this.unit ? root : null) : owners[parent];
        if (!selectors) {owners[route.id]=inherited;continue;}
        const candidates = [];
        for (const id of selectors) {
          if (analysis === this.unit && route.independent) continue;
          let eligible = true;
          for (let p = this.parents.get(id); p && p !== ROOT2; p = this.parents.get(p)) {
            if (p === this.unit) continue;
            const n = this.get(p);
            if (inherited && this.inside(inherited, p)) continue;
            if (n.group !== undefined && this.bases(p).has(route.name)) continue;
            eligible = false;
            break;
          }
          if (eligible) candidates.push(id);
        }
        const owner = candidates[0] || inherited;
        for(const id of candidates)present.get(id).push(route.id);
        if (candidates.length > 1) {
          const a = candidates[0],
            b = candidates[1];
          if (this.rank(a) === this.rank(b)) throw Error('The same span is selected twice in overlapping group scopes');
          for (const id of candidates.slice(1)) blocked.set(id, a);
        }
        owners[route.id] = owner;
        if (candidates[0]) {
          matches.get(candidates[0]).push(route.id);
          selected[route.id] = 1;
          guards[route.id] = [];
          for (let p = this.parents.get(candidates[0]); p && p !== ROOT2; p = this.parents.get(p)) {
            const n = this.get(p);
            if (analysis === this.unit && p === this.unit) continue;
            if (n.group !== undefined && this.bases(p).has(route.name)) continue;
            for (let q = route.parent; q >= 0; q = routes[q].parent)
              if (
                selected[q] &&
                (n.span ? owners[q] === p : this.inside(owners[q], p) && this.bases(p).has(routes[q].name))
              ) {
                guards[route.id].push(q);
                break;
              }
          }
        }
      }
      return {
        root,
        complete:changedRoutes===routes,
        // The plan survives label, color, order and visibility changes.
        // Keep a snapshot of just its selectors and containment.
        all: all.map(n=>({id:n.id,span:n.span,sources:n.sources?.slice(),children:n.children.map(c=>({id:c.id}))})),
        owners,
        ancestors,
        matches,
        present,
        blocked,
        selected,
        guards,
      };
    }
  }

  // A one-time import of old path recipes. Only the resulting explicit name tree is retained.
  function migrate(unit, old) {
    if (old?.v === 7) return validate(unit, old);
    if (!old) return new Tree(unit, []).state;
    const D = window.ViolinDefinitions,
      groups = new Map((old.groups || []).map(([id, name, inputs, more]) => [id, { name, inputs, more: more || {} }]));
    const member = new Map();
    for (const [id, g] of groups)
      for (const input of g.inputs) member.set(typeof input === 'string' ? input : input.violin || input.span, id);
    const parents = new Map(old.parents || []),
      shown = new Set(old.shown || []),
      hidden = new Set(old.skip || []),
      open = new Set(old.open || []),
      aliases = new Map(old.names || []),
      top = new Set(old.top2 || []);
    const out = { v: 7, unit, main: { id: unit, span: unit, open: true, children: [] }, projections: [] },
      made = new Map([[unit, out.main]]),
      building = new Set();
    let next = 1;
    const source = (id) => (D ? D.source(id) : id),
      scope = (id) => (D ? D.scope(id) : null);
    const natural = (id) => {
      const key = source(id),
        at = key.lastIndexOf('\u0001');
      if (at < 0) return scope(id) !== null ? ROOT2 : unit;
      return scope(id) !== null ? D.copy(key.slice(0, at), scope(id)) : key.slice(0, at);
    };
    function ensure(id) {
      if (id === ROOT2) return null;
      if (made.has(id)) return made.get(id);
      if (id === '~rest') {
        out.main.rest = true;
        return null;
      }
      const rp = D?.restParts(id);
      if (rp) {
        const n = ensure(rp[0]);
        if (n?.span) n.rest = true;
        return null;
      }
      if (building.has(id)) return null;
      building.add(id);
      const g = groups.get(id),
        key = source(id),
        name = key.split('\u0001').pop();
      let parent =
        member.get(id) ||
        parents.get(id) ||
        (top.has(id) ? ROOT2 : g ? (g.more.tree === 2 ? ROOT2 : unit) : natural(id));
      if (scope(id) !== null && source(id) === unit) parent = ROOT2;
      const p = parent === ROOT2 ? null : ensure(parent),
        list = p ? p.children : out.projections;
      let n = !g ? list.find((n) => n.span === name) : null;
      if (!n) {
        n = { id: 'n' + next++, ...(g ? { group: g.name } : { span: name }), children: [] };
        list.push(n);
      }
      made.set(id, n);
      building.delete(id);
      if (aliases.has(id)) n.name = aliases.get(id);
      if (hidden.has(id) || !shown.has(id)) n.hidden = true;
      if (open.has(id) || (!shown.has(id) && !g)) n.open = true;
      return n;
    }
    for (const id of [...shown, ...hidden, ...groups.keys()]) ensure(id);
    for (const [id, g] of groups) {
      ensure(id);
      for (const input of g.inputs) ensure(typeof input === 'string' ? input : input.violin || input.span);
    }
    // Old exact-path exclusions become actual hidden extractors in their containing scope.
    for (const [owner, paths] of old.except || []) {
      const n = ensure(owner);
      if (!n) continue;
      const parent = member.get(owner) || parents.get(owner) || natural(owner),
        p = parent === ROOT2 ? null : ensure(parent),
        list = p ? p.children : out.projections;
      for (const path of paths) {
        const name = source(path).split('\u0001').pop();
        if (!list.some((c) => c.span === name)) list.push({ id: 'n' + next++, span: name, hidden: true, children: [] });
      }
    }
    const dedupe = (n) => {
      const seen = new Map();
      n.children = n.children.filter((c) => {
        if (!c.span) return true;
        if (!seen.has(c.span)) {
          seen.set(c.span, c);
          return true;
        }
        seen.get(c.span).children.push(...c.children);
        return false;
      });
      n.children.forEach(dedupe);
    };
    dedupe(out.main);
    out.projections.forEach(dedupe);
    for (const [parent, ids] of old.order || []) {
      const list = parent === ROOT2 ? out.projections : made.get(parent)?.children;
      if (!list) continue;
      const rank = new Map(ids.map((id, k) => [made.get(id)?.id, k]));
      list.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
    }
    return validate(unit, out);
  }
  window.ViolinTree = { phaseHues, Tree, validate, checkSize, migrate, GAP, ROOT2, rest, isRest, pick, picked };
})();
