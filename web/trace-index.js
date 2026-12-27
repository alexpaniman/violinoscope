// Immutable once all units have arrived. Paths describe the call tree, routes
// additionally distinguish flow boundaries. Both keep parent-before-child IDs.
// A slice is [start, end, pattern] in microseconds on the unit's own clock.
// Patterns encode the active routes in priority order, independent of any layout.
(function () {
  'use strict';
  const X = window.TX, V = window.ViolinTree, noChildren=Object.freeze([]);
  const spanEnd = (rows, r) => Math.round((rows[5*r+2] + rows[5*r+3]) * 1000) / 1000;

  X.traceIndex = function (count, shared = {}) {
    const {units = new Array(count), paths = [], routes = [], patterns = [],
      routesByName = new Map(), aliases = new Map()} = shared;
    const variants = [], derivedRoutes = new Map();
    const overlaps=X.overlapIndex(patterns,routes);
    const roots={children:null,depth:-1}, branches=[], scratch=[];
    const routeIds = new Map(), patternIds = new Map(), variantIds = new Map();
    const nestedPatterns = [];
    let orderUsesNames=false;

    // Interned siblings have distinct names. Compare the first differing
    // components without allocating or escaping full path strings.
    function comparePaths(a,b) {
      if (a===b || a<0 || b<0) return a-b;
      const depth=paths[a].depth-paths[b].depth;
      while (paths[a].depth>paths[b].depth) a=paths[a].parent;
      while (paths[b].depth>paths[a].depth) b=paths[b].parent;
      if (a===b) return depth;
      while (paths[a].parent!==paths[b].parent) {
        a=paths[a].parent;
        b=paths[b].parent;
      }
      return paths[a].name<paths[b].name ? -1 : 1;
    }
    // A chain needs only the next ID. Name lookups are useful only at
    // forks. Discard those maps at finish, preserving insertion order.
    function intern(name, parent) {
      const owner=parent<0 ? roots : paths[parent], children=owner.children;
      if (typeof children==='number') {
        if (paths[children].name===name) return children;
        owner.children=new Map([[paths[children].name,children]]);
        branches.push(owner);
      } else if (children) {
        const found=children.get(name);
        if (found!==undefined) return found;
      }
      const id=paths.length;
      paths.push({id,name,parent,depth:owner.depth+1,children:null,
        independent:true,flow:false,dependency:false,mainRoute:undefined,selfPattern:undefined});
      if (children===null) owner.children=id;
      else owner.children.set(name,id);
      return id;
    }
    function childrenOf(id) {
      const children=paths[id].children;
      return typeof children==='number' ? [children] : children || noChildren;
    }
    const hasChildren=id=>paths[id].children!==null;
    function routeFor(path, parent, independent) {
      // Ordinary routes are already interned in path.mainRoute.
      const key=independent || path<0 ? path+'/'+parent : null;
      let id=key===null ? undefined : routeIds.get(key);
      if (id === undefined) {
        id = routes.length;
        const name = path < 0 ? V.GAP : paths[path].name;
        if (key!==null) routeIds.set(key,id);
        routes.push({id,path,parent,name,independent,hasChildren:false});
        if (!routesByName.has(name)) routesByName.set(name,[]);
        routesByName.get(name).push(id);
        if (parent >= 0) routes[parent].hasChildren=true;
      }
      return id;
    }
    function pattern(active) {
      const key = active.join();
      let id = patternIds.get(key);
      if (id === undefined) {
        id = patterns.length;
        patterns.push(active);
        patternIds.set(key,id);
      }
      return id;
    }
    // A child can outlive a recorded parent. A negative entry remembers
    // missing ancestors so a scoped selector cannot claim another call's tail.
    function occurrence(route, absent) {
      if (!absent.length) return route;
      const key = route + '/' + absent.join();
      if (!variantIds.has(key)) {
        variantIds.set(key, -variants.length - 1);
        variants.push({route, absent});
      }
      return variantIds.get(key);
    }
    // The top identifies an entire live main-flow chain. The virtual gap
    // is a child of the unit and represents a lone root.
    function stackPattern(route,gap) {
      if (nestedPatterns[route]===undefined) {
        const {path,parent}=routes[route];
        paths[path].selfPattern=nestedPatterns[route]=patterns.length;
        patterns.push(parent<0 ? gap : route);
      }
      return nestedPatterns[route];
    }
    // For ordinary preordered calls there is exactly one active ancestor
    // chain. Emit its intervals directly, without sorting endpoints or
    // constructing per-occurrence event objects. A root alone is a gap.
    function* stackSlices(rows, flow, rowRoute, gap) {
      const out = [];
      let at = 0, top = 0;
      function until(end) {
        if (end <= at) return;
        const p=stackPattern(rowRoute[top],gap);
        if (out.length && out[out.length-1]===p) out[out.length-2]=end;
        else out.push(at,end,p);
        at = end;
      }
      for (let j=1; j<rowRoute.length; j++) {
        if (!(j&65535)) yield;
        const r=flow.timeOrder ? flow.timeOrder[j] : j;
        const parent = rows[5*r+1];
        while (top !== parent) {
          until(flow.hi[top]);
          top = rows[5*top+1];
        }
        until(flow.lo[r]);
        top = r;
      }
      while (top >= 0) {
        until(flow.hi[top]);
        top = rows[5*top+1];
      }
      return flow.lo.constructor.from(out);
    }

    // For overlapping, unordered or independent calls, sweep the *recorded*
    // endpoints once. Clipping to ancestors only chooses existing endpoints.
    // In particular, a main-flow gap covered by async work is not uncovered.
    function* eventSlices(rows, flow, rowRoute, gap, sameFlows) {
      const n=rowRoute.length, ids=new Int32Array(2*n), main=[], projection=[];
      const ends=sameFlows ? flow.hi : new flow.lo.constructor(n);
      let count=0;
      for (let r=0; r<rowRoute.length; r++) {
        if (r && !(r&65535)) yield;
        if (!sameFlows) ends[r]=spanEnd(rows,r);
        if (ends[r]>rows[5*r+2]) {ids[count++]=r;ids[count++]=~r;}
      }
      // Only the highest-priority occurrence of a route under the same
      // parent occurrence can win. They have identical guards and flow
      // eligibility while active. Keep the others linked for later ends.
      // For simultaneous starts, push the shortest call last.
      const time=event=>event<0 ? ends[~event] : rows[5*event+2];
      const events=yield* X.rows.sortSteps(ids.subarray(0,count),
        (a,b)=>time(a)-time(b) || (a<0 || b<0 ? a-b : rows[5*b+3]-rows[5*a+3] || b-a));
      const active=new Uint8Array(rowRoute.length), previous=new Int32Array(rowRoute.length);
      const winners=new Map(), stride=routes.length;
      const group = Number.isSafeInteger(stride*rowRoute.length)
        ? r => (rows[5*r+1]+1)*stride+rowRoute[r]
        : r => rows[5*r+1]+'/'+rowRoute[r];
      const path = r => routes[rowRoute[r]].path;
      function priority(a,b) {
        const order = paths[path(b)].depth - paths[path(a)].depth ||
          rows[5*b+2] - rows[5*a+2] || rows[5*a+3] - rows[5*b+3];
        if (order) return order;
        if (path(a)!==path(b)) orderUsesNames=true;
        return comparePaths(path(a),path(b)) || a-b;
      }
      const chain=(r,a,b)=>r>=0 && flow.main[r] && flow.lo[r]<=a && flow.hi[r]>=b &&
        paths[path(r)].depth+1===winners.size;
      let at = count ? time(events[0]) : 0, end, lastMain, lastProjection, top=-1;
      let remaining=Math.max(4096,4*rowRoute.length);
      let visited=0;
      for (const event of events) {
        const t=time(event);
        if (!(++visited&16383)) yield;
        if (t > at && winners.size) {
          // A single irregular call must not expand every ordinary stack
          // in this unit. A clipped main interval proves every ancestor
          // is active. Each depth has a distinct winner, so this chain
          // accounts for all winners exactly when their counts agree.
          let p,q,ordered;
          if (!chain(top,at,t)) {
            // Bound the total number of explicit route entries per unit.
            // A dense fan-out gets one range per call for the suffix.
            if (winners.size>16 && (winners.size>4096 || (remaining-=winners.size)<0)) {
              yield* overlaps.slices({at,events,time,rows,rowRoute,flow,gap,priority,sameFlows,main,projection});
              break;
            }
            ordered=[...winners.values()].sort(priority);
            top=ordered[0];
          }
          if (!ordered || chain(top,at,t)) {
            p=q=stackPattern(rowRoute[top],gap);
          } else {
            const selected=[], all=[];
            for (const r of ordered) {
              if (flow.main[r] && flow.lo[r]<=at && flow.hi[r]>=t) {
                selected.push(rowRoute[r]);
                if (!sameFlows) all.push(rowRoute[r]);
              } else {
                const absent = [];
                for (let k=rows[5*r+1]; k>=0; k=rows[5*k+1]) if (!active[k]) absent.push(rowRoute[k]);
                all.push(occurrence(rowRoute[r],absent));
              }
            }
            p=selected.length ? pattern(selected) : -1;
            q=sameFlows ? p : pattern(all);
          }
          // Coalesce both clocks together. What-if relies on simultaneous
          // intervals sharing endpoints wherever the unit is present.
          if (at===end && p===lastMain && q===lastProjection) {
            if (p>=0) main[main.length-2]=t;
            if (!sameFlows) projection[projection.length-2]=t;
          } else {
            if (p>=0) main.push(at,t,p);
            if (!sameFlows) projection.push(at,t,q);
          }
          end=t;lastMain=p;lastProjection=q;
        }
        if (event < 0) {
          const r=~event, id=group(r);
          active[r]=0;
          if (r===top) {
            top=rows[5*r+1];
            if (!active[top]) top=-1;
          }
          if (winners.get(id)===r) {
            let next=previous[r];
            while (next>=0 && !active[next]) next=previous[next];
            if (next>=0) winners.set(id,next);
            else winners.delete(id);
          }
        } else {
          const id=group(event);
          active[event]=1;
          if (top<0 || paths[path(event)].depth>=paths[path(top)].depth) top=event;
          previous[event]=winners.get(id) ?? -1;
          winners.set(id,event);
        }
        at = t;
      }
      const slices = flow.lo.constructor.from(main);
      return {slices, projectionSlices: sameFlows ? slices : flow.lo.constructor.from(projection)};
    }

    // Retain totals, not a second copy of every path's interval lists. Only
    // the suggested layout needs the duration of their clipped union.
    function* summarize(rows, flow, rowPath, derived, order, plain) {
      const ids=[], cnt=[], flows=flow.asyncRows.length ? [] : null;
      const dur=[], self=[], mainUs=[], last=[];
      // Only a pass that finishes synchronously may borrow shared scratch
      // slots. A selection can start a second chunk while this one yields.
      const positions=rowPath.length>65536 ? [] : scratch;
      for (let j=0; j<rowPath.length; j++) {
        if (j && !(j&65535)) yield;
        const r = order ? order[j] : j, path = rowPath[r];
        // The scratch slot may belong to a previous unit. Verify against
        // this unit's IDs before reusing it.
        let k=positions[path];
        if (k===undefined || ids[k]!==path) {
          k = ids.length;
          positions[path]=k;
          ids.push(path); cnt.push(0); flows?.push(0); dur.push(0); self.push(0);
          if (!plain) {mainUs.push(0); last.push(0);}
        }
        if (!derived?.[r]) {
          cnt[k]++;
          if (flows && flow.root[r]>0) flows[k]++;
        }
        dur[k] += rows[5*r+3];
        self[k] += flow.selfUs[r];
        if (!plain && flow.main[r] && flow.hi[r]>flow.lo[r]) {
          mainUs[k] += Math.max(0,flow.hi[r]-Math.max(last[k],flow.lo[r]));
          last[k] = Math.max(last[k],flow.hi[r]);
        }
      }
      const total=Float64Array.from(dur);
      return {ids:Int32Array.from(ids), cnt:Int32Array.from(cnt), flows:flows && Int32Array.from(flows),
        dur:total, self:Float64Array.from(self), mainUs:plain ? total : Float64Array.from(mainUs)};
    }
    // Applying a path rule often leaves most recordings untouched. A
    // nested flow identifies the original row order, parents and clocks.
    // Verify every name too, since an alias can share those same clocks.
    // Reuse the numeric totals and the interval boundaries. All IDs,
    // including the active stack on each slice, belong to the new index.
    function reuseFrom(previous) {
      const pathIds=new Int32Array(previous.paths.length).fill(-1);
      const routeIds=new Int32Array(previous.routes.length);
      const routeNames=previous.routes.map(r=>r.name);
      const byPattern=new Uint32Array(previous.patterns.length);
      return function* (i,tree,names,flow) {
        const u=previous.units[i];
        if (tree.derived || u.nestedFlow!==flow) return false;
        const rows=tree.rows;
        for (let r=0;r<u.rowRoute.length;r++) {
          if (r && !(r&65535)) yield;
          if (routeNames[u.rowRoute[r]]!==names[rows[5*r]]) return false;
        }
        const ids=new Int32Array(u.ids.length);
        for (let j=0;j<ids.length;j++) {
          if (j && !(j&16383)) yield;
          const old=u.ids[j];
          if (pathIds[old]<0) {
            const {name,parent,mainRoute,selfPattern}=previous.paths[old];
            const p=parent<0 ? -1 : pathIds[parent];
            const id=pathIds[old]=intern(name,p);
            paths[id].independent=false;
            routeIds[mainRoute]=paths[id].mainRoute ??= routeFor(id,p<0 ? -1 : paths[p].mainRoute,false);
            if (selfPattern!==undefined) byPattern[selfPattern]=routeIds[mainRoute];
          }
          ids[j]=pathIds[old];
        }
        const rowRoute=new Int32Array(u.rowRoute.length);
        for (let r=0;r<rowRoute.length;r++) {
          if (r && !(r&65535)) yield;
          rowRoute[r]=routeIds[u.rowRoute[r]];
        }
        // On a plain stack each slice belongs to a single leaf or the
        // root gap. Re-key the slices in order without walking every
        // ancestor again. Adjacent slices are already coalesced.
        const gap=routeFor(-1,rowRoute[0],false), slices=u.slices.slice();
        for (let j=0;j<slices.length;j+=3) {
          if (j && !(j&65535)) yield;
          slices[j+2]=stackPattern(byPattern[slices[j+2]],gap);
        }
        units[i]={...u,ids,rowRoute,slices,projectionSlices:slices};
        return true;
      };
    }
    // A single independent call prevents using the plain path counts.
    // If a large unit repeats most paths, count its distinct routes once
    // for the picker, presence masks and all subsequent layout edits.
    function* routeTotals(rows,derived) {
      // Zero is a present route with no recorded calls. A parent created
      // by Setup still supplies a time interval and can match selectors.
      const counts=new Int32Array(routes.length).fill(-1), keys=[];
      for (let j=0;j<rows.length;j++) {
        if (j && !(j&65535)) yield;
        const r=rows[j];
        if (counts[r]<0) {keys.push(r); counts[r]=0;}
        if (!derived?.[j]) counts[r]++;
      }
      const ids=Uint32Array.from(keys), cnt=new Uint32Array(ids.length);
      for (let j=0;j<ids.length;j++) {
        if (j && !(j&65535)) yield;
        cnt[j]=counts[ids[j]];
      }
      return {ids,cnt};
    }
    function* addSteps(i, tree, names, reuse) {
      const flow = yield* X.traceFlowSteps(tree);
      if (reuse && (yield* reuse(i,tree,names,flow))) return true;
      const rows = tree.rows, n = rows.length/5;
      if (rows[2]!==0) throw Error('A unit must start at zero on its own clock.');
      const rowPath = new Int32Array(n), rowRoute = new Int32Array(n);
      const {timeOrder}=flow;
      let sameFlows=true, nested=!timeOrder || timeOrder[0]===0, ordered=true, top=0;
      for (let r=0; r<n; r++) {
        if (r && !(r&16383)) yield;
        const parent = rows[5*r+1], independent = !flow.main[r];
        const name = names[rows[5*r]];
        if (typeof name!=='string') throw Error('Missing span name.');
        const id = rowPath[r] = intern(name, parent<0 ? -1 : rowPath[parent]);
        const path = paths[id];
        if (!independent) path.independent = false;
        if (flow.root[r]>0) path.flow = true;
        if (flow.dependency[r]) path.dependency = true;
        const linked = parent>=0 && flow.main[parent]===flow.main[r] && (!independent || flow.root[parent]===flow.root[r]);
        const route = rowRoute[r] = independent
          ? routeFor(id,linked ? rowRoute[parent] : -1,true)
          : (path.mainRoute ??= routeFor(id,parent<0 ? -1 : rowRoute[parent],false));
        if (tree.derived?.[r]) {
          if (!derivedRoutes.has(route)) derivedRoutes.set(route,new Set());
          derivedRoutes.get(route).add(i);
        }
        if (!r) continue;
        if (flow.lo[r] < flow.lo[r-1]) ordered = false;
        if (independent || flow.lo[r]!==rows[5*r+2] || flow.hi[r]!==spanEnd(rows,r)) sameFlows = false;
        // A structural move can regroup disjoint siblings out of order.
        // Validate the same chronological traversal used by stackSlices.
        if (nested && sameFlows) {
          const current=timeOrder ? timeOrder[r] : r, caller=rows[5*current+1];
          while (top>caller) {
            if (flow.hi[top]>flow.lo[current]) nested = false;
            top = rows[5*top+1];
          }
          if (top!==caller) nested = false;
          top = current;
        }
      }
      const gap = routeFor(-1,rowRoute[0],false);
      const stacked=sameFlows && nested;
      // The plain-unit measurement shortcut reads rows in recording order.
      const plain=stacked && !timeOrder && !flow.asyncRows.length && !tree.derived;
      const order=ordered ? null : sameFlows ? timeOrder : yield* X.rows.indexOrder(n,(a,b)=>flow.lo[a]-flow.lo[b]);
      const totals=yield* summarize(rows,flow,rowPath,tree.derived,order,plain);
      const unit = {L:rows[3], rowRoute, nestedFlow:plain ? flow : null,...totals};
      if (totals.flows && n>=65536 && totals.ids.length*2<n)
        unit.routeTotals=yield* routeTotals(rowRoute,tree.derived);
      else if (totals.flows && tree.derived) unit.derived=tree.derived;
      if (stacked) {
        unit.projectionSlices = unit.slices = yield* stackSlices(rows,flow,rowRoute,gap);
      } else {
        Object.assign(unit,yield* eventSlices(rows,flow,rowRoute,gap,sameFlows));
      }
      units[i]=unit;
      return false;
    }

    // With no separate flows each path has a single route, even when
    // calls overlap. Counts and presence can use the path summary.
    let mainRoutes=shared.mainRoutes, selfPatterns=shared.selfPatterns;
    function* routeSteps(unit, visit) {
      const byPath=!unit.flows, totals=byPath ? unit : unit.routeTotals;
      if (totals) {
        const {ids,cnt}=totals;
        for (let j=0;j<ids.length;j++) {
          if (j && !(j&65535)) yield;
          visit(byPath ? mainRoutes[ids[j]] : ids[j],cnt[j]);
        }
      } else {
        const {rowRoute,derived}=unit;
        for (let j=0;j<rowRoute.length;j++) {
          if (j && !(j&65535)) yield;
          visit(rowRoute[j],derived?.[j] ? 0 : 1);
        }
      }
    }
    // Direct self time equals pattern duration only for plain stacks.
    function eachDuration(unit, main, visit, first=0, end=Infinity, recorded=null) {
      if (unit.nestedFlow) {
        const stop=Math.min(end,unit.ids.length);
        for (let j=first; j<stop; j++) {
          const id=unit.ids[j];
          if (recorded) recorded[mainRoutes[id]]=1;
          if (unit.self[j]>0) visit(selfPatterns[id],unit.self[j]);
        }
      } else {
        const list=main ? unit.slices : unit.projectionSlices;
        const stop=Math.min(3*end,list.length);
        for (let j=3*first; j<stop; j+=3) visit(list[j+2],list[j+1]-list[j]);
      }
    }
    // One sampled thread can contain the entire recording.
    function* durationSteps(unit,main,visit,recorded=null) {
      // The picker needs presence even for zero-duration calls. Plain
      // stacks already visit every recorded path while summing self time.
      // A slice sweep has no such guarantee.
      if (recorded && !unit.nestedFlow) yield* routeSteps(unit,r=>{recorded[r]=1;});
      const count=unit.nestedFlow ? unit.ids.length : (main ? unit.slices : unit.projectionSlices).length/3;
      for (let first=0;first<count;first+=65536) {
        if (first) yield;
        eachDuration(unit,main,visit,first,first+65536,recorded);
      }
    }
    // The endpoint sweep emits both clocks at the same boundaries inside
    // [0, L). Before or after that window only the raw projection exists.
    // Expose simultaneous owners to What-if without rebuilding intervals.
    function* jointSteps(unit, visit) {
      const {slices, projectionSlices:raw, L}=unit;
      if (slices===raw) {
        yield* durationSteps(unit,true,(p,us)=>visit(p,p,us));
        return;
      }
      let j=0;
      for (let k=0; k<raw.length; k+=3) {
        if (k && !(k&65535)) yield;
        const inside=raw[k]>=0 && raw[k+1]<=L;
        visit(inside ? slices[j+2] : -1,raw[k+2],raw[k+1]-raw[k]);
        if (inside) j+=3;
      }
    }
    // The flat profile counts names across call sites. Assign a dense name
    // ID lazily, sharing it between synchronous and independent routes.
    let names;
    function* nameIndex() {
      if (names) return names;
      const byPath=new Uint32Array(paths.length);
      let size=0, work=0;
      for (const ids of routesByName.values()) {
        let found=false;
        for (const r of ids) {
          if (!(++work&16383)) yield;
          const p=routes[r].path;
          if (p<0) continue;
          found=true;
          byPath[p]=size;
        }
        if (found) size++;
      }
      function idOf(name) {
        const ids=routesByName.get(name);
        if (ids) for (const r of ids) if (routes[r].path>=0) return byPath[routes[r].path];
      }
      return names={byPath,size,idOf};
    }

    // Inverted presence index shared by committed measurements and previews.
    // Only one unit ID per distinct route in a unit, including zero-length calls.
    let {offsets,members}=shared;
    function* preparePresence() {
      if (offsets) return;
      const ends=new Uint32Array(routes.length+1);
      const Units=count<=65536 ? Uint16Array : Uint32Array;
      let ids=null, last;
      // Count first, then fill the same buckets backwards so the final
      // offsets point to their starts. Only raw rows can repeat a route.
      for (let pass=0;pass<2;pass++) {
        last?.fill(0);
        for (let j=0;j<count;j++) {
          const i=pass ? count-j-1 : j, u=units[i];
          const byPath=!u.flows, totals=byPath ? u : u.routeTotals;
          const hits=totals?.ids || u.rowRoute;
          const seen=totals ? null : (last ||= new Uint32Array(routes.length));
          for (let k=0;k<hits.length;k++) {
            if (k && !(k&65535)) yield;
            const r=byPath ? mainRoutes[hits[k]] : hits[k];
            if (seen) {
              if (seen[r]===i+1) continue;
              seen[r]=i+1;
            }
            if (ids) ids[--ends[r]]=i; else ends[r]++;
          }
          if ((j&127)===127) yield;
        }
        if (!pass) {
          for (let r=1;r<ends.length;r++) ends[r]+=ends[r-1];
          ids=new Units(ends[routes.length]);
        }
      }
      offsets=ends;
      members=ids;
    }
    function observed(present) {
      // A root-only layout may reach the picker before measuring a phase.
      if (!offsets) for (const _ of preparePresence()) {}
      const mask = new Uint8Array(count);
      for (const r of present) for (let k=offsets[r]; k<offsets[r+1]; k++) mask[members[k]]=1;
      return mask;
    }
    // Only the builder needs these interning tables. The frozen recording
    // uses compact IDs for every later layout, matching and picker operation.
    function* finishSteps() {
      routeIds.clear();patternIds.clear();variantIds.clear();
      for (let j=0;j<branches.length;j++) {
        if (j && !(j&8191)) yield;
        const owner=branches[j];
        owner.children=Array.from(owner.children.values());
      }
      branches.length=scratch.length=nestedPatterns.length=0;
      // Aggregate scans visit distinct IDs in recording order. These dense
      // tables avoid random walks over the full path objects on every edit.
      mainRoutes=new Uint32Array(paths.length);
      selfPatterns=new Uint32Array(paths.length);
      for (let p=0;p<paths.length;p++) {
        if (p && !(p&32767)) yield;
        mainRoutes[p]=paths[p].mainRoute;
        selfPatterns[p]=paths[p].selfPattern;
      }
    }
    // Reuse a one-to-one name change only when every pattern is self-
    // contained and its priority is independent of the recorded names.
    // Dense clocks, missing ancestors and derived routes have their own
    // index-local tables. Never mutate or reuse those on a relabel.
    function relabel(changes) {
      if (orderUsesNames || overlaps.size || variants.length || derivedRoutes.size) return null;
      const byName=new Map(routesByName), nextPaths=paths.slice(), nextRoutes=routes.slice();
      function rename(before,after,from) {
        const ids=byName.get(before);
        if (ids?.length!==1 || byName.has(after)) return false;
        const r=ids[0], id=nextRoutes[r].path;
        // A separate track still refers to its original recorded name.
        if (id<=0 || nextPaths[id].flow) return false;
        if (from) {
          let p=id;
          for (let j=from.length-1; j>=0; j--) {
            if (nextPaths[p]?.name!==from[j]) return false;
            p=nextPaths[p].parent;
          }
          if (p!==-1) return false;
        }
        byName.delete(before);
        byName.set(after,ids);
        nextPaths[id]={...nextPaths[id],name:after};
        nextRoutes[r]={...nextRoutes[r],name:after};
        return true;
      }
      // Changes address the recording, even when replacing an older draft.
      for (const [source,{name}] of aliases) if (!rename(name,source)) return null;
      for (const [source,{name,from}] of changes) if (!rename(source,name,from)) return null;
      return X.traceIndex(count,{units,patterns,paths:nextPaths,routes:nextRoutes,
        routesByName:byName,aliases:changes,mainRoutes,selfPatterns,offsets,members});
    }
    const active=X.patternIndex({routes,routesByName,patterns,variants,overlaps});
    return {addSteps, finishSteps, relabel, reuseFrom, nameIndex, paths, routes, units, childrenOf, hasChildren,
      patterns:active, variants, routesByName, derivedRoutes, comparePaths, preparePresence, observed,
      containment:X.nameContainment(paths,nameIndex),
      routeSteps, eachDuration, durationSteps, jointSteps};
  };
})();
