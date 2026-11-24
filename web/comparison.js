// Compare recorded units with the same workload and query key. Give each matched
// query one vote, regardless of how often a dataset recorded that query.
(function () {
  'use strict';
  const X = window.TX, S = X.S;
  const workloads = new Map((X.meta.report?.inputs || []).map(input => [input.id, input.workload || '']));
  const keys = X.data.units.map(u => u.match ? JSON.stringify([workloads.get(u.ds) || '', u.match]) : null);
  let cohortKey, cohort, pathCache;
  const phaseCache = new Map();
  function byQuery(units) {
    const queries = new Map();
    const missing = [];
    for (const unit of units) {
      const key = keys[unit];
      if (key === null) { missing.push(unit); continue; }
      if (!queries.has(key)) queries.set(key, []);
      queries.get(key).push(unit);
    }
    return {queries, missing};
  }
  function selection() {
    const key = JSON.stringify([X.viewKey(),S.sel,X.layout.version,X.chunksLoaded()]);
    if (key === cohortKey) return cohort;
    const view = X.unitsInView(true);
    const left = byQuery(view.left), right = byQuery(view.right);
    const selectedKey = S.sel === null ? null : keys[S.sel];
    const groups = [], pairs = [];
    for (const q of new Set([...left.queries.keys(),...right.queries.keys()])) {
      if (S.sel !== null && q !== selectedKey) continue;
      const pair = [left.queries.get(q) || [],right.queries.get(q) || []];
      groups.push(pair);
      if (pair.every(units=>units.length)) pairs.push(pair);
    }
    // Without a query key a recording still contributes to its own side's average.
    for (const [side,data] of [left,right].entries()) for (const i of data.missing) {
      if (S.sel!==null && S.sel!==i) continue;
      const pair=[[],[]];pair[side]=[i];groups.push(pair);
    }
    cohortKey=key; phaseCache.clear(); pathCache=null;
    return cohort={groups,pairs,left:X.sideNames('left'),right:X.sideNames('right')};
  }
  // Keep one-sided observations for inspection. Compute a difference only over
  // queries with actual observations on both sides of this particular row.
  function accumulator() {
    return {left:0,right:0,leftCount:0,rightCount:0,pairedLeft:0,pairedRight:0,count:0};
  }
  function record(a, left, right) {
    if (Number.isFinite(left)) { a.left += left; a.leftCount++; }
    if (Number.isFinite(right)) { a.right += right; a.rightCount++; }
    if (Number.isFinite(left) && Number.isFinite(right)) {
      a.pairedLeft += left; a.pairedRight += right; a.count++;
    }
  }
  function result(a) {
    const left = a.count ? a.pairedLeft/a.count : a.left/a.leftCount;
    const right = a.count ? a.pairedRight/a.count : a.right/a.rightCount;
    return {left, right, count:a.count, leftCount:a.leftCount, rightCount:a.rightCount,
      delta:a.count ? right-left : NaN, speed:a.count && (right > 0 || left > 0) ? left/right : NaN};
  }
  function phase(id) {
    const cohort=selection();
    if (phaseCache.has(id)) return phaseCache.get(id);
    const times=X.layout.msOf(id), observed=X.layout.availability(id), stats=accumulator();
    function mean(units) {
      let sum=0, n=0;
      for (const i of units) if (observed[i]) { sum+=times[i]; n++; }
      return sum/n;
    }
    for (const [l,r] of cohort.groups) record(stats,mean(l),mean(r));
    const row=result(stats);
    phaseCache.set(id,row);
    return row;
  }
  const signed = n => Number.isFinite(n) ? (n > 0 ? '+' : n < 0 ? '−' : '')+format(Math.abs(n)) : 'N/A';
  function format(ms) {
    if (!Number.isFinite(ms)) return 'N/A';
    if (ms === 0) return '0 ms';
    if (ms < 1) return X.round3(ms*1000)+' µs';
    return ms < 1000 ? X.round3(ms)+' ms' : X.round3(ms/1000)+' s';
  }
  const speed = row => row.speed === Infinity ? '∞×' : Number.isFinite(row.speed) ? X.round3(row.speed)+'×' : 'N/A';
  function phaseTip(col) {
    if (!Object.values(S.side).includes('left') || !Object.values(S.side).includes('right')) return '';
    selection();
    const row = phase(col.root ? X.layout.rootKey() : col.id);
    return 'Mean time · right − left '+signed(row.delta)+' · '+speed(row)+' · '+row.count+' matched';
  }

  // Intern the path under its actual parent. An async track has its own root,
  // as it does in the merged flame graph. Sum repeated calls within a run first.
  function paths(pairs) {
    if (pathCache) return pathCache;
    const nodes = new Map();
    function node(parent, name, kind = 'span') {
      const siblings = parent.children;
      const key = JSON.stringify([kind,name]);
      if (!siblings.has(key)) {
        const path = [...parent.path, [kind,name]];
        const n = {name, path, parent, children:new Map(), id:JSON.stringify(path), stats:accumulator(), weight:0};
        siblings.set(key,n); nodes.set(n.id,n);
      }
      return siblings.get(key);
    }
    const root = {name:'',path:[],children:new Map(),parent:null};
    function perQuery(units) {
      const sums = new Map();
      for (const i of units) {
        const times = new Map(), parents = [];
        X.eachSpan(i,(span,index) => {
          const parent = span.parent < 0 || span.flowStart ? root : parents[span.parent];
          const n = node(parent,span.name,span.flowStart ? 'track' : 'span');
          parents[index] = n;
          times.set(n,(times.get(n) || 0)+span.dur);
        });
        for (const [n,time] of times) {
          if (!sums.has(n)) sums.set(n,{sum:0,n:0});
          const a = sums.get(n); a.sum += time; a.n++;
        }
      }
      return sums;
    }
    for (const [leftUnits,rightUnits] of pairs) {
      const left = perQuery(leftUnits), right = perQuery(rightUnits);
      for (const n of new Set([...left.keys(),...right.keys()])) {
        const l = left.get(n), r = right.get(n);
        n.weight+=((l?.sum || 0)/leftUnits.length+(r?.sum || 0)/rightUnits.length)/(2*pairs.length);
        record(n.stats,l ? l.sum/l.n : NaN,r ? r.sum/r.n : NaN);
      }
    }
    for (const n of nodes.values()) n.value = result(n.stats);
    return pathCache = {root,nodes};
  }
  X.comparison = {selection, paths, phase, phaseTip, format, speed, byQuery, queryKey:i => keys[i]};
})();
