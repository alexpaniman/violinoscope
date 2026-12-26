// The spans table: over every compilation in view, like Perfetto's slice table; as a list, every
// span name with its self time, total time, count, and how many names call it and it calls; as a tree, the call
// paths merged as in the flame graph, sorted within each level; with a compilation selected, its own times beside
// them. Focused call trees feed the same flame-graph renderer as the full profile.
(function () {
  'use strict';
  const X = window.TX, S = X.S, data = X.data;
  const { $, esc } = X;
  const INDENT = 16;

  let root, body, lastKey = null;

  function init() {
    root = $('spans');
    body = $('spans-body');
    root.addEventListener('click', (e) => {
      const level = e.target.closest('[data-level]');
      if (level) { setLevel(level.dataset.level); return; }
      const twist = e.target.closest('[data-twist]');
      if (twist) { toggle(+twist.dataset.twist); return; }
      const th = e.target.closest('th[data-sort]');
      if (th) {
        const key = th.dataset.sort;
        S.sort = { key, dir: S.sort.key === key ? -S.sort.dir : (key === 'name' || key === 'part' ? 1 : -1) };
        root.scrollTop=0;
        lastKey = null;
        render();
        return;
      }
      // A row picks its name; in the tree, also the path it was picked on. Picked again, it lets go.
      const tr = e.target.closest('tr[data-name]');
      if (tr) {
        const path = tr.dataset.path || null, again = S.name === tr.dataset.name && S.namePath === path;
        pick(again ? null : tr.dataset.name, path);
        return;
      }
      // Anywhere else that does nothing of its own lets the name go; the graphs decide for themselves.
      if (e.target.closest('canvas, button, input, label')) return;
      if (S.name !== null) pick(null);
    });
    // Typing keeps the rows whose name has it; Escape clears it first.
    root.addEventListener('input', (e) => {
      if (!e.target.matches('[data-find]')) return;
      S.spansQuery=e.target.value;
      root.scrollTop=0;
      render();
    });
    let scrollFrame = 0;
    root.addEventListener('scroll',()=>{
      if (!scrollFrame) scrollFrame=requestAnimationFrame(()=>{scrollFrame=0;drawRows?.();});
    });
    root.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !e.target.matches('[data-find]') || !e.target.value) return;
      S.spansQuery = '';
      render();
      e.stopPropagation();
    });
  }

  // A name picked, or let go; its callers and callees go with it.
  function pick(name, path) {
    S.name = name;
    S.namePath = name === null ? null : path || null;
    lastKey = null;
    X.emit('name');
    if (S.view === 'spans') X.render();
  }

  // The selected unit's times alongside the full view. Match by actual
  // parents so identical names on other tracks stay independent.
  let treeCache = null, selected=null;
  function ownTimes(unit,tree) {
    if (unit===null) return null;
    if (selected?.unit===unit && selected.tree===tree && selected.version===X.layout.version) return selected.times;
    const times=new Map();
    if (tree) {
      for (const n of X.profile.tree(unit).nodes) if (n.depth>=0) times.set(n.path,{self:n.self,total:n.dur});
    } else {
      const u=X.layout.pathsOf(unit);
      for (let j=0;j<u.ids.length;j++) {
        const name=X.layout.path(u.ids[j]).name, m=times.get(name) || {self:0,total:0};
        m.self+=u.self[j]/1000; m.total+=u.dur[j]/1000;
        times.set(name,m);
      }
    }
    selected={unit,tree,version:X.layout.version,times};
    return times;
  }

  // Open or shut in the tree: as toggled, else open above the level set (two levels, at first).
  const isOpen = node => S.treeOpen.size && S.treeOpen.has(node.path) ? S.treeOpen.get(node.path) : node.depth < S.treeLevel;
  // Every node shut or open down to a level, as the waterfall's buttons do.
  function setLevel(how) {
    if (!treeCache) return;
    const deepest = treeCache.nodes.reduce((m, q) => Math.max(m, q.depth), 0), now = Math.min(S.treeLevel, deepest + 1);
    S.treeLevel = { none: 0, less: Math.max(0, now - 1), more: now + 1 > deepest ? Infinity : now + 1, all: Infinity }[how];
    S.treeOpen.clear();
    lastKey = null;
    render();
  }
  function toggle(k) {
    const node=treeCache?.nodes[k];
    if (!node) return;
    S.treeOpen.set(node.path,!isOpen(node));
    lastKey = null;
    render();
  }

  const VALUE = {
    name: (r) => r.name, part: (r) => (r.part >= 0 ? data.columns[r.part].label : '~'),
    self: (r) => r.self, total: (r) => r.total, n: (r) => r.n, callers: (r) => r.callers, callees: (r) => r.callees,
  };
  const compare = (key,mine) => {
    const field=key==='oneSelf' ? 'self' : 'total', dir=S.sort.dir;
    const f=VALUE[key] || (r=>mine.get(r.path ?? r.name)?.[field] ?? -1);
    return (a, b) => {
      const x = f(a), y = f(b);
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir || (a.name<b.name ? -1 : a.name>b.name ? 1 : 0);
    };
  };

  // The tree's rows in order, open nodes' children after them, each with which of its ancestors were last. Found: the
  // paths whose name has q and those above them, all open; the ones above only to show where they are.
  function treeRows(tree, cmp, q) {
    const { nodes, roots } = tree, out = [];
    // Parents precede children. Mark hits and propagate the descendant
    // bit once, even for chains deeper than the JavaScript call stack.
    const matches=q ? new Uint8Array(nodes.length) : null;
    if (q) for (let k=nodes.length-1;k>=0;k--) {
      const node=nodes[k];
      if (node.depth<0) continue;
      if (node.name.toLowerCase().includes(q)) matches[k]|=1;
      if (matches[k]) matches[node.parent]|=2;
    }
    const rowOf = (k) => {
      const nd = nodes[k];
      return { k, name: nd.name, part: nd.part, async: nd.async, path: nd.path, kids: nd.kids.size ?? nd.kids.length,
        open: q ? !!(matches[k]&2) : isOpen(nd), context: q ? !(matches[k]&1) : false,
        self: nd.self, total: nd.dur, n: nd.n, depth:nd.depth };
    };
    const pending=[];
    const push=(list,parent)=>{
      const rows=(q ? list.filter(k=>matches[k]) : list).map(rowOf).sort(cmp);
      for (let j=rows.length-1;j>=0;j--) {
        const r=rows[j];
        r.parent=parent;r.last=j===rows.length-1;
        pending.push(r);
      }
    };
    push([...nodes[0].kids.values(), ...roots.flatMap(k=>[...nodes[k].kids.values()])], null);
    while (pending.length) {
      const row=pending.pop();
      out.push(row);
      if (row.open && row.kids) push([...nodes[row.k].kids.values()],row);
    }
    return out;
  }
  // The tree's lines beside a row: through for each ancestor with more below it, and into the row itself; then the
  // arrow that opens or shuts it, but while finding, when the tree is open just to the paths found.
  function guide(r, T, finding, maxDepth) {
    // Keep the most recent branches and the toggle visible at any depth.
    const d = Math.min(maxDepth,r.depth), skip=r.depth-d;
    const w = d * INDENT + 14, h = 30, m = h / 2, open = r.kids && r.open;
    let p = '';
    for (let a=r.parent;a?.depth>skip;a=a.parent) if (!a.last) p += `M${(a.depth - skip - 1) * INDENT + 7.5} 0V${h}`;
    if (d > 0) {
      const x = (d - 1) * INDENT + 7.5;
      p += `M${x} 0V${r.last ? m : h}M${x} ${m}H${x + 6}`;
    }
    const arrow = !r.kids || finding ? '' : open ? `M${d * INDENT + 3} ${m - 2}l4 4l4 -4` : `M${d * INDENT + 5} ${m - 4}l4 4l-4 4`;
    return `<svg class="guide" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path d="${p}" stroke="${T.line}" fill="none"/>`
      + (arrow ? `<path d="${arrow}" fill="none" stroke="${T.muted}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>` : '') + '</svg>'
      + (r.kids && !finding ? `<button type="button" class="twist" data-twist="${r.k}" style="left:${d * INDENT}px" aria-label="${open ? 'Shut' : 'Open'}" aria-expanded="${open}"></button>` : '');
  }

  // Selecting a recording changes two columns, usually without changing
  // row order. Keep the sorted rows and widths independent of that selection.
  let tableCache=null;
  function tableData(tree,base,q,sortKey,mine) {
    const key=JSON.stringify([base,tree,q,sortKey,S.sort.dir,VALUE[sortKey]?null:S.sel,
      tree && S.treeLevel,tree && [...S.treeOpen]]);
    if (tableCache?.key===key) return tableCache;
    const cmp=compare(sortKey,mine);
    let rows,found=0;
    if (tree) {
      treeCache=X.profile.tree();
      rows=treeRows(treeCache,cmp,q);
    } else {
      const names=X.profile.names();
      found=names.length;
      rows=q ? names.filter(r=>r.name.toLowerCase().includes(q)) : names.slice();
    }
    const visible=tree && (q || S.treeLevel!==Infinity || S.treeOpen.size) ? new Set() : null;
    let maxSelf=1e-9, maxTotal=1e-9, nameWidth=220, matched=0;
    let n=0, callers=0, callees=0;
    for (const r of rows) {
      if (visible) visible.add(r.path);
      if (!r.context) matched++;
      maxSelf=Math.max(maxSelf,r.self);maxTotal=Math.max(maxTotal,r.total);
      n=Math.max(n,r.n);
      if (!tree) {callers=Math.max(callers,r.callers);callees=Math.max(callees,r.callees);}
      nameWidth=Math.max(nameWidth,Math.min(440,36+Math.min(400,r.name.length*7)+(tree?Math.min(r.depth,14)*12:0)));
    }
    const counts=(tree ? [n] : [n,callers,callees]).map(value=>Math.max(84,X.fmtInt(value).length*8+28));
    if (!tree) rows=X.rows.ordered(rows,cmp);
    return tableCache={key,rows,found,matched,visible,maxSelf,maxTotal,nameWidth,counts};
  }
  let drawRows = null;
  function* profileSteps() {
    if (!S.tableTree) return yield* X.profile.nameSteps();
    yield* X.profile.treeSteps();
    if (S.sel!==null) yield* X.profile.treeSteps(S.sel);
  }
  function render() {
    if (S.view !== 'spans' || X.profileLoader.busy) return;
    root.style.top = `${X.contentTop()}px`;
    // Line the search up with the full row of view/mode buttons, including when that row wraps.
    root.style.setProperty('--spans-find-width', `${$('controls').querySelector('.row').getBoundingClientRect().width}px`);
    const tree = S.tableTree, q = (S.spansQuery || '').trim().toLowerCase();
    // Narrow, the part's name goes: its colour stays beside the span's.
    const compact = root.clientWidth < (S.sel !== null ? 1260 : 980);
    const key = `${tree}|${X.viewKey()}|${S.sel}|${S.sort.key}|${S.sort.dir}|${S.name}|${S.namePath}|${X.T.scheme}|${compact}|${root.clientWidth}|${X.layout.version}|${X.chunksLoaded()}|${tree ? `${S.treeLevel}|${[...S.treeOpen].join()}` : ''}|${q}`;
    if (key === lastKey) return;
    lastKey = key;
    const scrollTop = root.scrollTop;
    const one = S.sel !== null, {units,groups,totalMs} = X.unitsInView(true), T = X.T;

    const mine=ownTimes(S.sel,tree);
    const sortKey=(!one && !VALUE[S.sort.key]) || (tree && ['callers','callees'].includes(S.sort.key)) ? 'self' : S.sort.key;
    const {rows,found,matched,visible,maxSelf,maxTotal,nameWidth,counts}=
      tableData(tree,`${X.viewKey()}|${X.layout.version}`,q,sortKey,mine);

    const marks = !tree && groups.size > 1;
    const th = (k, label, cls, title) => `<th data-sort="${k}" class="${cls || ''}${sortKey === k ? ' on' : ''}"${title ? ` title="${esc(title)}"` : ''} aria-sort="${sortKey === k ? (S.sort.dir > 0 ? 'ascending' : 'descending') : 'none'}">`
      + `${label}<span class="arrow">${sortKey === k ? (S.sort.dir > 0 ? '↑' : '↓') : ''}</span></th>`;
    const time = (v, max) => `<td class="num time" title="${X.fmtPct(totalMs ? v / totalMs : 0)} of ${esc(X.UNIT)} time"><span class="v">${X.fmtUs(v)}</span><span class="meter"><i style="width:${(v / max * 100).toFixed(1)}%"></i></span></td>`;
    // The groups a span is in, when it is not in all of them.
    const inView = data.groups.map((_, k) => k).filter((k) => groups.has(data.groups[k].id));
    const glyphs = (r) => (marks && r.groups.size < inView.length ? `<span class="marks" title="${esc(`Only in ${inView.filter((k) => r.groups.has(k)).map((k) => X.groupName(data.groups[k].id)).join(', ')}`)}">${inView.filter((k) => r.groups.has(k)).map((k) => {
      const g = data.groups[k].id, side = X.sideKey(g);
      return X.glyph(side === 'left' || side === 'right' ? side : 'marker', T[side], X.groupName(g));
    }).join('')}</span>` : '');
    const u1 = one ? data.units[S.sel] : null;
    let maxOneSelf=1e-9,maxOneTotal=1e-9;
    if (mine) for (const [k,v] of mine) {
      if (tree ? visible && !visible.has(k) : q && !k.toLowerCase().includes(q)) continue;
      maxOneSelf=Math.max(maxOneSelf,v.self); maxOneTotal=Math.max(maxOneTotal,v.total);
    }
    const oneTime = (v, max) => (v === null ? '<td class="num time mine"><span class="v">–</span><span class="meter"></span></td>'
      : `<td class="num time mine" title="${X.fmtPct(u1.ms ? v / u1.ms : 0)} of ${esc(u1.l)}"><span class="v">${X.fmtUs(v)}</span><span class="meter"><i style="width:${(v / max * 100).toFixed(1)}%"></i></span></td>`);
    const swatch = (r) => (r.async
      ? `<i class="async${r.mixed ? ' mixed' : ''}" style="--swatch:${r.part >= 0 ? T.cols[r.part] : T.line};border-color:var(--swatch)" title="${r.mixed ? `${X.fmtInt(r.flowN)} of ${X.fmtInt(r.n)} occurrences in separate logical flows` : 'In a separate logical flow'}"></i>`
      : `<i style="background:${r.part >= 0 ? T.cols[r.part] : T.unowned}"></i>`);
    // The selected unit's own name and time are in its chip already.
    const scope = `<input class="spans-find" data-find type="search" autocomplete="off" spellcheck="false" placeholder="Find a span" aria-label="Find a span" value="${esc(S.spansQuery || '')}">`
      + `<div class="spans-summary"><span title="${esc(`${X.fmtTotal(totalMs)} total ${X.UNIT} time`)}">${esc(X.nUnits(units.length))}</span>`
      + (q ? `<span class="found">${tree ? `${X.fmtInt(matched)} ${matched === 1 ? 'path' : 'paths'}` : `${X.fmtInt(matched)} of ${X.fmtInt(found)} names`}</span>` : '') + '</div>';
    // In the tree, the waterfall's buttons beside "Span": every node shut, a level less, a level more, every node open.
    const folds = '<span class="tl-folds" role="group" aria-label="Open or shut the tree">'+X.foldButtons()+'</span>';
    const head = (tree ? th('name', 'Span').replace('</th>', `${folds}</th>`) : th('name', 'Span'))
      + `${th('part', 'Counted in', '', 'The violin its own time counts toward')}${th('self', 'Self', 'num')}${th('total', 'Total', 'num')}`
      + th('n', X.meta.sampled_cpu ? 'Segments' : 'Count', 'num', X.meta.sampled_cpu ? 'Reconstructed stack segments, not invocation counts' : tree ? 'Spans on this path' : 'Spans of this name')
      + (tree ? '' : `${th('callers', 'Callers', 'num', 'How many span names call it')}${th('callees', 'Callees', 'num', 'How many span names it calls')}`)
      + (one ? `${th('oneSelf', `${esc(u1.l)} self`, 'num mine')}${th('oneTotal', `${esc(u1.l)} total`, 'num mine')}` : '');
    const narrow = root.clientWidth < 540;
    const widest = Math.ceil(X.textWidth(X.fmtUs(Math.max(maxSelf, maxTotal, maxOneSelf, maxOneTotal)), 12.5, 400));
    const timeWidth = narrow ? Math.max(74,widest+16) : Math.max(164,widest+108);
    const labelWidth = Math.min(nameWidth,Math.max(tree?150:136,root.clientWidth-32-timeWidth*(narrow?2:1)));
    const maxDepth = Math.floor((labelWidth-100)/INDENT);
    const widths = [...(compact ? [] : [180]), timeWidth, timeWidth, ...counts, ...(one ? [timeWidth,timeWidth] : [])];
    const cols = `<col style="width:${labelWidth}px">${widths.map(w => `<col style="width:${w}px">`).join('')}<col>`;
    const table = `<table class="spans-table${compact ? ' compact' : ''}${tree ? ' tree' : ''}" style="min-width:${labelWidth+widths.reduce((a,b)=>a+b,0)}px"><colgroup>${cols}</colgroup><thead><tr>${head}<th class="table-fill" aria-hidden="true"></th></tr></thead><tbody></tbody></table>`;
    const rowHtml = (r) => {
      const value=mine?.get(r.path ?? r.name);
      return `<tr data-name="${esc(r.name)}"${tree ? ` data-path="${esc(r.path)}"` : ''}${S.name !== r.name ? (r.context ? ' class="context"' : '')
        : !tree || !S.namePath || S.namePath === r.path ? ' class="here"' : ' class="on"'}>`
        + `<td class="name">${tree ? `<div class="cell">${guide(r, T, !!q, maxDepth)}` : ''}${swatch(r)}<span class="nm" title="${esc(r.name)}${r.part >= 0 ? ' · '+esc(data.columns[r.part].label) : ''}">${X.highlightMatch(r.name,q)}</span>${glyphs(r)}${tree ? '</div>' : ''}</td>`
        + `<td class="part"${(r.partList || []).length > 1 ? ` title="${esc(r.partList.map((p) => data.columns[p].label).join(', '))}"` : ''}>${esc((r.partList || (r.part >= 0 ? [r.part] : [])).map((p) => data.columns[p].label).join(', '))}</td>`
        + `${time(r.self, maxSelf)}${time(r.total, maxTotal)}<td class="num count">${X.fmtInt(r.n)}</td>`
        + (tree ? '' : `<td class="num count">${X.fmtInt(r.callers)}</td><td class="num count">${X.fmtInt(r.callees)}</td>`)
        + `${one ? oneTime(value?.self ?? null, maxOneSelf) + oneTime(value?.total ?? null, maxOneTotal) : ''}<td class="table-fill" aria-hidden="true"></td></tr>`;
    };
    // Typing in the filter goes on in the new one.
    const typing = document.activeElement && document.activeElement.matches('[data-find]') ? document.activeElement.selectionStart : null;
    body.innerHTML = `<div class="spans-wrap"><div class="spans-scope table-scope">${scope}</div>${table}`
      + (q && !rows.length ? `<p class="spans-none">No span is called anything with “${esc(S.spansQuery.trim())}” in it.</p>` : '') + '</div>';
    if (typing !== null) { const f = body.querySelector('[data-find]'); f.focus(); f.setSelectionRange(typing, typing); }
    root.scrollTop = scrollTop;
    const tbody=body.querySelector('tbody'), rowHeight=31, columns=(tree?6:8)+(one?2:0)-(compact?1:0);
    const header=body.querySelector('thead').offsetHeight;
    const offset=tbody.getBoundingClientRect().top-root.getBoundingClientRect().top+root.scrollTop-header;
    const rail=X.rows.rail(rows.length,rowHeight,root.clientHeight-header);
    let previous;
    drawRows=(position=root.scrollTop)=>{
      const {first,end,top,bottom}=rail.frame(position-offset,8);
      if(first===previous?.first && top===previous.top && end===previous.end)return;
      previous={first,end,top};
      const spacer=px=>px?`<tr aria-hidden="true" class="spans-spacer"><td colspan="${columns}" style="height:${px}px"></td></tr>`:'';
      tbody.innerHTML=spacer(top)+rows.slice(first,end).map(rowHtml).join('')+spacer(bottom);
      tbody.parentElement.setAttribute('aria-rowcount',rows.length+1);
      let row=first+2;
      for (const tr of tbody.querySelectorAll('tr[data-name]')) tr.setAttribute('aria-rowindex',row++);
    };
    drawRows(scrollTop);
    X.columnWidths.table(body.querySelector('table'),'spans');
    root.scrollTop=scrollTop;
  }

  let recording=X.layout;
  X.on('layout',()=>{
    treeCache=selected=tableCache=drawRows=null;
    if (recording!==X.layout) {
      recording=X.layout;
      S.treeOpen.clear();
      S.namePath=null;
    }
  });
  X.spans = { init, render, pick, profileSteps, invalidate() { lastKey = null; } };
})();
