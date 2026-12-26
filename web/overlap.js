// Large sets of concurrent calls can have as many distinct active sets as
// endpoints. Store each call's range of slice IDs once. A change of layout
// assigns the slices in priority order, skipping previously assigned runs.
(function () {
  'use strict';
  const X=window.TX;

  function merge(ranges) {
    if (ranges.length<2) return ranges;
    ranges.sort((a,b)=>a[0]-b[0]);
    const result=[];
    for (const [a,b] of ranges) {
      const last=result[result.length-1];
      if (last && last[1]>=a) last[1]=Math.max(last[1],b);
      else result.push([a,b]);
    }
    return result;
  }
  function append(map,id,pair) {
    if (!map.has(id)) map.set(id,[]);
    map.get(id).push(pair);
  }

  // The next unassigned index is a disjoint-set successor, with path
  // compression on each lookup. Each index can be claimed just once.
  function unclaimed(n) {
    const next=new Uint32Array(n+1);
    return function free(i,claim=false) {
      if (claim) next[i]=i+1;
      let j=i;
      while (next[j]) j=next[j];
      while (i!==j) {const k=next[i];next[i]=j;i=k;}
      return j;
    };
  }

  class Clock {
    constructor(offset,n,order,rowRoute,lo,hi,parents) {
      Object.assign(this,{offset,n,order,rowRoute,lo,hi,parents});
      this.owners=new WeakMap();
    }
    winners(plan) {
      const {n,order,rowRoute,lo,hi,parents}=this;
      const result=new Int32Array(n).fill(-1), free=unclaimed(n);
      for (const row of order) {
        const r=rowRoute[row];
        if (!plan.selected[r]) continue;
        let start=lo[row],end=hi[row];
        // A scoped projection requires the actual caller occurrence.
        // A different invocation on the same route cannot supply a guard.
        if (parents) for (const guard of plan.guards[r]) {
          let q=parents[row];
          while (q>=0 && rowRoute[q]!==guard) q=parents[q];
          if (q<0) throw Error('A selection guard must be an ancestor.');
          start=Math.max(start,lo[q]);
          end=Math.min(end,hi[q]);
        }
        for (let i=free(start);i<end;i=free(i,true)) result[i]=r;
      }
      return result;
    }
    resolve(plan,p) {
      if (!this.owners.has(plan)) this.owners.set(plan,this.winners(plan));
      return this.owners.get(plan)[p-this.offset];
    }
    // Composition assigns each slice to the highest-priority recorded call
    // of its main owner, including unconfigured descendants. Only visit a
    // call's own slices, even when many unrelated calls overlap it.
    details(plan,owned,routes) {
      const {n,offset,rowRoute,order,lo,hi}=this;
      const groups=new Map(), result=new Int32Array(n).fill(-1);
      for (let i=0;i<n;i++) append(groups,plan.all[owned[offset+i]].id,i);
      const free=unclaimed(n+groups.size);
      let start=0;
      for (const [owner,indices] of groups) {
        groups.set(owner,{indices,start});
        start+=indices.length+1;
      }
      for (const row of order) {
        const r=rowRoute[row], group=groups.get(plan.owners[r]);
        if (!group || routes[r].independent) continue;
        const {indices,start}=group;
        let a=0,b=indices.length;
        while (a<b) {
          const mid=(a+b)>>>1;
          if (indices[mid]<lo[row]) a=mid+1; else b=mid;
        }
        for (let j=free(start+a);j<start+indices.length && indices[j-start]<hi[row];j=free(j,true))
          result[indices[j-start]]=r;
      }
      return result;
    }
    // Score all unconfigured leaf routes in the same pass. A Fenwick
    // tree per metric holds the time still available at this priority.
    // Selecting a higher-priority call removes its slices permanently.
    leafTotals(plan,routes,metrics,totals) {
      const {n,offset,rowRoute,order,lo,hi}=this;
      const sums=metrics.map(()=>new Float64Array(n+1));
      function update(i,sign) {
        for (let m=0;m<metrics.length;m++) {
          const value=metrics[m](offset+i)*sign;
          if (value) for (let j=i+1;j<=n;j+=j&-j) sums[m][j]+=value;
        }
      }
      function credit(r,a,b) {
        if (b<=a) return;
        for (let m=0;m<metrics.length;m++) {
          let sum=0;
          for (let j=b;j>0;j-=j&-j) sum+=sums[m][j];
          for (let j=a;j>0;j-=j&-j) sum-=sums[m][j];
          totals[m][r]+=sum;
        }
      }
      const free=unclaimed(n), seen=new Map();
      for (let i=0;i<n;i++) update(i,1);
      for (const row of order) {
        const r=rowRoute[row], a=lo[row], b=hi[row];
        if (b<=a) continue;
        if (plan.selected[r]) {
          for (let i=free(a);i<b;i=free(i,true)) update(i,-1);
          continue;
        }
        if (routes[r].hasChildren || routes[r].independent || routes[r].path<0) continue;
        // Occurrences on one route arrive latest start first. Exclude
        // intervals already credited to a later call on the same route.
        let next=seen.get(r), start=a;
        while (next && next.a<b) {
          credit(r,start,next.a);
          start=next.b;
          next=next.next;
        }
        credit(r,start,b);
        seen.set(r,{a,b:Math.max(start,b),next});
      }
    }
  }

  X.overlapIndex=function (patterns,routes) {
    const clocks=[];
    let byRoute, guarded=false;
    function* slices({at,events,time,rows,rowRoute,flow,gap,priority,sameFlows,main,projection}) {
      // The sweep has already emitted the prefix before 'at'. Use a
      // common time grid for the remaining main and projection clocks.
      const times=[at], pos=new Map([[at,0]]);
      for (let i=0;i<events.length;i++) {
        if (i && !(i&16383)) yield;
        const t=time(events[i]);
        if (t<=at || pos.has(t)) continue;
        pos.set(t,times.length);
        times.push(t);
      }
      const m=rowRoute.length,n=times.length-1;
      const starts=new Uint32Array(m), ends=new Uint32Array(m), count=new Int32Array(n+1);
      const active=new Uint32Array(m);
      let missing=false,size=0,gaps=0;
      for (let r=0;r<m;r++) {
        if (r && !(r&16383)) yield;
        const a=rows[5*r+2], b=Math.round((a+rows[5*r+3])*1000)/1000;
        if (b<=at || b<=a) continue;
        const start=starts[r]=a<=at ? 0 : pos.get(a), end=ends[r]=pos.get(b);
        const parent=rows[5*r+1];
        if (routes[rowRoute[r]].parent>=0 && (start<starts[parent] || end>ends[parent])) missing=true;
        count[start]++;
        count[end]--;
        active[size++]=r;
      }
      const order=yield* X.rows.sortSteps(active.subarray(0,size),priority);
      for (let i=0;i<n;i++) {
        if (i && !(i&65535)) yield;
        if (i) count[i]+=count[i-1];
        if (count[i]===1 && starts[0]<=i && i<ends[0]) gaps++;
      }
      // The virtual gap is eligible only when the root is the sole
      // recorded call, even when independent work is excluded from main.
      const ids=new Uint32Array(m+gaps);
      ids.set(rowRoute);
      ids.fill(gap,m);
      const sorted=gaps ? new Uint32Array(gaps+size) : order;
      if (gaps) {
        for (let i=0;i<gaps;i++) sorted[i]=m+i;
        sorted.set(order,gaps);
      }
      function* add(target,clip) {
        const lo=new Uint32Array(ids.length), hi=new Uint32Array(ids.length);
        let parents=null;
        if (clip) {
          for (let i=0;i<size;i++) {
            if (i && !(i&16383)) yield;
            const r=order[i];
            if (!flow.main[r] || flow.hi[r]<=at || flow.hi[r]<=flow.lo[r]) continue;
            lo[r]=flow.lo[r]<=at ? 0 : pos.get(flow.lo[r]);
            hi[r]=pos.get(flow.hi[r]);
          }
        } else {
          lo.set(starts);hi.set(ends);
          if (missing) {
            guarded=true;
            parents=new Int32Array(ids.length);
            for (let r=0;r<m;r++) parents[r]=rows[5*r+1];
          }
        }
        // Reserve a contiguous block before yielding. A different chunk
        // can intern patterns while the rest of this clock is prepared.
        const clock=new Clock(patterns.length,n,sorted,ids,lo,hi,parents);
        for (let i=0;i<n;i++) patterns.push(clock);
        clocks.push(clock);
        let g=m;
        for (let i=0;i<n;i++) {
          if (i && !(i&16383)) yield;
          const inside=starts[0]<=i && i<ends[0];
          if (inside && count[i]===1) {lo[g]=i;hi[g++]=i+1;}
          if (clip ? inside : count[i]) target.push(times[i],times[i+1],clock.offset+i);
        }
      }
      yield* add(main,!sameFlows);
      if (!sameFlows) yield* add(projection,false);
    }
    function ranges() {
      if (!clocks.length) return null;
      if (byRoute) return byRoute;
      byRoute=new Map();
      for (const {offset,order,rowRoute,lo,hi} of clocks) for (const i of order)
        if (lo[i]<hi[i]) append(byRoute,rowRoute[i],[offset+lo[i],offset+hi[i]]);
      for (const [r,spans] of byRoute) byRoute.set(r,merge(spans));
      return byRoute;
    }
    // Prefix sums integrate a route's union once, including recursion
    // and concurrent invocations. Scoped raw totals also need the caller.
    function accumulate(weights,anchor,byName,visit) {
      const entries=ranges();
      if (!entries) return;
      const sums=new Float64Array(patterns.length+1);
      for (const {offset,n} of clocks) for (let i=offset;i<offset+n;i++) sums[i+1]=sums[i]+weights[i];
      if (byName) {
        const names=new Map();
        for (const [r,spans] of entries) for (const span of spans) append(names,routes[r].name,span);
        for (const [name,spans] of names) for (const [a,b] of merge(spans)) visit(name,sums[b]-sums[a]);
        return;
      }
      for (const [r,spans] of entries) {
        if (!anchor || anchor[r]===r) {
          for (const [a,b] of spans) visit(r,sums[b]-sums[a]);
          continue;
        }
        const caller=entries.get(anchor[r]);
        if (!caller) continue;
        let j=0;
        for (const [a,b] of spans) {
          while (j<caller.length && caller[j][1]<=a) j++;
          for (let k=j;k<caller.length && caller[k][0]<b;k++)
            visit(r,sums[Math.min(caller[k][1],b)]-sums[Math.max(caller[k][0],a)]);
        }
      }
    }
    function contains(r,p) {
      const spans=ranges().get(r);
      if (!spans) return false;
      let a=0,b=spans.length;
      while (a<b) {
        const mid=(a+b)>>>1;
        if (spans[mid][1]<=p) a=mid+1; else b=mid;
      }
      return a<spans.length && spans[a][0]<=p;
    }
    return {slices,ranges,merge,contains,accumulate,get size(){return clocks.length;},get guarded(){return guarded;}};
  };
})();
