// Browse even the paths that have less than one pixel in the chart. The
// search includes recorded names, so a moved path can still be found.
(function () {
  'use strict';
  const X=window.TX, {$,esc,clamp}=X, {display,presence}=X.setupModel;
  const panel=$('setup-paths'), input=$('setup-find'), all=$('setup-all'), unmatched=$('setup-unmatched');
  const columns=$('setup-columns');
  const body=document.createElement('div');
  panel.appendChild(body);
  const height=36;
  let model, choose, results=[], only=true, searchOnly=false, selected=null, cursor=0, rendered;
  let sort='total', ascending=false, nextAction;
  const search=X.tasks.latest(busy=>{
    panel.inert=busy;
    panel.setAttribute('aria-busy',String(busy));
    if (busy) $('setup-count').textContent='Searching…';
  });
  const rail=()=>X.rows.rail(results.length,height,panel.clientHeight);
  const time=(n,i)=>n.mask & (1<<i) ? X.fmtUs((i ? n.right : n.left)/1000) : '–';
  const label=n=>n.label ??= display(n.path);
  function paint() {
    if (!model || search.busy || X.S.view!=='setup') return;
    const {first,end,top}=rail().frame(panel.scrollTop,3);
    if (rendered?.first===first && rendered.end===end && rendered.top===top) return;
    rendered={first,end,top};
    const focused=body.contains(document.activeElement);
    const rows=[], visible=results.slice(first,end);
    for (let i=first;i<end;i++) {
      const n=visible[i-first], parent=X.setupModel.caption(n.path.slice(0,-1));
      const title=label(n)+' · '+presence[n.mask]+' · '+n.datasets.map(X.groupName).join(', ');
      const values=[0,1].filter(k=>n.mask&(1<<k)).map(k=>time(n,k)).join(' / ');
      rows.push('<button type="button" class="setup-path-row" data-i="'+i+'" data-fill="'+n.mask+
        '" aria-pressed="'+(selected===n)+'" tabindex="'+(i===cursor ? 0 : -1)+'" style="top:'+(top+(i-first)*height)+'px" title="'+esc(title)+
        '" aria-label="'+esc(title+' · '+values)+'"><span class="setup-path-label"><span>'+esc(n.name)+'</span><small dir="rtl"><bdi>'+esc(parent)+'</bdi></small></span>'+
        '<span>'+time(n,0)+'</span><span>'+time(n,1)+'</span></button>');
    }
    body.innerHTML=rows.join('') || '<p>'+(input.value.trim() ? 'No matching paths in this preview. Check the search, datasets and duration range.' : 'No unmatched paths in this comparison.')+'</p>';
    if (rows.length && !body.querySelector('[tabindex="0"]')) body.firstElementChild.tabIndex=0;
    if (focused && rows.length) body.querySelector('[tabindex="0"]').focus({preventScroll:true});
  }
  // Keep the search field live while older rows are inert. Keyboard
  // actions belong to this query and cannot carry over to another one.
  function whenReady(action) {
    if (search.busy) nextAction=action;
    else action();
  }
  function filter(autoSelect,reveal) {
    const value=input.value.trim();
    if (!value) searchOnly=false;
    // A draft can resolve the last difference. Show all paths until a
    // difference returns, keeping the reader's preference through Undo.
    const narrow=!unmatched.disabled && (value ? searchOnly : only);
    nextAction=autoSelect ? match=>{if (match) choose(match,true);} : null;
    unmatched.setAttribute('aria-pressed',String(narrow));
    all.setAttribute('aria-pressed',String(!narrow));
    const compare=X.setupModel.durationOrder(sort,ascending);
    search.run(X.setupModel.pathRows(model,value,narrow,compare,reveal),page=>{
      ({results,cursor}=page);
      const track=rail();
      body.style.height=track.size+'px';
      panel.scrollTop=track.offset(cursor);rendered=null;
      $('setup-count').textContent=X.fmtInt(results.length)+(results.length===1 ? ' path' : ' paths');
      paint();
      const action=nextAction;
      nextAction=null;
      action?.(page.match);
    });
  }
  function show(onlyUnmatched) {
    if (input.value.trim()) searchOnly=onlyUnmatched;
    else only=onlyUnmatched;
    filter(false);
  }
  function reset() {input.value='';only=true;sort='total';ascending=false;}
  function sortLabels() {
    for (const button of columns.querySelectorAll('button')) {
      const active=button.dataset.sort===sort, label=button.dataset.label;
      const next=active && !ascending ? 'shortest' : 'longest';
      button.setAttribute('aria-pressed',String(active));
      if (active) panel.setAttribute('aria-label','Paths by '+label+', '+(ascending?'shortest':'longest')+' first');
      button.dataset.direction=active ? ascending ? '↑' : '↓' : '';
      button.title='Sort by '+label+', '+next+' first. Durations include child calls.';
      button.setAttribute('aria-label',active ? label+', '+(ascending?'shortest':'longest')+' first' : 'Sort by '+label);
    }
  }
  columns.onclick=e=>{
    const button=e.target.closest('[data-sort]');
    if (!button) return;
    ascending=sort===button.dataset.sort && !ascending;
    sort=button.dataset.sort;
    sortLabels();
    filter(false);
  };
  function release() {
    search.cancel();nextAction=null;
    model=rendered=selected=null;
    results=[];
  }
  function bind(graph,review,onChoose,name) {
    if (name) {
      input.value='"'+name+'"';
      searchOnly=false;
    }
    if (model===graph) {
      if (name) filter(false);
      return;
    }
    model=graph;choose=onChoose;
    const items=graph.items;
    // The groups on the two sides can come from the same input dataset.
    // Show the actual fill names here and the rule's input in the editor.
    const visible=X.unitsInView(true).groups;
    const sides=['left','right'].map(side=>X.data.groups.filter(g=>visible.has(g.id) && X.S.side[g.id]===side));
    const names=sides.map(groups=>groups.map(g=>X.groupName(g.id)).join(', '));
    const titles=sides.map((groups,i)=>groups.length===1 ? names[i] : presence[i+1]);
    const legend=[];
    for (let side=0;side<2;side++) if (names[side]) {
      const count=review.counts[side+1];
      const label=titles[side];
      legend.push('<span data-fill="'+(side+1)+'" title="'+esc(presence[side+1]+' · '+names[side])+'"><b>'+esc(label)+'</b>'+
        (review.paired?' only':'')+' <strong>'+X.fmtInt(count)+'</strong></span>');
    }
    if (review.paired) legend.push('<span data-fill="3">Shared <strong>'+X.fmtInt(review.shared)+'</strong></span>');
    const key=$('setup').querySelector('.setup-key');
    key.innerHTML=legend.join('');
    key.toggleAttribute('data-large',items.length>=10000);
    $('setup-title').textContent=review.paired?'Match span paths':'Edit span paths';
    $('setup-paths').parentElement.dataset.sides=names[0] ? names[1] ? 'both' : 'left' : 'right';
    if (!review.paired) sort='total';
    const heading=(field,text,label)=>'<button type="button" data-sort="'+field+'" data-label="'+esc(label)+
      '" aria-controls="setup-paths"><span>'+esc(text)+(field==='total' ? '<span class="setup-duration"> duration</span>' : '')+'</span></button>';
    columns.innerHTML='<span><span id="setup-count" role="status"></span> · '+
      heading('total','Total','Total duration')+'</span>'+
      names.map((name,i)=>'<span>'+(review.paired ? heading(i?'right':'left',titles[i],name+' duration') :
        esc(name || '–'))+'</span>').join('');
    sortLabels();
    $('setup-filters').hidden=!review.paired;
    unmatched.textContent='Unmatched '+X.fmtInt(review.unmatched);
    all.textContent='All paths '+X.fmtInt(items.length);
    unmatched.disabled=!review.unmatched;
    $('setup').querySelector('.setup-browse').hidden=!items.length;
    filter(false);
  }
  function highlight(n) {
    if (n!==selected) nextAction=null;
    selected=n;
    if (search.busy) return;
    for (const el of body.querySelectorAll('[data-i]')) el.setAttribute('aria-pressed',String(results.at(+el.dataset.i)===n));
  }
  function reveal(n) {
    const i=search.busy ? -1 : results.indexOf(n);
    if (i<0) {
      input.value='';
      if (n.mask===3) only=false;
      filter(false,n);
      return;
    }
    cursor=i;
    panel.scrollTop=rail().reveal(i,panel.scrollTop);
    rendered=null;paint();
  }
  function focus(index) {
    cursor=clamp(index,0,results.length-1);
    panel.scrollTop=rail().reveal(cursor,panel.scrollTop);
    paint();
    const previous=body.querySelector('[tabindex="0"]'), next=body.querySelector('[data-i="'+cursor+'"]');
    if (previous) previous.tabIndex=-1;
    if (next) { next.tabIndex=0;next.focus({preventScroll:true}); }
  }
  all.onclick=()=>show(false);
  unmatched.onclick=()=>show(true);
  function focusSearch() {
    input.focus({preventScroll:true});
    input.select();
    input.closest('.setup-browse').scrollIntoView({block:'start'});
  }
  $('setup-jump-find').onclick=focusSearch;
  function focusMatch() {
    if (!model?.items.length) return;
    // Never guess a caller when a name occurs in multiple branches.
    whenReady(()=>{
      if (results.length!==1) return focusSearch();
      focus(0);
      choose(results.at(0),false);
    });
  }
  // Begin a search across all paths. The user can then narrow the results
  // without losing the query, including when searching for a recorded alias.
  input.oninput=()=>filter(true);
  input.onkeydown=e=>{
    if (e.key!=='Enter' && e.key!=='ArrowDown') return;
    e.preventDefault();
    whenReady(()=>{
      if (!results.length || document.activeElement!==input) return;
      if (e.key==='Enter') choose(results.at(cursor),true);
      else focus(0);
    });
  };
  panel.addEventListener('scroll',()=>X.schedule(paint),{passive:true});
  new ResizeObserver(()=>X.schedule(paint)).observe(panel);
  body.onclick=e=>{
    const row=e.target.closest('[data-i]');
    if (row) {cursor=+row.dataset.i;choose(results.at(cursor),false);}
  };
  body.onkeydown=e=>{
    const i=+e.target.dataset.i;
    if (e.key==='ArrowDown') focus(i+1);
    else if (e.key==='ArrowUp') focus(i-1);
    else if (e.key==='Home') focus(0);
    else if (e.key==='End') focus(results.length-1);
    else return;
    e.preventDefault();
  };
  function returnToList() {
    input.closest('.setup-browse').scrollIntoView({block:'start'});
    whenReady(()=>{if (results.length) focus(cursor);});
  }
  X.setupPaths={bind,highlight,reveal,focusMatch,reset,release,returnToList,get preparing(){return search.busy;}};
})();
