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
    ticked = new Set(),
    rows = [],
    mode = 'spans',
    at = null;
  const expanded = new Set();
  let highlightedPaths = new Set();
  let hoveredRoute = null, selectable = [];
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
    menu.oninput = (e) => {
      if (e.target.matches('[data-filter]')) {
        query = e.target.value;
        renderList();
      }
    };
    menu.onpointerover = menu.onfocusin = (e) => {
      const row=e.target.closest('[data-route]');
      if(row) showPreview(Number(row.dataset.route));
    };
    menu.onchange = (e) => {
      if (e.target.matches('[data-all]')) {
        for (const id of selectable) {
          if (!e.target.checked) ticked.delete(id);
          else if (mode==='hidden' || !X.layout.author.preview(under,window.ViolinTree.picked(id)).error) ticked.add(id);
        }
        renderList();
        return;
      }
      const box = e.target.closest('[data-id]');
      if (box) {
        if (box.checked) ticked.add(box.dataset.id);
        else ticked.delete(box.dataset.id);
        for (const input of menu.querySelectorAll('[data-id]')) input.checked=ticked.has(input.dataset.id);
        const all=menu.querySelector('[data-all]');
        if(all) all.checked=selectable.length>0 && selectable.every(id=>ticked.has(id));
        renderFoot();
      }
    };
    menu.onclick = (e) => {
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
        ticked.clear();
        renderHead();
        renderList();
        return;
      }
      const action = e.target.closest('[data-do]')?.dataset.do;
      if (!action) return;
      const ids = [...ticked],
        parent = under;
      if (action === 'add')
        safely(() => {
          X.layout.add(ids, parent);
          closeAdd();
        });
      if (action === 'one')
        safely(() => {
          X.layout.addGroup(ids, parent, menu.querySelector('[data-name]')?.value || X.layout.suggestName(ids));
          closeAdd();
        });
    };
    menu.onkeydown = (e) => {
      if (e.key === 'Escape') {
        closeAdd();
        e.stopPropagation();
      }
      if (e.key === 'Enter' && e.target.matches('[data-name]')) {
        menu.querySelector('[data-do="one"]').click();
        e.preventDefault();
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
      else if (action === 'remove') removePicked();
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
    ticked.clear();
    expanded.clear();
    hoveredRoute=null;
    mode = what === 'hidden' ? 'hidden' : 'spans';
    menu.innerHTML =
      '<div class="add-head"></div><div class="add-columns"></div><div class="add-list"></div><div class="add-preview" hidden></div><div class="add-foot"></div>';
    const stage = $('stage').getBoundingClientRect(),
      below = stage.bottom - rect.bottom - 18,
      above = rect.top - stage.top - 18;
    at = { rect, stage, up: below < 320 && above > below };
    menu.style.maxHeight = `${Math.round(Math.min(440, Math.max(180, at.up ? above : below)))}px`;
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
    menu.querySelector('.add-head').innerHTML =
      (menu.dataset.ancestors ? '' : `<div class="seg add-mode" role="group" aria-label="Add or reveal"><button type="button" data-mode="spans" aria-pressed="${mode === 'spans'}">Spans</button><button type="button" data-mode="hidden" aria-pressed="${mode === 'hidden'}">Hidden</button></div>`) + `<input data-filter type="search" autocomplete="off" spellcheck="false" placeholder="${menu.dataset.ancestors ? 'Find hidden parents' : 'Find in ' + esc(X.layout.label(under))}" aria-label="${mode === 'hidden' ? 'Find hidden items' : 'Find a span'}" value="${esc(query)}">`;
  }
  function closeAdd() {
    if (menu.hidden) return false;
    menu.hidden = true;
    highlight([]);
    delete menu.dataset.ancestors;
    under = null;
    return true;
  }
  function treeRows(roots) {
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
      const id=(!needle || row.label.toLowerCase().includes(needle)) ? row.pick : null;
      out.push({...row,id,open,depth});
      if(open)for(const child of row.children)visit(child,depth+1);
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
    const row=rows.find(r=>r.route===route), box=menu.querySelector('.add-preview');
    box.hidden=true;
    highlight([]);
    menu.querySelectorAll('.path-match').forEach(el=>el.classList.remove('path-match'));
    if(!row?.pick && !row?.existingId)return;
    const p=X.layout.author.preview(under,row.existingId||row.name,!!row.existingId);
    if(p.error){box.textContent=p.error;box.hidden=false;return;}
    const matched=highlightedPaths=new Set(p.routes);
    for(const el of menu.querySelectorAll('[data-route]'))
      el.classList.toggle('path-match',matched.has(Number(el.dataset.route)));
    const paths=p.paths.length ? '<details><summary>'+p.paths.length+' matching '+(p.paths.length===1?'path':'paths')+'</summary>'+
      p.paths.map(path=>'<div>'+esc(path)+'</div>').join('')+'</details>' : '';
    box.innerHTML=transferTable(p,row.existingId?'Removing returns time to':'Takes time from')+
      transferTable(p,'Already owned by',p.retained)+paths;
    box.hidden=!box.innerHTML;
    highlight(p.transfers.map(m=>m.owner),!!row.existingId);
  }
  function renderList(reset=true) {
    if(menu.hidden || under===null)return;
    const list=menu.querySelector('.add-list');
    if(reset)list.scrollTop=0;
    hoveredRoute=null;
    highlightedPaths.clear();
    highlight([]);
    menu.querySelector('.add-preview').hidden=true;
    const head=menu.querySelector('.add-columns');
    head.hidden=mode!=='spans';
    if(mode==='spans') {
      rows=treeRows(X.layout.author.forest(under));
      const unit={ms:'time', share:'share of unit', parent:'share of parent'}[X.S.mode];
      head.innerHTML='<span>'+esc(X.S.stat[0].toUpperCase()+X.S.stat.slice(1)+' '+unit)+'</span>'+sideHeads();
    } else rows=X.layout.hiddenCandidates(under,query);
    if(mode==='hidden' && menu.dataset.ancestors)
      rows=JSON.parse(menu.dataset.ancestors).filter(id=>X.layout.label(id).toLowerCase().includes(query.toLowerCase())).map(id=>({id,label:X.layout.label(id)}));
    selectable=[...new Set(rows.map(r=>r.id).filter(Boolean))];
    list.onscroll=renderRows;
    renderRows();
    renderFoot();
  }
  function renderRows() {
    const list=menu.querySelector('.add-list'), height=28;
    const start=Math.max(0,Math.floor(list.scrollTop/height)-5);
    const end=Math.min(rows.length,start+Math.ceil((list.clientHeight||320)/height)+12);
    const spacer=n=>'<div style="height:'+n*height+'px"></div>';
    const check=id=>id?'<input type="checkbox" data-id="'+esc(id)+'"'+(ticked.has(id)?' checked':'')+'>':'<span></span>';
    function treeRow(r) {
      const preview=r.pick ? X.layout.author.preview(under,r.name) : null;
      const values=r.existingId ? X.layout.author.current(under,r.existingId,X.S.mode,X.S.stat) : preview?.display?.(X.S.mode,X.S.stat);
      const fold=r.children.length ? '<button type="button" class="quiet-btn" data-branch="'+r.route+'" aria-expanded="'+r.open+
        '" aria-label="'+esc((r.open?'Collapse ':'Expand ')+r.label)+'">'+X.icon(r.open?'chevron-down':'chevron-right',12)+'</button>':'<span></span>';
      const pick=preview?.error?null:r.id;
      const mark=preview?.counted || preview?.retained?.length ? '<span class="transfer-mark" aria-label="Moves time from another phase">↔</span>' : '';
      return '<div class="add-row tree-row'+(highlightedPaths.has(r.route)?' path-match':'')+'" data-route="'+r.route+'" style="--depth:'+r.depth+'">'+fold+
        '<label>'+check(pick)+'<span class="nm" title="'+esc(r.label)+'">'+esc(r.label)+'</span>'+mark+'</label>'+cells(values)+'</div>';
    }
    const all=selectable.length ? '<label class="add-row all"><input type="checkbox" data-all '+(selectable.length && selectable.every(id=>ticked.has(id))?'checked':'')+
      '><span class="nm">All shown</span><span class="pct">'+selectable.length+'</span></label>' : '';
    list.innerHTML=rows.length? all+spacer(start)+
      rows.slice(start,end).map(r=>mode==='spans'?treeRow(r):
        '<label class="add-row">'+check(r.id)+'<span class="nm">'+esc(r.label)+'</span><span class="pct">'+(Number.isFinite(r.share)?X.fmtPct(r.share):'')+'</span></label>').join('')+
      spacer(rows.length-end) : '<p class="add-none">'+(query?'No matches':mode==='hidden'?'Nothing hidden here':'No further spans in this scope')+'</p>';
  }
  function renderFoot() {
    const n = ticked.size;
    menu.querySelector('.add-foot').innerHTML =
      `<span class="add-count">${n ? `${n} selected` : ''}</span><button type="button" class="text-btn small primary" data-do="add"${n ? '' : ' disabled'}>${mode === 'hidden' ? 'Reveal' : 'Add'}</button>` +
      (mode === 'spans' && n > 1 ? '<button type="button" class="text-btn small" data-do="one">Group</button>' : '');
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
  function syncBar() {
    const ids = [...X.picked];
    if (!ids.length) {
      bar.hidden = true;
      return;
    }
    bar.innerHTML = `<span>${ids.length} selected</span><input data-name aria-label="Group name" value="${esc(X.layout.suggestName(ids))}"><button class="text-btn small" data-do="merge">Group</button><button class="text-btn small" data-do="remove">Delete</button><button class="quiet-btn" data-do="cancel" aria-label="Clear selection">×</button>`;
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
