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
      ['Colored marks','A branch differs here. A dash means the path is missing.'],
      ['Click a name','Edit the branch in every recording that has it'],
      ['Click a mark','Edit just the recording or group in that column'],
      ['Drag a name or mark','Drop on another path to merge. Or select the source and Shift-click the destination.'],
      ['Drag a mark out','Drop in empty space to restore its original path or give it a separate name.'],
      [key('M'),'Select a name, then merge all highlighted branches into it'],
      ['Find a path','Use double quotes for an exact name. Use ↑ and ↓ to step through matches.'],
      [key('F2')+' / '+key('Enter'),'Rename / confirm. Changes update analysis views automatically.'],
      [key('Delete'),'Remove a level and lift its children. '+X.recordingHint],
      [key('Esc'),'Cancel a drag or edit'],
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
    [key('/'),'Find in this view. Enter keeps the result. Esc clears the search.'],
    [mod+' + wheel','Zoom charts around the pointer'],
    [key('F'),'Fit the whole chart'],
    [mod+' + '+key('Z'),'Undo a layout or Setup edit. Add Shift to redo.'],
    ['Paste','Select a unit by label, trace ID or fingerprint. Paste again for the next match.'],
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
  X.showHelp=show;
})();
