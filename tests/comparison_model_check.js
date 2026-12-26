// A synchronous call, two overlapping occurrences and a separate track
// all have the same name. Only the synchronous occurrences share a mean.
'use strict';
const fs=require('node:fs'),vm=require('node:vm');
const {fixture,assert}=require('./tree_fixture');
const names=['Compile','Work','Optional'];
const trees=[
  {rows:[0,-1,0,100000,0, 1,0,0,20000,0, 1,0,20000,40000,0, 2,0,70000,0,0]},
  {rows:[0,-1,0,100000,0, 1,0,0,10000,0, 1,0,5000,30000,0, 1,0,20000,5000,1, 1,0,25000,6000,1]},
  {rows:[0,-1,0,100000,0, 1,0,0,20000,0, 2,0,70000,30000,0]},
  {rows:[0,-1,0,100000,0, 1,0,0,5000,0, 1,0,10000,10000,1]},
];
for (const matched of [true,false]) {
  const {X,T}=fixture({names,trees});
  X.S.sel=null;
  for (const u of X.data.units) u.match=matched ? 'common' : null;
  Object.assign(X,{on(){},unitsInView:()=>({left:[0,1],right:[2,3]}),viewKey:()=>'',sideNames:k=>k,
    eachSpan(i,visit) {
      const {rows}=trees[i],flow=X.traceFlows(trees[i]);
      for (let r=0;r<rows.length/5;r++)
        visit({name:names[rows[5*r]],parent:rows[5*r+1],dur:rows[5*r+3]/1000,flowStart:flow.start[r]},r);
    }});
  for (const file of ['profile','comparison']) vm.runInNewContext(
    fs.readFileSync(`${__dirname}/../web/${file}.js`,'utf8'),{window:{TX:X}});
  assert.ok(T.pathsOf(0).nestedFlow && !T.pathsOf(1).nestedFlow);
  const {nodes,roots}=X.comparison.paths();
  assert.equal(roots.length,1);
  const work=nodes.filter(n=>n.name==='Work');
  assert.equal(work.length,2);
  const main=work.find(n=>!n.async), track=work.find(n=>n.async), optional=nodes.find(n=>n.name==='Optional');
  assert.equal(main.value.speed,4);
  assert.equal(main.weight,31.25);
  assert.equal(main.value.count,matched?1:0);
  assert.equal(main.value.independent,!matched);
  assert.equal(track.value.left,11);
  assert.equal(track.value.right,10);
  assert.equal(track.weight,5.25);
  assert.equal(optional.value.left,0);
  assert.equal(optional.value.speed,0);
  assert.equal(optional.weight,7.5);
  X.S.sel=0;
  assert.equal(X.comparison.paths().roots.length,matched?1:0);
}
console.log('Comparison means and widths for repeated, absent, asynchronous and zero-duration paths passed');
