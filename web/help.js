// Shortcuts for the current view and a bounded list of recorded runs.
(function () {
  'use strict';
  const X=window.TX, {$,esc}=X;
  const dialog=$('keys'), report=$('keys-report'), pageSize=25;
  const key=name=>'<kbd>'+name+'</kbd>';
  const mod=key(/Mac|iPad|iPhone/.test(navigator.platform) ? '⌘' : 'Ctrl');
  const sections=[
    ['violins','Phases',[
      [key('1')+' / '+key('2'),'Show share of time or milliseconds'],
      [key('L'),'Switch between linear and curved scales'],
      [key('Shift')+' + click','Select violin names to move or group them'],
      [key('Delete'),'Remove the selected violins'],
      ['Drag a name','Drop on another violin to merge, or between siblings to reorder'],
      ['Double-click','Rename a violin label'],
    ]],
    ['setup','Setup',[
      ['Click a path','Select it to rename, merge or skip it'],
      ['Find a path','Use double quotes for an exact span name. A violin’s detail card can open this search.'],
      [key('Shift')+' + click','Extend a selection to an ancestor or descendant'],
      [key('F2'),'Edit the selected path’s name'],
      [key('Enter'),'Preview the new name'],
      [key('Delete'),'Skip the selected span in the chart'],
      ['Double-click','Zoom to a path'],
      ['Apply rules','Update analysis views. '+X.recordingHint],
      [key('Esc'),'Cancel applying rules and keep your draft'],
    ]],
    ['profile','Flame graph and '+X.timeViewTitle,[
      [key('W')+' / '+key('S'),'Zoom in or out on the flame view'],
      [key('A')+' / '+key('D'),'Pan left or right on the flame view'],
      ['Double-click','Fit the selected span to the view'],
      ['Drag overview','Choose a time window or move its edges'],
      [key('Esc'),'Go back after zooming to a span'],
    ]],
    ['spans','Spans',[
      ['Click a row','Highlight that span across views. Click again to clear it.'],
      ['Click a heading','Sort by that column or reverse the order'],
      ['Drag a divider','Resize a column'],
      [key('Esc'),'Clear the search before clearing the selection'],
    ]],
  ];
  const general=[
    [mod+' + wheel','Zoom charts around the pointer'],
    [key('F'),'Fit the whole chart'],
    [mod+' + '+key('Z'),'Undo a layout or Setup edit. Add Shift to redo.'],
    ['Paste','Select a unit by trace ID or fingerprint'],
    [key('Esc'),'Close the current panel or clear a selection'],
    [key('?'),'Open or close this guide'],
  ];
  const rows=list=>'<dl>'+list.map(([action,result])=>'<dt>'+action+'</dt><dd>'+esc(result)+'</dd>').join('')+'</dl>';

  let first=0;
  function showRuns(start) {
    first=start;
    const end=Math.min(start+pageSize,X.RUNS.length);
    $('keys-count').textContent='Runs '+X.fmtInt(start+1)+'–'+X.fmtInt(end)+' of '+X.fmtInt(X.RUNS.length);
    const prev=$('keys-prev'), next=$('keys-next'), focused=document.activeElement;
    prev.hidden=next.hidden=X.RUNS.length<=pageSize;
    prev.disabled=!start;
    next.disabled=end===X.RUNS.length;
    const list=$('keys-runs');
    list.start=start+1;
    list.innerHTML=X.RUNS.slice(start,end).map((run,i)=>
      '<li>'+esc(X.runTitle(start+i))+' · '+esc(X.nUnits(run.units))+'</li>').join('');
    if (focused===next && next.disabled) prev.focus();
    if (focused===prev && prev.disabled) next.focus();
  }

  function show() {
    X.hideTip();
    const tab=X.S.tab==='timeline' ? 'profile' : X.S.tab;
    const group=([id,title,items])=>'<details'+(id===tab ? ' open' : '')+'><summary>'+title+'</summary>'+rows(items)+'</details>';
    const current=sections.find(s=>s[0]===tab);
    $('keys-groups').innerHTML=group(current)+'<h3>General</h3>'+rows(general)+sections.filter(s=>s!==current).map(group).join('');
    $('keys-name').textContent=X.meta.title || X.UNIT;
    const failed=X.data.failures?.length;
    $('keys-meta').textContent=[X.nUnits(X.NU),failed && X.fmtInt(failed)+' failed and excluded',
      X.meta.generated && 'Built '+X.meta.generated].filter(Boolean).join(' · ');
    report.open=false;
    dialog.showModal();
    $('keys-body').scrollTop=0;
  }
  $('keys-prev').onclick=()=>showRuns(first-pageSize);
  $('keys-next').onclick=()=>showRuns(first+pageSize);
  report.ontoggle=()=>{
    if (!report.open) return;
    showRuns(0);
    report.scrollIntoView({block:'start'});
  };
  $('keys-close').onclick=()=>dialog.close();
  dialog.onclick=e=>{if (e.target===dialog) dialog.close();};
  dialog.onkeydown=e=>{
    if (e.key==='?') {e.preventDefault();dialog.close();}
  };
  $('help').onclick=show;
  X.showHelp=show;
})();
