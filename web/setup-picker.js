// Merge destinations are the same nodes as the drop targets in the graph.
(function () {
  'use strict';
  const X=window.TX, {$,esc,clamp,highlightMatch}=X;
  const dialog=$('setup-choices'), trigger=$('setup-destination');
  const input=$('setup-search'), list=$('setup-options');
  let choices=[], results=[], active, accept;
  function place() {
    const rect=trigger.getBoundingClientRect();
    const below=innerHeight-rect.bottom-12, above=rect.top-12;
    const up=below<270 && above>below;
    dialog.style.maxHeight=Math.max(140,up?above:below)+'px';
    dialog.style.left=clamp(rect.left,8,innerWidth-dialog.offsetWidth-8)+'px';
    dialog.style.top=(up ? rect.top-dialog.offsetHeight-4 : rect.bottom+4)+'px';
  }
  function select(index) {
    list.children[active]?.setAttribute('aria-selected','false');
    active=clamp(index,0,results.length-1);
    const item=list.children[active];
    if (!results.length) {input.removeAttribute('aria-activedescendant');return;}
    item.setAttribute('aria-selected','true');
    input.setAttribute('aria-activedescendant',item.id);
    item.scrollIntoView({block:'nearest'});
  }
  function filter() {
    const q=input.value.trim().toLowerCase();
    results=choices.filter(c=>c.label.toLowerCase().includes(q));
    list.innerHTML=results.map(({node,label,side},i)=>
      '<div role="option" aria-selected="false" id="setup-option-'+i+'" data-i="'+i+'">'+
      '<span>'+highlightMatch(label,q)+'</span><span class="setup-side" data-fill="'+node.mask+'">'+esc(side)+'</span></div>'
    ).join('') || '<p>No matching path.</p>';
    list.scrollTop=0;select(0);place();
  }
  function close() {
    if (dialog.matches(':popover-open')) dialog.hidePopover();
  }
  function choose(i) {
    const choice=results[i];
    if (!choice) return;
    close();accept(choice.node);
  }
  input.oninput=filter;
  input.onkeydown=e=>{
    if (e.key==='Enter') choose(active);
    else if (e.key==='ArrowDown' || e.key==='ArrowUp') select(active+(e.key==='ArrowDown'?1:-1));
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
  dialog.addEventListener('toggle',()=>{
    const shown=dialog.matches(':popover-open');
    trigger.setAttribute('aria-expanded',String(shown));
    if (shown) {filter();input.focus({preventScroll:true});}
  });
  window.addEventListener('resize',()=>{if (dialog.matches(':popover-open')) place();});
  $('setup').addEventListener('scroll',close,{passive:true});
  function prepare(graph,selection,display,presence,merge) {
    const leaf=selection.at(-1), parent=selection[0].parent;
    choices=graph.nodes.filter(n=>X.setupModel.canMerge(selection,n)).map(node=>({
      node,label:display(node.path.slice(parent.path.length)),side:presence[node.mask]
    }));
    choices.sort((a,b)=>Number(b.node.name===leaf.name)-Number(a.node.name===leaf.name) ||
      (a.label<b.label ? -1 : a.label>b.label ? 1 : 0));
    accept=merge;input.value='';
  }
  X.setupPicker={prepare,close};
})();
