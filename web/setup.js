// Browse the recording and preview the shared paths for one dataset at a time.
(function () {
  'use strict';
  const X=window.TX, {$,esc}=X;
  const key=JSON.stringify, same=(a,b)=>key(a)===key(b);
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
  const openSets=[new Set(),new Set()], catalogs=new Map(), previews=new Map();
  const spec=()=>Object.hasOwn(draft,id) ? {rules:[],...draft[id]} : {rules:[],only:false};
  const rule=()=>spec().rules.find(r=>same(r.from,from));
  const note=text=>{$('setup-hint').textContent=text;};
  function renderTree(root,side) {
    const box=$(side?'setup-target':'setup-source'), needle=$('setup-search').value.trim().toLowerCase();
    const found=new Set();
    function find(n) {
      const match=n.name.toLowerCase().includes(needle);
      let below=false;
      for (const c of n.children.values()) if (find(c)) below=true;
      if (match || below) found.add(n);
      return match || below;
    }
    if (needle) for (const n of root.children.values()) find(n);
    const buttons=[];
    function append(n) {
      if (needle && !found.has(n)) return;
      const path=key(n.path), depth=n.path.length-1, active=side ? from && encode(n.path)===$('setup-path').value : same(from,n.path);
      const expanded=needle || openSets[side].has(path);
      const canFold=!needle && n.children.size;
      const stat=`${X.fmtInt(n.calls)} recorded calls · ${X.fmtTotal(n.us/1000)}`+(n.derived?' · includes derived intervals':'');
      buttons.push('<div class="match-row" style="--level:'+depth+'"><span>'+
        (canFold ? '<button type="button" class="quiet-btn" data-fold="'+esc(path)+'" aria-label="'+
        esc((expanded?'Collapse ':'Expand ')+n.name)+'" aria-expanded="'+!!expanded+'">'+X.icon(expanded?'chevron-down':'chevron-right',13)+'</button>' : '')+
        '</span><button type="button" data-path="'+esc(path)+'" aria-pressed="'+!!active+'"'+
        (depth===0 || (side && !from)?' disabled':'')+' title="'+esc(encode(n.path)+' · '+stat)+'"><span>'+X.highlightMatch(n.name,needle)+'</span>'+
        '<small>'+(!n.calls && n.derived?'Derived':'')+'</small><small>'+esc(X.fmtTotal(n.us/1000))+'</small></button></div>');
      if (expanded) for (const c of sorted(n)) append(c);
    }
    const sorted=n=>[...n.children.values()].sort((a,b)=>b.us-a.us || (a.name<b.name?-1:a.name>b.name?1:0));
    for (const n of sorted(root)) append(n);
    box.innerHTML=buttons.join('') || '<p class="setup-note">No matching paths</p>';
  }
  function drawTrees() {renderTree(source,0);renderTree(target,1);}
  const pending=()=>from && $('setup-path').value!==encode(rule()?.to || from);
  const canApply=()=>{$('setup-apply').disabled=!pending() && same(draft,X.alignment.spec);};
  function select(path) {
    from=path;
    const dest=rule()?.to || path;
    for (const [side,p] of [path,dest].entries())
      for (let j=1;j<p.length;j++) openSets[side].add(key(p.slice(0,j)));
    $('setup-path').value=encode(dest);
    dialog.querySelector('.setup-editor').hidden=false;
    note('Select a shared path, or enter a path with / between names.');
    canApply();drawTrees();
  }
  function update() {
    if (!catalogs.has(id)) catalogs.set(id,X.alignment.catalog(id));
    source=catalogs.get(id);
    const config=spec();
    const ref=$('setup-reference').value || id;
    const refSpec=Object.hasOwn(draft,ref) ? draft[ref] : {};
    const cacheKey=key([ref,refSpec]);
    if (!previews.has(cacheKey)) previews.set(cacheKey,ref===id && !config.only && !config.rules.length ? source : X.alignment.catalog(ref,refSpec));
    target=previews.get(cacheKey);
    $('setup-only').checked=!!config.only;
    const rules=$('setup-rules');
    rules.querySelector('summary').textContent='Matches ('+config.rules.length+')';
    rules.querySelector('div').innerHTML=config.rules.map((r,i)=>
      '<div class="match-rule"><button type="button" data-edit="'+i+'" title="Edit match">'+esc(encode(r.from))+' → '+esc(encode(r.to))+
      '</button><button type="button" class="quiet-btn" data-remove="'+i+'" aria-label="'+esc('Remove match for '+encode(r.from))+'">'+X.icon('trash-2',14)+'</button></div>').join('') || '<p class="setup-note">No matches in this dataset.</p>';
    canApply();
    drawTrees();
  }
  function replace(config) {
    if (config.rules.length || config.only) Object.defineProperty(draft,id,{value:config,writable:true,configurable:true,enumerable:true});
    else delete draft[id];
    update();
  }
  function dataset() {
    id=$('setup-dataset').value;
    $('setup-reference').innerHTML='<option value="">Preview</option>'+X.alignment.datasets.filter(g=>g!==id)
      .map(g=>'<option value="'+esc(g)+'">'+esc(X.groupName(g))+'</option>').join('');
    from=null;$('setup-path').value='';
    for (const set of openSets) {set.clear();set.add(key([X.UNIT]));}
    $('setup-search').value=''; dialog.querySelector('.setup-editor').hidden=true;
    note('Select a recorded path to match.');update();
  }
  function setMatch() {
    if (!from) return false;
    try {
      const to=decode($('setup-path').value);
      const rules=spec().rules.filter(r=>!same(r.from,from)).concat([{from,to}]);
      rules.sort((a,b)=>key(a.from)<key(b.from)?-1:1);
      const value={...spec(),rules};
      window.ViolinMatching.compile(value,X.UNIT);
      for (let j=1;j<to.length;j++) openSets[1].add(key(to.slice(0,j)));
      $('setup-reference').value='';
      replace(value);
      note('Match added to the preview. Apply to update the report.');
      return true;
    } catch (e) {note(e.message);$('setup-path').focus();return false;}
  }
  function init() {
    dialog=$('path-setup');
    const trigger=$('open-setup');
    X.on('layout',()=>{trigger.disabled=!X.layout.ready;});
    trigger.onclick=()=>{
      draft=structuredClone(X.alignment.spec); catalogs.clear();
      const groups=X.alignment.datasets;
      $('setup-dataset').innerHTML=groups.map(g=>'<option value="'+esc(g)+'">'+esc(X.groupName(g))+'</option>').join('');
      $('setup-dataset').value=groups.find(g=>X.S.side[g]==='left') ?? groups[0];
      dataset();dialog.showModal();$('setup-search').focus();
    };
    $('setup-dataset').onchange=dataset;
    $('setup-reference').onchange=update;
    $('setup-search').oninput=drawTrees;
    $('setup-only').onchange=e=>replace({...spec(),only:e.target.checked});
    $('setup-match').onclick=setMatch;
    $('setup-path').title='Separate names with /. Escape a slash in a name with a backslash.';
    $('setup-path').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();setMatch();}};
    $('setup-path').oninput=()=>{canApply();renderTree(target,1);};
    dialog.addEventListener('keydown',e=>e.stopPropagation());
    dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
    dialog.addEventListener('close',()=>{catalogs.clear();previews.clear();source=target=draft=from=null;trigger.focus();});
    dialog.onclick=e=>{
      if (busy) return;
      if (e.target.closest('[data-setup-close]')) {dialog.close();return;}
      const btn=e.target.closest('button');
      if (!btn) return;
      const side=Number(!!btn.closest('#setup-target'));
      if (btn.hasAttribute('data-fold')) {
        const path=btn.dataset.fold,set=openSets[side];
        if (set.has(path)) set.delete(path);else set.add(path);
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
  X.setup={init};
})();
