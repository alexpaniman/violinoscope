// The graph is a filtered preview. The rule list and its change count cover entire datasets.
(function () {
  'use strict';
  const X=window.TX, {$,esc}=X, M=X.setupModel;
  const nav=$('setup-rule-nav'), input=nav.querySelector('input'), size=20;
  const [prev,next]=nav.querySelectorAll('button');
  const pending=$('setup-pending'), title=$('setup-rules-title');
  let delta, members, rows=[], filtered=[], start=0, reviewing=false, missing=[];
  const destination=r=>r.to ? M.caption(r.to) : r.promoteTo ? 'Skip · Children under '+M.caption(r.promoteTo) : 'Skip and promote children';
  function ruleHtml({id,i,r,changed,before,filter}) {
    const dataset=esc(X.groupName(id)), from=(r || before)?.from;
    const source=from ? '<span title="'+esc(M.display(from))+'">'+esc(M.caption(from))+'</span>' : '';
    const target=rule=>'<span class="rule-to" title="'+esc(rule.to ? M.display(rule.to) : destination(rule))+'">'+
      X.icon('chevron-right',13)+esc(destination(rule))+'</span>';
    let label='', details='';
    if (reviewing) {
      label=filter ? 'Filter '+filter : !r ? 'Removed' : before ? 'Changed' : 'Added';
      if (filter) details='<span>Keep only matched paths</span>';
      if (before) details+='<del>'+target(before)+'</del>';
      if (r) details+=target(r);
    } else {
      details=target(r)+'<button class="quiet-btn" data-id="'+esc(id)+'" data-rule="'+i+'" aria-label="'+
        esc('Remove rule for '+M.display(from)+' in '+X.groupName(id))+'">'+X.icon('trash-2',14)+'</button>';
    }
    return '<div class="setup-rule"'+(changed?' data-pending':'')+'><span>'+dataset+
      (label?' · '+label:'')+'</span>'+source+details+'</div>';
  }
  // Keep the visible rule list small even for an imported mapping with
  // thousands of entries. Remove buttons address the original rule index.
  function page(at) {
    start=Math.max(0,Math.min(at,Math.floor((filtered.length-1)/size)*size));
    const active=[], other=[];
    for (const row of filtered.slice(start,start+size))
      (members.has(row.id)?active:other).push(ruleHtml(row));
    prev.disabled=!start;
    next.disabled=start+size>=filtered.length;
    nav.querySelector('span').textContent=filtered.length ? (start+1)+'–'+Math.min(start+size,filtered.length)+' of '+X.fmtInt(filtered.length) : 'No matches';
    const open=reviewing || input.value || !active.length || $('setup-rules').querySelector('details[open]');
    $('setup-rules').innerHTML=active.join('')+
      (other.length?'<details'+(open?' open':'')+'><summary>Other datasets ('+other.length+')</summary>'+other.join('')+'</details>':'');
  }
  function filter(at) {
    const q=input.value.trim().toLowerCase();
    filtered=q ? rows.filter(({id,r,before,filter})=>{
      const terms=[X.groupName(id)];
      for (const rule of [r,before]) if (rule)
        terms.push(M.display(rule.from),rule.to ? M.display(rule.to) : destination(rule));
      if (filter) terms.push('Keep only matched paths',filter);
      return terms.some(s=>s.toLowerCase().includes(q));
    }) : rows;
    page(at);
  }
  input.oninput=()=>filter(0);
  prev.onclick=()=>page(start-size);
  next.onclick=()=>page(start+size);
  // A phase is missing only when none of its alternate names appear in
  // any dataset. Distinguish missing names from losses caused by this draft.
  const impacts=new WeakMap();
  function* impactSteps(review,dirty) {
    const version=X.layout.version, previous=impacts.get(review);
    if (previous && previous.version===version && previous.dirty===dirty) return previous;
    const selectors=[], absent=new Set();
    const {main,projections}=X.layout.state();
    function inspect(n) {
      if (n.span && n.span!==window.ViolinTree.GAP) {
        const names=n.sources || [n.span];
        const present=names.some(X.layout.hasName);
        if (dirty || !present) selectors.push({id:n.id,names,present});
        if (dirty) for (const name of names) absent.add(name);
      }
      n.children.forEach(inspect);
    }
    main.children.forEach(inspect);
    projections.forEach(inspect);
    if (dirty) for (const node of review.nodes) {
      if (!absent.size) break;
      if (node.index && !(node.index&16383)) yield;
      absent.delete(node.name);
    }
    const lost=[], options=new Map();
    for (const s of selectors) {
      if (dirty && !s.names.every(name=>absent.has(name))) continue;
      if (s.present) lost.push(s);
      for (const name of s.names) if (!options.has(name)) options.set(name,X.layout.label(s.id));
    }
    const labels=lost.slice(0,2).map(s=>'“'+X.layout.label(s.id)+'”');
    if (lost.length>2) labels.push(X.fmtInt(lost.length-2)+' more');
    const warning=lost.length ? labels.join(lost.length>2 ? ', ' : ' and ')+
      ' will have no matching spans. Saved phase definitions stay unchanged.' : '';
    const result={version,dirty,warning,missing:Array.from(options,([name,label])=>({name,label}))};
    impacts.set(review,result);
    return result;
  }
  function list(changes,focus=false) {
    reviewing=changes && !!delta.edits.length;
    const items=reviewing ? delta.edits : delta.rows;
    rows=items.filter(r=>members.has(r.id)).concat(items.filter(r=>!members.has(r.id)));
    title.firstElementChild.textContent=reviewing ? 'Pending changes' : 'Path rules';
    $('setup-rule-count').textContent=X.fmtInt(rows.length);
    $('setup-show-rules').hidden=!reviewing;
    nav.hidden=rows.length<=size;
    if (nav.hidden || focus) input.value='';
    filter(focus ? 0 : start);
    if (focus) {
      title.focus({preventScroll:true});
      title.scrollIntoView({block:'start'});
    }
  }
  $('setup-show-rules').onclick=$('setup-jump-rules').onclick=()=>list(false,true);
  pending.onclick=()=>list(true,true);

  function render(changes,draft,scope,before,after) {
    const fresh=delta!==changes;
    delta=changes;
    members=new Set(scope.members.flatMap(side=>[...side]));
    const names=Array.from(delta.counts,([id,count])=>X.groupName(id)+' ('+X.fmtInt(count)+')');
    pending.hidden=!names.length;
    pending.textContent=names.length ? 'Review changes · '+names.join(', ') : '';
    pending.title=pending.textContent;
    list(!fresh && reviewing);
    const impact=$('setup-impact'), effect=$('setup-effect');
    effect.hidden=impact.hidden=!before || (before.shared===after.shared && before.unmatched===after.unmatched);
    if (!impact.hidden) {
      const change=k=>X.fmtInt(before[k])+' → '+X.fmtInt(after[k]);
      impact.textContent='Unmatched '+change('unmatched')+' · Shared '+change('shared');
      effect.textContent=before.unmatched!==after.unmatched ? 'Unmatched '+change('unmatched') : 'Shared '+change('shared');
      effect.title=impact.textContent;
    }
    const phases=$('setup-phases');
    const impactInfo=X.tasks.finish(impactSteps(after,names.length>0));
    missing=impactInfo.missing;
    phases.textContent=impactInfo.warning;
    phases.hidden=!impactInfo.warning;
    $('setup-scope').textContent=X.S.range ?
      'This preview follows the duration filter. Rules apply to every recording in each affected dataset.' :
      'Apply rules to update Phases, Flame graph and Spans. '+X.recordingHint;
    const limited=X.alignment.datasets.filter(id=>M.configFor(draft,id).only);
    $('setup-limits').hidden=!limited.length && X.data.groups.length<2;
    $('setup-limits').querySelector('summary').textContent='Keep only matched paths'+(limited.length?' · '+limited.length:'');
    $('setup-limit-help').textContent=scope.paired ?
      'For each checked dataset, keep shared paths and explicit rules. Other spans are skipped and their children move up.' :
      'Choose left and right datasets to filter paths. You can turn off an existing filter at any time.';
    $('setup-limits').querySelector('div').innerHTML=X.alignment.datasets.map(id=>{
      const checked=M.configFor(draft,id).only, available=checked || (scope.paired && members.has(id));
      return '<label'+(available?'':' title="Choose this dataset and a second side first."')+'><input type="checkbox" data-id="'+
        esc(id)+'"'+(checked?' checked':'')+(available?'':' disabled')+'>'+esc(X.groupName(id))+'</label>';
    }).join('');
  }
  X.setupRules={render,impactSteps,get missing(){return missing;}};
})();
