// Merge destinations and missing layout names share one keyboard picker.
// Paging keeps the focus order and the full set of choices accessible
// without constructing a DOM node for every match on each keystroke.
(function () {
  'use strict';
  const X=window.TX, {$,esc,clamp,highlightMatch}=X;
  const dialog=$('setup-choices'), destination=$('setup-destination');
  const input=$('setup-search'), list=$('setup-options'), more=$('setup-more'), pageSize=40;
  let trigger=destination, results=[], active, accept, first, matches, option, empty;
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
    results=matches(q);
    page(0);select(0);
  }
  function close() {
    if (dialog.matches(':popover-open')) dialog.hidePopover();
  }
  function choose(i) {
    const choice=results.at(i);
    if (!choice) return;
    close();accept(choice);
  }
  input.oninput=filter;
  input.onkeydown=e=>{
    if (e.key==='Enter') choose(active);
    else if (e.key==='ArrowDown' || e.key==='ArrowUp') select(active+(e.key==='ArrowDown'?1:-1));
    else if (e.key==='PageUp' || e.key==='PageDown') select(active+(e.key==='PageDown'?pageSize:-pageSize));
    else return;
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
    else {matches=option=accept=null;results=[];list.replaceChildren();}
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
    // Same-name destinations first. Within each set use the same descending
    // duration order as the path browser, including subpixel destinations.
    const name=selection.at(-1).name;
    const base=selection[0].depth, choices=X.setupModel.destinations(graph,selection);
    const order=(a,b)=>Number(b.name===name)-Number(a.name===name) || X.setupModel.byDuration(a,b);
    matches=q=>{
      const hits=q && X.setupModel.matching(graph.nodes,q,base);
      return X.rows.ordered(q ? choices.filter(n=>hits[n.index]) : choices.slice(),order);
    };
    option=(node,q)=>'<span>'+highlightMatch(X.setupModel.display(node.path.slice(base)),q)+
      '</span><span class="setup-side" data-fill="'+node.mask+'">'+esc(X.setupModel.presence[node.mask])+'</span>';
    empty=choices.length?'No matching destination.':'No other branch here matches. Select a longer chain or enter a full path.';
  }
  function names(choices,use) {
    prepare($('setup-use-name'),use);
    matches=q=>q ? choices.filter(c=>c.name.toLowerCase().includes(q) || c.label.toLowerCase().includes(q)) : choices;
    option=({name,label},q)=>'<span>'+highlightMatch(name,q)+
      (label===name?'':'<br><small>'+highlightMatch(label,q)+'</small>')+'</span>';
    empty='No matching layout name.';
  }
  X.setupPicker={destinations,names,close};
})();
