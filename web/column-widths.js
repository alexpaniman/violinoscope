// Column widths belong to the view. Sorting or filtering can replace the header DOM.
(function () {
  'use strict';
  const X = window.TX, saved = new Map();
  function widths(view) {
    if (!saved.has(view)) saved.set(view,new Map());
    return saved.get(view);
  }

  // Drag in screen pixels. The guide lets expensive views redraw once at release.
  function bind(handle, label, get, set, reset, scale = () => 1) {
    handle.tabIndex = 0;
    handle.setAttribute('role','separator');
    handle.setAttribute('aria-orientation','vertical');
    handle.setAttribute('aria-label',`Resize ${label}`);
    handle.setAttribute('title',`Resize ${label} · Double-click to reset`);
    const announce=()=>handle.setAttribute('aria-valuenow',String(Math.round(get())));
    handle.addEventListener('focus',announce);
    handle.addEventListener('click',e=>e.stopPropagation());
    handle.addEventListener('dblclick',e=>{e.stopPropagation(); reset();});
    handle.addEventListener('keydown',e=>{
      if (!['ArrowLeft','ArrowRight','Home'].includes(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      if (e.key==='Home') reset();
      else set(get() + (e.key==='ArrowRight' ? 1 : -1)*(e.shiftKey ? 32 : 8));
      if (handle.isConnected) announce();
    });
    handle.addEventListener('pointerdown',e=>{
      if (e.button!==0) return;
      e.preventDefault(); e.stopPropagation();
      const start=e.clientX, width=get(), zoom=scale(), rect=handle.getBoundingClientRect();
      const line=document.createElement('div');
      line.className='column-guide';
      line.style.top=rect.top+'px'; line.style.left=start+'px';
      document.body.append(line);
      handle.setPointerCapture(e.pointerId);
      const move=event=>{line.style.left=event.clientX+'px';};
      const finish=event=>{
        line.remove();
        handle.removeEventListener('pointermove',move);
        handle.removeEventListener('pointerup',finish);
        handle.removeEventListener('lostpointercapture',finish);
        if (event.type==='pointerup' && Math.abs(event.clientX-start)>1) set(width+(event.clientX-start)/zoom);
      };
      handle.addEventListener('pointermove',move);
      handle.addEventListener('pointerup',finish);
      handle.addEventListener('lostpointercapture',finish);
    });
  }

  function handleIn(element,label,get,set,reset) {
    const handle=document.createElement('span');
    handle.className='column-grip';
    element.append(handle);
    bind(handle,label,get,set,reset);
    return handle;
  }

  function table(table,view) {
    const headers=Array.from(table.tHead.rows[0].cells).filter(h=>!h.classList.contains('table-fill') && getComputedStyle(h).display!=='none');
    const keys=headers.map(h=>h.dataset.sort || h.querySelector('[data-sort]').dataset.sort);
    const sizes=widths(view);
    let group=table.querySelector('colgroup');
    if (!group) { group=document.createElement('colgroup'); table.prepend(group); }
    const originalCols=group.innerHTML, originalStyle=table.style.cssText;
    function apply() {
      group.innerHTML=originalCols; table.style.cssText=originalStyle; table.classList.remove('resized');
      const first=sizes.get(keys[0]) ?? headers[0].offsetWidth;
      table.classList.toggle('pin-names',first+144<=innerWidth);
      if (!keys.some(key=>sizes.has(key))) return;
      const w=headers.map((h,k)=>sizes.get(keys[k]) ?? h.getBoundingClientRect().width);
      group.replaceChildren(...w.map(value=>{
        const col=document.createElement('col'); col.style.width=value+'px'; return col;
      }),document.createElement('col'));
      table.classList.add('resized');
      table.style.minWidth=w.reduce((a,b)=>a+b,0)+'px';
    }
    headers.forEach((h,k)=>{
      if (headers[k+1]?.hasAttribute('data-resize-with-previous')) return;
      const paired=h.hasAttribute('data-resize-with-previous');
      const valueHeader=paired ? headers[k-1] : h, key=keys[paired ? k-1 : k];
      const name=(valueHeader.querySelector('[data-sort]') || valueHeader).textContent.replace(/[↑↓]/g,'').trim();
      const fixed=()=>paired ? h.getBoundingClientRect().width : 0;
      handleIn(h,paired ? name+' and speedup' : name,()=>valueHeader.getBoundingClientRect().width+fixed(),
        value=>{sizes.set(key,X.clamp(Math.round(value-fixed()),56,1600)); apply();},
        ()=>{sizes.delete(key); apply();});
    });
    apply();
  }
  X.columnWidths={widths,table,bind,handleIn};
})();
