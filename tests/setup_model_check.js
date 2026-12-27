'use strict';
// The preview and the applied occurrence tree are two independent ways to
// derive path presence. Exercise both on the same recorded inputs.
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const X={UNIT:'Request'}, window={TX:X};
for (const name of ['tasks','rows','path-matching','alignment-review','setup-model','setup-tree'])
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/${name}.js`,'utf8'),{window});
const {compile,projectSteps}=window.ViolinMatching, M=X.setupModel;
const {finish}=X.tasks;
const strictFilter=(...args)=>finish(M.strictSteps(...args));
const matching=(...args)=>finish(M.matching(...args));
const model=review=>finish(X.setupTree.build(review));
const visible=(tree,query='',group=false,all)=>finish(X.setupTree.visible(tree,{edits:new Map(),all},query,group));
const names=['Request','Wrapper','Parse','SQL','Old','Zero','Leaf'];
const trees=[
  [0,-1,0,100,0, 1,0,3,95,0, 2,1,1,15,0, 2,1,20,10,0, 5,0,100,0,0],
  [0,-1,0,120,0, 1,0,0,50,0, 3,1,3,20,0, 6,2,7,9,0, 5,0,100,0,0],
  [0,-1,0,90,0, 2,0,3,10,0, 4,0,20,45,0, 6,2,32,12,0, 3,0,30,50,0],
  [0,-1,0,70,0, 2,0,0,20,0, 2,0,27,22,0, 5,0,50,0,0],
].map(rows=>({rows,links:[]}));
const units=['a','b','c','c'].map((g,i)=>({ds:i<2 ? 'First' : 'Second',g,k:0,ms:trees[i].rows[3]/1000}));
const paths=[], index=new Map(), samples=[];
for (const {rows} of trees) {
  const local=[], totals=new Map();
  for (let k=0;k<rows.length;k+=5) {
    const name=names[rows[k]], parent=local[rows[k+1]] ?? -1, sig=JSON.stringify([name,parent]);
    if (!index.has(sig)) {index.set(sig,paths.length);paths.push({name,parent});}
    const id=index.get(sig);
    local.push(id);
    totals.set(id,(totals.get(id)||0)+rows[k+3]);
  }
  // An early child may precede its parent in the summary.
  samples.push({ids:[...totals.keys()].reverse(),dur:[...totals.values()].reverse()});
}
Object.assign(X,{NU:units.length,data:{units},meta:{chunk:units.length},chunkStart:()=>0,recordedChunk:()=>({trees,names}),
  layout:{path:id=>paths[id],pathsOf:i=>samples[i]}});
const skip={from:['Request','Wrapper'],to:null};
const move={from:['Request','Old'],to:['Request','Wrapper','SQL']};
const strict={only:true,admitted:[{from:['Request','Parse'],to:['Request','Parse']}]};
const filter={only:true,subtrees:[{from:['Request','Wrapper'],keep:false},
  {from:['Request','Wrapper','SQL'],keep:true}]};
const alsoMove={from:['Request','SQL'],to:['Request','Wrapper','Parse']};
const configs=[{},{First:{rules:[skip]}},{Second:{rules:[move]}},{First:{rules:[skip]},Second:strict},
  // Overlapping calls create a union under a missing parent. A real call
  // at the destination is an additional occurrence, even on the same side.
  {Second:{rules:[move,alsoMove]}},
  {Second:{rules:[{...move,to:['Request','SQL','Moved']}]}},
  {First:filter},{First:{...filter,rules:[{from:['Request','Wrapper','Parse'],to:['Request','Parse']}]},Second:{rules:[move]}},
  {First:{rules:[{...skip,promoteTo:['Request','Moved']}]},Second:{rules:[move]}}];
let checked=0;
function audit(review,config) {
  const tree=model(review(config)), expected=new Map(),actual=new Map(),totals=new Map();
  for (const [i,u] of units.entries()) {
    const keys=names.slice(), plan=compile(config[u.ds],X.UNIT);
    const {rows,derived}=finish(projectSteps(trees[i],names,name=>keys.push(name)-1,plan));
    const local=[];
    for (let k=0;k<rows.length;k+=5) {
      const path=[...(local[rows[k+1]] || []),keys[rows[k]]];
      local.push(path);
      const key=M.display(path);
      if (!expected.has(key)) expected.set(key,new Set());
      expected.get(key).add(u.ds);
      if (derived?.[k/5]) continue;
      const a=u.ds+' '+key;
      totals.set(a,(totals.get(a) || 0)+rows[k+3]);
    }
  }
  for (const n of tree.order) {
    const key=M.display(n.path);
    actual.set(key,new Set(n.datasets));
    assert.equal(n.split,!!n.depth && expected.get(key).size!==expected.get(M.display(n.parent.path)).size);
    for (const id of n.datasets) {
      const sources=[...n.sources(id)];
      assert.equal(sources.length?sources.reduce((sum,s)=>sum+s.us,0):undefined,totals.get(id+' '+key),id+' '+key);
    }
    const below=Array.from(tree.order).filter(k=>k===n || k.depth>n.depth && n.path.every((p,i)=>k.path[i]===p));
    assert.deepEqual(Array.from(tree.order.slice(n.pos,n.end)),below);
  }
  assert.deepEqual(actual,expected);
  assert.deepEqual(Array.from(visible(tree,'',false,true).rows),Array.from(tree.order));
  checked++;
  return tree;
}
for (const sparse of [false,true]) for (const imported of [false,true]) {
  X.layout.pathCount=sparse ? 10000 : paths.length;
  const review=X.pathReview(u=>u.ds,id=>imported && id==='First');
  for (const config of configs) {
    const tree=audit(review,config);
    if (!config.First?.only) {
      const grouped=strictFilter(config,'First',true,tree);
      const mapping=tree.paths.get('First'), admitted=[];
      for(const src of mapping.recording.nodes) {
        const to=mapping.targets[src.index];
        if (src.depth && !mapping.skipped?.[src.index] && to.datasets.length===2 && !mapping.rules.has(src))
          admitted.push({from:src.path,to:to.path});
      }
      const literal={...config,First:{...config.First,only:true,admitted}};
      const preview=c=>Array.from(audit(review,c).order,n=>M.display(n.path)+n.datasets);
      assert.deepEqual(preview(grouped),preview(literal));
      audit(review,strictFilter(grouped,'First',false));
    }
    if (config.Second?.rules?.includes(move)) {
      const hit=visible(tree,'Request / Old / Leaf').exact;
      assert.equal(M.display(hit.path),'Request / Wrapper / SQL / Leaf');
    }
    for (const n of tree.order) if (n.depth) {
      const targets=[null,[...n.parent.path,'Rename'],['Request','Destination','Moved']];
      for (const to of targets) {
        const spec=M.move(config,tree,n,to,[n.datasets[0]]);
        const edited=audit(review,spec);
        if (to) assert(edited.find(to).datasets.includes(n.datasets[0]));
      }
    }
  }
}
{
  const review=X.pathReview(u=>u.ds,()=>false);
  const tree=model(review({}));
  const renamed=M.move({},tree,tree.find(['Request','Wrapper','SQL']),['Request','Wrapper','New']);
  const edited=model(review(renamed));
  const spec=M.move(renamed,edited,edited.find(['Request','Wrapper']),['Request','Moved']);
  assert.equal(M.display(spec.First.rules[0].to),'Request / Moved / New');
  const moved=audit(review,spec);
  assert.equal(visible(moved,'"SQL"').matches.length,2);
  assert.equal(visible(moved,'"sql"').matches.length,0);
  const synthetic=model(review({Second:{rules:[move,alsoMove]}}));
  const skipped=M.move({Second:{rules:[move,alsoMove]}},synthetic,synthetic.find(['Request','Wrapper']),null,['Second']);
  assert.equal(M.display(skipped.Second.rules[0].to),'Request / SQL');
  assert.equal(M.display(skipped.Second.rules[1].to),'Request / Parse');
  audit(review,skipped);
  assert(!M.canMerge(tree.order[0],['First'],tree.order[1]));
  const zero=tree.find(['Request','Zero']);
  assert(!M.canMerge(tree.order[1],['First'],zero));
  assert.equal([...zero.sources('First')][0].us,0);
}

// Exercise sequences of edits, independently of how rules are encoded.
// Only calls under the displayed source may move. Already relocated
// descendants outside that branch must keep their exact destination.
{
  const review=X.pathReview(u=>u.ds,()=>false);
  let seed=12345;
  const pick=a=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return a[Math.floor(seed*a.length/4294967296)];
  };
  const path=(m,i)=>m.skipped?.[i] ? null : m.targets[i].path;
  for (let trial=0;trial<100;trial++) {
    let config=pick(configs), before=model(review(config));
    for (let j=0;j<20;j++) {
      const options=before.order.filter(n=>n.depth);
      if (!options.length) break;
      const n=pick(options), start=n.path, id=pick(n.datasets);
      const to=pick([null,[...n.parent.path,'Rename'],['Request','D','Move'],pick(options).path]);
      config=M.move(config,before,n,to,[id]);
      const after=model(review(config));
      for (const [dataset,prior] of before.paths) for (const {index} of prior.recording.nodes) {
        const from=path(prior,index);
        let expected=from;
        if (id===dataset && from && start.every((part,k)=>from[k]===part))
          expected=from.length===start.length ? to : [...(to || n.parent.path),...from.slice(start.length)];
        assert.equal(JSON.stringify(path(after.paths.get(dataset),index)),JSON.stringify(expected));
      }
      before=after;
    }
  }
}

// Search accepts literal names from rows and escaped editor paths,
// including partial components, repeated prefixes and a scoped query.
{
  const root={index:-1,depth:-1,path:[]}, nodes=[];
  function add(name,parent=root) {
    const n={index:nodes.length,depth:parent.depth+1,name,parent,path:[...parent.path,name]};
    nodes.push(n);
    return n;
  }
  const unit=add('Request'), branch=add('a/a',unit), caller=add('A\\b',branch);
  add('a/a',caller);add('a/a',branch);add('Other',unit);
  assert.equal(matching(nodes,'a/a',1)[caller.index],1);
  assert.equal(matching(nodes,'a/a',2)[caller.index],0);
  assert.equal(matching(nodes,'a\\b',2)[caller.index],1);
  for (const first of [0,1,2]) for (const n of nodes) {
    const text=M.display(n.path.slice(first)).toLowerCase();
    for (let j=0;j<text.length;j++) {
      const q=text.slice(j,j+9).trim(), found=matching(nodes,q,first);
      for (const r of nodes) {
        const path=r.path.slice(first);
        const expected=(q.includes('/') || q.includes('\\')) ?
          M.display(path).toLowerCase().includes(q) || path.some(name=>name.toLowerCase().includes(q)) :
          path.at(-1)?.toLowerCase().includes(q);
        assert.equal(!!found[r.index],!!expected,q);
      }
    }
  }
  const deep=[unit];
  for (let i=1;i<=20000;i++) deep.push({index:i,depth:i,name:i===20000?'last':'same',parent:deep[i-1]});
  const hits=matching(deep,'same / '.repeat(19999)+'last');
  assert.equal(hits.indexOf(1),20000);
}

{
  // Reloading a saved rule needs the original calls, even if the active
  // summary exposes only the new names. Yield inside one very long unit.
  const n=70000, calls=new Int32Array(5*(n+3));
  calls.set([0,-1,0,n,0, 1,0,0,n,0, 2,0,0,n,0]);
  for (let r=0;r<n;r++) calls.set([3,1+r%2,r,r%2,0],5*(r+3));
  const second=[0,-1,0,10,0, 1,0,0,10,0, 3,1,1,4,0];
  X.NU=2;
  X.data={units:[{g:'a',k:0,ms:n/1000},{g:'b',k:0,ms:.01}]};
  X.recordedChunk=()=>({trees:[{rows:calls},{rows:second}],names});
  const review=X.pathReview(()=>'One',()=>true);
  const steps=review.steps({One:{rules:[skip]}});
  assert.equal(steps.next().done,false);
  const result=finish(steps);
  const total=n=>[...n.sources('One')].reduce((sum,s)=>sum+s.us,0);
  assert.equal(total(result.find(['Request','SQL'])),4);
  assert.equal(total(result.find(['Request','Parse','SQL'])),n/2);
}
{
  // Sparse coverage, differing sibling order, a genuinely new call, and a
  // shared parent whose children disagree. No fill or bit-mask assumptions.
  const ids=Array.from({length:72},(_,i)=>'input-'+i);
  const names=['Request','Shared','Wrap','Job','A','B','Extra'];
  const unitRows=ids.map((u,i)=>{
    const rows=[0,-1,0,10,0, 1,0,0,10,0, 2,1,0,8,0];
    const parent=[2,1,0][i%3];
    rows.push(3,parent,0,8,0, i%2?4:5,3,1,3,0, i%2?5:4,3,5,3,0);
    if(i===71)rows.push(6,0,9,1,0);
    return {rows};
  });
  X.NU=ids.length;
  X.data={units:ids.map(ds=>({ds,k:0}))};
  X.recordedChunk=()=>({trees:unitRows,names});
  const project=X.pathReview(u=>u.ds,()=>true,ids);
  const tree=model(project({})), rows=visible(tree,'',true);
  assert.equal(rows.columns.length,4);
  assert.equal(rows.columns[0].length,24);
  assert.equal(tree.suggested?.peers.length,3);
  assert.equal(rows.rows.filter(n=>n.name==='Job').length,3);
  assert.equal(rows.rows.filter(n=>n.name==='A').length,0);
  assert.equal(visible(tree,'"Job"',true).columns,rows.columns);
  const chosen=tree.suggested.path, edits=new Map([[JSON.stringify(chosen),{path:chosen,open:true}]]);
  const opened=finish(X.setupTree.visible(tree,{edits},'"Job"',true));
  assert.equal(opened.matches.length,3);
  assert.equal(opened.rows.filter(n=>n.name==='A').length,1);
  assert.equal(opened.columns,rows.columns);
  assert.equal(visible(tree,'"A"').matches.length,3);
  const shared=tree.find(['Request','Shared','Wrap']);
  assert(!shared.split && shared.fork);
  const lift=M.move({},tree,shared,null,['input-0']);
  assert.deepEqual(Object.keys(lift),['input-0']);
  assert.equal(model(project(lift)).find(shared.path).datasets.length,71);
  for(const n of tree.suggested.peers) {
    const merged=M.mergeHere({},tree,n);
    assert.equal(Object.keys(merged).length,48);
    const next=model(project(merged));
    assert.equal(next.find(n.path).datasets.length,72);
    assert.equal(next.order.filter(row=>row.name==='Job').length,1);
    assert.equal(next.order.filter(row=>row.name==='A').length,1);
    assert.equal(next.find(['Request','Extra']).datasets.length,1);
    assert.equal(visible(next,'',true).columns.length,2);
  }
  // With two distinct occurrences in one recording, never guess.
  unitRows[1].rows.push(3,0,0,1,0);
  const repeated=model(X.pathReview(u=>u.ds,()=>true)({}));
  assert(!repeated.suggested);
  unitRows[1].rows.splice(-5);
  names.push('Different child');
  unitRows[1].rows.push(7,3,0,1,0);
  const different=model(X.pathReview(u=>u.ds,()=>true)({}));
  assert(!different.suggested);
}
console.log('Setup verified '+checked+' occurrence projections, exact merges, search and 72 independent recordings');
