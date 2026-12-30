// Dataset presets are independent of the measurement layout.
(function () {
  'use strict';
  const X = window.TX, config = X.meta.report;
  const roles = {left:'Left', right:'Right', extra:'Extra', off:'Off'};
  const fields = ['left','right','extra'];
  // Normalize both embedded reports and browser presets at the boundary.
  function migrate(view) {
    if (!view || typeof view!=='object') return view;
    const {leftOutlines,rightOutlines,markers,...result}=view;
    for (const list of [leftOutlines,rightOutlines,markers]) if (list!==undefined) {
      if (!Array.isArray(list) || !Array.isArray(result.extra ?? [])) return null;
      result.extra=[...(result.extra || []),...list];
    }
    return result;
  }
  // Use recording order everywhere a dataset has its own input. Derived
  // groups retain their stable size order, including for default roles.
  const inputs=config?.inputs || X.RUNS;
  const order=new Map(inputs.map(({id},i)=>[id,i]));
  const groups=X.data.groups.slice().sort((a,b)=>
    (order.get(a.id) ?? inputs.length)-(order.get(b.id) ?? inputs.length));
  const known = new Set(groups.map(g => g.id));
  const libraryKey = 'violinoscope.dataset-presets.v1:' + (X.meta.datasetPresets ? JSON.stringify([location.pathname,X.meta.datasetPresets]) : config?.manifest_sha256 ||
    JSON.stringify([location.pathname, X.UNIT, [...known].sort()]));
  let views = [], selected = null, menuUI, matchId = null;
  const selector = X.$('comparison-presets');
  const sameRoles = (a, b) => fields.every(key => {
      const first = new Set(a[key] || []), second = b[key] || [];
      return first.size === second.length && second.every(id => first.has(id));
    });
  function current() {
    const view = {flameMode:X.S.compareFlame ? 'compare' : 'merged'};
    for (const group of groups) {
      const field = X.S.side[group.id];
      if (field!=='off') (view[field] ||= []).push(group.id);
    }
    return view;
  }
  function apply(view) {
    for (const group of groups) X.S.side[group.id] = 'off';
    for (const role of fields)
      for (const id of view[role] || []) if (known.has(id)) X.S.side[id] = role;
    X.S.compareFlame = view.flameMode === 'compare' ||
      (view.flameMode === undefined && X.S.tab === 'profile' && X.S.prof === 'compare' && !!view.left?.length && !!view.right?.length);
  }
  function select(id, render = true) {
    const view = views.find(item => item.id === id);
    if (!view) throw Error('Unknown dataset preset');
    selected = id;
    apply(view);
    if (render) changed();
  }
  function setRole(id,role) {
    if (!known.has(id) || !Object.hasOwn(roles,role)) throw Error('Unknown dataset or role');
    X.S.side[id]=role;
    const sides=Object.values(X.S.side);
    if (!sides.includes('left') || !sides.includes('right')) X.S.compareFlame=false;
    changed();
  }
  function changed() {
    const state = X.S;

    X.dropHiddenSelection();
    X.spans.invalidate();
    if (state.tab === 'profile' && state.prof === 'compare' && !state.compareFlame) X.go('profile','flame');
    else if (state.compareFlame && state.tab === 'profile') X.go('profile','compare');
    else X.render();
  }
  function valid(view) {
    if (!view || typeof view.id !== 'string' || !view.id || typeof view.name !== 'string' || !view.name.trim()) return false;
    const members = [];
    for (const field of fields) {
      if (view[field] !== undefined && !Array.isArray(view[field])) return false;
      for (const id of view[field] || []) members.push(id);
    }
    return members.every(id => known.has(id)) && new Set(members).size === members.length &&
      ['merged','compare'].includes(view.flameMode || 'merged') &&
      (view.flameMode !== 'compare' || (view.left?.length && view.right?.length));
  }
  function exportState() {
    return {views, selected, current:current()};
  }
  function persist() {
    X.storeLocal(libraryKey,exportState());
  }
  let prefix='';
  function shortName(id) {
    const name=X.groupName(id);
    return name.startsWith(prefix) ? name.slice(prefix.length) : name;
  }
  function refresh() {
    const state = current();
    const matches = v => sameRoles(v,state) && (v.flameMode === undefined || v.flameMode === state.flameMode);
    const match = views.find(v => v.id === selected && matches(v)) || views.find(matches);
    if (match) selected = match.id;
    matchId=match?.id ?? null;
    const label=X.$('dataset-preset-name');
    label.textContent=views.length ? match?.name || 'Custom' : '';
    label.title=label.textContent;
    label.hidden=!views.length;
    // Omit whole components already shown in the preset label. A preset can
    // name both a workload and a comparison, while inputs share just the workload.
    prefix='';
    for (const part of match?.name.split(' · ') || []) {
      const next=prefix+part+' · ';
      if (!groups.every(({id})=>X.S.side[id]==='off' ||
          X.groupName(id).startsWith(next) && X.groupName(id).length>next.length)) break;
      prefix=next;
    }
    if (X.T && X.S.view!=='setup') X.datasetMenu.render();
    menuUI?.render();
  }
  function create(copy) {
    const old=views.find(v=>v.id===selected);
    const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
    const view=copy ? {...old,id,name:old.name+' copy'} : {...current(),id,name:'New preset'};
    const index=copy ? views.indexOf(old)+1 : views.length;
    views.splice(index,0,view);select(id);persist();refresh();menuUI.edit(index);
  }
  function init() {
    let saved = X.meta.datasetPresets;
    try { saved = JSON.parse(localStorage.getItem(libraryKey)) || saved; } catch (_) {}
    if (Array.isArray(saved?.views)) saved={...saved,views:saved.views.map(migrate),current:migrate(saved.current)};
    if (saved?.current && Array.isArray(saved.views) && saved.views.every(valid) &&
        new Set(saved.views.map(v => v.id)).size === saved.views.length &&
        valid({...saved.current, id:'current', name:'Current'})) {
      views = structuredClone(saved.views);
      selected = views.some(v => v.id === saved.selected) ? saved.selected : null;
      apply(saved.current);
    } else {
      views = structuredClone(config?.views || []).map(migrate);
      if (views.length) select(views[0].id, false);
    }
    menuUI=X.presetMenu({
      button:selector,menu:X.$('dataset-menu'),library:X.$('dataset-library'),title:'Presets',prefix:'preset',
      entries:()=>views,active:()=>matchId,choose:id=>{select(id);persist();},
      rename:(id,name)=>{views.find(v=>v.id===id).name=name;persist();refresh();},
      remove:id=>{views=views.filter(v=>v.id!==id);if(selected===id)selected=null;refresh();persist();},
      reorder:(a,b)=>{views.splice(b,0,views.splice(a,1)[0]);persist();},
      actions:()=>{
        const old=views.find(v=>v.id===selected);
        const items=[['new','plus','Save as a new preset',()=>create(false)]];
        if(old) items.push(['copy','copy','Duplicate '+old.name,()=>create(true)]);
        if(old && (!matchId || (old.flameMode || 'merged')!==current().flameMode)) items.push(['update','save','Save changes to '+old.name,()=>{
          views[views.indexOf(old)]={...current(),id:old.id,name:old.name};refresh();persist();
        }]);
        return items;
      }
    });
    refresh();
  }
  function audit() {
    const rows=[],visit=n=>{
      const available=X.layout.availability(n.id),ms=X.layout.msOf(n.id);
      rows.push({id:n.id,label:X.layout.label(n.id),sources:n.sources || (n.span?[n.span]:null),scope:n.scope || null,
        datasets:X.data.groups.map(g=>({id:g.id,units:g.units.length,observed:g.units.filter(i=>available[i]).length,
          totalMs:g.units.reduce((sum,i)=>sum+ms[i],0)}))});
      n.children.forEach(visit);
    };
    const state=X.layout.state();visit(state.main);state.projections.forEach(visit);
    return {view:matchId,
      layout:X.layoutFiles.encode(X.layouts.current()),rows};
  }
  X.report = {roles, init, select, audit, groups:() => groups, refresh, exportState, setRole, shortName};
})();
