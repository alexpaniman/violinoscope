'use strict';
// The preview and the applied occurrence tree are two independent ways to
// derive path presence. Exercise both on the same recorded inputs.
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const X={UNIT:'Request'}, window={TX:X};
for (const name of ['tasks','rows','path-matching','alignment-review','setup-model','flame-geometry'])
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/${name}.js`,'utf8'),{window});
const {compile,projectSteps}=window.ViolinMatching, M=X.setupModel;
const {finish}=X.tasks;
const strictFilter=(...args)=>finish(M.strictSteps(...args));
const pathRows=(graph,q)=>finish(M.pathRows(graph,q,false,M.durationOrder('total',false)));
const matching=(...args)=>finish(M.matching(...args));
{
  const paths=[{mask:2,left:0,right:4},{mask:1,left:0,right:0},{mask:3,left:3,right:0},{mask:3,left:7,right:9}];
  paths.forEach((p,index)=>p.index=index);
  const ordered=(side,ascending)=>paths.slice().sort(M.durationOrder(side,ascending)).map(p=>p.index);
  assert.deepEqual(ordered('total',false),[3,0,2,1]);
  assert.deepEqual(ordered('left',true),[1,2,3,0]);
  assert.deepEqual(ordered('left',false),[3,2,1,0]);
  assert.deepEqual(ordered('right',true),[2,0,3,1]);
}
{
  const nodes=[{index:0,name:'Request'},{index:1,name:'Foo'},
    {index:2,name:'foo'},{index:3,name:'call / "Foo"'}];
  const graph={nodes,items:nodes.slice(1),aliases:[]};
  const match=value=>{
    const {results}=pathRows(graph,value);
    return nodes.map(n=>Number(results.includes(n)));
  };
  assert.deepEqual(match('"Foo"'),[0,1,0,0]);
  assert.deepEqual(match('"call / "Foo""'),[0,0,0,1]);
}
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
for (const sparse of [false,true]) for (const imported of [false,true]) {
  X.layout.pathCount=sparse ? 10000 : paths.length;
  const review=X.pathReview(u=>u.ds,id=>imported && id==='First');
  for (const config of configs) for (const range of [null,[0,.1],[.08,.12],[0,0],null]) {
    const roles={a:'left',b:'left',c:'right'};
    // Flip roles under an otherwise identical duration filter.
    for (const role of ['left','right','off']) {
      roles.a=role;
      const seen=review(config,roles,range), expected=new Map(), totals=new Map();
      // The selected path lookup must find the same source entries and
      // explicit exceptions as a complete scan of the original recording.
      for (const mapping of seen.paths.values()) {
        const all=[...mapping.values()];
        for (const n of seen.nodes) if (n.depth>0 && n.mask) {
          const entries=all.filter(row=>row.dest===n || row.rule);
          assert.deepEqual([...mapping.values(n)].map(row=>row.from),entries.map(row=>row.from));
        }
      }
      if (range) {
        // A temporary view can hide one side or even all results. The
        // set saved by the filter must be identical to the full report.
        const full=review(config,roles);
        for (const n of seen.nodes) if (n.depth>=0)
          assert.equal(n.fullMask,full.find(n.path).mask);
        for (const id of ['First','Second']) if (!config[id]?.only)
          assert.deepEqual(strictFilter(config,id,true,seen),strictFilter(config,id,true,full));
      }
      if (!range && !config.First?.only && seen.paired) {
        const grouped=strictFilter(config,'First',true,seen);
        const admitted=Array.from(seen.paths.get('First').values())
          .filter(row=>row.source.depth>0 && row.dest?.mask===3 && !row.rule)
          .map(({from,to})=>({from,to}));
        const literal={...config,First:{...config.First,only:true,admitted}};
        const projectPaths=spec=>Array.from(review(spec,roles).paths.get('First').values(),row=>row.to);
        assert.deepEqual(projectPaths(grouped),projectPaths(literal));
        assert.equal(M.compare(config,strictFilter(grouped,'First',false)).edits.length,0);
      }
      for (const [i,u] of units.entries()) {
        if (range && (u.ms<range[0] || u.ms>range[1])) continue;
        const bit=roles[u.g]==='left' ? 1 : roles[u.g]==='right' ? 2 : 0;
        if (!bit) continue;
        const keys=names.slice(), plan=compile(config[u.ds],X.UNIT);
        const {rows}=X.tasks.finish(projectSteps(trees[i],names,name=>keys.push(name)-1,plan));
        const local=[];
        for (let k=0;k<rows.length;k+=5) {
          const path=[...(local[rows[k+1]] || []),keys[rows[k]]];
          local.push(path);
          const key=M.display(path);
          expected.set(key,(expected.get(key)||0)|bit);
          if (!totals.has(key)) totals.set(key,[0,0]);
          totals.get(key)[bit-1]+=rows[k+3];
        }
      }
      const actual=new Map();
      for (const n of seen.nodes) if (n.mask && n.depth>=0) {
        const key=M.display(n.path);
        actual.set(key,n.mask);
        assert.deepEqual([n.left,n.right],totals.get(key),key);
      }
      assert.deepEqual(actual,expected);
      const graph=X.tasks.finish(M.graph(seen));
      for (const n of graph.items) for (const selected of [[n],M.chain(n.path.length>2 ? n.parent : n,n)]) {
        const drag=graph.items.filter(target=>M.canMerge(selected,target));
        assert.deepEqual(new Set(finish(M.destinationSearch(graph,selected)('')).results),new Set(drag));
      }
      if (!range && !config.First && role==='left') {
        assert.equal(seen.find(['Request','Wrapper','Parse']).left,25);
        assert.equal(seen.find(['Request','Zero']).left,0);
      }
      if (!range && config.Second?.rules?.includes(move) && role==='left') {
        const hit=pathRows(graph,'Request / Old / Leaf').match;
        assert.equal(M.display(hit.path),'Request / Wrapper / SQL / Leaf');
        assert.equal(hit.mask,config.First ? 2 : 3);
      }
      checked++;
    }
  }
}
{
  const review=X.pathReview(u=>u.ds,()=>false);
  const config={First:{rules:[{from:['Request','Wrapper','SQL'],to:['Request','Wrapper','New']}]}};
  const filtered=review(config,{a:'left',b:'left',c:'right'},[0,.1]);
  const wrapper=filtered.find(['Request','Wrapper']);
  assert.equal(filtered.find(['Request','Wrapper','New']).mask,0);
  const renamed=M.move(config,filtered,wrapper,['Request','Renamed']);
  assert.equal(M.display(renamed.First.rules[0].to),'Request / Renamed / New');
}
const spec={First:{rules:[skip,move]}};
assert.equal(M.compare(spec,{First:{only:false,rules:[move,{to:null,from:skip.from}]}}).edits.length,0);
assert.equal(M.compare(spec,{First:{rules:[{...skip,promoteTo:['Request','New']}]}}).edits.length,2);
assert.equal(M.compare({Second:strict},{Second:{...strict,admitted:[]}}).edits[0].filter,'updated');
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
        const expected=M.display(path).toLowerCase().includes(q) || path.some(name=>name.toLowerCase().includes(q));
        assert.equal(!!found[r.index],expected,q);
      }
    }
  }
  const deep=[unit];
  for (let i=1;i<=20000;i++) deep.push({index:i,depth:i,name:i===20000?'last':'same',parent:deep[i-1]});
  const hits=matching(deep,'same / '.repeat(19999)+'last');
  assert.equal(hits.indexOf(1),20000);
  assert.equal(M.chain(deep[20000],deep[1]).length,20000);
  for (const n of deep) n.mask=1;
  const peer=add('Other',unit);
  peer.mask=2;
  const graph={chart:{rects:[...deep,peer].map(node=>({node}))}};
  assert.equal(finish(M.destinationSearch(graph,[peer])('')).results.length,20000);
}
{
  // The exact match is below thousands of same-prefix rows and ties.
  const unit={index:0,parent:{index:-1},depth:0,name:'Request'};
  const items=Array.from({length:50001},(_,i)=>({index:i+1,parent:unit,depth:1,name:i ? 'Call '+i : 'Call',
    left:i%43,right:i%97,mask:i%5 ? 2 : 3}));
  const graph={items,nodes:[unit,...items],aliases:[],find:()=>items[0]};
  const order=M.durationOrder('total',false);
  for (const narrow of [false,true]) {
    const steps=M.pathRows(graph,'Request / Call',narrow,order);
    assert.equal(steps.next().done,false);
    const {cursor,match,results}=finish(steps);
    const expected=items.filter(n=>!narrow || n.mask!==3).sort(order);
    assert.equal(cursor,narrow ? 0 : expected.indexOf(items[0]));
    assert.equal(match,narrow ? null : items[0]);
    assert.equal(results.length,expected.length);
    for (const i of [0,cursor,24123,expected.length-1]) assert.equal(results.at(i),expected[i]);
  }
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
  const review=X.pathReview(()=>'One',()=>true), roles={a:'left',b:'right'};
  const steps=review.steps({One:{rules:[skip]}},roles);
  assert.equal(steps.next().done,false);
  const result=finish(steps);
  const sql=result.find(['Request','SQL']);
  assert.deepEqual([sql.mask,sql.left,sql.right],[3,0,4]);
  assert.equal(result.find(['Request','Parse','SQL']).left,n/2);
  const right=review({One:{rules:[skip]}},roles,[0,.02]).find(['Request','SQL']);
  assert.deepEqual([right.mask,right.left,right.right],[2,0,4]);
}
console.log(`Setup preview matched ${checked} applied path sets, including imports and filtered role changes`);
