// A report chooses datasets. Its preset alone chooses measurement definitions and layout.
(function () {
  'use strict';
  const X=window.TX, config=X.meta.report;
  let active=null;
  function groups() {
    const view=config?.views.find(v=>v.id===active);
    return view ? ['left','right','markers'].flatMap(side=>(view[side]||[]).map(id=>X.data.groups.find(g=>g.id===id))) : X.data.groups;
  }
  function select(id, render=true) {
    const view=config?.views.find(v=>v.id===id);
    if(!view)throw Error('Unknown report view');
    active=id;
    for(const g of X.data.groups)X.S.side[g.id]='off';
    for(const [key,side] of [['left','left'],['right','right'],['markers','marker']])
      for(const dataset of view[key] || [])X.S.side[dataset]=side;
    for(const button of X.$('report-views').children)button.setAttribute('aria-pressed',String(button.dataset.reportView===id));
    if(render)X.render();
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
    return {view:active,layout:X.layoutFiles.encode(X.layouts.current()),rows};
  }
  function init() {
    if(!config)return;
    const bar=X.$('report-views');
    bar.hidden=!config.views.length;
    for(const view of config.views) {
      const button=document.createElement('button');button.type='button';button.dataset.reportView=view.id;
      button.textContent=view.name;button.onclick=()=>select(view.id);bar.append(button);
    }
    if(config.views.length)select(config.views[0].id,false);
    const info=X.$('report-info');info.hidden=false;
    info.querySelector('pre').textContent=JSON.stringify(config,null,2);
  }
  X.report={init,select,audit,groups};
})();
