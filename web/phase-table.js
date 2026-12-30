// Measured phase values. A missing selector has no observation. A recorded zero counts.
(function () {
  'use strict';
  const X = window.TX, S = X.S, region = X.$('phase-overview');
  const {samples,format}=X.phaseStats;
  function groups() {
    const out=X.phaseStats.groups();
    const selected=S.sel;
    if (selected!==null) {
      const match=X.comparison.queryKey(selected);
      for (const group of out) {
        if (group.role==='extra') group.units=group.units.filter(i=>i===selected);
        else if (X.comparison.selected()!==null)
          group.units=group.units.filter(i=>match===null ? i===selected : X.comparison.queryKey(i)===match);
      }
    }
    const right=out.find(g=>g.key==='right');
    if (right && out.some(g=>g.key==='left')) right.comparison=X.comparison.selection();
    return out;
  }
  // Each shared query has one vote. For totals, sum the per-query mean times:
  // duplicate samples on one side must not manufacture a speedup.
  function* ratioOf(col, comparison) {
    const {independent,groups,pairs}=comparison;
    const sides=[[],[]], stat=S.stat==='median' ? 'median' : 'mean';
    const derived=col.root ? null : X.layout.derivedTest(col.id);
    const available=col.root ? null : X.layout.availability(col.id);
    // A single observation is both its mean and its median. Avoid
    // preparing and sorting an array for each such query on each side.
    function value(units) {
      if (!units.length) return NaN;
      if (units.length>1) return samples(col,units,'ms',stat).value;
      const i=units[0];
      if (available && !available[i]) return NaN;
      return col.times ? col.times[i] : X.colMs(i,col,true);
    }
    let work=0;
    for (const pair of independent ? groups : pairs) {
      if (!(++work&8191)) yield;
      if (derived && pair.some(derived)) return {speed:NaN,derived:true};
      const a=value(pair[0]),b=value(pair[1]);
      if (!independent && !(Number.isFinite(a) && Number.isFinite(b))) continue;
      if (Number.isFinite(a)) sides[0].push(a);
      if (Number.isFinite(b)) sides[1].push(b);
    }
    const [left,right]=sides.map(values=>stat==='median' ? X.median(values) :
      values.reduce((sum,n)=>sum+n,0)/values.length);
    return {speed:left/right, independent, count:independent ? 0 : sides[0].length,
      leftCount:sides[0].length,rightCount:sides[1].length};
  }
  function continuity(id, units) {
    let positive = 0, scattered = 0;
    for (const i of units) {
      const segments = X.layout.segmentCount(i,id);
      if (segments) positive++;
      if (segments > 1) scattered++;
    }
    if (!positive) return '';
    const hint = scattered ? `${scattered} of ${positive} recorded ranges have gaps` :
      `One continuous interval in all ${positive} recorded ranges`;
    return `<span class="range-mark" title="${hint}" aria-label="${hint}">${X.icon(scattered?'ellipsis':'minus',13)}</span>`;
  }

  // A search can reveal folded descendants. The numbers for every
  // existing row stay the same as the filter changes or clears.
  let cache, markup, order = null;
  const scope=()=>S.phaseQuery.trim()?'all':'shown';
  function request() {
    const key=JSON.stringify([X.layout.version,X.viewKey(),S.sel,S.mode,S.stat]);
    const which=scope();
    if (cache?.key===key && cache[which]) return;
    return {key:key+which,steps:()=>prepare(key,which),refresh:!!region.firstElementChild,
      label:'Summarizing phases…'};
  }
  function* prepare(key,which) {
    if (cache?.key!==key) cache={key,columns:groups(),cells:new Map()};
    const {columns,cells}=cache, left=columns.some(c=>c.comparison) && columns.find(c=>c.key==='left');
    const shown = X.columnsFor();
    const phases = which==='all' ? [shown[0], ...X.layout.displayColumns(true).cols] : shown;
    const children=new Map(),rows=[];
    for (const col of phases) {
      const id = col.root ? X.layout.rootKey() : col.id;
      if (!cells.has(id)) {
        yield;
        if (!col.root && col.base===undefined) col.times=X.layout.msOf(id);
        const values=new Map();
        for (const group of columns) {
          const observed=samples(col,group.units,S.mode,S.stat);
          values.set(group.key,{...observed,mark:continuity(id,group.units)});
          if (group.comparison) values.set('ratio:'+group.key,yield* ratioOf(col,group.comparison));
        }
        cells.set(id,values);
      }
      const row={col,id,depth:col.root ? 0 : col.depth ?? X.data.columns[col.base].depth,cells:cells.get(id)};
      if (!children.has(col.parent)) children.set(col.parent,[]);
      children.get(col.parent).push(row);
      rows.push(row);
    }
    cache[which]={columns,left,children,rows};
  }
  function sortRows(rows) {
    if (!order) return rows;
    const {key,dir} = order;
    if (key === 'phase') return [...rows].sort((a,b) => dir*a.col.label.localeCompare(b.col.label));
    function value(row) {
      const cell = row.cells.get(key);
      return cell?.speed ?? cell?.value ?? NaN;
    }
    return [...rows].sort((a,b) => {
      const x = value(a), y = value(b);
      return Number.isNaN(x) || Number.isNaN(y) ? Number.isNaN(x)-Number.isNaN(y) : dir*(x-y);
    });
  }
  function render() {
    region.style.top = X.contentTop()+'px';
    if (!X.layout.ready) { region.textContent = 'Reading span data…'; return; }
    if (X.viewLoader.busy) return;
    const {columns, left, children, rows:allRows} = cache[scope()];
    const query = S.phaseQuery.trim().toLowerCase(), visible = new Set();
    let matched=0;
    if (query) for (let i = allRows.length-1; i >= 0; i--) {
      const {col} = allRows[i];
      const hit=col.label.toLowerCase().includes(query);
      if (hit) matched++;
      if (visible.has(col.id) || hit) {
        visible.add(col.id); visible.add(col.parent);
      }
    }
    X.find.result('phase-overview',matched);
    if (!columns.length) { markup=null; region.textContent = 'Select a dataset to see phases.'; return; }
    const headers = [], rows = [];
    const narrow=region.clientWidth<540;
    // The sort button and four fold controls must fit even with short names.
    const nameWidth=allRows.reduce((w,r)=>Math.max(w,Math.min(440,
      Math.ceil(X.textWidth(r.col.label,12.5,500))+r.depth*16+42)),narrow ? 180 : 196);
    const widths=[Math.min(nameWidth,Math.max(148,Math.round(region.clientWidth*.44)))];
    const folds = `<span class="tl-folds" role="group" aria-label="Fold phases">${X.foldButtons()}</span>`;
    function header(key, name, title, cls, group) {
      const dir = order?.key === key ? order.dir : 0;
      const icon = X.icon(dir > 0 ? 'chevron-up' : 'chevron-down',12);
      const marker = group ? X.glyph(group.role,X.T[key],group===left ? 'Reference for speedup' : '') : '';
      return `<th scope="col"${key.startsWith('ratio:') ? ' data-resize-with-previous' : ''} class="${cls}" aria-sort="${dir < 0 ? 'descending' : dir > 0 ? 'ascending' : 'none'}">`
        + `<button type="button" data-sort="${X.esc(key)}" aria-label="${X.esc(title)}" title="${X.esc(title)}">${marker}<span>${X.esc(name)}</span>${icon}</button>`
        + `${key==='phase' ? folds : ''}</th>`;
    }
    headers.push(header('phase','Phase','Sort phases by name','phase-name'));
    for (const group of columns) {
      const label=Math.ceil(X.textWidth(group.name,12,500));
      widths.push(narrow ? Math.max(92,Math.min(label+48,144)) : Math.max(120,label+78));
      if (group.comparison) widths.push(92);
      headers.push(header(group.key,group.name,`Sort by ${S.stat} ${S.mode!=='ms'?'share':'time'} for ${group.name}${group===left ? ' (reference for speedup)' : ''}`,'num phase-group',group));
      if (group.comparison) headers.push(header('ratio:'+group.key,'Speedup',`Speedup from ${left.name} to ${group.name}`,'num phase-ratio'));
    }
    function visit(parent) {
      for (const {col,id,depth,cells} of sortRows(children.get(parent) || [])) {
        if (query && !visible.has(col.id)) continue;
        const label = X.highlightMatch(col.label,query);
        const open = X.layout.open(id), expandable = !col.root && X.layout.hasConfiguredChildren(id);
        const name = expandable && !query ? `<button type="button" data-toggle="${X.esc(id)}" aria-expanded="${open}">${X.icon(open?'chevron-down':'chevron-right',14)}${label}</button>` :
          `<span class="phase-leaf">${label}</span>`;
        const tds = [`<td class="phase-name" style="--depth:${depth}" title="${X.esc(col.label)}">${name}</td>`];
        for (const group of columns) {
          const {value,count,mark} = cells.get(group.key);
          tds.push(`<td class="num phase-group" title="${count} observations"><span class="phase-value">${format(value,S.mode)}${mark}</span></td>`);
          if (group.comparison) {
            const ratio = cells.get('ratio:'+group.key);
            const method = S.stat==='median' ? 'median of query medians' : 'mean of query means';
            tds.push(`<td class="num phase-ratio" title="Left / ${X.esc(group.name)} time · ${method} · ${X.comparison.basis(ratio)}">${X.comparison.speed(ratio)}</td>`);
          }
        }
        rows.push(`<tr data-phase="${X.esc(id)}">${tds.join('')}<td class="table-fill" aria-hidden="true"></td></tr>`);
        visit(col.id);
      }
    }
    visit(null);
    visit(X.ROOT2);
    if (!rows.length) rows.push(`<tr><td colspan="${headers.length+1}">No matching phases</td></tr>`);
    const cols=widths.map(w=>`<col style="width:${w}px">`).join('');
    const html = `<table class="spans-table phase-table" style="min-width:${widths.reduce((a,b)=>a+b,0)}px"><colgroup>${cols}<col></colgroup><thead><tr>${headers.join('')}<th class="table-fill" aria-hidden="true"></th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
    if (html !== markup || !region.firstElementChild) {
      region.innerHTML = markup = html;
      X.columnWidths.table(region.querySelector('table'),'phases');
    }
  }
  region.addEventListener('click', e => {
    const button = e.target.closest('button');
    if (!button) return;
    const {sort,toggle,level} = button.dataset;
    if (sort) {
      const first = sort === 'phase' ? 1 : -1;
      order = order?.key !== sort ? {key:sort,dir:first} : order.dir === first ? {key:sort,dir:-first} : null;
      render();
    } else if (toggle) {
      if (X.layout.open(toggle)) X.layout.collapse(toggle); else X.layout.expand(toggle);
    } else if (level) {
      const depth = Math.max(1,...cache[scope()].rows.map(r=>r.depth));
      X.layout.setDepth({none:1, all:Infinity, less:Math.max(1,depth-1), more:depth+1}[level]);
    }
    const attr = sort ? 'sort' : toggle ? 'toggle' : 'level';
    region.querySelector(`[data-${attr}="${CSS.escape(button.dataset[attr])}"]`)?.focus({preventScroll:true});
  });
  X.on('layout',()=>{cache=null;});
  X.phaseTable = {render,request};
})();
