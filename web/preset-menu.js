// Named libraries share one menu. The caller owns its entries and their contents.
(function () {
  const X = window.TX;
  X.presetMenu = function ({button, menu, library=menu, prefix, title, entries, active, choose, rename, remove, reorder, actions, note, toggleLock}) {
    const attr = action => 'data-'+prefix+'-'+action;
    const find = (action,i) => menu.querySelector(`[${attr(action)}="${i}"]`);
    const close = () => { menu.hidden=true; button.setAttribute('aria-expanded','false'); };
    function place() {
      if (menu.hidden) return;
      const box=button.getBoundingClientRect();
      menu.style.top=(box.bottom+6)+'px';
      menu.style.left=X.clamp(library===menu ? box.right-menu.offsetWidth : box.left,8,Math.max(8,innerWidth-menu.offsetWidth-8))+'px';
      menu.style.maxHeight=Math.max(60,innerHeight-box.bottom-14)+'px';
    }
    const iconButton = (action,icon,label,i='',disabled=false) => `<button type="button" class="quiet-btn" ${disabled?'disabled':''} ${attr(action)}="${i}" aria-label="${X.esc(label)}" title="${X.esc(label)}">${X.icon(icon)}</button>`;
    let html='', drag=null;
    function render(force=false) {
      if (menu.hidden || (!force && (drag || library.querySelector('input')))) return;
      const list=entries(), message=note?.(), selected=active();
      const rows=list.map((item,i)=>`<div class="layout-row${item.id===selected?' on':''}" ${attr('row')}="${i}">
        <span class="layout-grip" ${attr('drag')}="${i}" title="Drag to reorder · Alt+↑/↓ on the name">${X.icon('grip-vertical')}</span>
        <button type="button" class="layout-choice" ${attr('load')}="${i}" aria-pressed="${item.id===selected}" title="${X.esc(item.name)}">${X.esc(item.name)}</button>
        ${toggleLock ? `<button type="button" class="quiet-btn" ${attr('lock')}="${i}" aria-pressed="${!!item.locked}" title="${item.locked?'Unlock':'Lock'} ${X.esc(item.name)}" aria-label="${item.locked?'Unlock':'Lock'} ${X.esc(item.name)}">${X.icon(item.locked?'lock-keyhole':'lock-keyhole-open')}</button>` : ''}
        ${iconButton('rename','pencil','Rename '+item.name,i,!!item.locked)}${iconButton('delete','trash-2','Remove '+item.name,i,!!item.locked)}</div>`).join('');
      const commands=actions();
      const footer=commands.filter(command=>command[4]).map(([name,icon,label])=>
        `<button type="button" class="text-btn preset-action" ${attr(name)}><span class="preset-action-icon">${X.icon(icon,14)}</span><span>${X.esc(label)}</span></button>`).join('');
      const next=`<div class="layout-head"><b>${title}</b>${commands.filter(command=>!command[4]).map(([name,icon,label])=>iconButton(name,icon,label)).join('')}${library===menu ? iconButton('close','x','Close '+title.toLowerCase()) : ''}</div>
        <div class="layout-list">${rows}</div>${footer}${message?'<p class="layout-note">'+X.esc(message)+'</p>':''}`;
      if (force || next!==html) {
        const scroll=library.querySelector('.layout-list')?.scrollTop || 0;
        const focused=library.querySelector('.layout-choice:focus')?.getAttribute(attr('load'));
        const command=commands.find(([name])=>library.querySelector(`[${attr(name)}]:focus`));
        library.innerHTML=html=next; library.querySelector('.layout-list').scrollTop=scroll;
        if (focused!=null) find('load',focused)?.focus({preventScroll:true});
        else if (command) library.querySelector(`[${attr(command[0])}]`)?.focus({preventScroll:true});
      }
      place();
    }
    function edit(i) {
      const choice=find('load',i);
      if (!choice) return;
      const field=document.createElement('input'), id=entries()[i].id;
      field.className='layout-name'; field.value=entries()[i].name; field.maxLength=120;
      field.setAttribute('aria-label',prefix==='layout'?'Layout name':'Preset name');
      choice.replaceWith(field);
      let done=false;
      function finish(cancel,focus=true) {
        if (done) return;
        done=true;
        if (!cancel && field.value.trim()) rename(id,field.value.trim());
        render(true); if (focus) find('load',i)?.focus({preventScroll:true});
      }
      field.onkeydown=e=>{
        if (e.key==='Escape' || e.key==='Enter') { e.preventDefault();e.stopPropagation();finish(e.key==='Escape'); }
      };
      field.onblur=()=>finish(false,false);
      field.focus({preventScroll:true});field.scrollIntoView({block:'nearest'});field.select();
    }
    function move(from,to) {
      if (to<0 || to>=entries().length || to===from) return;
      reorder(from,to); render(true);
      find('load',to)?.focus({preventScroll:true});
    }
    button.onclick=e=>{
      if (!menu.hidden) return close();
      menu.hidden=false; button.setAttribute('aria-expanded','true'); render(true);
      if (!e.detail && library!==menu) (library.querySelector('.layout-choice[aria-pressed=true]') ||
        menu.querySelector('input[type=radio]:checked') || library.querySelector('button'))?.focus();
    };
    menu.onclick=e=>{
      const b=e.target.closest('button'); if (!b) return;
      const index=a=>Number(b.getAttribute(attr(a)));
      if (b.hasAttribute(attr('load'))) choose(entries()[index('load')].id);
      else if (b.hasAttribute(attr('lock'))) toggleLock(entries()[index('lock')].id);
      else if (b.hasAttribute(attr('rename'))) return edit(index('rename'));
      else if (b.hasAttribute(attr('delete'))) remove(entries()[index('delete')].id);
      else if (b.hasAttribute(attr('close'))) {close();button.focus();return;}
      else {
        const action=actions().find(([name])=>b.hasAttribute(attr(name)));
        if (action) action[3](e);
      }
      render();
    };
    menu.ondblclick=e=>{const b=e.target.closest('.layout-choice');if(b) edit(Number(b.getAttribute(attr('load'))));};
    menu.onkeydown=e=>{
      const choice=e.target.closest('.layout-choice');
      const i=choice ? Number(choice.getAttribute(attr('load'))) : -1;
      if (i>=0 && e.key==='F2') {e.preventDefault();edit(i);}
      if (i>=0 && e.altKey && ['ArrowUp','ArrowDown'].includes(e.key)) {e.preventDefault();move(i,i+(e.key==='ArrowUp'?-1:1));}
      if(e.key==='Escape'){e.stopPropagation();close();button.focus();}
    };
    menu.onpointerdown=e=>{
      const grip=e.target.closest('.layout-grip'); if(!grip || e.button!==0)return;
      e.preventDefault();drag={from:Number(grip.getAttribute(attr('drag'))),to:null,id:e.pointerId};
      menu.setPointerCapture(e.pointerId);grip.parentNode.classList.add('dragging');
    };
    menu.onpointermove=e=>{
      if (drag?.id!==e.pointerId) return;
      const list=menu.querySelector('.layout-list'), box=list.getBoundingClientRect();
      if(e.clientY < box.top+16)list.scrollTop-=12;
      if(e.clientY > box.bottom-16)list.scrollTop+=12;
      const rows=Array.from(list.children);
      let slot=rows.findIndex(row=>{const r=row.getBoundingClientRect();return e.clientY<r.top+r.height/2;});
      if(slot<0)slot=rows.length;
      rows.forEach(row=>delete row.dataset.drop);
      drag.to=slot>drag.from ? slot-1 : slot;
      if (drag.to!==drag.from) rows[Math.min(slot,rows.length-1)].dataset.drop=slot===rows.length?'after':'before';
    };
    function finishDrag(e,apply) {
      if(drag?.id!==e.pointerId)return;
      const {from,to}=drag;drag=null;
      if (menu.hasPointerCapture(e.pointerId)) menu.releasePointerCapture(e.pointerId);
      if(apply && to!==null)move(from,to);
      render(true);
    }
    menu.onpointerup=e=>finishDrag(e,true);
    menu.onlostpointercapture=menu.onpointercancel=e=>finishDrag(e,false);
    button.addEventListener('keydown',e=>{
      if (e.key==='Escape' && !menu.hidden) { e.stopPropagation(); close(); }
    });
    function dismissOutside(e) {
      if (!menu.hidden && !menu.contains(e.target) && !button.contains(e.target)) close();
    }
    document.addEventListener('pointerdown',dismissOutside);
    document.addEventListener('focusin',dismissOutside);
    window.addEventListener('resize',place);
    return {render,edit,close};
  };
})();
