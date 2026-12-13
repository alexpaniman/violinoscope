// The graph is a filtered preview. The rule list and its change count cover entire datasets.
(function () {
  'use strict';
  const X=window.TX, {$,esc}=X, M=X.setupModel, key=JSON.stringify;
  function render(saved,draft,review,display) {
    const rows=[], other=[], changes=[];
    const members=new Set(review.members.flatMap(side=>[...side]));
    const all=new Set([...Object.keys(draft),...Object.keys(saved)]);
    for (const id of all) {
      const current=M.configFor(draft,id), old=M.configFor(saved,id);
      const previous=new Map((old.rules||[]).map(r=>[key(r.from),key(r)]));
      let count=Number(!!current.only!==!!old.only || key(current.admitted)!==key(old.admitted));
      for (const [i,r] of (current.rules||[]).entries()) {
        const path=key(r.from), changed=previous.get(path)!==key(r);
        previous.delete(path);
        if (changed) count++;
        const dest=r.to ? display(r.to) : r.promoteTo ? 'Skip · Children under '+display(r.promoteTo) : 'Skip and promote children';
        (members.has(id)?rows:other).push('<div class="setup-rule"'+(changed?' data-pending':'')+'><span>'+esc(X.groupName(id))+'</span><span>'+esc(display(r.from))+
          '</span><span class="rule-to">'+X.icon('chevron-right',13)+esc(dest)+
          '</span><button class="quiet-btn" data-id="'+esc(id)+'" data-rule="'+i+'" aria-label="'+
          esc('Remove rule for '+display(r.from)+' in '+X.groupName(id))+'">'+X.icon('trash-2',14)+'</button></div>');
      }
      if (count+previous.size) changes.push(X.groupName(id)+' ('+(count+previous.size)+')');
    }
    const scope=X.S.range ? 'Rules apply to all queries' : '';
    $('setup-pending').textContent=[changes.length ? 'Pending · '+changes.join(', ') : '',scope].filter(Boolean).join(' · ');
    $('setup-pending').title='Changes apply to all queries in each dataset.';
    $('setup-rules').innerHTML=(rows.join('') || '<p>No rules for these fills.</p>')+
      (other.length?'<details><summary>Other datasets ('+other.length+')</summary>'+other.join('')+'</details>':'');
    $('setup-limits').querySelector('div').innerHTML=X.alignment.datasets.map(id=>{
      const checked=M.configFor(draft,id).only, available=review.paired && members.has(id);
      return '<label'+(available?'':' title="Select this dataset and a comparison fill first."')+'><input type="checkbox" data-id="'+
        esc(id)+'"'+(checked?' checked':'')+(available?'':' disabled')+'>'+esc(X.groupName(id))+'</label>';
    }).join('');
  }
  X.setupRules={render};
})();
