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
  const history=[], cursor=[null,null];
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
  const info=path=>review.paths.get(id)?.get(key(path));
  const pendingCount=()=>[...review.paths.get(id).values()].filter(row=>row.unmatched).length;
  const boxOf=side=>$(side?'setup-target':'setup-source');
  const searchOf=side=>$(side?'setup-target-search':'setup-search');
  const dirty=()=>!same(draft,X.alignment.spec);
  let savedText='',sameName=false;
  const typing=()=>from && $('setup-path').value!==savedText;

  function datasetOptions(groups) {
    const labels=['Other datasets','Left fill','Right fill','Both fills'];
    return [1,2,3,0].map(side=>{
      const ids=groups.filter(g=>Number(review.members[0].has(g))+2*Number(review.members[1].has(g))===side);
      return ids.length ? '<optgroup label="'+labels[side]+'">'+ids.map(g=>
        '<option value="'+esc(g)+'">'+esc(X.groupName(g))+'</option>').join('')+'</optgroup>' : '';
    }).join('');
  }
  function controls() {
    $('setup-apply').disabled=!dirty() && !typing();
    $('setup-match').disabled=!typing();
    $('setup-undo').disabled=!history.length;
    $('setup-undo').title=history.length?'Undo '+history.at(-1).label:'No edits to undo';
    $('setup-only').checked=!!spec().only;
  }
  function showSelection() {
    const focused=document.activeElement;
    const row=from && info(from);
    const explicit=from && spec().rules.find(r=>same(r.from,from));
    const label=from ? encode(from) : 'Select a recorded path';
    const display=$('setup-from');
    display.replaceChildren();
    if (from) {
      const parent=document.createElement('span'),leaf=document.createElement('span');
      parent.className='setup-ancestors';parent.textContent=encode(from.slice(0,-1))+' / ';
      leaf.className='setup-leaf';leaf.textContent=from.at(-1);
      display.append(parent,leaf);
    } else display.textContent=label;
    $('setup-from').title=from ? label : '';
    const input=$('setup-path');
    savedText=row?.to && (explicit || row.shared || !row.unmatched) ? encode(row.to) : '';
    input.value=savedText;
    input.disabled=!from;
    input.removeAttribute('aria-invalid');
    input.placeholder=row && !row.to ? 'Skipped' : from ? X.UNIT+' / …' : 'Select a recorded path first';
    $('setup-skip').disabled=!row?.to;
    const count=from ? previews.get($('setup-reference').value || id)?.byName.get(from.at(-1)) || 0 : 0;
    const sameButton=$('setup-same');
    sameButton.hidden=!count;
    if (!count) sameName=false;
    sameButton.setAttribute('aria-pressed',String(sameName));
    sameButton.textContent='Same name ('+count+')';
    if (from) sameButton.title='Find destination paths named '+from.at(-1);
    controls();
    if (focused?.disabled && dialog.open) (from && focusRow(0,key(from))) || $('setup-search').focus();
  }
  function focusRow(side,path) {
    const tree=boxOf(side), prev=tree.querySelector('[tabindex="0"]');
    const next=[...tree.querySelectorAll('[data-path]')].find(el=>el.dataset.path===path);
    if (!next) return false;
    if (prev) prev.tabIndex=-1;
    cursor[side]=path;next.tabIndex=0;next.focus({preventScroll:true});
    const bounds=tree.getBoundingClientRect(), row=next.getBoundingClientRect();
    if (row.top<bounds.top) tree.scrollTop+=row.top-bounds.top;
    else if (row.bottom>bounds.bottom) tree.scrollTop+=row.bottom-bounds.bottom;
    return true;
  }
  function pane(side,focus=false) {
    dialog.dataset.pane=String(side);
    const step=$('setup-step'),button=step.children[side];
    for (const b of step.children) b.setAttribute('aria-pressed',String(b===button));
    if (focus && dialog.open && step.offsetWidth) {
      if (!focusRow(side,cursor[side])) button.focus({preventScroll:true});
    }
  }
  function renderTree(side) {
    const box=boxOf(side), root=side?target:source, needle=searchOf(side).value.trim().toLowerCase();
    const filter=!side && onlyUnmatched && !$('setup-filter').hidden;
    const visible=new Set(), selected=from && key(from);
    // Keep the selected source available after a match removes it from the review queue.
    function find(n) {
      const matches=side && sameName ? n.name===from?.at(-1) : n.name.toLowerCase().includes(needle);
      let show=matches && (!filter || n.key===selected || info(n.path)?.unmatched);
      for (const child of n.children.values()) if (find(child)) show=true;
      if (show) visible.add(n);
      return show;
    }
    const limited=needle || filter || (side && sameName);
    if (limited) for (const n of root.children.values()) find(n);
    const buttons=[];
    const selectedTo=from && info(from)?.to;
    function branch(parent) {
      const kids=[...parent.children.values()].filter(n=>!limited || visible.has(n))
        .sort((a,b)=>b.us-a.us || (a.name<b.name?-1:a.name>b.name?1:0));
      kids.forEach((n,index)=>{
        const row=!side && info(n.path), depth=n.path.length-1, path=n.key;
        const chosen=side ? same(n.path,selectedTo) : path===selected;
        const hasKids=[...n.children.values()].some(child=>!limited || visible.has(child));
        const expanded=!closedSets[side].has(path) && (needle || (side && sameName) || openSets[side].has(path) || (filter && !row?.unmatched));
        const state=!depth ? '' : row ? (!row.to?'Skipped':row.unmatched?(filter?'':'Unmatched'):filter?'Shared':'') :
          !n.calls && n.derived?'Derived':'';
        const title=encode(n.path)+' · '+X.fmtInt(n.calls)+' recorded calls · '+X.fmtTotal(n.us/1000);
        const fold=hasKids ? X.icon(expanded?'chevron-down':'chevron-right',13) : '';
        buttons.push('<button type="button" class="match-row" role="treeitem" tabindex="-1" aria-level="'+(depth+1)+
          '" aria-posinset="'+(index+1)+'" aria-setsize="'+kids.length+'" aria-selected="'+!!chosen+'"'+
          (hasKids?' aria-expanded="'+!!expanded+'"':'')+' data-path="'+esc(path)+'" title="'+esc(title)+'" style="--level:'+depth+'">'+
          '<span class="match-fold"'+(hasKids?' data-fold':'')+'>'+fold+'</span><span class="match-name">'+X.highlightMatch(n.name,needle)+'</span>'+
          (state?'<small>'+esc(state)+'</small>':'')+'<small class="match-time">'+esc(X.fmtTotal(n.us/1000))+'</small></button>');
        if (hasKids && expanded) branch(n);
      });
    }
    branch(root);
    const focused=box.contains(document.activeElement), scroll=box.scrollTop;
    box.innerHTML=buttons.join('') || '<p class="setup-empty">'+(needle?'No paths match this search.':filter?'All paths in this dataset have been reviewed.':'No recorded paths.')+'</p>';
    const rows=[...box.querySelectorAll('[data-path]')];
    const tab=rows.find(el=>el.dataset.path===cursor[side]) || rows.find(el=>el.getAttribute('aria-selected')==='true') || rows[0];
    if (tab) {cursor[side]=tab.dataset.path;tab.tabIndex=0;}
    box.scrollTop=scroll;
    if (focused && !(tab && focusRow(side,tab.dataset.path))) searchOf(side).focus({preventScroll:true});
  }
  function reveal(path,side) {
    for (let j=1;j<path.length;j++) {
      const parent=key(path.slice(0,j));openSets[side].add(parent);closedSets[side].delete(parent);
    }
  }
  function select(path) {
    sameName=false;from=path;
    reveal(path,0);
    const dest=info(path)?.to;
    if (dest) reveal(dest,1);
    cursor[0]=key(path);
    showSelection();renderTree(0);renderTree(1);
    const row=info(path), explicit=spec().rules.some(rule=>same(rule.from,path));
    note(!row?.to ? 'Skipped. Choose a destination to restore this path.' :
      row.shared ? (explicit?'This translation matches on both sides.':'This path already matches on both sides.') :
      row.unmatched ? 'No matching path on the other side.' : 'Recorded in '+X.groupName(id)+'.');
  }
  function renderRules() {
    const rules=spec().rules, box=$('setup-rules');
    box.querySelector('summary').textContent='Translation table ('+rules.length+')';
    box.querySelector('div').innerHTML=rules.map((r,i)=>{
      const action=r.to?encode(r.to):'Skipped', src=encode(r.from);
      return '<div class="match-rule"><button type="button" data-edit="'+i+'" title="'+esc('Edit '+src)+'"><span>'+esc(src)+'</span>'+
        '<span class="match-rule-dest">'+X.icon('chevron-right',12)+esc(action)+'</span></button>'+
        '<button type="button" class="quiet-btn" data-remove="'+i+'" aria-label="'+esc('Remove rule for '+src)+'">'+X.icon('trash-2',14)+'</button></div>';
    }).join('') || '<p class="setup-empty">No translations or skips for this dataset.</p>';
  }
  function update() {
    source=X.alignment.catalog(id);
    const ref=$('setup-reference').value || id, refSpec=Object.hasOwn(draft,ref)?draft[ref]:{};
    const signature=key(refSpec);
    if (previews.get(ref)?.signature!==signature) {
      const tree=X.alignment.catalog(ref,refSpec), byName=new Map();
      function count(n) {
        if (n.path.length>1) byName.set(n.name,(byName.get(n.name)||0)+1);
        for (const child of n.children.values()) count(child);
      }
      for (const n of tree.children.values()) count(n);
      previews.set(ref,{signature,tree,byName});
    }
    target=previews.get(ref).tree;
    const filter=$('setup-filter');
    filter.hidden=!review.paired || !review.members.some(side=>side.has(id));
    filter.setAttribute('aria-pressed',String(onlyUnmatched));
    filter.textContent='Unmatched ('+pendingCount()+')';
    $('setup-only-label').textContent='Keep only matched paths in '+X.groupName(id);
    filter.title=onlyUnmatched?'Show all recorded paths':'Show only paths that need review';
    renderRules();showSelection();renderTree(0);renderTree(1);
  }
  function replace(config,label) {
    if (config.only) {
      const free={...config,only:false};delete free.admitted;
      const admitted=X.alignment.review({...draft,[id]:free},X.S.side);
      if (admitted.paired && admitted.members.some(side=>side.has(id))) {
        const manual=new Set(free.rules.map(r=>key(r.from)));
        config.admitted=[...admitted.paths.get(id).values()].filter(r=>r.sides && r.shared && !manual.has(key(r.from)))
          .map(({from,to})=>({from,to})).sort(bySource);
      }
    } else delete config.admitted;
    const next={...draft,[id]:config};
    if (!config.rules.length && !config.only) delete next[id];
    if (!same(next,draft)) {
      history.push({before:draft,id,from,ref:$('setup-reference').value,label,onlyUnmatched,sameName,
        searches:[searchOf(0).value,searchOf(1).value]});
      draft=next;review=X.alignment.review(draft,X.S.side);
    }
    update();
  }
  function dataset() {
    id=$('setup-dataset').value;
    $('setup-reference').innerHTML='<option value="">This dataset · preview</option>'+datasetOptions(X.alignment.datasets.filter(g=>g!==id));
    const opposite=review.members[review.members[0].has(id)?1:0];
    $('setup-reference').value=X.alignment.datasets.find(g=>g!==id && opposite.has(g)) || '';
    onlyUnmatched=!!pendingCount();from=null;sameName=false;pane(0);
    for (const side of [0,1]) {
      closedSets[side].clear();openSets[side].clear();openSets[side].add(key([X.UNIT]));
      cursor[side]=null;searchOf(side).value='';boxOf(side).scrollTop=0;
    }
    update();
    note(review.paired ? review.shared+' shared paths · '+review.unmatched+' unmatched across both sides' : 'Select a recorded path to match.');
  }
  function stage(to) {
    if (!from) return false;
    try {
      if (to && info(from)?.shared && same(info(from).to,to) && !spec().only) {
        showSelection();pane(0,true);note('This path already matches.');return true;
      }
      const rules=spec().rules.filter(r=>!same(r.from,from)).concat([{from,to}]).sort(bySource);
      const value={...spec(),rules};
      if (value.admitted) value.admitted=value.admitted.filter(r=>!same(r.from,from));
      window.ViolinMatching.compile(value,X.UNIT);
      if (to) reveal(to,1);
      replace(value,to?'match':'skip');
      pane(0,true);
      note(to?'Match staged. Apply changes to update the report.':'Skip staged. The children move up one level.');
      return true;
    } catch (e) {return invalid(e.message);}
  }
  function invalid(message) {
    $('setup-path').setAttribute('aria-invalid','true');note(message);$('setup-path').focus();return false;
  }
  function submitText() {
    if (!typing()) return true;
    try {
      const path=decode($('setup-path').value);
      if (path[0]!==X.UNIT || path.length<2 || path.some(s=>!s))
        return invalid('Start with '+X.UNIT+' / and enter a span name after each slash.');
      return stage(path);
    } catch (e) {return invalid(e.message);}
  }
  function undo() {
    const entry=history.pop();
    if (!entry) return;
    draft=entry.before;review=X.alignment.review(draft,X.S.side);
    if (id!==entry.id) {$('setup-dataset').value=entry.id;dataset();}
    $('setup-reference').value=entry.ref;from=entry.from;
    onlyUnmatched=entry.onlyUnmatched;sameName=entry.sameName;
    for (const side of [0,1]) searchOf(side).value=entry.searches[side];
    if (from) reveal(from,0);
    update();pane(0);note('Undid '+entry.label+'.');
    if (from) focusRow(0,key(from));
    if (history.length) $('setup-undo').focus({preventScroll:true});
    else if (!from) $('setup-search').focus({preventScroll:true});
  }
  function toggle(side,el) {
    const path=el.dataset.path;
    if (!el.hasAttribute('aria-expanded')) return;
    if (el.getAttribute('aria-expanded')==='true') {openSets[side].delete(path);closedSets[side].add(path);}
    else {openSets[side].add(path);closedSets[side].delete(path);}
    cursor[side]=path;renderTree(side);focusRow(side,path);
  }
  function treeKeys(e,side) {
    const el=e.target.closest('[data-path]');
    if (!el) return;
    const list=[...boxOf(side).querySelectorAll('[data-path]')], i=list.indexOf(el), path=JSON.parse(el.dataset.path);
    let next;
    switch(e.key) {
      case 'ArrowDown': next=list[i+1];break;
      case 'ArrowUp': next=list[i-1];break;
      case 'Home': next=list[0];break;
      case 'End': next=list.at(-1);break;
      case 'ArrowRight':
        if (el.getAttribute('aria-expanded')==='false') toggle(side,el);
        else if (el.getAttribute('aria-expanded')==='true') next=list[i+1];
        break;
      case 'ArrowLeft':
        if (el.getAttribute('aria-expanded')==='true') toggle(side,el);
        else next=list.find(b=>b.dataset.path===key(path.slice(0,-1)));
        break;
      default:return;
    }
    e.preventDefault();if (next) focusRow(side,next.dataset.path);
  }
  function init() {
    dialog=$('path-setup');
    const trigger=$('open-setup');
    X.on('layout',status);
    trigger.onclick=()=>{
      status();review=active;draft=X.alignment.spec;history.length=0;
      const groups=X.alignment.datasets;
      $('setup-dataset').innerHTML=datasetOptions(groups);
      const candidates=active.members.flatMap(side=>groups.filter(g=>side.has(g)));
      $('setup-dataset').value=candidates.find(g=>[...active.paths.get(g).values()].some(r=>r.unmatched)) ??
        candidates[0] ?? groups[0];
      $('setup-rules').open=false;
      dataset();dialog.showModal();$('setup-search').focus({preventScroll:true});
    };
    $('setup-dataset').onchange=()=>{
      if (!submitText()) {$('setup-dataset').value=id;return;}
      dataset();
    };
    $('setup-reference').onchange=()=>{
      sameName=false;
      if (typing()) {const text=$('setup-path').value;update();$('setup-path').value=text;controls();}
      else update();
    };
    for (const side of [0,1]) {
      searchOf(side).oninput=()=>{
        if (side) {sameName=false;$('setup-same').setAttribute('aria-pressed','false');}
        closedSets[side].clear();renderTree(side);
      };
      searchOf(side).onkeydown=e=>{
        if (e.key==='ArrowDown' && cursor[side]) {e.preventDefault();focusRow(side,cursor[side]);}
      };
      boxOf(side).onkeydown=e=>treeKeys(e,side);
      boxOf(side).onclick=e=>{
        const el=e.target.closest('[data-path]');
        if (!el || busy) return;
        const path=JSON.parse(el.dataset.path);
        cursor[side]=el.dataset.path;
        if (e.target.closest('[data-fold]') || path.length===1) {toggle(side,el);return;}
        if (!side) {if (submitText()) {select(path);pane(1,true);}}
        else if (from) stage(path);
        else note('Select a recorded path first.');
      };
    }
    $('setup-step').onclick=e=>{const b=e.target.closest('[data-setup-pane]');if (b) pane(Number(b.dataset.setupPane),true);};
    $('setup-only').onchange=e=>{const only=e.target.checked;if (submitText()) replace({...spec(),only},'filter change');else controls();};
    $('setup-filter').onclick=()=>{
      onlyUnmatched=!onlyUnmatched;$('setup-filter').setAttribute('aria-pressed',String(onlyUnmatched));
      $('setup-filter').title=onlyUnmatched?'Show all recorded paths':'Show only paths that need review';renderTree(0);
    };
    $('setup-same').onclick=()=>{
      sameName=!sameName;
      if (sameName) {searchOf(1).value='';closedSets[1].clear();}
      $('setup-same').setAttribute('aria-pressed',String(sameName));renderTree(1);boxOf(1).scrollTop=0;
    };
    $('setup-skip').onclick=()=>stage(null);
    $('setup-match').onclick=submitText;
    $('setup-undo').onclick=undo;
    $('setup-path').title='Separate names with /. Use a backslash before a slash in a name.';
    $('setup-path').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();submitText();}};
    $('setup-path').oninput=()=>{$('setup-path').removeAttribute('aria-invalid');controls();};
    $('setup-rules').onclick=e=>{
      const btn=e.target.closest('button');
      if (!btn) return;
      const rule=spec().rules[Number(btn.dataset.edit ?? btn.dataset.remove)];
      if (!rule || !submitText()) return;
      if (btn.hasAttribute('data-edit')) {
        searchOf(0).value='';select(rule.from);$('setup-rules').open=false;pane(0);focusRow(0,key(rule.from));
      } else {
        const rules=spec().rules.filter(r=>!same(r.from,rule.from));
        replace({...spec(),rules},'rule removal');note('Rule removed from this draft.');
        $('setup-rules').querySelector('summary').focus();
      }
    };
    // Report-wide shortcuts, pasted layouts and outside-click handlers belong to the background.
    dialog.addEventListener('keydown',e=>{
      if (!busy && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase()==='z' &&
          !e.target.closest('input[type=search],#setup-path') && history.length) {
        e.preventDefault();undo();
      }
      e.stopPropagation();
    });
    for (const event of ['pointerdown','paste'])
      dialog.addEventListener(event,e=>e.stopPropagation());
    for (const event of ['dragover','drop']) dialog.addEventListener(event,e=>{
      e.stopPropagation();
      if ([...e.dataTransfer.types].includes('Files')) e.preventDefault();
    });
    dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
    dialog.addEventListener('close',()=>{previews.clear();history.length=0;source=target=draft=from=null;trigger.focus({preventScroll:true});});
    for (const button of dialog.querySelectorAll('[data-setup-close]')) button.onclick=()=>{if (!busy) dialog.close();};
    $('setup-apply').onclick=async()=>{
      if (busy || !submitText()) return;
      busy=true;dialog.setAttribute('aria-busy','true');
      for (const el of dialog.children) if (!el.classList.contains('setup-feedback')) el.inert=true;
      $('setup-undo').disabled=true;note('Updating span paths…');
      try {await X.alignment.apply(draft);dialog.close();}
      catch(e) {note(e.message);}
      finally {busy=false;dialog.removeAttribute('aria-busy');for(const el of dialog.children)el.inert=false;controls();}
    };
  }
  X.setup={init,status};
})();
