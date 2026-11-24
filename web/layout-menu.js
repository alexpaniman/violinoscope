(function () {
  'use strict';
  const X=window.TX, {$}=X;
  let library=[],active=null,initialized=false,applying=false,menuUI;
  const key=()=>`violinoscope.layouts.${X.UNIT}`;
  const newId=()=>globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const selected=()=>library.find(d=>d.id===active);
  const current=()=>({unit:X.UNIT,name:selected()?.name || 'Layout',layout:X.layout.state(),view:X.readView()});
  const store=()=>{try{localStorage.setItem(key(),JSON.stringify({library,active}));}catch(_){X.toast('Browser storage is unavailable; copy a layout to keep it');}};
  function saveCurrent() { const doc=selected();if(doc && !applying){doc.layout=X.layout.state();doc.view=X.readView();store();} }
  function render() {
    $('layouts').disabled=!X.layout.ready;
    $('layouts').title=selected()?.name || 'Layouts';
    menuUI?.render();
  }
  function apply(doc) {
    if(doc.unit!==X.UNIT)throw Error(`This layout is for ${doc.unit}; this page contains ${X.UNIT}`);
    saveCurrent();applying=true;
    try {X.layout.load(doc.layout);X.applyView(doc.view);active=doc.id;doc.layout=X.layout.state();X.render();}
    finally {applying=false;}
    store();render();
  }
  function create() {
    saveCurrent();
    const doc={...current(),id:newId(),name:'New layout'};
    library.push(doc);active=doc.id;store();render();menuUI.edit(library.length-1);
  }
  async function importText(text) {
    if(text.length>5e6)throw Error('Layout file is too large');
    const doc={...X.layoutFiles.decode(text),id:newId()};
    apply(doc);library.push(doc);store();render();X.toast('Layout imported');
  }
  async function importFile(file) {
    if(!file)return;
    try{if(file.size>5e6)throw Error('Layout file is too large');await importText(await file.text());}
    catch(e){X.toast(`Couldn’t import layout: ${e.message}`);}
  }
  async function paste(file) {
    if(file){$('layout-file').click();return;}
    let text;
    try{text=await navigator.clipboard.readText();}
    catch(_){$('layout-file').click();return;}
    try{await importText(text);}catch(e){X.toast(`Couldn’t import layout: ${e.message}`);}
  }
  async function copy(file) {
    const doc=current(),text=X.layoutFiles.stringify(doc);
    if(!file)try{await navigator.clipboard.writeText(text);X.copied($('layout-menu').querySelector('[data-layout-export]'));return;}catch(_){}
    await X.download.save(new Blob([text],{type:'application/json'}),doc.name.replace(/[\\/:*?"<>|]/g,'-')+'.layout.json');
  }
  function reorder(from,to) {
    if(from===to||from<0||to<0||to>=library.length)return;
    library.splice(to,0,library.splice(from,1)[0]);store();render();
  }
  function init() {
    menuUI=X.presetMenu({
      button:$('layouts'),menu:$('layout-menu'),title:'Layouts',prefix:'layout',
      entries:()=>library,active:()=>active,choose:id=>{try {apply(library.find(d=>d.id===id));} catch(err) {X.toast(err.message);}},
      rename:(id,name)=>{library.find(d=>d.id===id).name=name;store();render();},
      remove:id=>{library=library.filter(d=>d.id!==id);if(active===id)active=null;store();render();},
      reorder, actions:()=>[
        ['clear','trash-2','Clear layout',()=>X.layout.fresh()],
        ['new','plus','Save as a new layout',create],
        ['import','clipboard-paste','Paste layout · Shift-click to open a file',e=>paste(e.shiftKey)],
        ['export','clipboard-copy','Copy layout · Shift-click to download a file',e=>copy(e.shiftKey)]],
      note:()=>{
        const names=X.layoutFiles.missing(current());
        return names.length ? 'Unrecorded '+(names.length===1?'span':'spans')+' · '+names.join(', ') : '';
      }
    });
    $('layout-file').onchange=e=>{importFile(e.target.files[0]);e.target.value='';};
    document.addEventListener('dragover',e=>{if([...e.dataTransfer.types].includes('Files'))e.preventDefault();});
    document.addEventListener('drop',e=>{if(e.dataTransfer.files.length){e.preventDefault();importFile(e.dataTransfer.files[0]);}});
    const ready=()=>{
      if(!X.layout.ready)return;
      if(!initialized){
        initialized=true;
        try{const saved=JSON.parse(localStorage.getItem(key())||'{}');library=(saved.library||[]).map(d=>({...X.layoutFiles.decode(d),id:d.id||newId()}));active=library.find(d=>d.id===saved.active||d.name===saved.active)?.id||null;}catch(_){library=[];}
        const saved=window.EXPLORER_LAYOUT;
        if(saved?.layout)try{const doc={...X.layoutFiles.decode({...saved,name:saved.name||'Default'}),id:X.meta.report?'report-default':newId()};if(X.meta.report){library=library.filter(d=>d.id!==doc.id);library.unshift(doc);active=doc.id;}else if(!library.length){library.push(doc);active=doc.id;}}catch(e){X.toast(`Couldn’t read saved layout: ${e.message}`);}
        if(!library.length){const doc={...current(),name:'Default',id:newId()};library.push(doc);active=doc.id;}
      }
      saveCurrent();render();
    };
    X.on('layout',ready);ready();
  }
  X.layouts={init,current,importFile,importText};
})();
