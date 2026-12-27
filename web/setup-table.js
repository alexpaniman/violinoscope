// Fixed-height tree rows on the shared scroll rail. Only visible rows
// and columns mount controls. Neither pointer motion nor scrolling walks
// the full tree or builds path arrays at the depth of a sampled stack.
(function () {
  'use strict';
  const X=window.TX, {$,esc,icon,clamp}=X, M=X.setupModel;
  const panel=$('setup'), box=$('setup-paths'), body=$('setup-rows'), tools=$('setup-tools');
  const pages=$('setup-pages'), heads=$('setup-headings'), recording=$('setup-recording');
  const coarse=matchMedia('(pointer:coarse)');
  const foldIcon=icon('chevron-right',14);
  const names=ids=>ids.map(X.groupName).join(', ');
  const title=ids=>X.groupName(ids[0])+(ids.length>1 ? ' +'+(ids.length-1) : '');
  function label(n) {
    const path=[];
    for (;n.depth>=0 && path.length<12;n=n.parent) path.push(n.name);
    if (n.depth>=0) path.push('…');
    return M.caption(path.reverse());
  }
  function details(n,id) {
    let us=null, original;
    for (const source of n.sources(id)) {
      us+=source.us;
      if (!original && (source.depth!==n.depth || source.name!==n.name || source.parent.name!==n.parent.name))
        original=label(source);
    }
    if (us===null) return 'Inferred from child calls';
    return 'Recorded calls · '+X.fmtUs(us/1000)+(original ? ' · From '+original : '');
  }
  const rail=()=>X.rows.rail(list.rows.length,height,box.clientHeight);
  let list,selected,config,query='',cursor=0,record,offset=0,columns=[],height;
  let compact,indent,maxDepth,width,theme,frame,lastList;
  function color(id) {
    return X.T['dataset:'+id] || X.T.m0;
  }
  function heading(ids,j) {
    const id=ids[0], limited=ids.some(d=>M.configFor(config,d).only);
    const prompt=ids.length>1?'Show individual recordings':'Recording options';
    const caption=names(ids)+(limited?' · Only shared paths':'');
    return '<button type="button" class="setup-heading" data-col="'+j+'" title="'+esc(caption)+' · '+prompt+
      '" aria-label="'+esc(caption)+' · '+prompt+'" aria-pressed="'+(record===id)+'">'+
      '<span>'+esc(title(ids))+'</span>'+(limited?'<i>•</i>':'')+'</button>';
  }
  function setRecord(id) {
    record=id;
    recording.hidden=id===undefined;
    if (!recording.hidden) {
      const spec=M.configFor(config,id);
      const name=recording.querySelector('strong');
      name.title=name.textContent=X.groupName(id);
      $('setup-only').checked=!!spec.only;
      $('setup-only').parentNode.hidden=list.columns.length<2 && !spec.only;
      $('setup-restore').disabled=!spec.only && !spec.rules?.length;
    }
    heads.innerHTML=columns.map(heading).join('');
  }
  function layout(start) {
    if (!list || X.S.view!=='setup') return;
    const w=box.clientWidth;
    if (!w) return;
    const rowHeight=coarse.matches?44:31;
    if (w===width && theme===X.T && list===lastList && start===undefined && height===rowHeight) {
      paint();return;
    }
    lastList=list;width=w;theme=X.T;
    height=rowHeight;
    const small=w<600, min=small ? 42 : 72;
    let available=w*(small ? .53 : .47);
    // At phone widths the pager and Group must not overlap a heading.
    if (list.columns.length*min>available) available=Math.min(available,w-180);
    const count=Math.max(1,Math.min(list.columns.length,Math.floor(available/min),12));
    offset=clamp(start ?? offset,0,Math.max(0,list.columns.length-count));
    columns=list.columns.slice(offset,offset+count);
    // Keep recording marks next to the tree on wide monitors, as in Spans.
    const lane=Math.max(min,Math.min(124,Math.floor(available/count)));
    const space=Math.min(w-lane*columns.length,Math.round(clamp(w*.36,460,640)));
    compact=space<440;
    indent=space<260?12:16;
    maxDepth=Math.max(1,Math.min(24,Math.floor((space-(compact?106:310))/indent)));
    for (const [k,v] of Object.entries({height,lane,indent,space})) panel.style.setProperty('--'+k,v+'px');
    panel.style.setProperty('--bar',Math.max(0,box.offsetWidth-w)+'px');
    panel.toggleAttribute('data-small',compact);
    const container=compact?panel:box;
    if (tools.parentNode!==container) container.append(tools);
    body.style.height=rail().size+'px';
    pages.hidden=columns.length===list.columns.length;
    pages.querySelector('span').textContent=(offset+1)+'–'+(offset+columns.length)+' / '+list.columns.length;
    $('setup-prev').disabled=!offset;
    $('setup-next').disabled=offset+columns.length===list.columns.length;
    setRecord(columns.some(ids=>ids[0]===record) ? record : undefined);
    frame=null;
    paint();
  }
  function page(direction) {
    layout(offset+direction*columns.length);
    $(direction<0?'setup-prev':'setup-next').focus({preventScroll:true});
  }
  function showColumn(id) {
    const j=list.columns.findIndex(ids=>ids.includes(id));
    if (j>=0 && (j<offset || j>=offset+columns.length)) layout(j);
  }
  function branches(n) {
    let html='';
    const depth=Math.min(n.depth,maxDepth);
    for (let k=depth;k>0;k--,n=n.parent) {
      if (k!==depth && n.last) continue;
      html+='<i class="setup-arm'+(k===depth?' elbow':'')+(n.last?' last':'')+'" style="left:calc('+(k-1)+' * var(--indent) + '+(coarse.matches?19:15)+'px)"></i>';
    }
    return html;
  }
  function cell(n,ids,j) {
    const id=ids[0], present=n.datasets.includes(id), single=ids.length===1;
    const chip='<i aria-hidden="true"></i>';
    if (!present || !n.depth) return '<span class="setup-cell'+(!present?' absent':'')+'" aria-label="'+
      esc(title(ids))+(present?'':' absent')+'">'+chip+'</span>';
    const on=selected?.node===n && selected.scope===ids;
    const desc=names(ids)+' · '+n.name+(single?' · '+details(n,id):'');
    return '<button type="button" class="setup-cell" data-col="'+j+'" style="--chip:'+color(id)+
      '" title="'+esc(desc)+'" aria-label="'+esc(desc)+'" aria-pressed="'+on+'" tabindex="'+
      (selected?.node===n ? 0 : -1)+'">'+chip+'</button>';
  }
  function row(n,i,top) {
    const picked=selected?.node===n,peer=!selected?.scope && selected?.node?.peers?.includes(n);
    const open=!!list.expanded[n.index], kids=n.end>n.pos+1;
    const desc=esc(label(n));
    const fold=kids?'<button type="button" class="setup-fold'+(!open && n.fork?' fork':'')+
      '" aria-label="'+(open?'Collapse ':'Expand ')+esc(n.name)+'" aria-expanded="'+open+'" title="'+
      (!open && n.fork?'Differences inside':open?'Collapse':'Expand')+'" tabindex="-1">'+foldIcon+'</button>':'<span class="setup-fold"></span>';
    const name=esc(n.name), merge=picked && !selected.scope && n.peers;
    return '<div class="setup-path-row'+(n.split || n.peers?' split':'')+(!n.depth?' root':'')+
      (picked?' picked':peer?' related':'')+(picked && selected.scope?' scoped':'')+
      '" data-i="'+i+'" style="top:'+top+'px">'+
      '<div class="setup-label" style="--depth:'+Math.min(maxDepth,n.depth)+'">'+branches(n)+fold+
      '<button type="button" class="setup-path-label" title="'+desc+(merge?' · Merge highlighted paths (M)':'')+'" aria-label="'+desc+
      '" aria-pressed="'+(picked && !selected.scope)+'" tabindex="'+(i===cursor?0:-1)+'"'+
      (merge?' aria-keyshortcuts="M" aria-description="Press M to merge all highlighted paths here"':'')+'>'+
      (query && query.length<=n.name.length ? X.highlightMatch(n.name,query) : name)+'</button></div>'+
      columns.map((ids,j)=>cell(n,ids,j)).join('')+'</div>';
  }
  function paint() {
    if (!list || X.S.view!=='setup' || !height) return;
    const r=rail(), next=r.frame(box.scrollTop,4);
    if (frame && frame.first===next.first && frame.end===next.end && frame.top===next.top) return;
    const {first,end,top}=next;
    const focused=body.contains(document.activeElement), col=document.activeElement?.dataset.col;
    const y=i=>top+(i-first)*height;
    function render(a,b) {
      let html='';
      for (let i=a;i<b;i++) html+=row(list.rows[i],i,y(i));
      return html;
    }
    // Keep overlapping rows, including a focused button or drag target.
    // On a compressed rail the same row can change its CSS position.
    if (!frame || frame.end<=first || frame.first>=end) body.innerHTML=render(first,end);
    else {
      const a=Math.max(first,frame.first), b=Math.min(end,frame.end);
      for (let i=frame.first;i<a;i++) body.firstChild.remove();
      for (let i=b;i<frame.end;i++) body.lastChild.remove();
      if (y(frame.first)!==frame.top)
        for (let i=a;i<b;i++) body.children[i-a].style.top=y(i)+'px';
      if (first<a) body.insertAdjacentHTML('afterbegin',render(first,a));
      if (b<end) body.insertAdjacentHTML('beforeend',render(b,end));
    }
    frame=next;
    if (first<end && (cursor<first || cursor>=end)) {
      cursor=clamp(cursor,first,end-1);
      body.children[cursor-first].querySelector('.setup-path-label').tabIndex=0;
    }
    const active=selected && body.querySelector('.picked');
    for (let j=0;j<columns.length;j++)
      heads.children[j].toggleAttribute('data-selected',columns[j]===selected?.scope);
    if (active) {
      tools.style.top=active.style.top;
      tools.style.setProperty('--depth',Math.min(maxDepth,selected.node.depth));
    }
    tools.hidden=!selected || (!active && !compact);
    if (focused && first<end && !body.contains(document.activeElement)) focus(col);
  }
  function focus(col) {
    const r=body.querySelector('[data-i="'+cursor+'"]');
    const el=col!==undefined && r?.querySelector('button[data-col="'+col+'"]');
    (el || r?.querySelector('.setup-path-label'))?.focus({preventScroll:true});
  }
  function reveal(i,center=false) {
    if (!list?.rows.length) return;
    cursor=clamp(i,0,list.rows.length-1);
    const r=rail();
    box.scrollTop=center ? r.offset(Math.max(0,cursor-Math.floor(box.clientHeight/height/2))) : r.reveal(cursor,box.scrollTop);
    frame=null;paint();
  }
  function select(selection,i) {
    selected=selection;
    if (i!==undefined) cursor=i;
    frame=null;paint();
  }
  function bind(result,spec,value,selection) {
    list=result;config=spec;query=value;selected=selection;
    const empty=$('setup-empty');
    empty.hidden=!!list.rows.length;
    empty.textContent=query?'No matching paths':'No recorded calls';
    cursor=clamp(cursor,0,Math.max(0,list.rows.length-1));
    layout();
  }
  function hit(el) {
    const row=el?.closest('.setup-path-row');
    if (!row || !list) return;
    const i=+row.dataset.i, col=el.closest('[data-col]')?.dataset.col;
    return {i,node:list.rows[i],row,scope:col===undefined?null:columns[+col],col};
  }
  function init() {
    box.onscroll=()=>X.schedule(paint);
    $('setup-prev').onclick=()=>page(-1);
    $('setup-next').onclick=()=>page(1);
    $('setup-dismiss').onclick=()=>setRecord();
    new ResizeObserver(()=>X.schedule(layout)).observe(box);
  }
  X.setupTable={init,bind,layout,focus,reveal,hit,select,setRecord,showColumn,label,title,
    clear(){list=selected=lastList=null;offset=cursor=0;record=undefined;},
    get record(){return record;},get columns(){return columns;},get cursor(){return cursor;},
    get pageSize(){return Math.max(1,Math.floor(box.clientHeight/height));}};
})();
