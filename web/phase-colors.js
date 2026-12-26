// Color a recorded interval with the same exclusive owners that supply the phase times.
(function () {
  'use strict';
  const X = window.TX;
  // Choose disjoint colored branches from the configured tree, including folded nodes.
  // The score is a phase's largest share of total unit time in any one dataset.
  X.phaseFamilies = function (roots, score) {
    const palette = window.ViolinTree.phaseHues, pins = new Map(), reserved = new Set(), candidates = [];
    function inspect(n) {
      let pinnedBelow = false;
      for (const child of n.children) if (inspect(child)) pinnedBelow = true;
      if (n.color || pinnedBelow) reserved.add(n.id);
      if (n.color && !pinnedBelow) pins.set(n.id,n.color);
      return reserved.has(n.id);
    }
    function nominate(n) {
      if (pins.has(n.id)) return;
      if (reserved.has(n.id)) {n.children.forEach(nominate);return;}
      const weight = score(n.id);
      // Each child is covered by its parent in every dataset. No descendant
      // can reach the palette threshold if the entire branch is below it.
      if (weight<.05) return;
      if (n.children.some(child=>score(child.id)>=.85*weight)) n.children.forEach(nominate);
      else candidates.push({id:n.id,weight});
    }
    roots.forEach(inspect);
    roots.forEach(nominate);
    const free = palette.filter(hue => ![...pins.values()].includes(hue));
    const byId = (a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    const winners = candidates.sort((a,b) => b.weight-a.weight || byId(a,b)).slice(0, free.length);
    // Impact decides which branches to show. Stable IDs decide the hues among those branches.
    winners.sort(byId).forEach(({id},i) => pins.set(id,free[i]));
    const families = new Map();
    function paint(n, inherited) {
      const hue = pins.get(n.id) || inherited;
      if (hue && hue !== 'none') families.set(n.id,hue);
      for (const child of n.children) paint(child,hue);
    }
    roots.forEach(n => paint(n,null));
    return families;
  };

  X.phaseColors = function ({units=[], routes=[], patterns, mainId, analyses=new Map(), visible}={}) {
    const main = analyses.get(mainId);
    const mainParts=main?.plan.all.map(n=>visible(n.id)), projections=[];
    const mainPart=p=>mainParts?.[main.ownedPatterns[p]] ?? -1;
    for (const [id,a] of analyses) if (id!==mainId && a.hasIndependent)
      projections.push({analysis:a, parts:a.plan.all.map(n=>visible(n.id)), flows:new Map()});
    const flowRoutes=projections.length ? new Int32Array(routes.length) : null;
    if (flowRoutes) for (const r of routes) flowRoutes[r.id] = r.parent < 0 ? r.id : flowRoutes[r.parent];

    function projectionColor(p, route) {
      let color = -1;
      for (const {analysis, parts, flows} of projections) {
        if (!analysis.independentAt(p)) continue;
        const part=parts[analysis.ownerAt(p)];
        if (part<0) continue;
        if (!flows.has(p)) {
          flows.set(p,flowRoutes[patterns.resolve(analysis.plan,p)]);
        }
        if (flows.get(p) !== route) continue;
        // An interval shared by independent projections has no single phase color.
        if (color >= 0 && color !== part) return -1;
        color = part;
      }
      return color;
    }
    const cache = new Map();
    function runs(i, route) {
      let flows = cache.get(i);
      if (!flows) cache.set(i,flows=new Map());
      if (flows.has(route)) return flows.get(route);
      const slices = route < 0 ? units[i].slices : units[i].projectionSlices, out = [];
      for (let j=0;j<slices.length;j+=3) {
        const p=slices[j+2], color=route < 0 ? mainPart(p) : projectionColor(p,route);
        if (color < 0) continue;
        const n=out.length;
        if (n && out[n-1]===color && out[n-2]===slices[j]) out[n-2]=slices[j+1];
        else out.push(slices[j],slices[j+1],color);
      }
      flows.set(route,out);
      return out;
    }
    function firstRun(list,start,project) {
      let lo=0,hi=list.length/3;
      while (lo<hi) {
        const mid=(lo+hi)>>>1, end=list[mid*3+1];
        if ((project ? project(end) : end)<=start) lo=mid+1;
        else hi=mid;
      }
      return lo*3;
    }
    // Sample the unit clock at evenly spaced times. Skip a whole ownership interval
    // when it covers consecutive samples.
    function sampleMain(i,firstTime,step,target,start,stop) {
      const list=units[i]?.slices;
      if (!list || !mainParts) { target.fill(-1,start,stop); return; }
      for (let x=start;x<stop;) {
        const time=firstTime+(x-start)*step, j=firstRun(list,time);
        if (j>=list.length) { target.fill(-1,x,stop); break; }
        const covered=list[j]<=time, edge=list[j+(covered ? 1 : 0)];
        const next=Math.min(stop,Math.max(x+1,start+Math.ceil((edge-firstTime)/step)));
        const part=covered ? mainPart(list[j+2]) : -1;
        if (next===x+1) target[x]=part; else target.fill(part,x,next);
        x=next;
      }
    }
    // The visitor receives microseconds in the unit clock. Gaps retain the neutral fill.
    function visit(i,r,start,end,emit,raw=X.rawSpans(i),project) {
      if (!(end>start) || !units[i]) return;
      const {flow}=raw;
      if (!flow.main[r] && !projections.length) return;
      start=Math.max(start,flow.lo[r]);
      end=Math.min(end,flow.hi[r]);
      if (!(end>start)) return;
      const route=flow.main[r] ? -1 : flowRoutes[units[i].rowRoute[raw.recorded ? X.alignedRow(i,r) : r]], list=runs(i,route);
      let j=firstRun(list,start);
      while (j<list.length && list[j]<end) {
        const hi=Math.min(end,list[j+1]);
        emit(Math.max(start,list[j]),hi,list[j+2]);
        // Only a caller supplying a monotone boundary transform can
        // discard runs that collapse to the same edge. Probe eight runs
        // ahead so sparse views stay linear in their visible intervals.
        const ahead=j+8*3;
        j+=3;
        if (project && ahead<list.length && list[ahead]<end) {
          const edge=project(hi);
          if (project(list[ahead+1])===edge) j=firstRun(list,edge,project);
        }
      }
    }
    function accumulate(target,i,r,raw=X.rawSpans(i)) {
      const start=raw.flat[r*5+2], dur=raw.flat[r*5+3];
      const add=(part,us)=>target.set(part,(target.get(part)||0)+us);
      let neutral=dur;
      visit(i,r,start,start+dur,(a,b,part)=>{add(part,b-a);neutral-=b-a;},raw);
      if (neutral>0) add(-1,neutral);
      return target;
    }
    function describe(mix) {
      if (!mix) return [];
      return [...mix].sort((a,b)=>b[1]-a[1]).slice(0,4).map(([part,us])=>
        (part<0 ? 'Unassigned' : X.data.columns[part].label)+' · '+X.fmtMs(us/1000));
    }
    return {visit,sampleMain,accumulate,describe,mainPart};
  };
})();
