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
    let scrollFrame = 0;
    root.addEventListener('scroll',()=>{
      if (!scrollFrame) scrollFrame=requestAnimationFrame(()=>{scrollFrame=0;drawRows?.();});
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
  let selected=null;
  function* ownTimes(unit,tree) {
    if (unit===null) return null;
    if (selected?.unit===unit && selected.tree===tree && selected.version===X.layout.version) return selected.times;
    const times=new Map();
    if (tree) {
      // Resolve just the selected unit's paths into the merged tree.
      // A visibility test then costs one byte lookup per selected row.
      const {nodes}=yield* X.profile.treeSteps(unit);
      const ids=new Uint32Array(nodes.length);
      for (let k=0;k<nodes.length;k++) {
        if (k && !(k&8191)) yield;
        const n=nodes[k];
        if (n.depth<0) {ids[k]=k;continue;}
        const kids=tree.nodes[ids[n.parent]].kids;
        ids[k]=Array.isArray(kids)?kids[0]:kids.get(n.name);
        times.set(n.path,{self:n.self,total:n.dur,id:ids[k]});
      }
    } else {
      const u=X.layout.pathsOf(unit);
      for (let j=0;j<u.ids.length;j++) {
        if (j && !(j&8191)) yield;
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
    if (!prepared?.tree) return;
    const {deepest}=prepared.tree, now=Math.min(S.treeLevel,deepest+1);
    S.treeLevel = { none: 0, less: Math.max(0, now - 1), more: now + 1 > deepest ? Infinity : now + 1, all: Infinity }[how];
    S.treeOpen.clear();
    lastKey = null;
    render();
  }
  function toggle(k) {
    const node=prepared?.tree?.nodes[k];
    if (!node) return;
    S.treeOpen.set(node.path,!isOpen(node));
    lastKey = null;
    render();
  }

  const VALUE = {
    name: (r) => r.name, part: (r) => (r.part >= 0 ? data.columns[r.part].label : '~'),
    self: (r) => r.self, total: (r) => r.total ?? r.dur, n: (r) => r.n, callers: (r) => r.callers, callees: (r) => r.callees,
  };
  const compare = (key,mine) => {
    const field=key==='oneSelf' ? 'self' : 'total', dir=S.sort.dir;
    const f=VALUE[key] || (r=>mine.get(r.path ?? r.name)?.[field] ?? -1);
    return (a, b) => {
      const x = f(a), y = f(b);
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir || (a.name<b.name ? -1 : a.name>b.name ? 1 : 0);
    };
  };

  // Keep the display order as node IDs. Even an all-matching search
  // materializes row objects only for the current scroll window.
  const HIT=1, OPEN=2, LAST=4, SHOWN=8;
  function* treeRows(tree,cmp,q) {
    const {nodes,roots}=tree, flags=new Uint8Array(nodes.length);
    // Parents precede children, so propagate context in one reverse pass.
    if (q) for (let k=nodes.length-1;k>=0;k--) {
      if (!(k&8191)) yield;
      const node=nodes[k];
      if (node.depth<0) continue;
      if (node.name.toLowerCase().includes(q)) flags[k]|=HIT;
      if (flags[k]) flags[node.parent]|=OPEN;
    }
    const ids=[], stack=[], order=(a,b)=>cmp(nodes[a],nodes[b]);
    let work=0;
    function* push(parents) {
      let children=[];
      for (const p of parents) for (const k of nodes[p].kids.values()) {
        if (!(++work&8191)) yield;
        if (!q || flags[k]) children.push(k);
      }
      if (!children.length) return;
      if (children.length>1) children=yield* X.rows.sortSteps(children,order);
      flags[children.at(-1)]|=LAST;
      for (let j=children.length-1;j>=0;j--) {
        if (!(++work&8191)) yield;
        stack.push(children[j]);
      }
    }
    yield* push([0,...roots]);
    while (stack.length) {
      if (!(++work&8191)) yield;
      const k=stack.pop(), n=nodes[k];
      flags[k]|=SHOWN;
      ids.push(k);
      if (!q && isOpen(n)) flags[k]|=OPEN;
      if (!(flags[k]&OPEN)) continue;
      if (n.kids.length===1) {
        const child=n.kids[0];
        flags[child]|=LAST;
        stack.push(child);
      } else if (n.kids.size) yield* push([k]);
    }
    function row(k) {
      const n=nodes[k];
      return {k,name:n.name,part:n.part,async:n.async,path:n.path,kids:n.kids.size ?? n.kids.length,
        self:n.self,total:n.dur,n:n.n,depth:n.depth,parent:n.parent,open:!!(flags[k]&OPEN),
        last:!!(flags[k]&LAST),context:q && !(flags[k]&HIT)};
    }
    return {ids,nodes,flags,length:ids.length,slice:(a,b)=>ids.slice(a,b).map(row)};
  }
  // The tree's lines beside a row: through for each ancestor with more below it, and into the row itself; then the
  // arrow that opens or shuts it, but while finding, when the tree is open just to the paths found.
  function guide(r, T, finding, maxDepth, {nodes,flags}) {
    // Keep the most recent branches and the toggle visible at any depth.
    const d = Math.min(maxDepth,r.depth);
    const w = d * INDENT + 14, h = 30, m = h / 2, open = r.kids && r.open;
    let p = '';
    for (let k=r.parent,depth=d-1;depth>0;depth--,k=nodes[k].parent)
      if (!(flags[k]&LAST)) p += `M${(depth-1) * INDENT + 7.5} 0V${h}`;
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
  let tableCache=null,prepared=null;
  function* tableData(tree,base,q,sortKey,mine) {
    const key=JSON.stringify([base,!!tree,q,sortKey,S.sort.dir,VALUE[sortKey]?null:S.sel,
      tree && S.treeLevel,tree && [...S.treeOpen]]);
    if (tableCache?.key===key) return tableCache;
    const cmp=compare(sortKey,mine);
    let rows;
    if (tree) {
      rows=yield* treeRows(tree,cmp,q);
    } else {
      const names=yield* X.profile.nameSteps();
      rows=[];
      for (let i=0;i<names.length;i++) {
        if (i && !(i&8191)) yield;
        if (!q || names[i].name.toLowerCase().includes(q)) rows.push(names[i]);
      }
    }
    let maxSelf=1e-9, maxTotal=1e-9, nameWidth=220, matched=0;
    let n=0, callers=0, callees=0;
    for (let i=0;i<rows.length;i++) {
      if (i && !(i&16383)) yield;
      const k=tree && rows.ids[i], r=tree ? tree.nodes[k] : rows[i];
      if (!tree || !q || (rows.flags[k]&HIT)) matched++;
      maxSelf=Math.max(maxSelf,r.self);maxTotal=Math.max(maxTotal,tree?r.dur:r.total);
      n=Math.max(n,r.n);
      if (!tree) {callers=Math.max(callers,r.callers);callees=Math.max(callees,r.callees);}
      nameWidth=Math.max(nameWidth,Math.min(440,36+Math.min(400,r.name.length*7)+(tree?Math.min(r.depth,14)*12:0)));
    }
    const counts=(tree ? [n] : [n,callers,callees]).map(value=>Math.max(84,X.fmtInt(value).length*8+28));
    if (!tree) rows=yield* X.rows.orderedSteps(rows,cmp,0,100);
    return tableCache={key,rows,matched,maxSelf,maxTotal,nameWidth,counts};
  }
  let drawRows = null;
  const sourceKey=()=>JSON.stringify([X.layout.version,X.viewKey(),S.tableTree,S.sel,S.sort.key,S.sort.dir,
    S.spansQuery.trim().toLowerCase(),S.tableTree && S.treeLevel,S.tableTree && [...S.treeOpen]]);
  function* profileSteps(key) {
    if (prepared?.key===key) return;
    const q=S.spansQuery.trim().toLowerCase();
    const tree=S.tableTree ? yield* X.profile.treeSteps() : null;
    const mine=yield* ownTimes(S.sel,tree);
    const sortKey=(S.sel===null && !VALUE[S.sort.key]) || (tree && ['callers','callees'].includes(S.sort.key)) ? 'self' : S.sort.key;
    const table=yield* tableData(tree,`${X.viewKey()}|${X.layout.version}`,q,sortKey,mine);
    let maxOneSelf=1e-9,maxOneTotal=1e-9,work=0;
    if (mine) for (const [k,v] of mine) {
      if (!(++work&8191)) yield;
      if (tree ? !(table.rows.flags[v.id]&SHOWN) : q && !k.toLowerCase().includes(q)) continue;
      maxOneSelf=Math.max(maxOneSelf,v.self); maxOneTotal=Math.max(maxOneTotal,v.total);
    }
    prepared={...table,key,tree,q,sortKey,mine,maxOneSelf,maxOneTotal};
  }
  function render() {
    if (S.view!=='spans') return;
    if (X.viewLoader.busy || prepared?.key!==sourceKey()) X.viewLoader.refresh();
    if (X.viewLoader.busy) return;
    root.style.top = `${X.contentTop()}px`;
    const {tree,q,sortKey,mine,maxOneSelf,maxOneTotal,rows,matched,maxSelf,maxTotal,nameWidth,counts}=prepared;
    // Narrow, the part's name goes: its colour stays beside the span's.
    const compact = root.clientWidth < (S.sel !== null ? 1260 : 980);
    const key=JSON.stringify([prepared.key,S.name,S.namePath,X.T.scheme,compact,root.clientWidth,root.clientHeight]);
    if (key === lastKey) {
      if (q) X.find.result('spans',matched);
      return;
    }
    lastKey = key;
    const scrollTop = root.scrollTop;
    const one = S.sel !== null, {units,groups,totalMs} = X.unitsInView(true), T = X.T;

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
    const oneTime = (v, max) => (v === null ? '<td class="num time mine"><span class="v">–</span><span class="meter"></span></td>'
      : `<td class="num time mine" title="${X.fmtPct(u1.ms ? v / u1.ms : 0)} of ${esc(u1.l)}"><span class="v">${X.fmtUs(v)}</span><span class="meter"><i style="width:${(v / max * 100).toFixed(1)}%"></i></span></td>`);
    const swatch = (r) => (r.async
      ? `<i class="async${r.mixed ? ' mixed' : ''}" style="--swatch:${r.part >= 0 ? T.cols[r.part] : T.line};border-color:var(--swatch)" title="${r.mixed ? `${X.fmtInt(r.flowN)} of ${X.fmtInt(r.n)} occurrences in separate logical flows` : 'In a separate logical flow'}"></i>`
      : `<i style="background:${r.part >= 0 ? T.cols[r.part] : T.unowned}"></i>`);
    // The selected unit's own name and time are in its chip already.
    $('spans-summary').textContent=X.nUnits(units.length);
    $('spans-summary').title=X.fmtTotal(totalMs)+' total '+X.UNIT+' time';
    X.find.result('spans',matched);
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
        + `<td class="name">${tree ? `<div class="cell">${guide(r, T, !!q, maxDepth,rows)}` : ''}${swatch(r)}<span class="nm" title="${esc(r.name)}${r.part >= 0 ? ' · '+esc(data.columns[r.part].label) : ''}">${X.highlightMatch(r.name,q)}</span>${glyphs(r)}${tree ? '</div>' : ''}</td>`
        + `<td class="part"${(r.partList || []).length > 1 ? ` title="${esc(r.partList.map((p) => data.columns[p].label).join(', '))}"` : ''}>${esc((r.partList || (r.part >= 0 ? [r.part] : [])).map((p) => data.columns[p].label).join(', '))}</td>`
        + `${time(r.self, maxSelf)}${time(r.total, maxTotal)}<td class="num count">${X.fmtInt(r.n)}</td>`
        + (tree ? '' : `<td class="num count">${X.fmtInt(r.callers)}</td><td class="num count">${X.fmtInt(r.callees)}</td>`)
        + `${one ? oneTime(value?.self ?? null, maxOneSelf) + oneTime(value?.total ?? null, maxOneTotal) : ''}<td class="table-fill" aria-hidden="true"></td></tr>`;
    };
    body.innerHTML = table + (q && !rows.length ? '<p class="spans-none">No matching spans</p>' : '');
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
    selected=prepared=tableCache=drawRows=null;
    if (recording!==X.layout) {
      recording=X.layout;
      S.treeOpen.clear();
      S.namePath=null;
    }
  });
  X.spans = { init, render, pick, profileSteps, sourceKey, invalidate() { lastKey = null; } };
})();
