// Color a recorded interval with the same exclusive owners that supply the phase times.
(function () {
  'use strict';
  const X = window.TX;
  X.phaseColors = function ({units, routes, patterns, analyses, selects, occurrenceRoute, visible}) {
    const main = analyses.get('main');
    const mapOwners = a => {
      const parts=a.plan.all.map(n=>visible(n.id));
      return Int32Array.from(a.ownedPatterns,k=>parts[k] ?? -1);
    };
    const mainColors = mapOwners(main), projections = [], flowRoutes = new Int32Array(routes.length);
    for (const r of routes) flowRoutes[r.id] = r.parent < 0 ? r.id : flowRoutes[r.parent];
    for (const [id,a] of analyses) if (id !== 'main')
      projections.push({analysis:a, colors:mapOwners(a), flows:new Map()});

    function projectionColor(p, route) {
      let color = -1;
      for (const {analysis, colors, flows} of projections) {
        if (colors[p] < 0 || !analysis.independentPatterns[p]) continue;
        if (!flows.has(p)) {
          const winner = patterns[p].find(entry => selects(analysis.plan,entry));
          flows.set(p,flowRoutes[occurrenceRoute(winner)]);
        }
        if (flows.get(p) !== route) continue;
        // An interval shared by independent projections has no single phase color.
        if (color >= 0 && color !== colors[p]) return -1;
        color = colors[p];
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
        const p=slices[j+2], color=route < 0 ? mainColors[p] : projectionColor(p,route);
        if (color < 0) continue;
        const n=out.length;
        if (n && out[n-1]===color && out[n-2]===slices[j]) out[n-2]=slices[j+1];
        else out.push(slices[j],slices[j+1],color);
      }
      flows.set(route,out);
      return out;
    }
    // The visitor receives microseconds in the unit clock. Gaps retain the neutral fill.
    function visit(i,r,start,end,emit,raw=X.rawSpans(i)) {
      if (!(end>start) || !units[i]) return;
      const {flow}=raw;
      if (!flow.main[r] && !projections.length) return;
      start=Math.max(start,flow.lo[r]);
      end=Math.min(end,flow.hi[r]);
      if (!(end>start)) return;
      const route=flow.main[r] ? -1 : flowRoutes[units[i].rowRoute[r]], list=runs(i,route);
      let lo=0,hi=list.length/3;
      while (lo<hi) {
        const mid=(lo+hi)>>>1;
        if (list[mid*3+1]<=start) lo=mid+1;
        else hi=mid;
      }
      for (let j=lo*3;j<list.length && list[j]<end;j+=3)
        emit(Math.max(start,list[j]),Math.min(end,list[j+1]),list[j+2]);
    }
    // Flame graphs merge occurrences and lose chronology. Sum only the measured widths.
    function accumulate(target,i,r,raw=X.rawSpans(i)) {
      const {flat}=raw, start=flat[r*5+2], dur=flat[r*5+3];
      let rest=dur;
      const add=(part,us)=>target.set(part,(target.get(part)||0)+us);
      visit(i,r,start,start+dur,(a,b,part)=>{add(part,b-a);rest-=b-a;},raw);
      if (rest>0) add(-1,rest);
      return target;
    }
    function describe(mix) {
      if (!mix) return [];
      return [...mix].sort((a,b)=>b[1]-a[1]).slice(0,4).map(([part,us])=>
        (part<0 ? 'Unassigned' : X.data.columns[part].label)+' · '+X.fmtMs(us/1000));
    }
    return {visit,accumulate,describe};
  };
})();
