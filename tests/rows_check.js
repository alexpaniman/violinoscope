'use strict';
const fs=require('node:fs'),vm=require('node:vm');
const {fixture,assert}=require('./tree_fixture');
const source=name=>fs.readFileSync(`${__dirname}/../web/${name}.js`,'utf8');
const window={TX:{}};
vm.runInNewContext(source('tasks'),{window});
vm.runInNewContext(source('rows'),{window});
const {ordered,orderedSteps,rail,sortSteps,indexOrder}=window.TX.rows;
const {finish}=window.TX.tasks;
let seed=111;
const rand=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296*n)|0;
for (const n of [0,1,8192,8193,65536,100123]) {
  const keys=Array.from({length:n},()=>rand(64));
  const input=keys.map((_,i)=>i&1 ? i : ~i);
  const compare=(a,b)=>keys[a<0 ? ~a : a]-keys[b<0 ? ~b : b];
  const actual=finish(sortSteps(Int32Array.from(input),compare));
  const order=finish(indexOrder(n,compare));
  const expected=input.slice().sort(compare);
  for (let i=0;i<n;i++) {
    assert.equal(actual[i],expected[i]);
    assert.equal(input[order[i]],expected[i]);
  }
}
console.log('Stable full row order across signed IDs, equal times and partial runs passed');
for (const n of [200,8193,31000,101011]) {
  const raw=Array.from({length:n},()=>rand(401));
  const times=ordered(raw.slice(),(a,b)=>a-b);
  raw.sort((a,b)=>a-b);
  for (const i of [Math.floor(n*.998),Math.ceil(n*.998),0,n-1]) assert.equal(times.at(i),raw[i]);
  const values=Array.from({length:n},(_,i)=>({id:i,name:'Call '+i,value:rand(970)}));
  for (const cmp of [(a,b)=>a.id-b.id,(a,b)=>b.id-a.id,(a,b)=>a.value-b.value || a.name.localeCompare(b.name)]) {
    const expected=values.slice().sort(cmp);
    const steps=orderedSteps(values.slice(),cmp,43,113);
    if (n>30000) assert.equal(steps.next().done,false);
    const list=finish(steps);
    assert.deepEqual(list.slice(43,113),expected.slice(43,113));
    for (const i of [0,n-10,...Array.from({length:75},()=>rand(n))]) {
      assert.equal(list.indexOf(expected[i]),i);
      assert.equal(list.at(i),expected[i]);
      assert.deepEqual(list.slice(i,i+41),expected.slice(i,i+41));
    }
    assert.deepEqual(list.slice(0,n),expected);
  }
}
for (const count of [0,1,1000,466721,1245000,3400000]) for (const height of [28,31,36]) {
  const view=337, track=rail(count,height,view);
  assert.ok(track.size<=16000000);
  assert.equal(track.frame(0).first,0);
  assert.equal(track.frame(track.size).end,count);
  for (let k=0;k<200;k++) {
    const pos=Math.floor(rand(track.size+1)), i=rand(count);
    const {first,end,top,bottom}=track.frame(pos);
    assert.ok(first<=end && end<=count);
    assert.ok(end-first<=Math.ceil(view/height)+11);
    assert.ok(top>=0 && bottom>=0);
    assert.equal(top+bottom+(end-first)*height,track.size);
    if (count) {
      const shown=track.frame(Math.round(track.reveal(i,pos)));
      assert.ok(i>=shown.first && i<shown.end);
    }
  }
}
console.log('Sorted row windows, arbitrary jumps, and scroll rails through 3.4 million rows passed');

// Compare the name index with literal sets on overlapping and repeated paths.
for (let run=0;run<30;run++) {
  const names=['Compile','A','B','C','D','E','F',...Array.from({length:80},(_,i)=>'unique '+i)];
  const trees=Array.from({length:8},(_,u)=>{
    const rows=[0,-1,0,100,0];
    for (let k=1;k<=30;k++) rows.push(k%3 ? 1+rand(6) : 6+u*10+k/3,rand(k),rand(110)-10,rand(45),rand(10)===0?1:0);
    return {rows,links:[]};
  });
  const {X,T}=fixture({names,trees});
  X.data.groups=[{id:'one'},{id:'two'}];
  X.data.units.forEach((unit,i)=>unit.g=i%2?'two':'one');
  let active=[];
  Object.assign(X,{on(){},profileScope:()=>({units:active,key:active.join(',')})});
  vm.runInNewContext(source('profile'),{window:{TX:X}});
  T.add(['~pick:A','~pick:B','~pick:C'],'Compile');
  for (const subset of [[0,2,4,6],[1,3],[0,1,2,3,4,5,6,7]]) {
    active=subset;
    const facts=new Map();
    function entry(name) {
      if (!facts.has(name)) facts.set(name,{n:0,flowN:0,total:0,self:0,callers:new Set(),callees:new Set(),groups:new Set(),parts:new Map()});
      return facts.get(name);
    }
    for (const i of active) {
      const u=T.pathsOf(i);
      u.ids.forEach((id,j)=>{
        const {name,parent}=T.path(id), r=entry(name), part=T.partOfPath(id);
        if (parent>=0) {
          const caller=T.path(parent).name;
          r.callers.add(caller);entry(caller).callees.add(name);
        }
        r.n+=u.cnt[j]; r.flowN+=u.flows?.[j] || 0;
        r.total+=u.dur[j]; r.self+=u.self[j];r.groups.add(i%2);
        if (part>=0) r.parts.set(part,(r.parts.get(part)||0)+u.self[j]);
      });
    }
    const rows=X.profile.names();
    assert.equal(rows.length,facts.size);
    for (const r of rows) {
      const f=facts.get(r.name);
      assert.equal(r.n,f.n);assert.equal(r.flowN,f.flowN);
      assert.equal(r.self,f.self/1000);assert.equal(r.total,f.total/1000);
      assert.equal(r.callers,f.callers.size);assert.equal(r.callees,f.callees.size);
      assert.deepEqual([...r.groups].sort(),[...f.groups].sort());
      if (f.parts.size) assert.equal(f.parts.get(r.part),Math.max(...f.parts.values()));
      else assert.equal(r.part,-1);
    }
  }
}
console.log('Flat profile time, observation, phase and edge counts agree with the reference');
