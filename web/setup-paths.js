// Tree interaction. A label addresses every input at that path. A mark
// addresses exactly the recordings named by its heading.
(function () {
  'use strict';
  const X=window.TX, {$,S,esc,icon}=X, M=X.setupModel, table=X.setupTable;
  const box=$('setup-paths'), tools=$('setup-tools');
  const body=$('setup-rows'), headers=$('setup-headings'), group=$('setup-group'), detach=$('setup-detach');
  const status=$('setup-status'), highlight=$('setup-highlight');
  const folds={edits:new Map()}, searched={edits:new Map()};
  let changes,tree,config,list,selected,editing,drag,force,requested,individual=false;
  let suppress=false,needRefresh=false,matchIndex=-1,afterSearch;
  const search=X.tasks.latest(busy=>{
    body.inert=busy;
    box.setAttribute('aria-busy',String(busy));
    status.textContent=busy?'Searching…':'';
  });
  const button=(id,label,shape)=>'<button type="button" class="quiet-btn" id="setup-'+id+
    '" title="'+esc(label)+'" aria-label="'+esc(label)+'">'+icon(shape,15)+'</button>';
  function rank(n) {
    if (!n || !list) return -1;
    let a=0,b=list.rows.length;
    while (a<b) {
      const m=(a+b)>>>1;
      if (list.rows[m].pos<n.pos) a=m+1; else b=m;
    }
    return list.rows[a]===n ? a : -1;
  }
  const scope=s=>s.scope || s.node.datasets;
  function showActions() {
    editing=null;
    tools.removeAttribute('data-edit');
    if (!selected) {tools.hidden=true;return;}
    const {node:n}=selected;
    const branch=n.end>n.pos+1;
    const action='<button type="button" class="text-btn small" id="setup-skip" title="'+
      (branch?'Move children up one level':'Omit this call from analysis')+' (Delete)">'+(branch?'Remove level':'Skip')+'</button>';
    tools.innerHTML='<span class="setup-where">'+esc(n.name)+'</span>'+action+
      button('edit','Rename (F2)','pencil')+button('move','Move to another path','route');
    tools.setAttribute('aria-label','Edit '+n.name+' in '+scope(selected).map(X.groupName).join(', '));
    tools.hidden=false;
  }
  function select(selection,focus=false) {
    if (!list) return;
    if (selection && !selection.node.depth) selection=null;
    selected=selection;
    if (table.record!==undefined) table.setRecord();
    showActions();
    const i=selected && rank(selected.node);
    table.select(selected,i ?? undefined);
    if (focus) table.focus(selection?.col);
  }
  function edit(path) {
    if (!selected) return;
    const n=selected.node;
    editing=path?'path':'name';
    tools.dataset.edit=editing;
    tools.innerHTML='<input id="setup-name" aria-label="'+(path?'Destination path':'Span name')+
      '" autocomplete="off" spellcheck="false"><button type="button" id="setup-rename" class="text-btn small primary"></button>'+
      button('cancel','Cancel (Esc)','x');
    const field=$('setup-name');
    const current=n.path;
    field.value=path?M.display(current):n.name;
    function validate() {
      const dest=destination();
      const ok=dest && !M.equal(dest,current);
      const apply=$('setup-rename');
      apply.disabled=!ok;
      const merge=ok && tree.find(dest)?.datasets;
      apply.innerHTML=merge?'Merge':path?'Move':icon('check',15);
      apply.title=merge?'Merge (Enter)':path?'Move (Enter)':'Rename (Enter)';
      apply.setAttribute('aria-label',apply.title);
      field.setAttribute('aria-invalid',String(!dest));
      field.title=dest?'':path?'Start with '+X.UNIT+' / and separate names with /':'Enter a name';
    }
    field.oninput=validate;
    validate();field.focus({preventScroll:true});field.select();
  }
  function destination() {
    const value=$('setup-name').value.trim();
    if (editing==='path') return M.parsePath(value);
    return value ? [...selected.node.parent.path,value] : null;
  }
  function translate(to) {
    if (!selected || search.busy) return;
    changes.move(selected.node,scope(selected),to);
  }
  function join(source,target) {
    if (!M.canMerge(source?.node,source && scope(source),target)) return false;
    changes.move(source.node,scope(source),target.path);
    return true;
  }
  function actions(e) {
    const id=e.target.closest('button')?.id;
    if (!id || !selected || search.busy) return;
    if (id==='setup-skip') translate(null);
    if (id==='setup-edit' || id==='setup-move') edit(id==='setup-move');
    if (id==='setup-rename') translate(destination());
    if (id==='setup-cancel') {showActions();table.focus(selected.col);}
  }
  function refresh({target,column,reset=false,find=false,focus=false,delay=0}={}) {
    cancelDrag();afterSearch=null;
    const query=S.pathQuery.trim(), active=query ? searched:folds;
    const steps=X.setupTree.visible(tree,active,query,!individual,force);
    search.run(steps,result=>{
      list=result;
      group.hidden=tree.grouped.length===tree.columns.length || !individual;
      const match=rank(result.exact);
      matchIndex=-1;
      if (find && list.matches.length) {
        const index=match<0 ? 0 : list.matches.indexOf(match);
        target=list.rows[list.matches[index]];
        selected=target.depth && (list.matches.length===1 || match>=0) ? {node:target}:null;
        if (selected) matchIndex=index;
      }
      if (selected && rank(selected.node)<0) selected=null;
      if (selected?.scope) {
        const ids=selected.scope;
        const column=list.columns.find(col=>col.length===ids.length && col.every((id,i)=>id===ids[i]));
        if (column) selected.scope=column; else selected=null;
      }
      showActions();
      if (reset) box.scrollTop=0;
      table.bind(list,config,query,selected);
      if (selected?.scope) {
        table.showColumn(selected.scope[0]);
        selected.col=table.columns.indexOf(selected.scope);
      } else if (column!==undefined) table.showColumn(column);
      const i=rank(target || selected?.node);
      if (i>=0) table.reveal(i,find);
      if (focus && list.rows.length) table.focus(selected?.col);
      status.textContent=query?X.fmtInt(list.matches.length)+' matching paths':'';
      X.find.result('setup',list.matches.length,matchIndex);
      const action=afterSearch;
      afterSearch=null;action?.();
    },delay).catch(e=>X.toast('Could not show paths. '+e.message));
  }
  function nextHit(delta) {
    if (search.busy) {afterSearch=()=>nextHit(delta);return;}
    if (!list?.matches.length) return;
    const m=list.matches.length;
    matchIndex=matchIndex<0 ? (delta>0 ? 0 : m-1) : (matchIndex+delta+m)%m;
    const i=list.matches[matchIndex];
    table.reveal(i,true);
    select({node:list.rows[i]});
    X.find.result('setup',m,matchIndex);
  }
  function filter() {
    if (!tree) return;
    selected=force=null;searched.edits.clear();
    refresh({find:true,reset:true,delay:tree.nodes.length>10000 && S.pathQuery?80:0});
  }
  function setQuery(value) {
    S.pathQuery=value;
    X.find.sync();
  }
  function findName(name) {requested=name;}
  function find() {
    setQuery('"'+requested+'"');
    requested=null;
    selected=force=null;searched.edits.clear();
    refresh({find:true,reset:true,focus:true});
  }
  function bind(model,spec,focus) {
    const start=!tree;
    needRefresh=false;
    showHighlight();
    tree=model;config=spec;
    const target=focus?.path && tree.find(focus.path);
    selected=null;
    if (focus?.selected && target?.depth) selected={node:target,scope:focus.scope};
    force=target;
    if (table.record!==undefined && !tree.paths.has(table.record)) table.setRecord();
    if (requested) {find();return;}
    if (focus) setQuery('');
    refresh({target:target || (start && tree.suggested),reset:start,focus:!!focus && !!target,find:start && !!S.pathQuery});
  }
  function showHighlight() {
    highlight.hidden=!X.S.name;
    if (X.S.name) {
      highlight.textContent='Find “'+X.S.name+'”';
      highlight.title=highlight.textContent;
    }
  }
  function render() {
    showHighlight();
    if (requested) find();
    else if (needRefresh) {needRefresh=false;refresh({find:!!S.pathQuery});}
    else {
      table.layout();
      if (list && !search.busy) X.find.result('setup',list.matches.length,matchIndex);
    }
  }
  function fold(n,open) {
    if (n.pos+1===n.end) return;
    if (!open && force && n.pos<force.pos && force.pos<n.end) force=n;
    const path=n.path;
    (S.pathQuery.trim()?searched:folds).edits.set(JSON.stringify(path),{path,open});
    refresh({target:n,focus:true});
  }
  function foldAll(all) {
    selected=force=null;setQuery('');
    folds.edits.clear();folds.all=all;
    refresh({reset:true});
  }
  function point(e) {
    if (!e.target.closest('button')) return;
    const hit=table.hit(e.target);
    if (!hit || search.busy) return;
    if (e.target.closest('.setup-fold')) {fold(hit.node,!list.expanded[hit.node.index]);return;}
    if (e.shiftKey && selected && join(selected,hit.node)) return;
    if (editing==='path' && selected && hit.node!==selected.node && hit.node.depth) {
      const field=$('setup-name');
      field.value=M.display(hit.node.path);field.oninput();
      table.reveal(rank(selected.node));field.focus({preventScroll:true});
      return;
    }
    const same=selected?.node===hit.node && (selected.scope || null)===hit.scope;
    if (same && e.detail===2 && !hit.scope) edit(false);
    else select(same && !editing?null:hit,true);
  }
  function key(e) {
    if (e.key==='Escape' && drag) {cancelDrag();e.preventDefault();return true;}
    if (e.target===$('setup-name')) {
      if (e.key==='Escape') {
        showActions();table.focus(selected.col);
      } else if (e.key==='Enter' && !e.isComposing) {
        $('setup-rename').click();
      } else return false;
      e.preventDefault();return true;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input,textarea,select')) return false;
    const k=e.key.toLowerCase();
    if (!tree || !list || search.busy) return false;
    if (k==='escape') {
      if (editing) {showActions();table.focus();}
      else if (table.record!==undefined) table.setRecord();
      else if (selected) select(null,true);
      else return false;
    } else if (e.target.closest('#setup-rows,#setup-tools')) {
      const hit=table.hit(e.target), i=hit?.i ?? table.cursor,n=list.rows[i];
      if (!n) return false;
      if (k==='f2' || k==='delete' || k==='backspace') {
        if (n.depth && !e.repeat) {
          if (hit && (selected?.node!==n || (selected.scope || null)!==hit.scope)) select(hit);
          if (k==='f2') edit(false);else translate(null);
        }
      } else if (k==='m' && hit && !hit.scope && n.peers && selected?.node===n && !selected.scope) {
        if (!e.repeat) changes.merge(n);
      } else if (k==='enter' && e.shiftKey && selected) join(selected,n);
      else {
        const open=!!list.expanded[n.index];
        const keys={arrowup:i-1,arrowdown:i+1,home:0,end:list.rows.length-1,
          pageup:i-table.pageSize,pagedown:i+table.pageSize};
        if (k==='arrowright' && !open) fold(n,true);
        else if (k==='arrowleft' && open) fold(n,false);
        else {
          const at=k==='arrowleft'?rank(n.parent):k==='arrowright'&&open?i+1:keys[k];
          if (at===undefined) return false;
          table.reveal(at);table.focus();
        }
      }
    } else return false;
    e.preventDefault();return true;
  }
  function startDrag(e) {
    suppress=false;
    if (!e.isPrimary || e.button!==0 || drag || editing || search.busy ||
      !e.target.closest('.setup-path-label,button.setup-cell')) return;
    const from=table.hit(e.target);
    if (from?.node.depth) drag={from,id:e.pointerId,x:e.clientX,y:e.clientY};
  }
  function cancelDrag() {
    if (!drag) return;
    const {id,moving,from,over,raf}=drag;
    drag=null;
    if (moving) {
      cancelAnimationFrame(raf);
      suppress=true;
      detach.hidden=true;
      from.row.removeAttribute('data-source');
      over?.removeAttribute('data-over');
      if (box.hasPointerCapture(id)) box.releasePointerCapture(id);
    }
  }
  function dropAt(x,y) {
    const el=document.elementFromPoint(x,y), hit=table.hit(el);
    // Empty space past the last recording or below the tree is a valid
    // drop. Releasing outside Setup always cancels the gesture.
    if (drag.from.scope && (el===detach || el===box || el===hit?.row)) return {row:detach};
    return hit && M.canMerge(drag.from.node,scope(drag.from),hit.node) ? hit : null;
  }
  function offerDetach(d) {
    if (!d.from.scope) return;
    d.to=M.originalPath(d.from.node,d.from.scope);
    detach.textContent=d.to ? 'Restore '+M.caption(d.to) : 'Separate with a new name…';
    const top=box.offsetTop;
    detach.style.top=top+Math.min(body.offsetHeight+6,Math.max(0,box.clientHeight-42))+'px';
    detach.hidden=false;
  }
  function over() {
    const d=drag;
    if (!d?.moving) return;
    const r=box.getBoundingClientRect();
    const dir=d.y<r.top+28?-1:d.y>r.bottom-28?1:0;
    if (dir && d.x>=r.left && d.x<=r.right && document.elementFromPoint(d.x,d.y)!==detach) {
      const y=box.scrollTop;
      box.scrollTop+=dir*14;
      if (box.scrollTop!==y) {table.layout();d.raf=requestAnimationFrame(over);}
    }
    d.over?.removeAttribute('data-over');
    d.over=dropAt(d.x,d.y)?.row;
    d.over?.setAttribute('data-over','');
  }
  function moving(e) {
    if (!drag || drag.id!==e.pointerId) return;
    if (!drag.moving) {
      const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
      if (Math.hypot(dx,dy)<5) return;
      if (e.pointerType==='touch' && Math.abs(dx)<Math.abs(dy)) {drag=null;return;}
      drag.moving=true;
      box.setPointerCapture(drag.id);
      drag.from.row.setAttribute('data-source','');
      offerDetach(drag);
    }
    drag.x=e.clientX;drag.y=e.clientY;
    cancelAnimationFrame(drag.raf);over();
  }
  function end(e) {
    if (drag?.id!==e.pointerId) return;
    const hit=drag.moving && dropAt(e.clientX,e.clientY), {from,to}=drag;
    cancelDrag();
    if (hit?.row===detach) {
      if (to) changes.move(from.node,from.scope,to);
      else {table.reveal(from.i);select(from);edit(false);}
    } else if (hit) join(from,hit.node);
  }
  function init(callbacks) {
    changes=callbacks;
    table.init();
    highlight.onclick=()=>{if (X.S.name) {requested=X.S.name;find();}};
    $('setup-collapse').onclick=()=>foldAll(null);
    $('setup-expand').onclick=()=>foldAll(true);
    headers.onclick=e=>{
      const b=e.target.closest('button');
      if (!b || search.busy) return;
      const ids=table.columns[+b.dataset.col], id=ids[0], prior=table.record;
      select(null);
      if (ids.length>1) {
        individual=true;refresh({column:id});
      } else table.setRecord(prior===id?undefined:id);
    };
    group.onclick=()=>{individual=false;select(null);refresh();};
    $('setup-restore').onclick=()=>changes.restore(table.record);
    $('setup-only').onchange=e=>changes.filter(table.record,e.target.checked);
    tools.onclick=actions;
    body.onclick=e=>{if (!suppress || !e.detail) point(e);suppress=false;};
    box.onpointerdown=startDrag;box.onpointermove=moving;box.onpointerup=end;
    box.onpointercancel=box.onlostpointercapture=cancelDrag;
    box.onpointerleave=()=>{if (!drag?.moving) drag=null;};
    window.addEventListener('blur',cancelDrag);
    window.addEventListener('resize',cancelDrag);
  }
  function hide() {
    cancelDrag();
    if (search.busy) {search.cancel();needRefresh=true;}
    if (editing) showActions();
  }
  function clear() {
    hide();tree=list=selected=force=null;individual=false;needRefresh=false;
    folds.edits.clear();searched.edits.clear();folds.all=null;
    table.clear();
  }
  function focus() {
    const node=selected?.node || list?.rows[table.cursor];
    return {path:node?.path,selected:!!selected,scope:selected?.scope};
  }
  X.setupPaths={init,bind,render,hide,clear,focus,findName,key,filter,nextHit,
    get preparing(){return !!search.busy;}, get editing(){return !!(editing || drag);}};
})();
