'use strict';
// Compare visible row offsets against an independent parent walk. A flow
// boundary must not detach the recorded child from its waterfall parent.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const X={},window={TX:X}, trees=[];
for (const name of ['tasks','rows','flows','critical','waterfall'])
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

// Wide subtrees span many search blocks. Check branch ends against a
// bottom-up count, including a long chain with nested flow boundaries.
const rows=[0,-1,0,100,0], depth=[0];
function child(parent,async=false) {
  const r=depth.length;
  rows.push(r,parent,0,100,async ? 5 : 0);
  depth.push(depth[parent]+1);
  return r;
}
for (let branch=0;branch<9;branch++) {
  const first=child(0);
  for (let j=0;j<800;j++) child(child(first),j%100===0);
  let r=child(first,true);
  for (let j=0;j<600;j++) r=child(r,j%60===0);
}
const i=trees.push({rows,depth})-1, tree=W.treeOf(i);
const size=new Uint32Array(depth.length).fill(1);
for (let r=depth.length-1;r>=0;r--) {
  assert.equal(tree.end(r),r+size[r]);
  assert.equal(tree.depthAt(r),depth[r]);
  if (r) size[rows[5*r+1]]+=size[r];
}
units.splice(0,units.length,i);
nav.pos=new Map([[i,0]]);
change('none');
change('more');
change('more');
const before=W.index(nav), shown=expected();
for (const r of [2,3,1,1+size[1],1+size[1]*2+2]) {
  W.toggle(i,r);
  exceptions.add(i+','+r);
  check(W.index(nav),expected());
}
check(before,shown);
console.log('Wide and deep subtree ends, sparse exceptions and retained level snapshots passed');

// A depth limit can display all 65,536 rows of a shallower unit.
{
  const rows=[0,-1,0,65535,0];
  for (let r=0;r<65535;r++) rows.push(1,0,r,1,0);
  const wide=trees.push({rows})-1;
  const deeper=trees.push({rows:[0,-1,0,2,0, 1,0,0,2,0, 2,1,0,1,0]})-1;
  const units=[wide,deeper];
  const read=X.recordedSpans;
  X.recordedSpans=i=>i===wide ? {flow:{mainDepth:1,asyncRows:[],
    get depth(){assert.fail('The wide unit is fully visible at this limit');}}} : read(i);
  W.changeLevel(units,'all');
  W.changeLevel(units,'less');
  const folded=W.index({units});
  assert.equal(folded.n,65538);
  assert.equal(folded.at(65535).unit,wide);
  assert.equal(folded.at(65536).unit,deeper);
  X.recordedSpans=read;
}

// Independently subtract direct synchronous children, one tick at a time.
// Closing a branch also brings its descendant flows onto the parent row.
for (let run=0;run<100;run++) {
  const rows=[0,-1,0,50,0], links=[];
  for (let j=0;j<20;j++) {
    const r=rows.length/5, start=run%2 ? 2*j : rand(45), dur=rand(48-start);
    if (rand(3)) {
      rows.push(1,0,start,dur,0,2,r,start,dur,0);
    } else {
      rows.push(1,0,start,dur,5,2,r,start,dur,0,3,0,start,50-start,0);
      links.push(r+2,r,1);
    }
  }
  const t=W.treeOf(trees.push({rows,links})-1);
  const {segments}=X.criticalPath(t.tree,t.flow);
  for (let r=0;r<t.n;r++) for (const closed of [true,false]) {
    const spans=W.criticalIntervals(t,r,closed);
    const included=[...segments].filter(([fr])=>fr===t.flow.root[r] || (closed && fr>r && fr<t.end(r)));
    const inside=(row,time)=>rows[5*row+2]<=time && time<rows[5*row+2]+rows[5*row+3];
    for (let time=0;time<50;time++) {
      let expected=inside(r,time) && included.some(([,list])=>list.some(([a,b])=>a<=time && time<b));
      if (!closed) for (let q=r+1;q<t.end(r);q++) {
        if (rows[5*q+1]===r && !t.flow.start[q] && inside(q,time)) expected=false;
      }
      assert.equal(spans.some(([a,b])=>a<=time && time<b),expected);
    }
  }
}
console.log('Open and folded critical highlights agree with direct tick coverage');
