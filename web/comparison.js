// Compare recorded units with the same workload and query key. Give each matched
// query one vote, regardless of how often a dataset recorded that query.
(function () {
  'use strict';
  const X = window.TX, S = X.S, region = X.$('comparison');
  const workloads = new Map((X.meta.report?.inputs || []).map(input => [input.id, input.workload || '']));
  const keys = X.data.units.map(u => u.match ? JSON.stringify([workloads.get(u.ds) || '', u.match]) : null);
  let tab = 'graph', query = '', target = '', focus = '', sort = 'delta', ascending = false;
  let cohortKey, cohort, pathCache, markup;
  const phaseCache = new Map();
  function byQuery(units) {
    const queries = new Map();
    let missing = 0;
    for (const unit of units) {
      const key = keys[unit];
      if (key === null) { missing++; continue; }
      if (!queries.has(key)) queries.set(key, []);
      queries.get(key).push(unit);
    }
    return {queries, missing};
  }
  function selection(dataset = '', selectedQuery = query) {
    const key = JSON.stringify([X.viewKey(), dataset, S.sel === null ? null : keys[S.sel], selectedQuery, X.layout.version]);
    if (key === cohortKey) return cohort;
    const view = X.unitsInView(true);
    const left = byQuery(view.left);
    const right = byQuery(dataset ? X.allInView().filter(i => X.data.units[i].g === dataset) : view.right);
    const all = [...left.queries.keys()].filter(q => right.queries.has(q)).sort();
    const selected = S.sel !== null ? keys[S.sel] : selectedQuery;
    const pairs = (S.sel !== null || selected ? all.filter(q => q === selected) : all).map(q => [left.queries.get(q),right.queries.get(q)]);
    cohortKey = key;
    phaseCache.clear();
    pathCache = null;
    return cohort = {all, pairs, leftOnly:left.queries.size-all.length, rightOnly:right.queries.size-all.length,
      missing:left.missing+right.missing, right:dataset ? X.groupName(dataset) : X.sideNames('right'), left:X.sideNames('left')};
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
      delta:a.count ? right-left : NaN, speed:a.count && right > 0 ? left/right : NaN};
  }
  function phase(id, pairs) {
    if (phaseCache.has(id)) return phaseCache.get(id);
    const times = X.layout.msOf(id), observed = X.layout.availability(id);
    const mean = units => {
      let sum = 0, n = 0;
      for (const i of units) if (observed[i]) {sum += times[i]; n++;}
      return sum/n;
    };
    const a = accumulator();
    for (const pair of pairs) record(a,mean(pair[0]),mean(pair[1]));
    const row = result(a);
    phaseCache.set(id,row);
    return row;
  }
  const signed = n => Number.isFinite(n) ? (n > 0 ? '+' : n < 0 ? '−' : '')+format(Math.abs(n)) : 'N/A';
  const format = n => Number.isFinite(n) ? (n === 0 ? '0 ms' : X.fmtUs(n)) : 'N/A';
  const speed = row => Number.isFinite(row.speed) ? X.round3(row.speed)+'×' : 'N/A';
  function phaseTip(col) {
    if (!Object.values(S.side).includes('left') || !Object.values(S.side).includes('right')) return '';
    const c = selection('','');
    const row = phase(col.root ? X.layout.rootKey() : col.id,c.pairs);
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
        const n = {name, path, parent, children:new Map(), id:JSON.stringify(path), stats:accumulator()};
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
        record(n.stats,l ? l.sum/l.n : NaN,r ? r.sum/r.n : NaN);
      }
    }
    for (const n of nodes.values()) n.value = result(n.stats);
    return pathCache = {root,nodes};
  }
  const nameOf = key => JSON.parse(key).filter(Boolean).join(' / ');
  const option = (value,name,selected) => `<option value="${X.esc(value)}"${value === selected ? ' selected' : ''}>${X.esc(name)}</option>`;
  const compareNames = (a,b) => a < b ? -1 : a > b ? 1 : 0;
  function description(n,c) {
    const v = n.value;
    return `${n.name}\n${c.left}  ${format(v.left)}\n${c.right}  ${format(v.right)}\nRight − left  ${signed(v.delta)} · ${speed(v)}\n${v.count} matched · ${v.leftCount} left · ${v.rightCount} right`;
  }
  function flame(c) {
    const {root,nodes} = paths(c.pairs);
    const selected = focus === '' ? root : nodes.get(focus) || root;
    const out = [], width = Math.max(310,region.clientWidth - 40), half = (width-16)/2;
    const roots = selected === root ? [...root.children.values()] : [selected];
    roots.sort((a,b) => compareNames(a.name,b.name));
    let y = 22;
    // Each track has an independent row. The two charts use one time scale.
    const extent = Math.max(0.001,...roots.flatMap(n => [n.value.left||0,n.value.right||0]));
    const scale = half/extent;
    for (const top of roots) {
      let bottom = y;
      for (const [side,offset] of [['left',0],['right',half+16]]) {
        function draw(n, start, rowY, localScale) {
          const v = n.value, w = v[side]*localScale;
          if (!Number.isFinite(w) || w < 0.75) return;
          bottom = Math.max(bottom,rowY+18);
          const tint = !v.count || v.delta === 0 ? X.T.line : X.mix(X.T.surface,v.delta>0 ? '#db774b':'#409a8a',
            0.28+0.60*Math.min(1,Math.abs(v.delta)/Math.max(v.left,v.right)));
          const digits = Math.max(0,Math.floor((w-6)/7));
          const label = digits < 3 ? '' : X.fitText(n.name,11,400,w-6);
          out.push(`<g data-node="${X.esc(n.id)}" tabindex="0" role="button" aria-label="${X.esc(description(n,c))}"><title>${X.esc(description(n,c))}</title>`+
            `<rect x="${start}" y="${rowY}" width="${Math.max(.5,w-.5)}" height="17" fill="${tint}"/>`+
            (label ? `<text x="${start+3}" y="${rowY+12}" font-size="11" fill="${X.inkOn(tint)}">${X.esc(label)}</text>` : '')+'</g>');
          const children = [...n.children.values()].sort((a,b)=>compareNames(a.name,b.name));
          const sum = children.reduce((s,ch)=>s+(ch.value[side]||0),0);
          // Concurrent children can cover the same interval. Fit these within their parent.
          const childScale = sum > v[side] ? w/sum : localScale;
          let x = start;
          for (const child of children) { draw(child,x,rowY+18,childScale); x += (child.value[side]||0)*childScale; }
        }
        draw(top,offset,y,scale);
      }
      y = bottom+10;
    }
    const heads = [[0,c.left],[half+16,c.right]].map(([x,label])=>`<text x="${x}" y="14" font-size="12" fill="${X.T.ink}">${X.esc(label)}</text>`).join('');
    return (selected !== root ? '<button type="button" data-back>Up one level</button> ' : '')+
      '<small>Mean inclusive time · orange increase · green decrease · gray unchanged or unavailable</small>'+
      `<svg aria-label="Comparison flame graph" viewBox="0 0 ${width} ${y+2}" role="group">${heads}${out.join('')}</svg>`;
  }
  function table(c) {
    const rows = [];
    function visit(n, path) {
      const name = X.layout.label(n.id), full = [...path,name];
      rows.push({name, path:full.join(' / '), ...phase(n.id,c.pairs)});
      n.children.forEach(ch=>visit(ch,full));
    }
    const layout = X.layout.state();
    visit(layout.main,[]); layout.projections.forEach(n=>visit(n,[]));
    rows.sort((a,b) => {
      if (sort === 'name') return compareNames(a.path,b.path)*(ascending ? 1 : -1);
      if (!Number.isFinite(a[sort])) return Number.isFinite(b[sort]) ? 1 : compareNames(a.path,b.path);
      if (!Number.isFinite(b[sort])) return -1;
      return (a[sort]-b[sort])*(ascending ? 1 : -1) || compareNames(a.path,b.path);
    });
    const headings = [['name','Phase'],['left',c.left],['right',c.right],['delta','Right − left'],['speed','Speedup'],['count','Matched queries']];
    return '<table><thead><tr>'+headings.map(([key,label])=>`<th><button class="text-btn" data-sort="${key}">${X.esc(label)}${key===sort ? ascending?' ↑':' ↓' : ''}</button></th>`).join('')+
      '</tr></thead><tbody>'+rows.map(row=>`<tr><td title="${X.esc(row.path)}">${X.esc(row.name)}</td><td>${format(row.left)}</td><td>${format(row.right)}</td><td>${signed(row.delta)}</td><td>${speed(row)}</td><td>${row.count}</td></tr>`).join('')+'</tbody></table>';
  }
  function candidates() {
    return X.data.groups.filter(g => S.side[g.id] !== 'left' && S.side[g.id] !== 'off');
  }
  function render() {
    region.style.top = X.contentTop()+'px';
    if (!X.layout.ready) { region.textContent = 'Reading span data…'; return; }
    if (!candidates().some(g=>g.id===target)) target = '';
    const c = selection(tab === 'table' ? target : '');
    if (query && !c.all.includes(query)) { query=''; focus=''; return render(); }
    const group = tab==='table' ? `<select aria-label="Comparison dataset" data-target>${option('','Filled right',target)}${candidates().map(g=>option(g.id,X.groupName(g.id),target)).join('')}</select>` : '';
    const picked = S.sel !== null ? keys[S.sel] : query;
    let html = '<div class="compare-tools"><select aria-label="Comparison display" data-display>'+
      option('graph','Flame graph',tab)+option('table','Phase table',tab)+'</select>'+group+
      `<select aria-label="Matched query" data-query>${option('','All matched queries',picked)}${c.all.map(q=>option(q,nameOf(q),picked)).join('')}</select>`+
      `<small>${c.pairs.length} matched · ${c.leftOnly} left only · ${c.rightOnly} right only${c.missing ? ' · '+c.missing+' recordings without a query key' : ''}</small></div>`;
    if (c.pairs.length) html += tab==='graph' ? flame(c) : table(c);
    else html += '<p>No matching query keys in these datasets.</p>';
    if (markup !== html) { region.innerHTML = html; markup = html; }
  }
  region.addEventListener('change',e=>{
    if (e.target.hasAttribute('data-display')) tab=e.target.value;
    if (e.target.hasAttribute('data-target')) target=e.target.value;
    if (e.target.hasAttribute('data-query')) { query=e.target.value; X.select(null); }
    focus=''; render();
  });
  function activate(e) {
    const button=e.target.closest('[data-sort],[data-node],[data-back]');
    if (!button) return;
    if (button.hasAttribute('data-sort')) {
      const column=button.dataset.sort;
      ascending=column===sort ? !ascending : column==='name';
      sort=column;
    } else if (button.hasAttribute('data-back')) {
      const parent=pathCache.nodes.get(focus)?.parent;
      focus=parent?.id === undefined ? '' : String(parent.id);
    } else focus=button.dataset.node;
    render();
  }
  region.addEventListener('click',activate);
  region.addEventListener('keydown',e=>{
    if (e.target.closest('[data-node]') && ['Enter',' '].includes(e.key)) {e.preventDefault();activate(e);}
  });
  X.comparison = {render, phaseTip, selection, phase, paths, clearQuery:()=>{focus='';query='';}};
})();
