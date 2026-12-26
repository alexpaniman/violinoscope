// Portable named layouts store the same tree and IDs as the editor.
// Only older formats need stable IDs derived from paths or recipe migration.
(function () {
  'use strict';
  const X = window.TX, SEP = '\u0001';
  const lists = ['shown','open','skip','top2'], pairs = ['parents','names'], many = ['order','except','bounds'];
  const clone = x => JSON.parse(JSON.stringify(x));
  const D = window.ViolinDefinitions;
  function view(v) {
    if(!v || typeof v!=='object' || Array.isArray(v) || Object.keys(v).some(k=>!['mode','stat','linear','range','axisMs'].includes(k)))throw Error('Invalid layout view');
    if(v.mode!==undefined && !['share','parent','ms'].includes(v.mode))throw Error('Invalid measure');
    if(v.stat!==undefined && !['median','mean','total'].includes(v.stat))throw Error('Invalid statistic');
    if(v.linear!==undefined && typeof v.linear!=='boolean')throw Error('Invalid scale');
    for (const key of ['range','axisMs']) {
      const bounds=v[key];
      if (bounds==null) continue;
      if (!Array.isArray(bounds) || bounds.length!==2 || !bounds.every(Number.isFinite) ||
          bounds[0]<0 || bounds[0]>bounds[1] || (key==='axisMs' && bounds[0]===bounds[1]))
        throw Error('Invalid '+key);
    }
    return clone(v);
  }
  const mapInput=(input,ref)=>({...input,...(input.span ? {span:ref(input.span)} : {violin:ref(input.violin)}),...(input.cuts ? {cuts:input.cuts.map(cut=>D.mapExpression(cut,ref))} : {})});
  function validate(doc) {
    if (!doc || typeof doc.unit !== 'string' || !doc.unit || !doc.layout) throw Error('Unsupported layout file');
    const {unit,layout}=doc;
    const input=layout.v===7 ? layout : D.validate(unit,layout);
    const name=typeof doc.name==='string' ? doc.name : 'Imported layout';
    const result={unit,name,layout:window.ViolinTree.migrate(unit,input)};
    if (doc.view!==undefined) result.view=view(doc.view);
    return result;
  }
  function readTree(doc) {
    const legacy=doc.version===4;
    const oldFields=['span','group','name','children','hidden','open','rest'];
    function children(list=[],path) {
      if (!Array.isArray(list)) throw Error('A violin needs a child list');
      if (!legacy) return list.map(child=>node(child));
      const counts=new Map();
      return list.map(child=>{
        const kind=child?.span!==undefined ? 'span' : 'group';
        const name=child?.[kind], key=JSON.stringify([kind,name]);
        const nth=(counts.get(key) || 0)+1;
        counts.set(key,nth);
        return node(child,[...path,[kind,name,nth]]);
      });
    }
    function node(n,path) {
      if (!n || typeof n!=='object' || Array.isArray(n)) throw Error('Invalid tree node');
      if (legacy) {
        if (Object.keys(n).some(k=>!oldFields.includes(k))) throw Error('Invalid tree node');
        n.id=path.length ? 'legacy:'+JSON.stringify(path) : doc.unit;
      }
      n.children=children(n.children,path);
      return n;
    }
    const tree={v:7,unit:doc.unit,main:node(doc.tree,[]),projections:children(doc.projections,['projections'])};
    if (doc.nextId!==undefined) tree.nextId=doc.nextId;
    return tree;
  }
  function decode(input) {
    // Work on an owned copy so normalizing children never mutates a preset.
    const doc=typeof input==='string' ? JSON.parse(input) : clone(input);
    if (!doc || typeof doc!=='object' || Array.isArray(doc)) throw Error('Expected a layout object');
    if (doc.format!=='violinoscope-layout') return validate(doc);
    if (doc.version===4 || doc.version===5) return validate({...doc,layout:readTree(doc)});
    // Versions 1–3 refer to a shared path table by span or projection ID.
    if (doc.view!==undefined) view(doc.view);
    if (![1,2,3].includes(doc.version) || !Array.isArray(doc.paths)) throw Error('Unsupported layout format');
    const paths = doc.paths.map(p=>{
      if (!Array.isArray(p) || !p.length || p[0]!==doc.unit || p.some(n=>typeof n!=='string' || /[\u0001-\u0003]/.test(n))) throw Error('Invalid span path');
      return p.join(SEP);
    });
    const ref = r => {
      const rest=D.restParts(r);if(rest)return D.rest(...rest.map(ref));
      const m = typeof r==='string' && /^([sp])(?:([a-z0-9]+):)?(\d+)$/i.exec(r);
      if (!m) return r;
      if (!paths[Number(m[3])]) throw Error('Unknown span path');
      return m[1]==='p' ? D.copy(paths[Number(m[3])],m[2] || '') : paths[Number(m[3])];
    };
    const s = {v:doc.version===3 ? 6 : doc.version===2 ? 5 : 4};
    for (const k of lists) s[k]=(doc[k] || []).map(ref);
    for (const k of pairs) s[k]=Object.entries(doc[k] || {}).map(([a,b])=>[ref(a),k==='names' ? b : ref(b)]);
    for (const k of many) s[k]=Object.entries(doc[k] || {}).map(([a,b])=>[ref(a),b.map(ref)]);
    s.retained=Object.entries(doc.retained || {}).map(([id,cuts])=>[ref(id),cuts.map(cut=>D.mapExpression(cut,ref))]);
    s.definitions=Object.entries(doc.definitions || {}).map(([id,inputs])=>[ref(id),inputs.map(input=>mapInput(input,ref))]);
    s.groups=(doc.groups || []).map(g=>[g.id,g.name,g.inputs ? g.inputs.map(input=>mapInput(input,ref)) : g.parts.map(ref),{...(g.tree==='projections' ? {tree:2,scope:g.scope || ''} : {}),...(g.match ? {match:{...g.match,under:ref(g.match.under)}} : {})}]);
    s.next=1+Math.max(0,...s.groups.map(g=>Number(g[0].slice(1))));
    return validate({unit:doc.unit,name:doc.name,layout:s});
  }
  function encode(input) {
    const {name,unit,layout,view}=validate(input);
    function node({children,...fields}) {
      if (children.length) fields.children=children.map(node);
      return fields;
    }
    const doc={format:'violinoscope-layout',version:5,name,unit};
    if (layout.nextId!==undefined) doc.nextId=layout.nextId;
    if (view) doc.view=view;
    doc.tree=node(layout.main);
    if (layout.projections.length) doc.projections=layout.projections.map(node);
    return doc;
  }
  function missing(doc) {
    const names=new Set(), {main,projections}=validate(doc).layout;
    function visit(n) {
      if (n.span && n.span!==window.ViolinTree.GAP && !(n.sources || [n.span]).some(s=>X.layout.hasName(s)))
        names.add(n.span);
      n.children.forEach(visit);
    }
    visit(main);
    projections.forEach(visit);
    return [...names];
  }
  function stringify(doc) {
    const pretty=(value,depth=0)=>{
      if(!value || typeof value!=='object')return JSON.stringify(value);
      const indent='  '.repeat(depth),child=indent+'  ';
      if(Array.isArray(value)) {
        if(value.every(v=>!v || typeof v!=='object'))return '['+value.map(v=>JSON.stringify(v)).join(', ')+']';
        return '[\n'+value.map(v=>child+pretty(v,depth+1)).join(',\n')+'\n'+indent+']';
      }
      const entries=Object.entries(value);
      return entries.length ? '{\n'+entries.map(([k,v])=>child+JSON.stringify(k)+': '+pretty(v,depth+1)).join(',\n')+'\n'+indent+'}' : '{}';
    };
    return pretty(encode(doc))+'\n';
  }
  X.layoutFiles={encode,decode,stringify,missing};
})();
