// Match queries by workload and query key. Disjoint workloads use independent query means.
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
  function align(left, right) {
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
    const independent = !pairs.length && S.sel===null && groups.some(g=>g[0].length) && groups.some(g=>g[1].length);
    return {groups,pairs,independent};
  }
  function selection() {
    const key=JSON.stringify([X.viewKey(),S.sel,X.layout.version,X.chunksLoaded()]);
    if (key===cohortKey) return cohort;
    const view=X.unitsInView(true);
    cohortKey=key; phaseCache.clear(); pathCache=null;
    return cohort={...align(byQuery(view.left),byQuery(view.right)),left:X.sideNames('left'),right:X.sideNames('right')};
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
  function result(a, independent = false) {
    const left = a.count ? a.pairedLeft/a.count : a.left/a.leftCount;
    const right = a.count ? a.pairedRight/a.count : a.right/a.rightCount;
    const comparable = a.count || (independent && a.leftCount && a.rightCount);
    return {left, right, independent, count:a.count, leftCount:a.leftCount, rightCount:a.rightCount,
      delta:comparable ? right-left : NaN, speed:comparable && (right > 0 || left > 0) ? left/right : NaN};
  }
  // The duration summary covers the whole visible distribution, even when
  // one dot is selected. Compare a single left recording with each other
  // recording on shared keys. A repeat contributes to its query's mean.
  function* durationRatios(groups) {
    const ratios=new Map(), left=groups.filter(g=>S.side[g.id]==='left');
    if (left.length!==1 || groups.length<2) return ratios;
    let work=0;
    function* means(units) {
      const sums=new Map(), repeats=new Map();
      for (const i of units) {
        if (!(++work&8191)) yield;
        const key=keys[i], unit=X.data.units[i];
        if (key===null || !X.unitVisible(unit)) continue;
        if (sums.has(key)) repeats.set(key,(repeats.get(key) || 1)+1);
        sums.set(key,(sums.get(key) || 0)+unit.ms);
      }
      for (const [key,n] of repeats) {
        if (!(++work&8191)) yield;
        sums.set(key,sums.get(key)/n);
      }
      return sums;
    }
    const reference=yield* means(left[0].units);
    if (!reference.size) return ratios;
    for (const group of groups) if (group!==left[0]) {
      const stats=accumulator(), times=yield* means(group.units);
      for (const [key,ms] of times) {
        if (!(++work&8191)) yield;
        record(stats,reference.get(key),ms);
      }
      if (stats.count) ratios.set(group.id,result(stats));
    }
    return ratios;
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
    const row=result(stats,cohort.independent);
    const derived=X.layout.derivedTest(id);
    if (derived && cohort.groups.some(pair=>pair.some(derived))) {row.speed=row.delta=NaN;row.derived=true;}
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
    return 'Mean time · right − left '+signed(row.delta)+' · '+speed(row)+' · '+basis(row);
  }

  function basis(row) {
    return row.derived ? 'Includes a derived interval' : row.independent ? 'Independent queries · '+row.leftCount+' left, '+row.rightCount+' right' :
      row.count+' matched queries';
  }
  // Independent runs need counts and sums only. Width is already
  // known before painting. Finish statistics just for calls that reach
  // a pixel or a tooltip, after every run has contributed.
  class IndependentCall {
    constructor(parent,name) {
      this.name=name;this.depth=parent.depth+1;this.async=false;this.kids=null;
      this.weight=0;this.left=0;this.right=0;
      this.count=0;this.leftCount=0;this.rightCount=0;
      this.summary=null;
    }
    get value() {return this.summary ||= result(this,true);}
  }

  // With one independent, nested run per query, the recording already
  // supplies one total per path and run. Sum by ID in cohort order before
  // building the tree. Preserve first-seen order and observed zeroes.
  function* independentSteps(groups,counts,nodes) {
    const n=X.layout.pathCount, ids=new Uint32Array(n), weight=new Float64Array(n);
    const left=new Float64Array(n), right=new Float64Array(n);
    const leftCount=new Uint32Array(n), rightCount=new Uint32Array(n);
    let used=0, work=0;
    for (const pair of groups) {
      const side=pair[0].length ? 0 : 1, u=X.layout.pathsOf(pair[side][0]);
      const sum=side ? right : left, hits=side ? rightCount : leftCount;
      const divisor=2*counts[side];
      if ((work+=u.ids.length)>=65536) {work=0;yield;}
      for (let j=0;j<u.ids.length;j++) {
        if (j && !(j&65535)) yield;
        const id=u.ids[j], time=u.dur[j]/1000;
        if (!leftCount[id] && !rightCount[id]) ids[used++]=id;
        sum[id]+=time;
        hits[id]++;
        weight[id]+=time/divisor;
      }
    }
    const {recorded}=X.profile.callIndex(nodes,(parent,name)=>new IndependentCall(nodes[parent],name));
    for (let j=0;j<used;j++) {
      if (j && !(j&8191)) yield;
      const id=ids[j], node=nodes[recorded(id)];
      node.weight=weight[id];
      node.left=left[id];node.right=right[id];
      node.leftCount=leftCount[id];node.rightCount=rightCount[id];
    }
    return {nodes,roots:[]};
  }

  function* pathSteps() {
    const c=selection();
    if (pathCache) return pathCache;
    const root=async=>({depth:-1,async,kids:new Map(),part:-1});
    const nodes=[root(false)], counts=[0,0], groups=c.independent ? c.groups : c.pairs;
    let independentRuns=c.independent;
    for (let i=0;i<groups.length;i++) {
      if (i && !(i&16383)) yield;
      const [left,right]=groups[i];
      if (left.length) counts[0]++;
      if (right.length) counts[1]++;
      if (independentRuns) {
        independentRuns=left.length+right.length===1 && !!X.layout.pathsOf(left[0]??right[0])?.nestedFlow;
      }
    }
    if (independentRuns) {
      pathCache=yield* independentSteps(groups,counts,nodes);
      return pathCache;
    }

    const tracks=new Map();
    const {calls,recorded}=X.profile.callIndex(nodes,(parent,name)=>({
      name,depth:nodes[parent].depth+1,async:nodes[parent].async,part:-1,
      weight:0,value:accumulator(),slot:-1,derived:false
    }));
    function track(name) {
      if (!tracks.has(name)) {
        tracks.set(name,nodes.length);
        nodes.push(root(true));
      }
      return tracks.get(name);
    }

    // Paired queries, repeated runs and overlapping calls need per-query
    // means. Reuse these temporary sums when advancing to the next query.
    const pending=[];
    let used=0;
    function observe(k,time,right,single) {
      const node=nodes[k];
      // An unpaired run without repeats already is its query's mean.
      if (single) {
        node.weight+=time/(2*counts[+right]);
        if (right) {node.value.right+=time;node.value.rightCount++;}
        else {node.value.left+=time;node.value.leftCount++;}
        return;
      }
      if (node.slot<0) {
        const a=pending[used] ||= {};
        node.slot=used++;
        a.node=node;
        a.left=a.right=a.l=a.r=0;
      }
      const a=pending[node.slot];
      if (right) {a.right+=time;a.r++;}
      else {a.left+=time;a.l++;}
    }
    let work=0;
    function* collect(units,right,single) {
      for (const i of units) {
        const u=X.layout.pathsOf(i);
        if ((work+=u?.ids.length || 1)>=16384) {work=0;yield;}
        if (u?.nestedFlow) {
          for (let j=0;j<u.ids.length;j++) {
            if ((j&16383)===16383) yield;
            observe(recorded(u.ids[j]),u.dur[j]/1000,right,single);
          }
          continue;
        }
        // Split asynchronous flows before summing repeated calls per run.
        const raw=X.rawSpans(i), times=new Map();
        yield* calls(i,raw,track,(k,r)=>{
          if (raw.tree.derived?.[r]) nodes[k].derived=true;
          times.set(k,(times.get(k) || 0)+raw.flat[5*r+3]/1000);
        });
        for (const [k,time] of times) observe(k,time,right,single);
      }
    }
    for (const [left,right] of groups) {
      used=0;
      const single=left.length+right.length===1;
      yield* collect(left,false,single);
      yield* collect(right,true,single);
      // Width includes absent runs as zero. Timing statistics include
      // observed runs only, preserving the difference between absent and 0.
      for (let j=0;j<used;j++) {
        if ((j&16383)===16383) yield;
        const a=pending[j], n=a.node;
        if (a.l) n.weight+=a.left/(2*left.length*counts[0]);
        if (a.r) n.weight+=a.right/(2*right.length*counts[1]);
        record(n.value,a.left/a.l,a.right/a.r);
        n.slot=-1;
      }
    }
    for (const n of nodes) if (n.depth>=0) {
      if ((++work&16383)===0) yield;
      n.value=result(n.value,c.independent);
      if (n.derived) {n.value.delta=NaN;n.value.speed=NaN;n.value.derived=true;}
    }
    return pathCache={nodes,roots:[...tracks.values()]};
  }
  X.comparison = {selection, pathSteps, paths:()=>X.tasks.finish(pathSteps()),
    phase, basis, phaseTip, format, speed, byQuery, align, durationRatios, queryKey:i => keys[i]};
})();
