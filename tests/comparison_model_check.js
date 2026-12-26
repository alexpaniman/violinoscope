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
function compare(X) {
  X.S.sel=null;
  Object.assign(X,{on(){},unitsInView:()=>({left:[0,1],right:[2,3]}),viewKey:()=>'',sideNames:k=>k});
  for (const file of ['profile','comparison']) vm.runInNewContext(
    fs.readFileSync(`${__dirname}/../web/${file}.js`,'utf8'),{window:{TX:X}});
  return X.comparison.paths();
}
for (const matched of [true,false]) {
  const {X,T}=fixture({names,trees});
  for (const u of X.data.units) u.match=matched ? 'common' : null;
  assert.ok(T.pathsOf(0).nestedFlow && !T.pathsOf(1).nestedFlow);
  const {nodes,roots}=compare(X);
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
// In independent recordings the width includes every run, while the
// mean includes runs where the path occurred, even for zero time.
for (const repeat of [false,true]) {
  const {X,T}=fixture({names,trees:[
    trees[0], {rows:[0,-1,0,100000,0, 1,0,0,0,0]},
    {rows:[0,-1,0,100000,0, 1,0,0,30000,0]}, {rows:[0,-1,0,100000,0]},
  ]});
  for (let i=0;i<4;i++) {
    assert.ok(T.pathsOf(i).nestedFlow);
    if (repeat && i<2) X.data.units[i].match='same';
  }
  const {nodes}=compare(X);
  const work=nodes.find(n=>n.name==='Work'), optional=nodes.find(n=>n.name==='Optional');
  assert.equal(work.weight,22.5);
  assert.equal(work.value.left,30);
  assert.equal(work.value.right,30);
  assert.equal(work.value.leftCount,repeat?1:2);
  assert.equal(work.value.rightCount,1);
  assert.equal(work.value.speed,1);
  assert.equal(optional.value.left,0);
  assert.ok(Number.isNaN(optional.value.right) && Number.isNaN(optional.value.speed));
}
console.log('Comparison means and widths for repeated, absent, asynchronous and zero-duration paths passed');
