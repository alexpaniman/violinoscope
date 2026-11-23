// Dataset presets are independent of the measurement layout.
(function () {
  'use strict';
  const X = window.TX, config = X.meta.report;
  const roles = {left:'Left fill', right:'Right fill', leftOutlines:'Left outline',
    rightOutlines:'Right outline', marker:'Dots', off:'Disabled'};
  const fields = {left:'left', right:'right', leftOutlines:'leftOutlines', rightOutlines:'rightOutlines', marker:'markers'};
  const groupsById = new Map(X.data.groups.map(group => [group.id, group]));
  const groups = config ? config.inputs.map(input => groupsById.get(input.id)) : X.data.groups;
  const known = new Set(groups.map(g => g.id));
  const libraryKey = 'violinoscope.dataset-presets.v1:' + (X.meta.datasetPresets ? JSON.stringify([location.pathname,X.meta.datasetPresets]) : config?.manifest_sha256 ||
    JSON.stringify([location.pathname, X.UNIT, [...known].sort()]));
  let views = [], selected = null, menuMarkup = null;
  const selector = X.$('comparison-presets');
  const matches = (a, b) => (a.flameMode || 'merged') === b.flameMode &&
    Object.values(fields).every(key => {
      const first = new Set(a[key] || []), second = b[key] || [];
      return first.size === second.length && second.every(id => first.has(id));
    });
  function current() {
    const view = {flameMode:X.S.compareFlame ? 'compare' : 'merged'};
    for (const group of groups) {
      const field = fields[X.S.side[group.id]];
      if (field) (view[field] ||= []).push(group.id);
    }
    return view;
  }
  function apply(view) {
    for (const group of groups) X.S.side[group.id] = 'off';
    for (const [role, field] of Object.entries(fields))
      for (const id of view[field] || []) if (known.has(id)) X.S.side[id] = role;
    X.S.compareFlame = view.flameMode === 'compare';
    if (X.S.compareFlame || X.S.prof === 'compare') X.S.prof = X.S.compareFlame ? 'compare' : 'flame';
  }
  function select(id, render = true) {
    const view = views.find(item => item.id === id);
    if (!view) throw Error('Unknown dataset preset');
    selected = id;
    apply(view);
    if (render) changed();
  }
  function changed() {
    const state = X.S;
    X.comparison.clearQuery();
    if (state.sel !== null && !X.included(X.data.units[state.sel].g)) X.select(null);
    X.spans.invalidate();
    if (state.tab === 'profile' && ['flame','compare'].includes(state.prof))
      X.go('profile', state.compareFlame ? 'compare' : 'flame');
    else X.render();
  }
  function valid(view) {
    if (!view || typeof view.id !== 'string' || !view.id || typeof view.name !== 'string' || !view.name.trim()) return false;
    const members = [];
    for (const field of Object.values(fields)) {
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
    try { localStorage.setItem(libraryKey, JSON.stringify(exportState())); }
    catch (_) { X.toast('Browser storage is unavailable. Download the page to keep the presets.'); }
  }
  function refresh() {
    const state = current();
    const match = views.find(v => v.id === selected && matches(v,state)) || views.find(v => matches(v,state));
    if (match) selected = match.id;
    const index = views.findIndex(v => v.id === selected);
    const actions = [['new','Save as…']];
    if (index >= 0) {
      actions.push(['update','Save changes to ' + views[index].name], ['copy','Copy preset…'], ['rename','Rename preset…']);
      if (index > 0) actions.push(['up','Move preset up']);
      if (index + 1 < views.length) actions.push(['down','Move preset down']);
      actions.push(['delete','Delete preset…']);
    }
    const option = (value,label) => '<option value="'+X.esc(value)+'">'+X.esc(label)+'</option>';
    const html = option('custom','Custom') + views.map(v => option('view:'+v.id,v.name)).join('') +
      '<optgroup label="Manage presets">' + actions.map(([id,label]) => option(id,label)).join('') + '</optgroup>';
    if (menuMarkup !== html) { selector.innerHTML = html; menuMarkup = html; }
    selector.value = match ? 'view:'+match.id : 'custom';
    selector.hidden = groups.length < 2 && !views.length;
  }
  function command(action) {
    const index = views.findIndex(v => v.id === selected), old = views[index];
    if (action.startsWith('view:')) select(action.slice(5));
    else if (action === 'new' || action === 'copy' || action === 'rename') {
      const initial = action === 'rename' ? old.name : action === 'copy' ? old.name + ' copy' : '';
      const name = window.prompt('Preset name',initial)?.trim();
      if (!name) return refresh();
      if (action === 'rename') old.name = name;
      else {
        const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2,'0')).join('');
        views.splice(action === 'copy' ? index + 1 : views.length, 0,
          {...(action === 'copy' ? old : current()), id, name});
        select(id);
      }
    } else if (action === 'update') views[index] = {...current(), id:old.id, name:old.name};
    else if (action === 'delete') {
      if (!window.confirm('Delete preset “'+old.name+'”?')) return refresh();
      views.splice(index,1);
      selected = null;
    } else if (action === 'up' || action === 'down') {
      const target = index + (action === 'up' ? -1 : 1);
      [views[index], views[target]] = [views[target], views[index]];
    }
    persist();
    refresh();
  }
  function init() {
    views = structuredClone(config?.views || []);
    let saved = X.meta.datasetPresets;
    try { saved = JSON.parse(localStorage.getItem(libraryKey)) || saved; } catch (_) {}
    if (saved && Array.isArray(saved.views) && saved.views.every(valid) &&
        new Set(saved.views.map(v => v.id)).size === saved.views.length &&
        valid({...saved.current, id:'current', name:'Current'})) {
      views = saved.views;
      selected = views.some(v => v.id === saved.selected) ? saved.selected : null;
      apply(saved.current);
    } else if (views.length) select(views[0].id, false);
    selector.addEventListener('change', () => command(selector.value));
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
    return {view:selector.value.startsWith('view:') ? selector.value.slice(5) : null,
      layout:X.layoutFiles.encode(X.layouts.current()),rows};
  }
  X.report = {roles, init, select, audit, groups:() => groups, refresh, exportState, changed};
})();
