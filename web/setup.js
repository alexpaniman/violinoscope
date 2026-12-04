// Browse the recording and preview the shared paths for one dataset at a time.
(function () {
  'use strict';
  const X=window.TX, {$,esc}=X;
  const key=JSON.stringify, same=(a,b)=>key(a)===key(b);
  const bySource=(a,b)=>key(a.from)<key(b.from) ? -1 : key(a.from)>key(b.from) ? 1 : 0;
  const encode=path=>path.map(s=>s.replaceAll('\\','\\\\').replaceAll('/','\\/')).join(' / ');
  function decode(text) {
    const path=[];let name='',escaped=false;
    for (const c of text) {
      if (escaped) {name+=c;escaped=false;}
      else if (c==='\\') escaped=true;
      else if (c==='/') {path.push(name.trim());name='';}
      else name+=c;
    }
    if (escaped) throw Error('Finish the escaped character in the path.');
    return [...path,name.trim()];
  }
  let dialog,draft,id,source,target,from=null,busy=false;
  const openSets=[new Set(),new Set()], closedSets=[new Set(),new Set()], previews=new Map();
  const spec=()=>Object.hasOwn(draft,id) ? {rules:[],...draft[id]} : {rules:[],only:false};
  const note=text=>{$('setup-hint').textContent=text;};
  let active=null,roleKey='',activeSpec=null,review,onlyUnmatched=false;
  function status() {
    if (!X.layout.ready) return;
    const roles=key(X.S.side), config=X.alignment.spec;
    if (active && roles===roleKey && config===activeSpec) return;
    roleKey=roles;activeSpec=config;active=X.alignment.review(config,X.S.side);
    const trigger=$('open-setup'), badge=$('setup-badge');
    trigger.disabled=false;
    trigger.toggleAttribute('data-accent',active.paired && active.shared>0 && active.unmatched===0);
    badge.hidden=!active.unmatched;badge.textContent=String(active.unmatched);
    trigger.title=!active.paired ? 'Set up span paths' : active.unmatched ?
      active.unmatched+' unmatched paths in the selected fills' : active.shared ? 'All paths in the selected fills match' : 'No child paths in the selected fills';
    trigger.setAttribute('aria-label','Setup · '+trigger.title);
  }
  const info=path=>review?.paths.get(id)?.get(key(path));
  const destination=path=>info(path)?.to || path;
  const unmatchedCount=()=>[...review.paths.get(id).values()].filter(row=>row.unmatched).length;
  function renderTree(root,side) {
    const box=$(side?'setup-target':'setup-source'), needle=$('setup-search').value.trim().toLowerCase();
    const found=new Set(), filter=!side && onlyUnmatched && review.paired && review.members.some(set=>set.has(id));
    function find(n) {
      const match=n.name.toLowerCase().includes(needle) && (!filter || info(n.path)?.unmatched);
      let below=false;
      for (const c of n.children.values()) if (find(c)) below=true;
      if (match || below) found.add(n);
      return match || below;
    }
    if (needle || filter) for (const n of root.children.values()) find(n);
    const buttons=[];
    function append(n) {
      if ((needle || filter) && !found.has(n)) return;
      const path=key(n.path), depth=n.path.length-1, active=side ? from && encode(n.path)===$('setup-path').value : same(from,n.path);
      const row=!side && info(n.path);
      const expanded=needle || openSets[side].has(path) || (filter && !row?.unmatched && !closedSets[side].has(path));
      const canFold=!needle && (filter ? [...n.children.values()].some(child=>found.has(child)) : n.children.size);
      const state=row && depth ? !row.to ? 'Skipped' : row.unmatched ? (filter?'':'Unmatched') : filter?'Shared':'' : '';
      const stat=`${X.fmtInt(n.calls)} recorded calls · ${X.fmtTotal(n.us/1000)}`+(n.derived?' · includes derived intervals':'');
      buttons.push('<div class="match-row" style="--level:'+depth+'"><span>'+
        (canFold ? '<button type="button" class="quiet-btn" data-fold="'+esc(path)+'" aria-label="'+
        esc((expanded?'Collapse ':'Expand ')+n.name)+'" aria-expanded="'+!!expanded+'">'+X.icon(expanded?'chevron-down':'chevron-right',13)+'</button>' : '')+
        '</span><button type="button" data-path="'+esc(path)+'" aria-pressed="'+!!active+'"'+
        (depth===0 || (side && !from)?' disabled':'')+' title="'+esc(encode(n.path)+' · '+stat)+'"><span>'+X.highlightMatch(n.name,needle)+'</span>'+
        '<small data-state>'+(!n.calls && n.derived?'Derived':state)+'</small><small>'+esc(X.fmtTotal(n.us/1000))+'</small></button></div>');
      if (expanded) for (const c of sorted(n)) append(c);
    }
    const sorted=n=>[...n.children.values()].sort((a,b)=>b.us-a.us || (a.name<b.name?-1:a.name>b.name?1:0));
    for (const n of sorted(root)) append(n);
    box.innerHTML=buttons.join('') || '<p class="setup-note">'+(filter && !needle?'No unmatched paths in this dataset.':'No matching paths')+'</p>';
  }
  function drawTrees() {renderTree(source,0);renderTree(target,1);}
  const pending=()=>from && $('setup-path').value!==encode(destination(from));
  const canApply=()=>{$('setup-apply').disabled=!pending() && same(draft,X.alignment.spec);};
  function select(path) {
    from=path;
    const dest=destination(path);
    for (const [side,p] of [path,dest].entries())
      for (let j=1;j<p.length;j++) openSets[side].add(key(p.slice(0,j)));
    $('setup-path').value=encode(dest);
    dialog.querySelector('.setup-editor').hidden=false;
    note('Select a shared path, or enter a path with / between names.');
    $('setup-skip').disabled=!info(path)?.to;
    canApply();drawTrees();
  }
  function update() {
    source=X.alignment.catalog(id);
    const config=spec();
    const ref=$('setup-reference').value || id;
    const refSpec=Object.hasOwn(draft,ref) ? draft[ref] : {};
    const cacheKey=key([ref,refSpec]);
    if (!previews.has(cacheKey)) previews.set(cacheKey,ref===id && !config.only && !config.rules.length ? source : X.alignment.catalog(ref,refSpec));
    target=previews.get(cacheKey);
    $('setup-only').checked=!!config.only;
    const filter=$('setup-filter'), pending=unmatchedCount();
    filter.hidden=!review.paired || !review.members.some(side=>side.has(id));
    filter.setAttribute('aria-pressed',String(onlyUnmatched));
    filter.textContent='Unmatched ('+pending+')';
    filter.title=onlyUnmatched?'Show all recorded paths':'Show only paths that need review';
    $('setup-skip').disabled=!from || !info(from)?.to;
    const rules=$('setup-rules');
    rules.querySelector('summary').textContent='Translation table ('+config.rules.length+')';
    rules.querySelector('div').innerHTML=config.rules.map((r,i)=>
      '<div class="match-rule"><button type="button" data-edit="'+i+'" title="Edit match">'+esc(encode(r.from))+' → '+(r.to ? esc(encode(r.to)) : 'Skip')+
      '</button><button type="button" class="quiet-btn" data-remove="'+i+'" aria-label="'+esc('Remove match for '+encode(r.from))+'">'+X.icon('trash-2',14)+'</button></div>').join('') || '<p class="setup-note">No translations or skips in this dataset.</p>';
    canApply();
    drawTrees();
  }
  function replace(config) {
    if (config.only) {
      const free={...config,only:false};delete free.admitted;
      const admitted=X.alignment.review({...draft,[id]:free},X.S.side);
      if (admitted.paired && admitted.members.some(side=>side.has(id))) {
        const manual=new Set(free.rules.map(r=>key(r.from)));
        config.admitted=[...admitted.paths.get(id).values()].filter(r=>r.sides && r.shared && !manual.has(key(r.from)))
          .map(({from,to})=>({from,to})).sort(bySource);
      }
    } else delete config.admitted;
    if (config.rules.length || config.only) Object.defineProperty(draft,id,{value:config,writable:true,configurable:true,enumerable:true});
    else delete draft[id];
    review=X.alignment.review(draft,X.S.side);
    update();
  }
  function dataset() {
    id=$('setup-dataset').value;
    $('setup-reference').innerHTML='<option value="">Preview</option>'+X.alignment.datasets.filter(g=>g!==id)
      .map(g=>'<option value="'+esc(g)+'">'+esc(X.groupName(g))+'</option>').join('');
    const opposite=review.members[review.members[0].has(id) ? 1 : 0];
    const ref=X.alignment.datasets.find(g=>g!==id && opposite.has(g));
    if (ref) $('setup-reference').value=ref;
    onlyUnmatched=!!unmatchedCount();
    from=null;$('setup-path').value='';
    for (const set of closedSets) set.clear();
    for (const set of openSets) {set.clear();set.add(key([X.UNIT]));}
    $('setup-search').value=''; dialog.querySelector('.setup-editor').hidden=true;
    note(review.paired ? review.shared+' shared paths · '+review.unmatched+' unmatched across the selected fills' : 'Select a recorded path to match.');update();
  }
  function setMatch(skip=false) {
    if (!from) return false;
    try {
      const to=skip ? null : decode($('setup-path').value);
      const rules=spec().rules.filter(r=>!same(r.from,from)).concat([{from,to}]);
      rules.sort(bySource);
      const value={...spec(),rules};
      if (value.admitted) value.admitted=value.admitted.filter(r=>!same(r.from,from));
      window.ViolinMatching.compile(value,X.UNIT);
      for (let j=1;j<(to?.length || 0);j++) openSets[1].add(key(to.slice(0,j)));
      $('setup-reference').value='';
      replace(value);
      if (skip) {from=null;dialog.querySelector('.setup-editor').hidden=true;}
      note(skip?'Path skipped in the preview. Its children move up one level.':'Match added to the preview. Apply to update the report.');
      return true;
    } catch (e) {note(e.message);$('setup-path').focus();return false;}
  }
  function init() {
    dialog=$('path-setup');
    const trigger=$('open-setup');
    X.on('layout',status);
    trigger.onclick=()=>{
      status();review=active;draft=structuredClone(X.alignment.spec);
      const groups=X.alignment.datasets;
      $('setup-dataset').innerHTML=groups.map(g=>'<option value="'+esc(g)+'">'+esc(X.groupName(g))+'</option>').join('');
      const candidates=active.members.flatMap(side=>groups.filter(g=>side.has(g)));
      $('setup-dataset').value=candidates.find(g=>[...active.paths.get(g).values()].some(r=>r.unmatched)) ??
        candidates[0] ?? groups[0];
      dataset();dialog.showModal();$('setup-search').focus();
    };
    $('setup-dataset').onchange=dataset;
    $('setup-reference').onchange=update;
    $('setup-search').oninput=drawTrees;
    $('setup-only').onchange=e=>replace({...spec(),only:e.target.checked});
    $('setup-filter').onclick=()=>{onlyUnmatched=!onlyUnmatched;update();};
    $('setup-match').onclick=()=>setMatch();
    $('setup-skip').onclick=()=>setMatch(true);
    $('setup-path').title='Separate names with /. Escape a slash in a name with a backslash.';
    $('setup-path').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();setMatch();}};
    $('setup-path').oninput=()=>{canApply();renderTree(target,1);};
    dialog.addEventListener('keydown',e=>e.stopPropagation());
    dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
    dialog.addEventListener('close',()=>{previews.clear();source=target=draft=from=null;trigger.focus();});
    dialog.onclick=e=>{
      if (busy) return;
      if (e.target.closest('[data-setup-close]')) {dialog.close();return;}
      const btn=e.target.closest('button');
      if (!btn) return;
      const side=Number(!!btn.closest('#setup-target'));
      if (btn.hasAttribute('data-fold')) {
        const path=btn.dataset.fold,set=openSets[side];
        if (btn.getAttribute('aria-expanded')==='true') {set.delete(path);closedSets[side].add(path);}
        else {set.add(path);closedSets[side].delete(path);}
        renderTree(side?target:source,side);
        const box=$(side?'setup-target':'setup-source');
        [...box.querySelectorAll('[data-fold]')].find(b=>b.dataset.fold===path)?.focus({preventScroll:true});
      } else if (btn.dataset.path) {
        const path=JSON.parse(btn.dataset.path);
        if (!side) {
          select(path);
          if (!e.detail) $('setup-path').focus({preventScroll:true});
        } else {$('setup-path').value=encode(path);canApply();drawTrees();}
      } else if (btn.hasAttribute('data-edit')) select(spec().rules[Number(btn.dataset.edit)].from);
      else if (btn.hasAttribute('data-remove')) {
        const index=Number(btn.dataset.remove);
        if (same(spec().rules[index].from,from)) {
          from=null;dialog.querySelector('.setup-editor').hidden=true;note('Select a recorded path to match.');
        }
        replace({...spec(),rules:spec().rules.filter((_,i)=>i!==index)});
      }
    };
    $('setup-apply').onclick=async()=>{
      if (busy || (pending() && !setMatch())) return;
      busy=true; dialog.setAttribute('aria-busy','true'); $('setup-apply').disabled=true;
      for (const el of dialog.children) if (el.id!=='setup-hint') el.inert=true;
      note('Updating span paths…');
      try { await X.alignment.apply(draft);dialog.close(); }
      catch(e) {note(e.message);$('setup-apply').disabled=false;}
      finally {busy=false;dialog.removeAttribute('aria-busy');for(const el of dialog.children)el.inert=false;}
    };
  }
  X.setup={init,status};
})();
