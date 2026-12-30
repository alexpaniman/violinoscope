// Display roles are independent of presets and measurement layouts. A
// disabled dataset remains in the list and keeps its filtered count.
(function () {
  'use strict';
  const X=window.TX, {S,$,esc}=X;
  X.glyph = (kind, color, title) => {
    const t = title ? `<title>${esc(title)}</title>` : '';
    const svg = (inner) => `<svg width="12" height="12" viewBox="0 0 12 12"${title ? ' role="img"' : ' aria-hidden="true"'}>${t}${inner}</svg>`;
    if (kind === 'left') return svg(`<path d="M6 1.5A4.5 4.5 0 0 0 6 10.5Z" fill="${color}"/><path d="M6 1.5A4.5 4.5 0 0 1 6 10.5" fill="none" stroke="${color}" stroke-opacity="0.35"/>`);
    if (kind === 'right') return svg(`<path d="M6 1.5A4.5 4.5 0 0 1 6 10.5Z" fill="${color}"/><path d="M6 1.5A4.5 4.5 0 0 0 6 10.5" fill="none" stroke="${color}" stroke-opacity="0.35"/>`);
    if (kind === 'off') return svg(`<circle cx="6" cy="6" r="4" fill="none" stroke="${color}" stroke-width="1.2" stroke-dasharray="1.5 1.5"/>`);
    return svg(`<path d="M6 .8L11.2 6 6 11.2 .8 6Z" fill="${color}"/>`);
  };

  const rows=[];
  let lastSummary, timeline;
  function init() {
    const roles=Object.entries(X.report.roles);
    for (const {id,units} of X.report.groups()) {
      const row=document.createElement('div'), name=X.groupName(id);
      row.className='dataset-role';
      row.dataset.g=id;
      row.setAttribute('role','radiogroup');
      row.setAttribute('aria-label',name);
      const choices=roles.map(([value,label]) =>
        `<label class="dataset-choice" title="${esc(label)}"><input type="radio" name="dataset-role:${esc(id)}" value="${value}" aria-label="${esc(label)}">${X.glyph(value,'currentColor')}</label>`);
      row.innerHTML=`<span class="name">${esc(name)}</span><span class="n"></span><div class="role-options">${choices.join('')}</div>`;
      $('dataset-roles').appendChild(row);
      const sources=new Set();
      for (const i of units) sources.add(X.runOf(i));
      const runs=[...sources].sort((a,b)=>a-b);
      rows.push({id,name,row,total:row.querySelector('.n'),runs});
    }
    $('dataset-roles').addEventListener('change',e=>{
      const control=e.target.closest('input[type=radio]');
      if (control) X.report.setRole(control.closest('.dataset-role').dataset.g,control.value);
    });
  }
  function render() {
    const {counts}=X.unitsInView(true), active=[];
    const comparing=S.tab==='profile' && S.prof==='compare';
    const merged=!comparing && (S.tab==='profile' || S.view==='spans');
    const extra=merged && S.sel!==null && S.side[X.data.units[S.sel].g]==='extra' ? X.data.units[S.sel].g : null;
    const scoped=merged && X.profileScope().units!==X.allInView();
    const scope=$('dataset-scope');
    scope.hidden=!(comparing || scoped) || !rows.some(r=>S.side[r.id]==='extra');
    scope.textContent=comparing ? 'Only Left and Right are compared.' : extra!==null ?
      'Showing the selected Extra.' : 'Extras are separate. Select a dot to inspect its calls.';
    if (timeline!==S.timeline) {
      timeline=S.timeline;
      for (const r of rows) r.titles=r.runs.map(X.runTitle).join('\n');
    }
    const showing=rows.filter(r=>S.side[r.id]!=='off').map(r=>X.report.shortName(r.id));
    const tail=showing[0]?.match(/ · [^·]+$/)?.[0];
    const common=tail && showing.length>1 && showing.every(n=>n.length>tail.length && n.endsWith(tail));
    for (const {id,name,row,total,titles} of rows) {
      const role=S.side[id], count=X.fmtInt(counts.get(id) || 0);
      const excluded=extra!==null ? id!==extra && role!=='off' : (comparing || scoped) && role==='extra';
      const color=role==='off' ? X.T.faint : X.T[X.sideKey(id)];
      row.title=name+' · '+X.report.roles[role]+(excluded ? ' · Excluded from this aggregate' : '')+'\n'+titles;
      row.classList.toggle('compare-excluded',excluded);
      const input=row.querySelector(`input[value="${role}"]`);
      if (!input.checked) input.checked=true;
      row.style.setProperty('--role-color',color);
      if (total.textContent!==count) total.textContent=count;
      if (role==='off') continue;
      const n=X.report.shortName(id);
      const short=common ? esc(n.slice(0,-tail.length))+'<span class="repeated">'+esc(tail)+'</span>' : esc(n);
      active.push('<span class="active-dataset'+(excluded?' compare-excluded':'')+'" title="'+esc(row.title)+'">'+
        X.glyph(role,color)+'<span>'+short+'</span><span class="n">'+count+'</span></span>');
    }
    const limit=innerWidth<420 ? 2 : innerWidth<=620 ? 3 : 5;
    const summary=active.length>limit ? active.slice(0,limit-1).join('')+
      '<span class="active-more">+'+(active.length-limit+1)+' more</span>' : active.join('') || 'No active datasets';
    if (lastSummary!==summary) { $('active-datasets').innerHTML=summary; lastSummary=summary; }
  }

  X.datasetMenu={init,render};
})();
