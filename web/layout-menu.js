(function () {
  'use strict';
  const X=window.TX, {$}=X;
  let library=[],active=null,initialized=false,applying=false,menuUI;
  const key=()=>`violinoscope.layouts.${X.UNIT}`;
  const newId=()=>globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const selected=()=>library.find(d=>d.id===active);
  const current=()=>({unit:X.UNIT,name:selected()?.name || 'Layout',layout:X.layout.state(),view:X.readView()});
  const store=()=>{try{localStorage.setItem(key(),JSON.stringify({library,active}));}catch(_){X.toast('Browser storage is unavailable; copy a layout to keep it');}};
  function saveCurrent() {
    const doc=selected();
    if (!doc || applying) return;
    const layout=X.layout.state(), view=X.readView();
    if (doc.locked) {
      if (JSON.stringify(layout)===JSON.stringify(doc.layout)) return;
      const base=doc.name+' copy';
      let name=base, n=2;
      while (library.some(d=>d.name===name)) name=base+' '+n++;
      const copy={unit:doc.unit,id:newId(),name,layout,view};
      library.splice(library.indexOf(doc)+1,0,copy); active=copy.id;
      X.toast('Editing '+name);
    } else {doc.layout=layout;doc.view=view;}
    store();
  }
  function saveView() {
    const doc = selected();
    if (!doc || applying || doc.locked) return;
    doc.view = X.readView();
    store();
  }
  function render() {
    $('layouts').disabled=!X.layout.ready;
    $('layouts').title=selected()?.name || 'Layouts';
    menuUI?.render();
  }
  function apply(doc,install=()=>X.layout.load(doc.layout)) {
    if(doc.unit!==X.UNIT)throw Error(`This layout is for ${doc.unit}; this page contains ${X.UNIT}`);
    saveCurrent();applying=true;
    try {
      install();
      if (active!==doc.id) X.layout.resetHistory();
      X.applyView(doc.view);active=doc.id;X.dropHiddenSelection();X.render();
    }
    finally {applying=false;}
    store();render();
  }
  function create() {
    saveCurrent();
    const doc={...current(),id:newId(),name:'New layout'};
    X.layout.resetHistory();
    library.push(doc);active=doc.id;store();render();menuUI.edit(library.length-1);
  }
  let suggestion=null;
  const suggestLabel=()=>suggestion ? 'Cancel suggestion' : 'Suggest layout';
  function pending(job) {
    suggestion=job;
    menuUI?.render();
    X.emit('suggestion',suggestLabel());
  }
  function cancelSuggestion() {
    if (!suggestion) return false;
    pending(null);
    return true;
  }
  // The chosen preset and comparison can change while a large suggestion
  // is running. Do not switch presets or save anything until it succeeds.
  async function suggest() {
    if (cancelSuggestion()) return;
    try {
      const source=X.layout, steps=source.suggestionSteps(), first=X.tasks.batch(steps);
      let prepared=first.value;
      if (!first.done) {
        const key=()=>JSON.stringify([active,X.S.view,X.viewKey(),X.S.sel,X.scenarioKey(),source.version]);
        const job={key:key()}, stale=()=>X.layout!==source || job.key!==key();
        pending(job);
        try {
          prepared=await X.tasks.prepare(steps,()=>suggestion!==job || stale(),first);
          if (suggestion!==job || stale()) return;
        } finally {if (suggestion===job) pending(null);}
      }
      if (!prepared) {X.toast('No child time in this selection. Use the dashed + for separate spans.');return;}
      let name='Suggested layout', n=2;
      while(library.some(d=>d.name===name))name='Suggested layout '+n++;
      const doc={id:newId(),unit:X.UNIT,name,layout:prepared.state,view:X.readView()};
      apply(doc,prepared.commit);
      library.push(doc);
      store();render();
      X.toast('Created '+name);
    } catch(error) {X.toast(error.message);}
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
  function readLibrary() {
    let saved;
    try { saved=JSON.parse(localStorage.getItem(key())); } catch (_) { return; }
    if (!Array.isArray(saved?.library)) return;
    for (const entry of saved.library) {
      try {
        const doc=X.layoutFiles.decode(entry);
        if (doc.unit===X.UNIT) library.push({...doc,id:entry.id || newId(),locked:entry.locked===true});
      } catch (_) { /* Other saved layouts can still be opened. */ }
    }
    active=library.find(d=>d.id===saved.active)?.id || library.find(d=>d.name===saved.active)?.id || null;
  }
  function init() {
    menuUI=X.presetMenu({
      button:$('layouts'),menu:$('layout-menu'),title:'Layouts',prefix:'layout',
      entries:()=>library,active:()=>active,choose:id=>{try {apply(library.find(d=>d.id===id));} catch(err) {X.toast(err.message);}},
      rename:(id,name)=>{library.find(d=>d.id===id).name=name;store();render();},
      remove:id=>{library=library.filter(d=>d.id!==id);if(active===id)active=null;store();render();},
      toggleLock:id=>{
        const doc=library.find(d=>d.id===id);
        if (!doc.locked && id===active) saveCurrent();
        doc.locked=!doc.locked;store();render();
      },
      reorder, actions:()=>[
        ['clear','trash-2','Clear layout',()=>X.layout.fresh()],
        ['new','plus','Save as a new layout',create],
        ['suggest',suggestion ? 'x' : 'panels-top-left',suggestLabel(),suggest,true],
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
        readLibrary();
        const saved=window.EXPLORER_LAYOUT;
        if (saved?.layout) try {
          const doc=X.layoutFiles.decode({...saved,name:saved.name || 'Default'});
          const report=X.meta.report;
          doc.id=saved.id || (report ? 'report:'+report.layout_sha256 : saved.saved ? 'layout:'+saved.saved : newId());
          doc.locked=saved.locked===true;
          if (report) {
            // Older reports used one shared ID for all default layouts.
            const previous=library.find(d=>d.id===doc.id) || library.find(d=>d.id==='report-default' &&
              JSON.stringify(d.layout)===JSON.stringify(doc.layout));
            if (previous) {
              doc.locked=previous.locked;
              library.splice(library.indexOf(previous),1);
            }
            library.unshift(doc);active=doc.id;
          } else if (!X.layout.resumed || !selected()) {
            const previous=library.find(d=>d.id===doc.id);
            if (!previous || JSON.stringify(previous.layout)!==JSON.stringify(doc.layout) ||
                JSON.stringify(previous.view)!==JSON.stringify(doc.view)) {
              if (previous) doc.id=newId();
              library.push(doc);
            }
            active=doc.id;
          }
        } catch(e) {X.toast(`Couldn’t read saved layout: ${e.message}`);}
        let restoreError=X.layout.recovery;
        const restored=selected();
        if (!restoreError && !saved?.layout && !X.layout.resumed && restored) {
          applying=true;
          try { X.layout.load(restored.layout); X.layout.resetHistory(); }
          catch (error) { restoreError=error.message; }
          finally { applying=false; }
        }
        if (restoreError) {
          const doc={...current(),name:'Empty layout',id:newId()};
          library.push(doc);active=doc.id;
          X.toast('Opened an empty layout. '+restoreError);
        } else if (restored?.view && (X.layout.resumed || !saved?.layout)) X.applyView(restored.view);
        if (!restored && !saved?.view && X.layout.pathCount===1 && !Object.keys(X.alignment.spec).length)
          X.applyView({mode:'ms'});
        if(!library.length){const doc={...current(),name:'Default',id:newId()};library.push(doc);active=doc.id;}
      }
      saveCurrent();render();
    };
    X.on('layout',ready);ready();
  }
  X.layouts={init,current,suggest,suggestLabel,cancelSuggestion,get suggesting(){return !!suggestion;},
    saveView,exportState:()=>({...current(),id:active,...(selected()?.locked ? {locked:true} : {})}),importFile,importText};
})();
