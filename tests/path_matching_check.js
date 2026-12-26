'use strict';
const assert=require('node:assert/strict');
global.window={TX:{}};
require('../web/tasks');
require('../web/rows');
require('../web/path-matching');
const {compile,projectSteps,derivedSteps}=window.ViolinMatching;
const project=(...args)=>window.TX.tasks.finish(projectSteps(...args));
const names=['R','Old','A','B','Unrelated','Other'];
const original={rows:[0,-1,0,100,0, 1,0,0,80,0, 2,1,1,10,0, 3,1,5,20,0,
  2,1,30,4,0, 4,0,81,5,0, 5,0,90,8,1, 2,6,90,2,0],links:[5,6,2]};
const spec={only:false,rules:['A','B'].map(name=>({from:['R','Old',name],to:['R','Shared',name]}))};
function view(s) {
  const d=[...names], t=project(original,names,x=>{
    if (!d.includes(x)) d.push(x);
    return d.indexOf(x);
  },compile(s,'R'));
  const paths=[],rows=[];
  for(let off=0;off<t.rows.length;off+=5) {
    const [id,p,start,us]=t.rows.slice(off,off+4), path=[...(paths[p]||[]),d[id]];
    paths.push(path);rows.push([path.join('/'),start,us]);
  }
  return {t,rows};
}
assert.equal(view({}).t,original);
assert.equal(compile({rules:[{from:['R','A'],to:['R','A']}]},'R'),null);
assert.equal(view({rules:[{from:['R','missing'],to:['R','B']}]}).t,original);
const kept=view(spec);
assert.deepEqual(kept.rows.filter(r=>r[0]==='R/Shared'),[['R/Shared',1,24],['R/Shared',30,4]]);
assert.deepEqual(kept.rows.filter(r=>r[0]==='R/Shared/A'),[['R/Shared/A',1,10],['R/Shared/A',30,4]]);
assert(kept.rows.some(r=>r[0]==='R/Other/A'));
assert.deepEqual(kept.t.links,[kept.t.rawIndex[5],kept.t.rawIndex[6],2]);
assert.deepEqual(view({only:true,rules:[]}).rows,[['R',0,100]]);
const strict=view({...spec,only:true});
assert.deepEqual(strict.rows,kept.rows.filter(r=>r[0]==='R'||r[0].startsWith('R/Shared')));
assert.equal(strict.t.derived.filter(Boolean).length,2);
assert.equal(original.rows.length,40);
const async=view({only:true,rules:[{from:['R','Other','A'],to:['R','A']}]});
assert.equal(async.t.tracks[1],'Other');
assert.equal(async.t.rows[9]&1,1);
const renamed=view({rules:[
  {from:['R','Other'],to:['R','Task']},
  {from:['R','Other','A'],to:['R','Task','Action']},
]});
assert.equal(renamed.t.timingSource,original);
assert.equal(renamed.t.tracks[6],'Other');
assert.equal(renamed.t.links,original.links);
assert.equal(renamed.rows[7][0],'R/Task/Action');
assert.equal(renamed.rows[2][0],'R/Old/A');
assert.equal(original.rows[30],5);
const exception=view({rules:[
  {from:['R','Old'],to:['R','New']},
  {from:['R','Old','A'],to:['R','Old','A']},
]});
assert.equal(exception.t.timingSource,undefined);
assert.ok(exception.rows.some(([path])=>path==='R/Old/A'));
assert.ok(exception.rows.some(([path])=>path==='R/New/B'));
assert.throws(()=>compile({rules:[spec.rules[0],spec.rules[0]]},'R'));
const skip={from:['R','Old'],to:null};
const promoted=view({rules:[skip]});
assert.deepEqual(promoted.rows.filter(r=>r[0]==='R/A'),[['R/A',1,10],['R/A',30,4]]);
assert(!promoted.rows.some(r=>r[0]==='R/Old'));
const accepted=view({only:true,rules:[skip],admitted:[{from:['R','Old','A'],to:['R','A']}]});
assert.deepEqual(accepted.rows,[['R',0,100],['R/A',1,10],['R/A',30,4]]);
assert.throws(()=>compile({rules:[skip,skip]},'R'));
// A compact filter inherits the mask along the recording. Explicit moves
// still override it, including under a skipped ancestor.
const underOld={from:['R','Old'],keep:false};
const underA={from:['R','Old','A'],keep:true};
const mask={only:true,subtrees:[underA,underOld]};
assert.equal(compile({only:true,subtrees:[]},'R'),null);
assert.deepEqual(view(mask).rows.map(([path])=>path),['R','R/A','R/A','R/Unrelated','R/Other','R/Other/A']);
assert.deepEqual(view({...mask,rules:[{from:['R','Old','B'],to:['R','Alias']}]}).rows.map(([path])=>path),
  ['R','R/A','R/Alias','R/A','R/Unrelated','R/Other','R/Other/A']);
