// Visible phase columns, denominators, axes and distribution caches.
// The matched mask is independent of the value. Preserve observed zeros.
(function () {
  'use strict';
  const X=window.TX, {data,S,R,M,clamp}=X;

  // Columns follow their display parent in depth-first order.
  X.reindex = () => {
    data.columnIndex = new Map(data.columns.map((c, i) => [c.id, i]));
    X.NC = data.columns.length;
    X.parentIdx = data.columns.map((c) => (c.parent && data.columnIndex.has(c.parent) ? data.columnIndex.get(c.parent) : -1));
    X.depthIdx = [];
    for (const p of X.parentIdx) X.depthIdx.push(p < 0 ? 0 : X.depthIdx[p] + 1);
    X.forgetPrepared?.();
    clearProjection();
  };
  // ---------------------------------------------------------------------------------------------------------
  // Factors belong to definitions, including hidden ones. Each analysis partitions its coverage; factors from
  // independent analyses multiply on their actual interval intersections.

  let proj = null, projectedKey='';
  X.scenarioOn = () => X.layout?.ready && X.layout.scenarioActive(S.factors);
  X.scenarioKey = () => X.layout?.ready ? X.layout.scenarioKey(S.factors) : '';
  // The range card and selected-unit panel share the projection with the
  // violins. Publish complete times only for the current factor settings.
  function clearProjection() {proj=null;projectedKey='';}
  function* projectSteps(key) {
    if (key===projectedKey) return;
    clearProjection();
    if (!key) return;
    proj=yield* X.layout.projectSteps(S.factors);
    projectedKey=key;
  }
  X.project = () => X.tasks.finish(projectSteps(X.scenarioKey()));
  X.proj = () => proj;
  X.partMs = (i, k, measured) => (proj && !measured ? proj.col[i * X.NC + k] : data.measuredColumns[k].ms[i]);
  X.totalMs = (i, measured) => (proj && !measured ? proj.total[i] : data.units[i].ms);

  // ---------------------------------------------------------------------------------------------------------
  // Columns, scales and prepared violins. Both measures show the same columns, so switching keeps them in place.

  // The violins' columns: the unit's own span, the root the others branch from, then every column shown.
  // The second tree's columns come after the first's; its root (X.ROOT2) is not shown.
  X.ROOT = '_all';
  X.ROOT2 = '~two';
  X.columnsFor = () => [{ id: X.ROOT, label: X.UNIT, parent: null, base: -1, root: true }]
    .concat(data.columns.map((c, k) => ({ id: c.id, label: c.label, parent: c.parent, base: k, merged: c.merged, second: c.second, async: c.async, dependency: c.dependency, independent: c.independent })));
  X.colMs = (i, col, measured) => (col.root ? X.totalMs(i, measured) : X.partMs(i, col.base, measured));

  function shareScale(top,linear) {
    const step=X.niceStep(top,6);
    const hi=top>1 ? Math.ceil(top/step)*step : 1;
    const values=top>1 ? X.gridTicks(0,hi,step) : linear
      ? [0,.1,.2,.3,.4,.5,.6,.7,.8,.9,1]
      : [0,.01,.02,.05,.1,.2,.3,.5,.75,1];
    const ticks=Array.from(values,v=>({v,label:v ? Math.round(v*100)+'%' : '0'}));
    const fwd=linear ? v=>clamp(v,0,hi) : v=>Math.sqrt(clamp(v,0,hi));
    return {fwd,lo:0,hi:fwd(hi),ticks};
  }
  function timeScale(linear,fixed,bottom,top) {
    // A fixed axis must have the same limits regardless of visible data.
    // Zero on a log axis is pinned to a strictly positive lower endpoint.
    const floor=fixed ? fixed[0] || Math.min(.01,fixed[1]/1000) || Number.MIN_VALUE : bottom;
    const [lo,hi]=fixed || (linear ? [0,top*1.04] : [floor*.8,top*1.6]);
    const ticks=[];
    if (!linear && Math.log10(hi)>Math.log10(lo || floor)) {
      const first=Math.ceil(Math.log10(lo || floor)), last=Math.floor(Math.log10(hi));
      for (let e=first;e<=last;e++) {
        const v=10**e;
        ticks.push({v,label:X.decade(v)});
      }
    } else linear=true;
    if (ticks.length<2) {
      // Fixed bounds can cover less than a decade.
      const step=X.niceStep(hi-lo,6);
      ticks.length=0;
      for (const v of X.gridTicks(linear ? lo : lo || floor,hi,step))
        ticks.push({v,label:X.fmtSpan(v,step)});
    }
    const fwd=linear ? v=>clamp(v,lo,hi) : v=>Math.log10(Math.max(v,floor));
    return {fwd,lo:linear ? lo : Math.log10(lo || floor),hi:fwd(hi),ticks};
  }

  function* axisSteps(cols,units,mode,linear,measured,scenario) {
    let visited=0;
    if (mode!=='ms') {
      let top=1;
      for (let c=0;c<cols.length;c++) {
        if (mode==='share' && !cols[c].async) continue;
        for (const i of units) {
          if (!(++visited&65535)) yield;
          top=Math.max(top,measured(i,c) || 0,scenario?.(i,c) || 0);
        }
      }
      return shareScale(top,linear);
    }
    const fixed=S.axisMs, times=linear && !fixed ? [] : null;
    // Without phases, use the observed range instead of reserving a
    // decade for microsecond spans beneath a long-running root.
    let top=0, bottom=cols.length===1 ? Infinity : .01, above=0, below=0;
    function observe(v) {
      if (!Number.isFinite(v)) return;
      if (fixed) {
        if (v>fixed[1]) above++;
        if (v<fixed[0]) below++;
      } else {
        top=Math.max(top,v);
        if (v>0) bottom=Math.min(bottom,v);
        times?.push(v);
      }
    }
    for (let c=0;c<cols.length;c++) for (const i of units) {
      if (!(++visited&65535)) yield;
      observe(measured(i,c));
      if (scenario) observe(scenario(i,c));
    }
    if (times?.length) {
      // Select only the two ranks needed for the cutoff. Count clipped
      // values against the actual padded axis, including simulated values.
      const rank=Math.floor((times.length-1)*.998);
      const cut=R.quantile(yield* X.rows.orderedSteps(times,(a,b)=>a-b,rank,rank+2),.998);
      if (cut>0) top=cut;
      for (const v of times) {
        if (!(++visited&65535)) yield;
        if (v>top*1.04) above++;
      }
    }
    return {...timeScale(linear,fixed,Number.isFinite(bottom) ? bottom : .01,top || 1),above,below};
  }
  X.denominator = (col, mode, measured=true) => {
    if (mode==='share') return i=>X.totalMs(i,measured);
    const parent=col.parent;
    if (!parent || parent===X.ROOT2) return ()=>NaN;
    if (parent===X.ROOT) return i=>X.totalMs(i,measured);
    const available=X.layout.availability(parent);
    if (!measured && proj) {
      // A displayed column always points to a visible parent. Hidden
      // ancestors influence factors but never supply a hidden denominator.
      const k=data.columnIndex.get(parent);
      return i=>available[i] ? X.partMs(i,k,false) : NaN;
    }
    const times=X.layout.msOf(parent);
    return i=>available[i] ? times[i] : NaN;
  };
  X.valueFn = (cols, mode, measured) => {
    const available=cols.map(col=>col.root ? null : X.layout.availability(col.id));
    const denominators=mode==='ms' ? null : cols.map(col=>X.denominator(col,mode,measured));
    return (i,c)=>{
      if (available[c] && !available[c][i]) return NaN;
      const ms=X.colMs(i,cols[c],measured);
      if (!denominators) return ms;
      const denominator=denominators[c](i);
      return denominator>0 ? ms/denominator : NaN;
    };
  };

  function samples(col, units, mode, stat) {
    const available = col.root ? null : X.layout.availability(col.id);
    const denominator = mode==='ms' ? null : X.denominator(col,mode);
    return summarize(units, mode, stat, i => col.times ? col.times[i] : X.colMs(i,col,true), denominator, available);
  }
  function summarize(units, mode, stat, time, denominator, available) {
    const values = stat === 'median' ? [] : null;
    let sum = 0, duration = 0, count = 0;
    for (const i of units) {
      if (available && !available[i]) continue;
      const ms = time(i), total = denominator ? denominator(i) : 0;
      if (denominator && !(total>0)) continue;
      const value = mode === 'ms' || stat === 'total' ? ms : ms / total;
      sum += value;
      duration += total;
      count++;
      if (values) values.push(value);
    }
    const value = !count ? NaN : values ? X.median(values) : stat === 'mean' ? sum/count :
      mode !== 'ms' ? (duration ? sum/duration : NaN) : sum;
    return {value, count};
  }
  function format(value, mode) {
    return Number.isFinite(value) ? mode !== 'ms' ? X.fmtPct(value) : X.comparison.format(value) : 'N/A';
  }
  // Fill roles pool their datasets. Outlines and markers each keep
  // their own observations, names and colors, even without a fill.
  function groups() {
    const view=X.unitsInView(true), result=[];
    for (const key of ['left','right']) {
      const name=X.sideNames(key);
      if (name) result.push({key,role:key,name,units:view[key]});
    }
    for (const {id} of X.report.groups()) {
      const role=S.side[id];
      if (['marker','leftOutlines','rightOutlines'].includes(role))
        result.push({key:'dataset:'+id,role,name:X.groupName(id),units:view.outlines.get(id) || view.markers.get(id) || []});
    }
    return result;
  }
  X.phaseStats = {samples, summarize, format, groups};

  // With only unit spans the useful comparison is between recordings.
  // Keep the summary independent of how their curves are combined.
  const durationCache = new WeakMap();
  function* durationSteps(view) {
    if (durationCache.has(view)) return durationCache.get(view);
    const rows=[], active=X.report.groups().filter(g=>X.included(g.id));
    const ratios=yield* X.comparison.durationRatios(active);
    for (const {id,units} of active) {
      const values=[];
      let total=0, work=0;
      for (const i of units) {
        const unit=data.units[i];
        if (X.unitVisible(unit)) { values.push(unit.ms); total+=unit.ms; }
        if (!(++work&8191)) yield;
      }
      const n=values.length, mid=Math.floor((n-1)/2);
      const ordered=yield* X.rows.orderedSteps(values,(a,b)=>a-b,mid,mid+2);
      rows.push({id,n,median:R.quantile(ordered,.5),mean:total/n,total:n ? total : NaN,ratio:ratios.get(id),
        p95:n ? ordered.at(Math.ceil(.95*n)-1) : NaN});
      yield;
    }
    durationCache.set(view,rows);
    return rows;
  }

  // The "When it runs" strips depend on intervals and the units in view,
  // independently of the distribution scale, measure or scenario.
  const occCache = new Map();
  function strip(col,vk) {
    if (col.root) return null;
    const key = `${vk}|${X.layout.sig(col.id)}`;
    if (!occCache.has(key)) {
      if (occCache.size >= 300) occCache.delete(occCache.keys().next().value);
      occCache.set(key,{});
    }
    return occCache.get(key);
  }
  X.prepareStrips = function* ({strips,cols,stripGroups}) {
    let changed=false;
    for (let c=0;c<strips.length;c++) {
      const strip=strips[c];
      if (!strip || strip.values) continue;
      const values=[];
      for (const {units} of stripGroups) values.push(yield* M.occupancySteps(data,cols[c].base,units));
      strip.values=values;
      changed=true;
      yield;
    }
    return changed;
  };

  const prepared = new Map(), colCache = new Map(), outlineCache = new Map();
  // Only a scenario edit preserves the measured series while preparing
  // a different distribution. The view can keep its factor input active.
  function signature(mode,linear) {
    const vk=X.viewKey(), scenarioKey=X.scenarioKey(), display=X.violinDisplay?.mode || 'mixed';
    const measuredKey=JSON.stringify([mode,linear,S.axisMs,X.layout.version,vk,display]);
    return {mode,linear,vk,display,measuredKey,scenarioKey,key:measuredKey+'|'+scenarioKey};
  }
  function* prepareSteps({mode,linear,vk,display,measuredKey,scenarioKey,key}) {
    yield* projectSteps(scenarioKey);
    if (prepared.has(key)) return prepared.get(key);
    const view = X.unitsInView(true);
    const cols = X.columnsFor();
    const value = X.valueFn(cols, mode, true);
    const scenario = proj ? X.valueFn(cols, mode, false) : null;
    const scale=yield* axisSteps(cols,view.units,mode,linear,value,scenario);
    const markers = [...view.markers].map(([g, units]) => ({ units, key: `dataset:${g}` }));
    // Measured columns can survive edits. What-if curves depend on the
    // whole layout and already live in the prepared plot. Putting them
    // in the column cache too would evict the points they overlay.
    const parentKeys=mode==='parent' ? cols.map(col=>{
      const id=col.parent;
      return id && id!==X.ROOT2 ? X.layout.sig(id) : '';
    }) : [];
    const colKey=c=>JSON.stringify([cols[c].root ? null : X.layout.sig(cols[c].id),parentKeys[c],mode,linear,vk,scale.lo,scale.hi]);
    const spec={columns:cols,scale,left:view.left,right:view.right};
    const model=yield* R.distributionSteps({...spec,value,markers,cache:colCache,colKey});
    const simulated=scenario ? yield* R.distributionSteps({...spec,value:scenario,measured:model}) : null;
    const outlines = [];
    for (const [id, units] of view.outlines) {
      const sign = S.side[id] === 'leftOutlines' ? -1 : 1;
      const columns = [];
      for (let c=0;c<cols.length;c++) {
        const key=JSON.stringify([id,colKey(c)]);
        function series(read,baseline) {
          const values = units.map(i => read(i,c)).filter(Number.isFinite).sort((a,b) => a-b);
          if (baseline && baseline.values.length===values.length && values.every((v,i)=>v===baseline.values[i])) return null;
          const curve={side:sign,density:R.kde(values.map(scale.fwd)),median:R.quantile(values,0.5)};
          if (!baseline) curve.values=values;
          return curve;
        }
        if (!outlineCache.has(key)) {
          if (outlineCache.size >= 1000) outlineCache.clear();
          outlineCache.set(key,series(value));
        }
        const measured=outlineCache.get(key);
        columns.push({measured,simulated:scenario && series(scenario,measured)});
        yield;
      }
      outlines.push({id, columns});
    }
    const P={key,measuredKey,cols,scale,model,simulated,outlines,view,vk,mode};
    if (mode==='ms' && cols.length===1 && X.layout.pathCount===1 && view.units.length &&
        !Object.keys(X.alignment.spec).length) P.durations=yield* durationSteps(view);
    if (display!=='mixed') P.display=yield* X.violinDisplay.prepareSteps(P,display,value,scenario);
    P.stripGroups=P.display?.stripGroups || ['left','right'].map(key=>({key,units:view[key]}));
    const stripKey=vk+'|'+JSON.stringify(P.stripGroups.map(g=>g.key));
    P.strips=cols.map(col=>strip(col,stripKey));
    if (prepared.size > 8) prepared.delete(prepared.keys().next().value);
    prepared.set(key, P);
    return P;
  }
  X.distributionRequest=(mode,linear)=>{
    const spec=signature(mode,linear);
    if (projectedKey!==spec.scenarioKey) clearProjection();
    if (prepared.has(spec.key) && projectedKey===spec.scenarioKey) return;
    return {key:spec.key,measuredKey:spec.measuredKey,steps:()=>prepareSteps(spec)};
  };
  X.prepare=(mode,linear)=>X.tasks.finish(prepareSteps(signature(mode,linear)));
  let measuredLayout;
  X.forgetPrepared = () => {
    prepared.clear();
    // Measurement IDs are local to one trace index. A rules update replaces
    // that index even when all column IDs and display settings are unchanged.
    if (measuredLayout !== X.layout) {
      measuredLayout = X.layout;
      colCache.clear();
      occCache.clear();
      outlineCache.clear();
    }
  };

  // No columns until the spans are read.
  X.reindex();
})();
