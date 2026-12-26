// Measured phase values. A missing selector has no observation. A recorded zero counts.
(function () {
  'use strict';
  const X = window.TX, S = X.S, region = X.$('phase-overview');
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
  X.phaseStats = {samples, summarize, format};

  function groups() {
    const view = X.unitsInView(true), out = [];
    function add(key, name, units) {
      if (S.sel !== null) {
        const match = X.comparison.queryKey(S.sel);
        units = units.filter(i => match === null ? i === S.sel : X.comparison.queryKey(i) === match);
      }
      out.push({key, name, units, queries:X.comparison.byQuery(units)});
    }
    for (const side of ['left','right']) {
      const name = X.sideNames(side);
      if (name) add(side, name, view[side]);
    }
    for (const {id} of X.report.groups()) {
      if (['marker','leftOutlines','rightOutlines'].includes(S.side[id]))
        add('dataset:'+id, X.groupName(id), view.outlines.get(id) || view.markers.get(id) || []);
    }
    const left=out.find(g=>g.key==='left');
    if(left) for(const group of out) if(group!==left) group.comparison=X.comparison.align(left.queries,group.queries);
    return out;
  }
  // Each shared query has one vote. For totals, sum the per-query mean times:
  // duplicate samples on one side must not manufacture a speedup.
  function ratioOf(col, comparison) {
    const {independent,groups,pairs}=comparison;
    const sides=[[],[]], stat=S.stat==='median' ? 'median' : 'mean';
    for (const pair of independent ? groups : pairs) {
      if (!col.root && pair.some(side=>X.layout.includesDerived(col.id,side))) return {speed:NaN,derived:true};
      const v=pair.map(units=>samples(col,units,'ms',stat).value);
      if (!independent && !v.every(Number.isFinite)) continue;
      v.forEach((n,i)=>{if (Number.isFinite(n)) sides[i].push(n);});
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

  let search = '';
  let cachedKey, model, markup, order = null;
  function tableModel() {
    const key = JSON.stringify([X.layout.version, X.viewKey(), S.sel, S.mode, S.stat, !!search.trim()]);
    if (cachedKey === key) return model;
    const columns = groups(), left = columns.find(c => c.key === 'left');
    const shown = X.columnsFor();
    const phases = search.trim() ? [shown[0], ...X.layout.displayColumns(true).cols] : shown;
    const children = new Map(), rows = phases.map(col => {
      if (!col.root && col.base === undefined) col.times = X.layout.msOf(col.id);
      const id = col.root ? X.layout.rootKey() : col.id;
      const row = {col, id, depth:col.root ? 0 : col.depth ?? X.data.columns[col.base].depth, cells:new Map()};
      for (const group of columns) {
        const observed = samples(col, group.units, S.mode, S.stat);
        row.cells.set(group.key, {...observed, mark:continuity(id,group.units)});
        if (left && group !== left) row.cells.set('ratio:'+group.key, ratioOf(col,group.comparison));
      }
      if (!children.has(col.parent)) children.set(col.parent,[]);
      children.get(col.parent).push(row);
      return row;
    });
    cachedKey = key;
    return model = {columns, left, children, rows};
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
    const {columns, left, children, rows:allRows} = tableModel();
    const query = search.trim().toLowerCase(), visible = new Set();
    if (query) for (let i = allRows.length-1; i >= 0; i--) {
      const {col} = allRows[i];
      if (visible.has(col.id) || col.label.toLowerCase().includes(query)) {
        visible.add(col.id); visible.add(col.parent);
      }
    }
    if (!columns.length) { region.textContent = 'Select a dataset to see phases.'; return; }
    const headers = [], rows = [];
    const nameWidth=allRows.reduce((w,r)=>Math.max(w,Math.min(440,
      Math.ceil(X.textWidth(r.col.label,12.5,500))+r.depth*16+42)),180);
    const narrow=region.clientWidth<540;
    const widths=[Math.min(nameWidth,Math.max(148,Math.round(region.clientWidth*.44)))];
    const folds = `<span class="tl-folds" role="group" aria-label="Fold phases">${X.foldButtons()}</span>`;
    function header(key, name, title, cls, reference=false) {
      const dir = order?.key === key ? order.dir : 0;
      const icon = X.icon(dir > 0 ? 'chevron-up' : 'chevron-down',12);
      return `<th scope="col"${key.startsWith('ratio:') ? ' data-resize-with-previous' : ''} class="${cls}" aria-sort="${dir < 0 ? 'descending' : dir > 0 ? 'ascending' : 'none'}"><button type="button" data-sort="${X.esc(key)}" aria-label="${X.esc(title)}" title="${X.esc(title)}">${reference ? X.glyph('left',X.T.left,'Reference for speedup') : ''}${X.esc(name)}${icon}</button>${key==='phase' ? folds : ''}</th>`;
    }
    headers.push(header('phase','Phase','Sort phases by name','phase-name'));
    for (const group of columns) {
      const label=Math.ceil(X.textWidth(group.name,12,500));
      widths.push(narrow ? Math.max(92,Math.min(label+48,144)) : Math.max(120,label+78));
      if (left && group!==left) widths.push(92);
      headers.push(header(group.key,group.name,`Sort by ${S.stat} ${S.mode!=='ms'?'share':'time'} for ${group.name}${group===left ? ' (reference for speedup)' : ''}`,'num phase-group',group===left));
      if (left && group !== left) headers.push(header('ratio:'+group.key,'Speedup',`Speedup from ${left.name} to ${group.name}`,'num phase-ratio'));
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
          if (left && group !== left) {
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
    const filter = `<div class="spans-scope table-scope"><input class="spans-find" type="search" aria-label="Find a phase" placeholder="Find a phase" spellcheck="false" autocomplete="off" value="${X.esc(search)}"></div>`;
    if (!rows.length) rows.push(`<tr><td colspan="${headers.length+1}">No matching phases</td></tr>`);
    const cols=widths.map(w=>`<col style="width:${w}px">`).join('');
    const html = `${filter}<table class="spans-table phase-table" style="min-width:${widths.reduce((a,b)=>a+b,0)}px"><colgroup>${cols}<col></colgroup><thead><tr>${headers.join('')}<th class="table-fill" aria-hidden="true"></th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
    if (html !== markup || !region.firstElementChild) {
      const focused = region.contains(document.activeElement) && document.activeElement.matches('.spans-find');
      const caret = focused ? document.activeElement.selectionStart : 0;
      region.innerHTML = markup = html;
      X.columnWidths.table(region.querySelector('table'),'phases');
      if (focused) {
        const input = region.querySelector('.spans-find');
        input.focus({preventScroll:true}); input.setSelectionRange(caret,caret);
      }
    }
  }
  region.addEventListener('input', e => {
    if (e.target.matches('.spans-find')) { search = e.target.value; render(); }
  });
  region.addEventListener('keydown', e => {
    if (e.key==='Escape' && e.target.matches('.spans-find') && search) {
      e.stopPropagation(); e.preventDefault(); search=''; render();
    }
  });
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
      const depth = Math.max(1,...tableModel().rows.map(r=>r.depth));
      X.layout.setDepth({none:1, all:Infinity, less:Math.max(1,depth-1), more:depth+1}[level]);
    }
    const attr = sort ? 'sort' : toggle ? 'toggle' : 'level';
    region.querySelector(`[data-${attr}="${CSS.escape(button.dataset[attr])}"]`)?.focus({preventScroll:true});
  });
  X.phaseTable = {render};
})();
