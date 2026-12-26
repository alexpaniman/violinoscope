// A pattern identifies the active calls over one slice of time. A nested
// stack needs just its leaf. Overlapping flows keep the priority order
// either explicitly or as ranges. Consumers query all forms identically.
(function () {
  'use strict';
  window.TX.patternIndex=function ({routes,routesByName,patterns,variants,overlaps}) {
    const guarded=()=>variants.length>0 || overlaps.guarded;
    const occurrenceRoute = entry => entry < 0 ? variants[-entry-1].route : entry;
    function selects(plan, entry) {
      const r = occurrenceRoute(entry);
      return plan.selected[r] && (entry >= 0 || !plan.guards[r].some(q => variants[-entry-1].absent.includes(q)));
    }

    // Return a route whose owner represents this pattern. A full plan
    // already propagates ownership to every descendant. Sparse trial plans
    // only update configured selectors and must walk up to the nearest one.
    function resolve(plan,p) {
      const active=patterns[p];
      if (typeof active==='number') {
        if (plan.complete) return active;
        for (let r=active;r>=0;r=routes[r].parent) if (plan.selected[r]) return r;
      } else if (Array.isArray(active)) {
        for (const e of active) if (selects(plan,e)) return occurrenceRoute(e);
      } else return active.resolve(plan,p);
      return -1;
    }
    function find(p,test) {
      const active=patterns[p];
      if (typeof active==='number') {
        for (let r=active;r>=0;r=routes[r].parent) if (test(r)) return r;
      } else if (Array.isArray(active)) {
        for (const e of active) if (test(occurrenceRoute(e))) return occurrenceRoute(e);
      }
      return -1;
    }
    function includes(p,r) {
      const active=patterns[p];
      if (typeof active==='number' || Array.isArray(active)) return find(p,id=>id===r)>=0;
      return overlaps.contains(r,p);
    }
    function intersects(p,ids) {
      const active=patterns[p];
      if (typeof active==='number' || Array.isArray(active)) return find(p,r=>ids.has(r))>=0;
      for (const id of ids) if (overlaps.contains(id,p)) return true;
      return false;
    }
    function* details(plan,owned) {
      for (let p=0;p<patterns.length;) {
        const active=patterns[p];
        if (typeof active==='number' || Array.isArray(active)) {
          const owner=plan.all[owned[p]].id;
          yield find(p,r=>!routes[r].independent && plan.owners[r]===owner);
          p++;
        } else {
          for (const r of active.details(plan,owned,routes)) {yield r;p++;}
        }
      }
    }

    // One new terminal selector can win only before the first configured
    // selection. Nested patterns have at most one terminal, their top.
    function leafTotals(plan,metrics) {
      const totals=metrics.map(()=>new Float64Array(routes.length));
      let seen;
      function add(r,p) {
        for (let m=0;m<metrics.length;m++) totals[m][r]+=metrics[m](p);
      }
      for (let p=0;p<patterns.length;p++) {
        const active=patterns[p];
        if (typeof active==='number') {
          if (!plan.selected[active]) add(active,p);
        } else if (Array.isArray(active)) {
          seen ||= new Uint32Array(routes.length);
          for (const e of active) {
            const r=occurrenceRoute(e);
            if (plan.selected[r]) break;
            if (seen[r]===p+1) continue;
            seen[r]=p+1;
            add(r,p);
          }
        } else {
          active.leafTotals(plan,routes,metrics,totals);
          p+=active.n-1;
        }
      }
      return totals;
    }

    // A chain contributes once to every caller. Sum the leaf weights and
    // propagate them once, in child-first order. Explicit patterns are
    // already complete and must never be propagated to an absent caller.
    function nestedTotals(weights) {
      const totals=new Float64Array(routes.length);
      for (let p=0;p<patterns.length;p++) {
        const r=patterns[p];
        if (typeof r==='number') totals[r]=weights[p];
      }
      for (let r=routes.length-1;r>=0;r--) {
        const parent=routes[r].parent;
        if (parent>=0) totals[parent]+=totals[r];
      }
      return totals;
    }
    function byRoute(weights,anchor) {
      const totals=nestedTotals(weights);
      let seen;
      for (let p=0;p<patterns.length;p++) {
        const active=patterns[p], w=weights[p];
        if (!w || !Array.isArray(active)) continue;
        seen ||= new Int32Array(routes.length);
        for (const e of active) seen[occurrenceRoute(e)]=p+1;
        for (const e of active) {
          const r=occurrenceRoute(e);
          if (seen[r]<0) continue;
          seen[r]=-p-1;
          if (!anchor || Math.abs(seen[anchor[r]])===p+1) totals[r]+=w;
        }
      }
      overlaps.accumulate(weights,anchor,false,(r,w)=>{totals[r]+=w;});
      return totals;
    }
    function byName(weights) {
      const totals=nestedTotals(weights), sums=new Map(), until=new Map();
      const {order,end}=pickerIndex();
      // Only the outermost instance of a recursive name contributes.
      for (let k=0;k<order.length;k++) {
        const r=order[k], name=routes[r].name;
        if (!totals[r] || k<(until.get(name) || 0)) continue;
        if (routesByName.get(name).length>1) until.set(name,end[r]);
        sums.set(name,(sums.get(name)||0)+totals[r]);
      }
      const names=new Set();
      for (let p=0;p<patterns.length;p++) {
        const active=patterns[p], w=weights[p];
        if (!w || !Array.isArray(active)) continue;
        names.clear();
        for (const e of active) names.add(routes[occurrenceRoute(e)].name);
        for (const name of names) sums.set(name,(sums.get(name)||0)+w);
      }
      overlaps.accumulate(weights,null,true,(name,w)=>sums.set(name,(sums.get(name)||0)+w));
      return sums;
    }

    // The edit picker and committed single-name projections share one
    // reverse index. A change affects an occurrence and its entire subtree,
    // including descendants whose caller was absent during an async tail.
    let picker;
    const pickerIndex=()=>picker || window.TX.tasks.finish(pickerSteps());
    function* pickerSteps() {
      if (picker) return picker;
      // Route IDs are parent-first, but a later unit can discover a new
      // child of an early parent. Count each subtree backwards, then give
      // every child a contiguous interval in discovery order. Once a parent
      // has a start, end doubles as the cursor for its next child.
      const n=routes.length, order=new Int32Array(n), start=new Int32Array(n), end=new Int32Array(n).fill(1);
      for (let r=n-1;r>=0;r--) {
        if (!(r&32767)) yield;
        const p=routes[r].parent;
        if (p>=0) end[p]+=end[r];
      }
      let root=0;
      for (let r=0;r<n;r++) {
        if (r && !(r&32767)) yield;
        const p=routes[r].parent, pos=p<0 ? root : end[p];
        if (p<0) root+=end[r]; else end[p]+=end[r];
        order[pos]=r;start[r]=pos;end[r]=pos+1;
      }
      // In preorder each route's nested patterns form one interval.
      // Only overlapping flows need an explicit membership list.
      const nested=new Int32Array(n).fill(-1), offsets=new Uint32Array(n+1);
      let explicit=0;
      for (let p=0;p<patterns.length;p++) {
        if (!(p&32767)) yield;
        const active=patterns[p];
        if (typeof active==='number') nested[start[active]]=p;
        else if (Array.isArray(active)) {
          explicit+=active.length;
          for (const e of active) offsets[occurrenceRoute(e)+1]++;
        }
      }
      const ids=new Uint32Array(explicit);
      if (explicit) {
        for (let i=1;i<=n;i++) offsets[i]+=offsets[i-1];
        const at=offsets.slice();
        for (let p=0;p<patterns.length;p++) {
          if (!(p&32767)) yield;
          if (Array.isArray(patterns[p])) for (const e of patterns[p]) ids[at[occurrenceRoute(e)]++]=p;
        }
      }
      const ranges=overlaps.ranges();
      function namedRoutes(names) {
        const roots=[];
        for (const name of names) for (const r of routesByName.get(name) || []) roots.push(r);
        return roots.sort((a,b)=>start[a]-start[b]);
      }
      // Re-evaluate the edited selectors and configured descendants in
      // parent-first order. An unconfigured path inherits its nearest
      // selector and is never queried by a trial allocation.
      const configured=new WeakMap();
      function* changed(names,plan) {
        const roots=namedRoutes(names);
        let until=0;
        for (let k=0;k<roots.length;k++) {
          const r=roots[k];
          yield routes[r];
          until=Math.max(until,end[r]);
          const from=start[r]+1, to=Math.min(until,start[roots[k+1]] ?? n);
          if (from>=to || !plan) continue;
          if (!configured.has(plan)) {
            const names=new Set(plan.all.flatMap(node=>node.span ? node.sources || [node.span] : []));
            configured.set(plan,namedRoutes(names));
          }
          const ids=configured.get(plan);
          let lo=0, hi=ids.length;
          while (lo<hi) {
            const mid=(lo+hi)>>>1;
            if (start[ids[mid]]<from) lo=mid+1; else hi=mid;
          }
          for (;lo<ids.length && start[ids[lo]]<to;lo++) yield routes[ids[lo]];
        }
      }
      function* affected(names) {
        let cursor=0;
        for (const r of namedRoutes(names)) {
          if (!guarded()) {yield routes[r];continue;}
          // A descendant can run past a missing guard. In that case the
          // affected patterns include slices with no active caller.
          cursor=Math.max(cursor,start[r]);
          while (cursor<end[r]) yield routes[order[cursor++]];
        }
      }
      const seen=new Uint32Array(patterns.length);
      let stamp=0;
      function matching(selected) {
        if (++stamp>0xffffffff) {seen.fill(0);stamp=1;}
        const out=[];
        function add(p) {
          if (seen[p]!==stamp) {seen[p]=stamp;out.push(p);}
        }
        let from=-1,until=-1;
        const spans=ranges && [];
        for (const {id} of selected) {
          if (ranges?.has(id)) for (const span of ranges.get(id)) spans.push(span);
          for (let j=offsets[id];j<offsets[id+1];j++) add(ids[j]);
          if (start[id]>=from && start[id]<until) continue;
          from=start[id];until=end[id];
          for (let j=from;j<until;j++) if (nested[j]>=0) add(nested[j]);
        }
        if (spans) for (const [a,b] of overlaps.merge(spans)) for (let p=a;p<b;p++) add(p);
        // Keep deterministic summation order for every preview.
        if (out.length<patterns.length/16) return out.sort((a,b)=>a-b);
        out.length=0;
        for (let p=0;p<seen.length;p++) if (seen[p]===stamp) out.push(p);
        return out;
      }
      function forRoute(r,visit) {
        for (let j=start[r];j<end[r];j++) if (nested[j]>=0) visit(nested[j]);
        if (ranges?.has(r)) for (const [a,b] of ranges.get(r)) for (let p=a;p<b;p++) visit(p);
        // Two simultaneous instances of a route still contribute only
        // once to the recorded call-path column.
        let last=-1;
        for (let j=offsets[r];j<offsets[r+1];j++) if (ids[j]!==last) {
          last=ids[j];
          visit(last);
        }
      }
      return picker ||= {changed,matching,forRoute,order,end,touched:names=>matching(affected(names))};
    }


    return {get length(){return patterns.length;},keys:()=>patterns.keys(),pickerIndex,pickerSteps,
      resolve,includes,intersects,details,leafTotals,byRoute,byName,get guarded(){return guarded();}};
  };
})();
