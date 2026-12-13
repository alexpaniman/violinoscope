'use strict';
const assert=require('node:assert/strict');
global.window={};
require('../web/path-matching');
const {compile,project}=window.ViolinMatching;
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
assert.throws(()=>compile({rules:[spec.rules[0],spec.rules[0]]},'R'));
console.log('Exact paths, disjoint unions, overlap, repeated calls, strict projection, links and flow tracks passed');
const skip={from:['R','Old'],to:null};
const promoted=view({rules:[skip]});
assert.deepEqual(promoted.rows.filter(r=>r[0]==='R/A'),[['R/A',1,10],['R/A',30,4]]);
assert(!promoted.rows.some(r=>r[0]==='R/Old'));
const accepted=view({only:true,rules:[skip],admitted:[{from:['R','Old','A'],to:['R','A']}]});
assert.deepEqual(accepted.rows,[['R',0,100],['R/A',1,10],['R/A',30,4]]);
assert.throws(()=>compile({rules:[skip,skip]},'R'));

const movedSkip={...skip,promoteTo:['R','Moved']};
const moved=view({rules:[movedSkip]});
assert.deepEqual(moved.rows.filter(r=>r[0]==='R/Moved/A'),[['R/Moved/A',1,10],['R/Moved/A',30,4]]);
assert.deepEqual(view({rules:[{...skip,promoteTo:['R']}]}).rows,promoted.rows);
assert.throws(()=>compile({rules:[{...skip,promoteTo:[]}]},'R'));
assert.throws(()=>compile({rules:[{...skip,promoteTo:['S']}]},'R'));
assert.throws(()=>compile({rules:[{...movedSkip,to:['R','X']}]},'R'));