assert.throws(()=>compile({...mask,admitted:[]},'R'));
assert.throws(()=>compile({subtrees:[underOld]},'R'));
assert.throws(()=>compile({only:true,subtrees:[underOld,underOld]},'R'));

const movedSkip={...skip,promoteTo:['R','Moved']};
const moved=view({rules:[movedSkip]});
assert.deepEqual(moved.rows.filter(r=>r[0]==='R/Moved/A'),[['R/Moved/A',1,10],['R/Moved/A',30,4]]);
assert.deepEqual(view({rules:[{...skip,promoteTo:['R']}]}).rows,promoted.rows);
assert.throws(()=>compile({rules:[{...skip,promoteTo:[]}]},'R'));
assert.throws(()=>compile({rules:[{...skip,promoteTo:['S']}]},'R'));
assert.throws(()=>compile({rules:[{...movedSkip,to:['R','X']}]},'R'));

// Two skipped wrappers carry the flow boundary to both surviving calls.
// Coloring may follow the nearest parent, but a link must never do so.
const forks={rows:[0,-1,0,100,0, 5,0,5,50,5, 1,1,6,40,0, 2,2,7,10,0,
  3,2,18,11,0, 4,0,70,2,0],links:[5,1,1, 2,3,1, 3,4,2, 5,4,2]};
const translated=project(forks,names,name=>names.indexOf(name),compile({rules:[
  {from:['R','Other'],to:null},
  {from:['R','Other','Old'],to:null,promoteTo:['R']},
  {from:['R','Other','Old','A'],to:['R','B']},
]},'R'));
assert.deepEqual(translated.rows,[0,-1,0,100,0, 3,0,7,10,5, 3,0,18,11,5, 4,0,70,2,0]);
assert.deepEqual(Array.from(translated.rawIndex),[0,0,0,1,2,3]);
assert.deepEqual(translated.links,[1,2,2,3,2,2]);
assert.equal(translated.tracks[1],'Other');
assert.equal(translated.tracks[2],'Other');

// Stack depth is limited by the recording, not the JavaScript call stack.
const deep={rows:[0,-1,0,1,0]};
for (let i=0;i<20000;i++) deep.rows.push(i ? 2 : 1,i,0,1,0);
const compact=project(deep,names,name=>names.indexOf(name),compile({rules:[skip]},'R'));
assert.equal(compact.rows.length,100000);
assert.equal(compact.rawIndex[20000],19999);
assert.equal(compact.rows[6],0);
const target=['R',...Array(12000).fill('B'),'Old'];
const relocated=project(deep,names,name=>names.indexOf(name),compile({rules:[{...skip,to:target}]},'R'));
assert.equal(relocated.derived.filter(Boolean).length,12000);
assert.equal(relocated.rawIndex[1],12001);
assert.equal(relocated.rawIndex[20000],32000);
assert.equal(relocated.rows[5*32000+1],31999);
// A wide move has ordered output even when raw siblings arrive in
// reverse order. Both preview and Apply must yield inside this one unit.
{
  const n=70000, rows=new Float64Array(5*(n+1));
  rows.set([0,-1,0,2*n,0]);
  for (let r=1;r<=n;r++) rows.set([2,0,(n-r)*2,1,0],5*r);
  const tree={rows,links:[n,1,2]}, plan=compile({rules:[
    {from:['R','A'],to:['R','B','A']},
  ]},'R');
  function run(steps) {
    let turns=0, step;
    do {step=steps.next();turns++;} while (!step.done);
    assert.ok(turns>10);
    return step.value;
  }
  let total=0;
  run(derivedSteps(tree,names,plan,(target,depth,time)=>{total+=time;}));
  const result=run(projectSteps(tree,names,name=>names.indexOf(name),plan));
  assert.equal(total,n);
  assert.equal(result.rows.length,5*(2*n+1));
  assert.deepEqual(result.links,[2,2*n,2]);
  for (let r=1;r<=n;r++) {
    const k=result.rawIndex[r];
    assert.equal(k,(n-r+1)*2);
    assert.equal(result.derived[k-1],1);
    assert.equal(result.rows[5*k+1],k-1);
    assert.equal(result.rows[5*k+2],rows[5*r+2]);
  }
}
console.log('Exact paths, disjoint unions, overlap, repeated calls, strict projection, links and flow tracks passed');
