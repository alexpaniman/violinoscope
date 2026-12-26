'use strict';
// Compare visible row offsets against an independent parent walk. A flow
// boundary must not detach the recorded child from its waterfall parent.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const X={},window={TX:X}, trees=[];
for (const name of ['tasks','rows','flows','waterfall'])
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/${name}.js`,'utf8'),{window});
let reads=0;
X.recordedSpans=i=>{
  const tree=trees[i];
  reads++;
  return tree ? {tree,flat:tree.rows,flow:X.traceFlows(tree)} : null;
};
X.spanCount=i=>trees[i]?.rows.length/5 || 0;
const W=X.waterfall;
let seed=184;
const rand=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296*n)|0;
function make(n) {
  const rows=[],stack=[],depth=[];
  for (let r=0;r<n;r++) {
    if (r) stack.length=1+rand(stack.length);
    depth.push(stack.length);
    rows.push(r,stack.at(-1) ?? -1,0,100,rand(3)===1 ? 1 : 0);
    stack.push(r);
  }
  return {rows,depth};
}
for (let i=0;i<17;i++) trees.push(make(10+rand(200)));
const units=[3,0,4,10,5,16,6,17,1,7,8], nav={units,pos:new Map(units.map((i,k)=>[i,k]))};
const exceptions=new Set();
let level=Infinity;
function expected() {
  const rows=[];
  for (const i of units) {
    const t=trees[i], closed=[];
    if (!t) {rows.push([i,0]);continue;}
    for (let r=0;r<t.depth.length;r++) {
      const shown=!closed[t.rows[5*r+1]];
      if (shown) rows.push([i,r]);
      closed[r]=!shown || ((t.depth[r]===level)!==exceptions.has(i+','+r));
    }
  }
  return rows;
}
function check(index,rows) {
  assert.equal(index.n,rows.length);
  const inverse=new Map(rows.map(([i,r],j)=>[i+','+r,j]));
  for (const i of units) for (let r=0;r<(trees[i]?.depth.length || 1);r++)
    assert.equal(index.indexOf(i,r),inverse.get(i+','+r) ?? -1);
  for (let j=0;j<rows.length;j++) {
    const {unit,row}=index.at(j);
    assert.deepEqual([unit,row],rows[j]);
  }
}
function change(action) {
  W.changeLevel(units,action);
  const max=Math.max(...units.flatMap(i=>trees[i]?.depth || [0]));
  if (action==='none') level=0;
  if (action==='all') level=Infinity;
  if (action==='less') level=Math.max(0,Math.min(max,level)-1);
  if (action==='more') level=level+1>=max ? Infinity : level+1;
  exceptions.clear();
}
check(W.index(nav),expected());
change('none');
check(W.index(nav),expected());
assert.equal(reads,0,'Full and collapsed listings need only the recorded row counts');
for (let step=0;step<250;step++) {
  if (step===12) trees[17]=make(500);
  const rows=expected(), before=W.index(nav);
  if (rand(3)===0) change(['none','all','less','more'][rand(4)]);
  else {
    const [unit,row]=rows[rand(rows.length)],key=unit+','+row;
    if (!trees[unit]) continue;
    W.toggle(unit,row);
    if (exceptions.has(key)) exceptions.delete(key); else exceptions.add(key);
  }
  // An old snapshot must still resolve its scroll anchor after a toggle.
  check(before,rows);
  check(W.index(nav),expected());
}
console.log('Waterfall offsets and fold anchors agree with recorded parents through 250 depth and branch edits');
