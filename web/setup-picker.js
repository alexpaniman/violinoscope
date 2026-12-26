// Merge destinations and missing layout names share one keyboard picker.
// Paging keeps the focus order and the full set of choices accessible
// without constructing a DOM node for every match on each keystroke.
(function () {
  'use strict';
  const X=window.TX, {$,esc,clamp,highlightMatch}=X;
  const dialog=$('setup-choices'), destination=$('setup-destination');
  const input=$('setup-search'), list=$('setup-options'), more=$('setup-more'), pageSize=40;
  let trigger=destination, results=[], active, accept, first, matches, option, empty;
  let pendingIndex, pendingEnter;
  const search=X.tasks.latest(busy=>{
    list.setAttribute('aria-busy',String(busy));
    if (!busy) return;
    more.hidden=true;
    input.removeAttribute('aria-activedescendant');
    list.innerHTML='<p>Searching…</p>';
    place();
  });
  function place() {
    const rect=trigger.getBoundingClientRect();
    const below=innerHeight-rect.bottom-12, above=rect.top-12;
    const up=below<270 && above>below;
    dialog.style.maxHeight=Math.max(140,up?above:below)+'px';
    dialog.style.left=clamp(rect.left,8,innerWidth-dialog.offsetWidth-8)+'px';
    dialog.style.top=clamp(up ? rect.top-dialog.offsetHeight-4 : rect.bottom+4,8,innerHeight-dialog.offsetHeight-8)+'px';
  }
  function page(start) {
    first=start;
    const end=Math.min(start+pageSize,results.length), q=input.value.trim();
    list.innerHTML=results.slice(start,end).map((node,i)=>
      '<div role="option" aria-selected="false" id="setup-option-'+(start+i)+'" data-i="'+(start+i)+
      '" aria-setsize="'+results.length+'" aria-posinset="'+(start+i+1)+'">'+
      option(node,q)+'</div>'
    ).join('') || '<p>'+empty+'</p>';
    more.hidden=results.length<=pageSize;
    if (!more.hidden) {
      more.querySelector('span').textContent=(start+1)+'–'+end+' of '+X.fmtInt(results.length);
      more.firstElementChild.disabled=!start;
      more.lastElementChild.disabled=end===results.length;
    }
    list.scrollTop=0;place();
  }
  function select(index) {
    list.children[active-first]?.setAttribute('aria-selected','false');
    active=clamp(index,0,Math.max(0,results.length-1));
    if (active<first || active>=first+pageSize) page(Math.floor(active/pageSize)*pageSize);
    if (!results.length) {input.removeAttribute('aria-activedescendant');return;}
    const item=list.children[active-first];
    item.setAttribute('aria-selected','true');
    input.setAttribute('aria-activedescendant',item.id);
    item.scrollIntoView({block:'nearest'});
  }
  function filter() {
    const q=input.value.trim().toLowerCase();
    pendingIndex=0;
    pendingEnter=false;
    results=[];
    search.run(matches(q),found=>{
      if (!dialog.matches(':popover-open')) return;
      results=found.results;
      if (trigger===destination) empty=found.available ? 'No matching destination.' :
        'No other branch here matches. Select a longer chain or enter a full path.';
      page(0);select(pendingIndex);
      if (pendingEnter) choose(active);
    });
  }
  function close() {
    search.cancel();
    if (dialog.matches(':popover-open')) dialog.hidePopover();
  }
  function choose(i) {
    const choice=results.at(i);
    if (!choice) return;
    close();accept(choice);
  }
  input.oninput=filter;
  input.onkeydown=e=>{
    if (e.key==='Enter') {
      if (search.busy) pendingEnter=true;
      else choose(active);
    } else {
      const step={ArrowDown:1,ArrowUp:-1,PageDown:pageSize,PageUp:-pageSize}[e.key];
      if (!step) return;
      if (search.busy) pendingIndex=Math.max(0,pendingIndex+step);
      else select(active+step);
    }
    e.preventDefault();
  };
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if (e.key==='Escape') {e.preventDefault();close();trigger.focus();}
  };
  list.onclick=e=>{
    const item=e.target.closest('[data-i]');
    if (item) choose(Number(item.dataset.i));
  };
  more.onclick=e=>{
    const button=e.target.closest('button');
    if (!button) return;
    select(first+(button===more.firstElementChild ? -pageSize : pageSize));
    input.focus({preventScroll:true});
  };
  dialog.addEventListener('toggle',()=>{
    const shown=dialog.matches(':popover-open');
    trigger.setAttribute('aria-expanded',String(shown));
    if (shown) {filter();input.focus({preventScroll:true});}
    else {search.cancel();matches=option=accept=null;results=[];list.replaceChildren();}
  });
  window.addEventListener('resize',()=>{if (dialog.matches(':popover-open')) place();});
  for (const el of [$('setup'),destination.closest('.setup-editor')]) el.addEventListener('scroll',close,{passive:true});
  function prepare(button,choose) {
    trigger.setAttribute('aria-expanded','false');
    trigger=button;
    accept=choose;
    const merging=button===destination;
    dialog.setAttribute('aria-label',merging ? 'Merge into' : 'Use layout name');
    list.setAttribute('aria-label',merging ? 'Destinations' : 'Missing layout names');
    const prompt=merging ? 'Find a destination' : 'Find a layout name';
    input.setAttribute('aria-label',prompt);
    input.placeholder=prompt+'…';
    input.value='';
    $('setup-choice-help').hidden=merging;
    $('setup-enter-path').hidden=!merging;
  }
  function destinations(graph,selection,merge) {
    prepare(destination,merge);
    const base=selection[0].depth;
    matches=X.setupModel.destinationSearch(graph,selection);
    option=(node,q)=>'<span>'+highlightMatch(X.setupModel.display(node.path.slice(base)),q)+
      '</span><span class="setup-side" data-fill="'+node.mask+'">'+esc(X.setupModel.presence[node.mask])+'</span>';
  }
  function names(choices,use) {
    prepare($('setup-use-name'),use);
    matches=function* (q) {
      return {results:q ? choices.filter(c=>c.name.toLowerCase().includes(q) || c.label.toLowerCase().includes(q)) : choices};
    };
    option=({name,label},q)=>'<span>'+highlightMatch(name,q)+
      (label===name?'':'<br><small>'+highlightMatch(label,q)+'</small>')+'</span>';
    empty='No matching layout name.';
  }
  X.setupPicker={destinations,names,close};
})();
