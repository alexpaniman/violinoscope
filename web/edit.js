// Tree edits: name selectors, hidden configured nodes, grouping and movement.
(function () {
  'use strict';
  const X = window.TX,
    { $, esc, clamp } = X;
  let menu,
    bar,
    hideBtn,
    controls,
    ghost,
    under = null,
    query = '',
    ticked,
    rows = [],
    mode = 'spans',
    at = null;
  const expanded = new Set(), spanPicks = new Set(), hiddenPicks = new Set();
  let graphZoom=1, spanView='spans', graphBars=[];
  let highlightedPaths = new Set();
  let hoveredRoute = null, selectable = [], pickerSide = null;
  X.picked = new Set();
  const safely = (fn) => {
    try {
      return fn();
    } catch (error) {
      X.toast(error.message);
    }
  };
  function init() {
    menu = $('v-add');
    bar = $('v-merge');
    hideBtn = $('v-hide');
    controls = document.createElement('div');
    controls.className = 'tree-actions';
    controls.id = 'v-actions';
    controls.hidden = true;
    hideBtn.replaceWith(controls);
    controls.appendChild(hideBtn);
    hideBtn.hidden = false;
    controls.insertAdjacentHTML(
      'afterbegin',
      `<button type="button" class="quiet-btn" data-hide-node title="Hide, keeping its share" aria-label="Hide violin">${X.visibilityIcon(true)}</button>`,
    );
    ghost = document.createElement('div');
    ghost.className = 'lift-ghost';
    ghost.hidden = true;
    $('violins').appendChild(ghost);
    let pan=null, pinch=null, suppressClick=false;
    const contacts=new Map();
    function touchPair() {
      const [a,b]=contacts.values();
      return {x:(a.x+b.x)/2,distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
    }
    menu.addEventListener('wheel',e=>{
      if (mode!=='flame' || !e.target.closest('.add-rows') || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const delta=e.deltaY*(e.deltaMode===1 ? 16 : e.deltaMode===2 ? menu.clientHeight : 1);
      zoomGraph(graphZoom*Math.exp(-clamp(delta,-300,300)*.008),e.clientX);
    },{passive:false});
    menu.addEventListener('pointerdown',e=>{
      suppressClick=false;
      if (mode!=='flame' || e.button!==0 || !e.target.closest('.picker-plot')) return;
      const list=menu.querySelector('.add-list');
      if (e.pointerType==='touch') {
        contacts.set(e.pointerId,{x:e.clientX,y:e.clientY});
        if (contacts.size===2) {
          const {x,distance}=touchPair();
          pinch={zoom:graphZoom,distance,at:(list.scrollLeft+x-list.getBoundingClientRect().left)/graphZoom};
          for (const id of contacts.keys()) list.setPointerCapture(id);
          pan=null;return;
        }
      }
      pan={id:e.pointerId,x:e.clientX,y:e.clientY,left:list.scrollLeft,top:list.scrollTop,list,moved:false};
    });
    menu.addEventListener('pointermove',e=>{
      if (contacts.has(e.pointerId)) contacts.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if (pinch && contacts.size===2) {
        const {x,distance}=touchPair(),list=menu.querySelector('.add-list');
        zoomGraph(pinch.zoom*distance/pinch.distance,x);
        list.scrollLeft=pinch.at*graphZoom-x+list.getBoundingClientRect().left;
        return;
      }
      if (e.pointerId!==pan?.id) return;
      if (!pan.moved && Math.hypot(e.clientX-pan.x,e.clientY-pan.y)<5) return;
      pan.moved=true;
      pan.list.setPointerCapture(e.pointerId);
      pan.list.scrollTo(pan.left+pan.x-e.clientX,pan.top+pan.y-e.clientY);
    });
    const finishPan=e=>{
      contacts.delete(e.pointerId);
      if (pinch) {pinch=null;pan=null;suppressClick=true;return;}
      if (e.pointerId!==pan?.id) return;
      suppressClick=pan.moved;
      pan=null;
    };
    menu.addEventListener('pointerup',finishPan);
    menu.addEventListener('pointercancel',finishPan);
    menu.addEventListener('click',e=>{
      if (suppressClick && e.detail) {suppressClick=false;e.stopImmediatePropagation();e.preventDefault();}
    },true);
    menu.addEventListener('keydown',e=>{
      if (mode!=='flame' || !e.target.closest('.picker-slab,.picker-zoom')) return;
      const frame=e.target.closest('[data-slab]');
      if (frame && e.key.toLowerCase()==='f') {e.preventDefault();fitSlab(frame);return;}
      const factor={'+':2,'=':2,'-':.5,'0':0}[e.key];
      if (factor===undefined) return;
      e.preventDefault();
      const route=e.target.closest('[data-slab]')?.dataset.route;
      zoomGraph(factor ? graphZoom*factor : 1);
      if (route) menu.querySelector('[data-slab][data-route="'+route+'"]')?.focus({preventScroll:true});
    });
    menu.oninput = (e) => {
      if (e.target.matches('[data-filter]')) {
        query = e.target.value;
        renderList();
      }
    };
    menu.onpointerover = menu.onfocusin = (e) => {
      const row=e.target.closest('[data-route]');
      if(row && !pan?.moved) showPreview(Number(row.dataset.route));
    };
    menu.onchange = (e) => {
      if (e.target.matches('[data-all]')) {
        for (const id of selectable) {
          if (e.target.checked) ticked.add(id);
          else ticked.delete(id);
        }
        syncSelection();
        return;
      }
      const box = e.target.closest('[data-id]');
      if (box) {
        const id=mode==='hidden' ? box.dataset.id : Number(box.closest('[data-route]').dataset.route);
        if (box.checked) ticked.add(id); else ticked.delete(id);
        syncSelection();
      }
    };
    menu.onclick = (e) => {
      const zoom=e.target.closest('[data-graph-zoom]');
      if (zoom) {
        const factor=Number(zoom.dataset.graphZoom);
        zoomGraph(factor ? graphZoom*factor : 1);
        return;
      }
      const slab=e.target.closest('[data-slab]');
      if (slab && e.altKey) {fitSlab(slab);return;}
      if (slab && slab.getAttribute('aria-disabled')!=='true') {
        const route=Number(slab.dataset.route);
        if (ticked.has(route)) ticked.delete(route); else ticked.add(route);
        syncSelection();
        return;
      }
      const side=e.target.closest('[data-picker-side]');
      if(side) {
        pickerSide=side.dataset.pickerSide;
        renderList();
        return;
      }
      const branch=e.target.closest('[data-branch]');
      if(branch) {
        const route=Number(branch.dataset.branch);
        if(expanded.has(route))expanded.delete(route);else expanded.add(route);
        renderList(false);
        menu.querySelector('[data-branch="'+route+'"]')?.focus({preventScroll:true});
        return;
      }
      const tab = e.target.closest('[data-mode]');
      if (tab) {
        mode = tab.dataset.mode;
        ticked=mode==='hidden' ? hiddenPicks : spanPicks;
        if (mode!=='hidden') spanView=mode;
        renderHead();
        renderList();
        menu.querySelector('[data-mode="'+mode+'"]')?.focus({preventScroll:true});
        return;
      }
      const action = e.target.closest('[data-do]')?.dataset.do;
      if (action==='add' || action==='one') safely(()=>{
        if (mode==='hidden') X.layout.add([...ticked],under);
        else X.layout.addRoutes(under,ticked,action==='one');
        closeAdd();
      });
    };
    menu.onkeydown = (e) => {
      if (e.key === 'Escape') {
        closeAdd();
        e.stopPropagation();
      }
    };
    controls.onclick = (e) => {
      if (!e.target.closest('button')) return;
      const id = hideBtn.dataset.id;
      showHide(null, true);
      safely(() => (e.target.closest('[data-hide-node]') ? X.layout.hide(id) : X.layout.remove([id])));
    };
    bar.onclick = (e) => {
      const action = e.target.closest('[data-do]')?.dataset.do;
      if (action === 'merge')
        safely(() => {
          X.layout.merge([...X.picked], bar.querySelector('[data-name]').value);
          clearPicked();
        });
      else if (action === 'earlier' || action === 'later') {
        const to = siblingStep(action);
        if (to) {
          safely(() => X.layout.dropSelection(X.picked,to.parent,to.before));
          const next = bar.querySelector(`[data-do="${action}"]:enabled`) || bar.querySelector('[data-do]:enabled');
          next?.focus();
        }
      } else if (action === 'remove') removePicked();
      else if (action === 'cancel') clearPicked();
    };
    X.on('layout', () => {
      if (!menu.hidden) renderList();
      controls.hidden = true;
      for (const id of [...X.picked]) if (!X.layout.shown(id)) X.picked.delete(id);
      syncBar();
    });
  }
  function openAdd(id, rect, what, ancestors = null) {
    delete menu.dataset.ancestors;
    if (ancestors) menu.dataset.ancestors = JSON.stringify(ancestors);
    under = id===X.ROOT ? X.layout.rootKey() : id;
    query = '';
    spanPicks.clear(); hiddenPicks.clear();
    graphZoom=1;
    expanded.clear();
    pickerSide='left';
    hoveredRoute=null;
    mode = what === 'hidden' ? 'hidden' : spanView;
    ticked = mode==='hidden' ? hiddenPicks : spanPicks;
    menu.innerHTML =
      '<div class="add-head"></div><div class="add-list"><div class="add-columns"></div><div class="add-rows"></div></div><div class="add-foot"></div>';
    const stage = $('stage').getBoundingClientRect(),
      below = stage.bottom - rect.bottom - 18,
      above = rect.top - stage.top - 18;
    at = { rect, stage, up: below < 320 && above > below };
    menu.style.height = `${Math.round(Math.min(440, Math.max(180, at.up ? above : below)))}px`;
    menu.hidden = false;
    renderHead();
    renderList();
    menu.querySelector('[data-filter]').focus({ preventScroll: true });
  }
  function openHidden(ids, rect) {
    closeAdd();
    if (ids.length === 1) { X.layout.unskip(ids[0]); return; }
    if (ids.length) openAdd(X.layout.modelParent(ids[0]), rect, 'hidden', ids);
  }
  function placeAdd() {
    if (!at || menu.hidden) return;
    const { rect, stage } = at,
      w = menu.offsetWidth,
      h = menu.offsetHeight;
    const left = clamp(rect.left - stage.left - 20, 12, Math.max(12, stage.width - w - 12)),
      top = clamp(
        at.up ? rect.top - stage.top - 6 - h : rect.bottom - stage.top + 6,
        12,
        Math.max(12, stage.height - h - 12),
      );
    menu.style.transform = `translate(${Math.round(left)}px,${Math.round(top)}px)`;
  }
  function renderHead() {
    const modes=menu.dataset.ancestors ? '' : `<div class="seg add-mode" role="group" aria-label="Picker view"><button type="button" data-mode="spans" aria-pressed="${mode === 'spans'}">Tree</button><button type="button" data-mode="flame" aria-pressed="${mode === 'flame'}">Flame graph</button><button type="button" data-mode="hidden" aria-pressed="${mode === 'hidden'}">Hidden</button></div>`;
    const sides=['left','right'].map(side=>`<button type="button" data-picker-side="${side}">${X.glyph(side,X.T[side])}<span></span></button>`).join('');
    menu.querySelector('.add-head').innerHTML = modes+
      '<div class="seg picker-sides" role="group" aria-label="Browse call paths" hidden>'+sides+'</div>'+
      `<input data-filter type="search" autocomplete="off" spellcheck="false" placeholder="${menu.dataset.ancestors ? 'Find hidden parents' : 'Find in ' + esc(X.layout.label(under))}" aria-label="${mode === 'hidden' ? 'Find hidden items' : 'Find a span'}" value="${esc(query)}">`;
  }
  function syncPickerSide() {
    const names={left:X.sideNames('left'),right:X.sideNames('right')};
    if(!names[pickerSide]) pickerSide=names.left ? 'left' : names.right ? 'right' : null;
    const group=menu.querySelector('.picker-sides');
    group.hidden=mode==='hidden' || !names.left || !names.right;
    if(!group.hidden) for(const button of group.children) {
      const side=button.dataset.pickerSide, label=names[side];
      button.setAttribute('aria-pressed',side===pickerSide);
      button.title=(side==='left' ? 'Left' : 'Right')+' · '+label;
      button.setAttribute('aria-label',button.title);
      button.querySelector('span').textContent=label;
    }
  }
  function closeAdd() {
    if (menu.hidden) return false;
    menu.hidden = true;
    highlight([]);
    delete menu.dataset.ancestors;
    under = null;
    rows=[]; graphBars=[];
    return true;
  }
  function treeRows(roots,allDepths=false) {
    const needle=query.trim().toLowerCase(), matches=new Set();
    function match(row) {
      let include=row.label.toLowerCase().includes(needle);
      for(const child of row.children)if(match(child))include=true;
      if(include)matches.add(row.route);
      return include;
    }
    if(needle)roots.forEach(match);
    const out=[];
    function visit(row,depth) {
      if(needle && !matches.has(row.route))return;
      const open=!!needle || expanded.has(row.route);
      // A selector already present in an overlapping group can be ambiguous at
      // this level, including on routes where a different occurrence owns it.
      const conflict=row.pick && row.configuredName ? X.layout.author.preview(under,row.name).error : null;
      const pick=conflict ? null : row.pick;
      const id=(!needle || row.label.toLowerCase().includes(needle)) ? pick : null;
      out.push({...row,pick,id,conflict,open,depth});
      if(open || allDepths)for(const child of row.children)visit(child,depth+1);
    }
    roots.forEach(row=>visit(row,0));
    return out;
  }
  function sideHeads() {
    return ['left','right'].map(side=>'<span>'+X.glyph(side,X.T[side],side+' · '+(X.sideNames(side)||'No dataset'))+'</span>').join('');
  }
  function cells(values) {
    return [0,1].map(i=>'<span class="pct">'+(Number.isFinite(values?.[i]) ?
      X.phaseStats.format(values[i],X.S.mode) : '—')+'</span>').join('');
  }
  function highlight(ids, returns=false) {
    const cols=X.violins.G?.p.cols || [], owners=new Set(ids), ancestors=new Set();
    for(const owner of owners)
      for(let p=X.layout.modelParent(owner);p && p!==X.ROOT2;p=X.layout.modelParent(p)) ancestors.add(p);
    for(const el of $('violins').querySelectorAll('.hit[data-col]')) {
      const col=cols[Number(el.dataset.col)], id=col?.root ? X.layout.rootKey() : col?.id;
      const mark=el.querySelector('.transfer-direction');
      const direction=owners.has(id) ? (returns ? '←' : '→') : ancestors.has(id) ? '↳' : '';
      if (mark && mark.textContent!==direction) mark.textContent=direction;
    }
  }
  function transferTable(preview, heading, moves=preview.transfers) {
    if(!moves.length)return '';
    const retained=moves===preview.retained;
    const body=moves.map(m=>{
      const names=[m.label];
      for(let p=X.layout.modelParent(m.owner);p && p!==X.layout.rootKey() && p!==X.ROOT2;p=X.layout.modelParent(p))
        names.unshift(X.layout.label(p));
      const path=names.map(esc).join(' <span aria-hidden="true">›</span> ');
      const values=preview.display(X.S.mode,X.S.stat,retained?'retained':'transfer',m.owner);
      const direction=retained ? path : preview.removing ? '→ '+path : path+' →';
      const endpoints=retained ? m.label : preview.removing ? preview.phase+' → '+m.label : m.label+' → '+preview.phase;
      return '<div class="transfer-row"><span title="'+esc(endpoints)+'">'+direction+'</span>'+cells(values)+'</div>';
    }).join('');
    return '<div class="transfer-row"><span>'+esc(heading)+'</span>'+sideHeads()+'</div>'+body;
  }
  function showPreview(route) {
    if(hoveredRoute===route)return;
    hoveredRoute=route;
    highlightedPaths.clear();
    const row=rows.find(r=>r.route===route);
    highlight([]);
    menu.querySelectorAll('.path-match').forEach(el=>el.classList.remove('path-match'));
    if(!row?.pick && !row?.addedId)return;
    const existing=!row.pick && row.addedId;
    if (existing===X.layout.rootKey()) return;
    const p=existing ? X.layout.author.preview(X.layout.modelParent(existing),existing,true) : X.layout.author.preview(under,row.name);
    if(p.error)return;
    highlightedPaths=new Set(p.routes);
    for(const el of menu.querySelectorAll('[data-route]'))
      el.classList.toggle('path-match',highlightedPaths.has(Number(el.dataset.route)));
    const transfers=pickerSide ? p.transfers.filter(m=>m.ms[pickerSide==='left' ? 0 : 1]>0) : p.transfers;
    highlight(transfers.map(m=>m.owner),!!existing);
  }
  function renderList(reset=true) {
    if(menu.hidden || under===null)return;
    if (under!==X.ROOT2 && under!==X.layout.rootKey() && !X.layout.modelParent(under)) {closeAdd();return;}
    const list=menu.querySelector('.add-list');
    if(reset){list.scrollTop=0;list.scrollLeft=0;}
    hoveredRoute=null;
    highlightedPaths.clear();
    highlight([]);
    const head=menu.querySelector('.add-columns');
    head.hidden=mode!=='spans';
    syncPickerSide();
    menu.classList.toggle('picker-values',mode==='spans' && !!pickerSide);
    const side=pickerSide==='right' ? 1 : 0;
    if(mode!=='hidden') {
      const author=X.layout.author, roots=author.forest(under,side);
      rows=treeRows(roots,mode==='flame');
      if (mode==='flame') graphBars=X.pickerFlame(roots,side,author,under);
      const unit={ms:'time', share:'share of unit', parent:'share of parent'}[X.S.mode];
      head.innerHTML=pickerSide ? '<span>'+esc(X.S.stat[0].toUpperCase()+X.S.stat.slice(1)+' '+unit)+'</span>'+
        '<div class="picker-pair"><span title="Recorded time on this call path inside the selected parent">In parent</span>'+
        '<span title="Time for this span name if added on its own">In violin</span></div>' : '';
      head.hidden=!pickerSide;
      if (mode==='flame') {
        head.hidden=false;
        head.innerHTML='<span class="picker-key" title="Phase colors show assigned time. Pinch or Ctrl+wheel to zoom. Drag to pan. Alt-click a span or press F to fit it.">Phase coverage</span>'+
          '<div class="picker-zoom">'+[.5,0,2].map(factor=>{
            const label=factor===2 ? 'Zoom in' : factor===0 ? 'Fit graph' : 'Zoom out';
            return `<button type="button" class="quiet-btn small" data-graph-zoom="${factor}" aria-label="${label}" title="${label}"${(factor===2 ? graphZoom>=256 : graphZoom<=1) ? ' disabled' : ''}>${X.icon(factor===2?'plus':factor===0?'maximize-2':'minus',13)}</button>`;
          }).join('')+'</div>';
      }
    } else rows=X.layout.hiddenCandidates(under,query);
    if(mode==='hidden' && menu.dataset.ancestors)
      rows=JSON.parse(menu.dataset.ancestors).filter(id=>X.layout.label(id).toLowerCase().includes(query.toLowerCase())).map(id=>({id,label:X.layout.label(id)}));
    menu.classList.toggle('picker-graph',mode==='flame');
    menu.style.setProperty('--picker-side',pickerSide==='right' ? 'var(--right)' : 'var(--left)');
    list.onscroll=mode==='flame' ? null : renderRows;
    if (mode==='flame') renderGraph(list);
    else {
      selectable=rows.filter(r=>r.id).map(r=>mode==='hidden' ? r.id : r.route);
      renderRows();
    }
    syncSelection();
  }
  function renderRows() {
    const list=menu.querySelector('.add-list'), height=28;
    const headHeight=menu.querySelector('.add-columns').offsetHeight;
    const start=Math.max(0,Math.floor((list.scrollTop-headHeight)/height)-5);
    const end=Math.min(rows.length,start+Math.ceil((list.clientHeight||320)/height)+12);
    const spacer=n=>'<div style="height:'+n*height+'px"></div>';
    const check=(id,key)=>id?'<input type="checkbox" data-id="'+esc(id)+'"'+(ticked.has(key)?' checked':'')+'>':'<span></span>';
    const author=mode==='spans' ? X.layout.author : null;
    function treeRow(r) {
      const preview=r.pick ? author.preview(under,r.name) : null;
      const {mode,stat}=X.S;
      const current=!r.pick && r.addedId;
      const violin=current ? author.current(X.layout.parentOf(current) ?? X.ROOT2,current,mode,stat) : preview?.display?.(mode,stat);
      const recorded=author.recorded(under,r,mode,stat);
      const fold=r.children.length ? '<button type="button" class="quiet-btn" data-branch="'+r.route+'" aria-expanded="'+r.open+
        '" aria-label="'+esc((r.open?'Collapse ':'Expand ')+r.label)+'">'+X.icon(r.open?'chevron-down':'chevron-right',12)+'</button>':'<span></span>';
      const pick=r.id;
      const added=r.addedId ? '<small class="picker-added" title="'+esc('Already added under '+
        X.layout.label(X.layout.modelParent(r.addedId) || under))+'">'+(current ? 'Added' : 'In layout')+'</small>' : '';
      const box=current ? '<input type="checkbox" checked disabled aria-label="'+
        esc(r.label+' already added')+'">' : check(pick,r.route);
      const value=v=>Number.isFinite(v) ? X.phaseStats.format(v,mode) : '—';
      const i=pickerSide==='right' ? 1 : 0;
      const pair=pickerSide ? '<div class="picker-pair"><span class="pct">'+value(recorded[i])+
        '</span><span class="pct">'+value(violin?.[i])+'</span></div>' : '';
      return '<div class="add-row tree-row'+(highlightedPaths.has(r.route)?' path-match':'')+'" data-route="'+r.route+'" style="--depth:'+r.depth+'">'+
        '<div class="picker-name">'+fold+'<label>'+box+'<span class="nm" title="'+esc(r.conflict || preview?.error || r.label)+'">'+esc(r.label)+
        '</span>'+added+'</label></div>'+pair+'</div>';
    }
    list.querySelector('.add-rows').innerHTML=rows.length? spacer(start)+
      rows.slice(start,end).map(r=>mode==='spans'?treeRow(r):
        '<label class="add-row">'+check(r.id,r.id)+'<span class="nm">'+esc(r.label)+'</span><span class="pct">'+(Number.isFinite(r.share)?X.fmtPct(r.share):'')+'</span></label>').join('')+
      spacer(rows.length-end) : '<p class="add-none">'+(query?'No matches':mode==='hidden'?'Nothing hidden here':'No further spans in this scope')+'</p>';
  }
  function fitSlab(slab) {
    const list=menu.querySelector('.add-list'), width=slab.offsetWidth, route=slab.dataset.route;
    if (!width) return;
    const center=(slab.offsetLeft+width/2)/graphZoom;
    zoomGraph(graphZoom*(list.clientWidth-10)/width);
    list.scrollLeft=center*graphZoom-list.clientWidth/2;
    menu.querySelector('[data-slab][data-route="'+route+'"]')?.focus({preventScroll:true});
  }
  function zoomGraph(value,clientX) {
    const list=menu.querySelector('.add-list');
    const anchor=clientX==null ? list.clientWidth/2 : clamp(clientX-list.getBoundingClientRect().left,0,list.clientWidth);
    const at=(list.scrollLeft+anchor)/graphZoom;
    graphZoom=clamp(value,1,256);
    renderGraph(list);
    list.scrollLeft=at*graphZoom-anchor;
    for (const button of menu.querySelectorAll('[data-graph-zoom]'))
      button.disabled=Number(button.dataset.graphZoom)===2 ? graphZoom>=256 : graphZoom<=1;
    syncSelection();
  }
  function renderGraph(list) {
    const byRoute=new Map(rows.map(r=>[r.route,r]));
    const needle=query.trim().toLowerCase();
    let lo=0, hi=1;
    if (needle) {
      lo=1; hi=0;
      for (const {row,x0,x1} of graphBars) if (byRoute.has(row.route) && row.label.toLowerCase().includes(needle)) {
        lo=Math.min(lo,x0); hi=Math.max(hi,x1);
      }
    }
    const plotWidth=Math.max(1,list.clientWidth-10)*graphZoom;
    let levels=0;
    const slabs=[], joins=[], previous=[];
    selectable=[];
    for (const {row,x0,x1,depth,paint,share,detail} of graphBars) {
      const r=byRoute.get(row.route);
      if (!r || x1<=lo || x0>=hi || hi<=lo) continue;
      const left=(x0-lo)/(hi-lo)*plotWidth, w=(x1-x0)/(hi-lo)*plotWidth;
      const start=Math.max(0,left), end=Math.min(plotWidth,left+w);
      if (end-start<1) continue;
      if (end-start>3 && previous[depth]===x0)
        joins.push('<i class="picker-join" style="left:'+start+'px;top:'+(depth*23)+'px"></i>');
      previous[depth]=end-start>3 ? x1 : null;
      if (r.id) selectable.push(r.route);
      levels=Math.max(levels,depth+1);
      const title=r.label+' · '+X.fmtPct(share)+' covered'+(detail?'\n'+detail:'')+(r.conflict?' · '+r.conflict:r.existingId?' · Already added':'');
      // Cropping a search result must also crop the band of coverage inside each frame.
      slabs.push(`<button type="button" class="picker-slab${end-start<24?' narrow':''}" data-slab data-route="${r.route}" aria-label="${esc(title)}" title="${esc(title)}"
        aria-disabled="${!r.id}" aria-pressed="${ticked.has(r.route)}" style="left:${start}px;top:${depth*23}px;width:${end-start}px;background:${paint};background-size:${w}px 100%;background-position:${left-start}px 0"><span>${esc(r.label)}</span></button>`);
    }
    list.querySelector('.add-rows').innerHTML=slabs.length
      ? '<div class="picker-plot" style="width:'+plotWidth+'px;height:'+levels*23+'px">'+slabs.join('')+joins.join('')+'</div>'
      : '<p class="add-none">'+(rows.length?'These paths have no visible duration. Use Tree to select them.':query?'No matches':'No further spans in this scope')+'</p>';
  }
  function syncSelection() {
    const foot=menu.querySelector('.add-foot');
    if (!foot.firstChild) foot.innerHTML='<label class="picker-all"><input type="checkbox" data-all>All shown</label>'+
      '<span class="add-count" aria-live="polite"></span><button type="button" class="text-btn small" data-do="one">Group</button>'+
      '<button type="button" class="text-btn small primary" data-do="add">Add</button>';
    for (const box of menu.querySelectorAll('[data-id]')) {
      const id=mode==='hidden' ? box.dataset.id : Number(box.closest('[data-route]').dataset.route);
      box.checked=ticked.has(id);
    }
    for (const slab of menu.querySelectorAll('[data-slab]'))
      slab.setAttribute('aria-pressed',String(ticked.has(Number(slab.dataset.route))));
    const all=foot.querySelector('[data-all]'), picked=selectable.filter(id=>ticked.has(id)).length;
    all.disabled=!selectable.length;
    all.checked=picked>0 && picked===selectable.length;
    all.indeterminate=picked>0 && !all.checked;
    foot.querySelector('.add-count').textContent=ticked.size ? ticked.size+' selected' : '';
    const add=foot.querySelector('[data-do=add]'), group=foot.querySelector('[data-do=one]');
    add.disabled=!ticked.size;
    add.textContent=mode==='hidden' ? 'Reveal' : 'Add';
    group.hidden=mode==='hidden';
    group.disabled=ticked.size<2;
    placeAdd();
  }
  function pick(id) {
    if (X.layout.isRest(id)) return;
    if (X.picked.has(id)) X.picked.delete(id);
    else X.picked.add(id);
    syncBar();
    X.violins.invalidate();
    X.render();
  }
  function siblingStep(direction) {
    const ids = X.layout.selectionRoots(X.picked), parent = X.layout.modelParent(ids[0]);
    if (ids.length < 2 || !ids.every(id => X.layout.modelParent(id) === parent)) return null;
    const order = X.layout.displayOrder(parent).filter(id => X.layout.shown(id));
    const at = direction === 'earlier' ? order.indexOf(ids[0])-1 : order.indexOf(ids.at(-1))+1;
    if (at < 0 || at >= order.length) return null;
    return {parent,before:order[direction === 'earlier' ? at : at+1] ?? null};
  }
  function syncBar() {
    const ids = [...X.picked];
    if (!ids.length) {
      bar.hidden = true;
      return;
    }
    const steps = ids.length < 2 ? '' : ['earlier','later'].map(action => {
      const label = 'Move selected phases ' + action;
      return `<button class="quiet-btn step-${action}" data-do="${action}" aria-label="${label}" title="${label}"${siblingStep(action) ? '' : ' disabled'}>${X.icon('chevron-right',14)}</button>`;
    }).join('');
    bar.innerHTML = `<span title="Drag a selected phase to move the selection">${ids.length} selected</span>${steps}<input data-name aria-label="Group name" value="${esc(X.layout.suggestName(ids))}"><button class="text-btn small" data-do="merge">Group</button><button class="text-btn small" data-do="remove">Delete</button><button class="quiet-btn" data-do="cancel" aria-label="Clear selection">×</button>`;
    bar.hidden = false;
  }
  function removePicked() {
    const ids = [...X.picked];
    safely(() => X.layout.remove(ids));
    clearPicked();
  }
  function clearPicked() {
    if (!X.picked.size) return false;
    X.picked.clear();
    syncBar();
    X.violins.invalidate();
    X.render();
    return true;
  }
  function showHide(at, force = false) {
    if (!at) {
      if (force || !controls.matches(':hover')) controls.hidden = true;
      return;
    }
    hideBtn.dataset.id = at.id;
    hideBtn.title = X.layout.lifts(at.id) ? 'Dissolve group; keep its base members' : 'Delete this subtree';
    hideBtn.setAttribute('aria-label', `Delete ${at.label}`);
    hideBtn.hidden = X.layout.isRest(at.id);
    controls.hidden = false;
    controls.style.transform = `translate(${Math.round(at.x - controls.offsetWidth / 2)}px,${Math.round(at.y - controls.offsetHeight)}px)`;
  }
  function showLift(name, px, py, onto, say) {
    if (name === null) {
      ghost.hidden = true;
      return;
    }
    ghost.innerHTML = `<b>${esc(name)}</b><span>${esc(say || 'Choose a destination')}</span>`;
    ghost.classList.toggle('off', onto === null && !say);
    ghost.style.transform = `translate(${Math.round(px + 14)}px,${Math.round(py + 12)}px)`;
    ghost.hidden = false;
  }
  function rename(id) {
    const at = X.violins.nameAt(id);
    if (!at) return;
    const input = document.createElement('input');
    input.className = 'name-edit';
    input.value = X.layout.label(id);
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', `New name for ${X.layout.label(id)}`);
    input.style.fontSize = `${at.size * at.z}px`;
    input.style.width = `${Math.round(Math.max(at.len + 48, 180) * at.z)}px`;
    input.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) rotate(${at.deg}deg) translate(-100%, -5px)`;
    let keep = true;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        input.blur();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        keep = false;
        input.blur();
      }
    });
    input.addEventListener('blur', () => {
      input.remove();
      if (keep && input.value.trim() !== X.layout.label(id)) X.layout.rename(id, input.value);
    });
    $('violins').appendChild(input);
    input.focus({ preventScroll: true });
    input.select();
  }

  X.edit = {
    init,
    openAdd,
    renderList,
    transferTable,
    highlight,
    openHidden,
    closeAdd,
    pick,
    clearPicked,
    removePicked,
    showHide,
    showLift,
    rename,
    get open() {
      return !!menu && !menu.hidden;
    },
  };
})();
