'use strict';
const { fixture, assert } = require('./tree_fixture');
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} != ${b}`),
  pick = (n) => '~pick:' + encodeURIComponent(n);
let checks = 0;
function test(name, f) {
  f();
  console.log('ok ' + name);
  checks++;
}
function simple(names, rows, count = 1) {
  const { T, X } = fixture({ names, rows, count });
  return { T, X, add: (n, p = 'Compile') => T.add([pick(n)], p)[0], ms: (id) => T.msOf(id)[0] };
}
// Check the production parent subtraction against an independent sweep.
// At any instant the deepest visible interval owns the time.
function checkPartition(T, X) {
  const {columns, measuredColumns, units, partition} = X.data, n = partition.length-1;
  units.forEach((_, i) => {
    const length=T.pathsOf(i).L, expected=new Float64Array(n+1), events=[];
    for (let k=0; k<n; k++) {
      const iv = measuredColumns[k].iv[i];
      for (let j=0; j<iv.length; j+=2) events.push([iv[j],k,1],[iv[j+1],k,-1]);
    }
    const active=new Set();
    let start=0;
    for (const [end,k,delta] of events.sort((a,b)=>a[0]-b[0] || a[2]-b[2])) {
      if (end>start) {
        let owner=n;
        for (const candidate of active)
          if (owner===n || columns[candidate].depth>columns[owner].depth) owner=candidate;
        expected[owner]+=(end-start)/length;
      }
      if (delta>0) active.add(k); else active.delete(k);
      start=end;
    }
    expected[n]+=length ? (length-start)/length : 1;
    T.partitionOf(i).forEach((v,k)=>near(v,expected[k]));
  });
}
function malloc() {
  return simple(
    ['Compile', 'Work', 'malloc', 'Elsewhere'],
    [0, -1, 0, 130000, 0, 1, 0, 0, 100000, 0, 2, 1, 10000, 10000, 0, 3, 0, 100000, 30000, 0, 2, 3, 100000, 20000, 0],
  );
}
test('focused profiles group async occurrences by name across distinct dictionary IDs',()=>{
  const {X}=fixture({
    names:['Compile','Load','Decode','Decode'],
    rows:[0,-1,0,50000,0, 1,0,0,50000,1, 2,1,0,10000,0, 3,1,20000,20000,0, 2,3,20000,5000,0],
  });
  Object.assign(X,{profileScope:()=>({key:'all',units:[0]}),hasSpans:()=>true,on(){}});
  require('node:vm').runInNewContext(require('node:fs').readFileSync(`${__dirname}/../web/profile.js`,'utf8'),{window:{TX:X}});
  const {callers,callees}=X.profile.focusTree('Decode',0);
  assert.equal(callers.dur,30);
  assert.equal(callers.nodes[1].n,2);
  assert.equal(callees.dur,30);
  assert.equal(callees.nodes[2].dur,5);
});
test('a later branch keeps the original child first, even through a relabel',()=>{
  const {X}=fixture(), index=X.traceIndex(3), names=['Compile','Read','Decode','Parse'];
  for (const [i,name] of [2,3,2].entries()) {
    const rows=[0,-1,0,10,0, 1,0,0,10,0, name,1,0,10,0];
    X.tasks.finish(index.addSteps(i,{rows},names));
  }
  X.tasks.finish(index.finishSteps());
  const renamed=index.relabel(new Map([['Decode',{name:'Load'}]]));
  for (const tree of [index,renamed]) {
    assert.deepEqual([...tree.childrenOf(0)],[1]);
    assert.deepEqual([...tree.childrenOf(1)],[2,3]);
    assert.deepEqual([...tree.childrenOf(2)],[]);
    assert.deepEqual([0,1,2,3].map(tree.hasChildren),[true,true,false,false]);
  }
  assert.equal(renamed.paths[2].name,'Load');
  assert.equal(index.paths[2].name,'Decode');
});
test('a staged index shares unchanged clocks and totals but owns its new IDs',()=>{
  const {X}=fixture();
  const names=['Compile','Read','Parse','Loop','Later'];
  const trees=[
    {rows:[0,-1,0,20,0,1,0,0,20,0]},
    {rows:[0,-1,0,20,0,2,0,0,17,0,3,1,1,4,0,3,1,6,2,0,1,0,19,0,0]},
    {rows:[0,-1,0,20,0,4,0,1,8,1]},
    {rows:[0,-1,0,20,0,1,0,8,5,0]},
  ];
  const prior=X.traceIndex(trees.length);
  trees.forEach((tree,i)=>X.tasks.finish(prior.addSteps(i,tree,names)));
  X.tasks.finish(prior.finishSteps());
  const current=X.traceIndex(trees.length), copy=current.reuseFrom(prior);
  const fresh=X.traceIndex(trees.length);
  const original=prior.units[1].slices.slice();
  trees[0]={rows:[0,-1,0,20,0,4,0,5,7,0,4,1,6,2,0]};
  trees.forEach((tree,i)=>{
    const labels=i===3 ? ['Compile','Renamed'] : names;
    const reused=X.tasks.finish(current.addSteps(i,tree,labels,copy));
    assert.equal(reused,i===1);
    X.tasks.finish(fresh.addSteps(i,tree,labels));
  });
  X.tasks.finish(current.finishSteps());
  X.tasks.finish(fresh.finishSteps());
  for (const key of ['paths','routes','units','routesByName']) assert.deepEqual(current[key],fresh[key]);
  assert.notDeepEqual(current.units[1].ids,prior.units[1].ids);
  assert.notEqual(current.units[1].slices,prior.units[1].slices);
  assert.deepEqual(prior.units[1].slices,original);
  for (const key of ['cnt','dur','self','mainUs']) assert.equal(current.units[1][key],prior.units[1][key]);
});
test('a shared rename keeps mixed clocks only if timing priority and track identity are unchanged',()=>{
  const {X}=fixture();
  const build=(start,names=['Compile','Read','Decode'])=>{
    const index=X.traceIndex(1);
    X.tasks.finish(index.addSteps(0,{rows:[0,-1,0,20,0, 1,0,0,10,0, 2,0,start,10,1]},names));
    X.tasks.finish(index.finishSteps());
    return index;
  };
  const alias=source=>new Map([[source,{from:['Compile',source],name:'Z'}]]);
  const old=build(1), next=old.relabel(alias('Read')), fresh=build(1,['Compile','Z','Decode']);
  assert.equal(next.units,old.units);
  assert.equal(old.paths[1].name,'Read');
  for (const key of ['paths','routes','units','routesByName']) assert.deepEqual(next[key],fresh[key]);
  assert.equal(next.relabel(new Map()).paths[1].name,'Read');
  assert.equal(old.relabel(alias('Decode')),null);
  assert.equal(build(0).relabel(alias('Read')),null);
});
test('one-pass picker timings keep zero-duration paths, overlaps and separate flows',()=>{
  const {X}=fixture(), names=['Root','Parse','Read','Zero'], index=X.traceIndex(3);
  for (const [i,[start,async]] of [[10,0],[4,0],[11,1]].entries()) {
    const rows=[0,-1,0,20,0, 1,0,0,10,0, 2,0,start,10,async, 3,0,20,0,0];
    X.tasks.finish(index.addSteps(i,{rows},names));
  }
  X.tasks.finish(index.finishSteps());
  assert.ok(index.units[0].nestedFlow);
  for (const unit of index.units) for (const main of [false,true]) {
    const present=new Uint8Array(index.routes.length), expected=present.slice();
    const times=[], reference=[];
    X.tasks.finish(index.routeSteps(unit,r=>{expected[r]=1;}));
    index.eachDuration(unit,main,(p,t)=>reference.push([p,t]));
    X.tasks.finish(index.durationSteps(unit,main,(p,t)=>times.push([p,t]),present));
    assert.deepEqual(present,expected);
    assert.ok(present[unit.rowRoute[3]]);
    assert.deepEqual(times,reference);
  }
});
test('a concurrent selection cannot reuse the scratch slots of a suspended long thread',()=>{
  const {X}=fixture(), names=['Root','Parse','Read'];
  const n=131080, rows=[0,-1,0,n,0];
  for (let r=0;r<n;r++) rows.push(1+r%2,0,r,1,0);
  const index=X.traceIndex(64);
  const steps=index.addSteps(0,{rows},names);
  let i=1;
  while (!steps.next().done) {
    assert.equal(index.units[0],undefined);
    X.tasks.finish(index.addSteps(i++,{rows:[0,-1,0,2,0,2,0,0,1,0,1,0,1,1,0]},names));
  }
  assert.ok(i>10 && i<64);
  const u=index.units[0];
  assert.deepEqual(Array.from(u.ids,id=>index.paths[id].name),names);
  assert.deepEqual([...u.cnt],[1,n/2,n/2]);
  assert.deepEqual([...u.self],[0,n/2,n/2]);
  assert.equal(u.slices.length,n*3);
  // Both the paired clocks and the shared-clock fast path must be
  // interruptible even if there is only one thread in the report.
  for (const raw of [u.slices,u.slices.slice()]) {
    let count=0,time=0;
    const steps=index.jointSteps({...u,nestedFlow:false,projectionSlices:raw},(p,q,us)=>{
      assert.equal(p,q);count++;time+=us;
    });
    assert.equal(steps.next().done,false);
    assert.equal(count,65536);
    X.tasks.finish(steps);
    assert.equal(count,n);
    assert.equal(time,n);
  }
});
test('one very wide unit can yield while counting calls and indexing presence',()=>{
  const {X}=fixture(), index=X.traceIndex(1), n=65538, names=['Compile'], rows=[0,-1,0,n,0];
  for (let r=1;r<=n;r++) {
    names.push('call '+r);
    rows.push(r,0,r-1,1,r===n ? 1 : 0);
  }
  X.tasks.finish(index.addSteps(0,{rows},names));
  const finishing=index.finishSteps();
  assert.equal(finishing.next().done,false);
  X.tasks.finish(finishing);
  const unit=index.units[0], last=unit.rowRoute[n];
  let calls=0;
  const counts=index.routeSteps(unit,(_,count)=>{calls+=count;});
  assert.equal(counts.next().done,false);
  assert.equal(calls,65536);
  X.tasks.finish(counts);
  assert.equal(calls,n+1);
  const steps=index.preparePresence();
  assert.equal(steps.next().done,false);
  X.tasks.finish(steps);
  assert.deepEqual([...index.observed([last])],[1]);
});
test('layout edits never change recorded unit fields', () => {
  const {T,X}=fixture();
  const unit=X.data.units[0];
  unit.s='recorded-span-id';
  const original=JSON.stringify(unit);
  T.add([pick('Prepare')],'Compile');
  T.undo();
  T.redo();
  assert.equal(JSON.stringify(unit),original);
});
test('undo reuses the preceding allocation while selector changes invalidate it', () => {
  const {T,X,add,ms}=malloc();
  const id=add('Work'), before=T.msOf(id);
  const other=add('malloc'), after=T.msOf(id);
  near(ms(id),90);
  assert.notEqual(after,before);
  T.rename(id,'Renamed');
  T.undo();
  assert.equal(T.msOf(id),after);
  T.undo();
  assert.equal(T.msOf(id),before);
  near(ms(id),100);
  T.redo();
  assert.equal(T.msOf(id),after);
  near(ms(other),30);
  const state=T.state();
  state.main.children.find(child=>child.id===other).span='Elsewhere';
  T.load(state);
  near(ms(other),30);
  near(ms(id),100);
  checkPartition(T,X);
});
test('compact interval storage preserves excursions, long times and fractional microseconds', () => {
  const {X,T}=fixture({names:['Compile','A'],trees:[
    {rows:[0,-1,0,10,0, 1,0,1,7,0]},
    {rows:[0,-1,0,10,0, 1,0,-1,7,0]},
    {rows:[0,-1,0,5000000000,0, 1,0,4000000000,1000000000,0]},
    {rows:[0,-1,0,10,0, 1,0,.001,.002,0]},
  ]});
  const [id]=T.add([pick('A')],'Compile');
  [7,6,1000000000,.002].forEach((us,i)=>near(T.msOf(id)[i],us/1000));
  assert.equal(T.pathsOf(0).slices.BYTES_PER_ELEMENT,4);
  for (const i of [1,2,3]) assert.equal(T.pathsOf(i).slices.BYTES_PER_ELEMENT,8);
  assert.throws(()=>X.traceFlows({rows:[0,-1,0,1,0, 1,1,0,1,0]}),/parent/);
  assert.throws(()=>X.traceFlows({rows:[0,-1,0,1,0, 1,2,0,1,0]}),/parent/);
  assert.throws(()=>X.traceFlows({rows:[0,-1,0,NaN,0]}),/time/);
});
test('nanosecond endpoints do not create phantom parent tails', () => {
  const {T}=fixture({names:['Compile','A','B'],rows:[0,-1,0,1,0, 1,0,0,.3,0, 2,1,.1,.2,0]});
  const a=T.add(['~pick:A'],'Compile')[0],b=T.add(['~pick:B'],a)[0];
  near(T.msOf(b)[0],.0002);
  assert.equal(T.stats().variants,0);
  assert.equal(T.stats().mainSlices,T.stats().projectionSlices);
});

test('sub-microsecond recordings keep their actual duration and zero and absent observations stay distinct', () => {
  const {T,X}=fixture({names:['Compile','A','B','Tail'],trees:[
    {rows:[0,-1,0,.5,0, 1,0,0,.25,0]},
    {rows:[0,-1,0,0,0, 1,0,0,0,0, 3,0,0,100,1]},
    {rows:[0,-1,0,0,0, 2,0,0,0,0]}
  ]});
  const [a]=T.add([pick('A')],'Compile'), [tail]=T.add([pick('Tail')],X.ROOT2);
  assert.deepEqual([...T.availability(a)],[1,1,0]);
  near(T.partitionOf(0)[0],.5);
  near(T.msOf(tail)[1],.1);
  const p=T.project(new Map([[a,.5]]));
  near(p.total[0],.000375);
  near(p.total[1],0);
  assert.ok([...p.total,...p.col].every(Number.isFinite));
  T.setFactor(a,0);
  near(T.project(X.S.factors).total[0],.00025);
  T.check();
  const empty=fixture({names:['Compile','A','B'],trees:[
    {rows:[0,-1,0,10,0,1,0,0,0,0]}, {rows:[0,-1,0,10,0,2,0,0,0,0]}
  ]}).T;
  const [id]=empty.add([pick('A')],'Compile'), before=empty.sig(id), state=empty.state();
  state.main.children[0].span='B';
  empty.load(state);
  assert.deepEqual([...empty.availability(id)],[0,1]);
  assert.notEqual(empty.sig(id),before);
});
test('a projection named main cannot replace the elapsed-time analysis', () => {
  const {T,X}=fixture(), state=T.state();
  state.projections.push({id:'main',span:'Prepare',children:[]});
  T.load(state);
  near(T.msOf('Compile')[0],100);
  near(T.msOf('main')[0],60);
  assert.equal(T.treeOf('main'),2);
  checkPartition(T,X);
});
test('deleting before a moved Rest keeps its position relative to surviving siblings', () => {
  const {T}=fixture(), rest='~rest:Compile';
  const [a,b,c]=T.add(['Prepare','Optimize','Wait'].map(pick),'Compile');
  T.add([rest],'Compile');
  T.transfer(rest,'Compile',b);
  T.remove([a]);
  assert.deepEqual([...T.displayOrder('Compile')],[rest,b,c]);
  T.undo();
  const g=T.merge([a,b],'Pair');
  T.ungroup(g);
  assert.deepEqual([...T.displayOrder('Compile')],[a,b,rest,c]);
});
test('duration bands read only the requested units and preserve zero shares between rows',()=>{
  const {T,X}=fixture({names:['Compile','A','B'],trees:[
    {rows:[0,-1,0,100,0, 1,0,0,30,0, 2,0,30,70,0]},
    {rows:[0,-1,0,100,0, 1,0,0,85,0]},
    {rows:[0,-1,0,200,0, 2,0,0,200,0]},
  ]});
  const [a]=T.add(['A','B'].map(pick),'Compile');
  T.setFactor(a,0);
  const b=X.tasks.finish(T.breakdownSteps()), rows=[], read=b.reader();
  Object.defineProperty(T.pathsOf(1),'slices',{get(){throw Error('Read an unselected dataset');}});
  const visit=(i,k,value,total)=>rows.push([i,b.labels[k],value,total]);
  X.tasks.finish(read([2,0],visit));
  X.tasks.finish(read([2],visit));
  assert.deepEqual(rows,[[2,'B',1,1],[0,'A',0,.7],[0,'B',.7,.7],[2,'B',1,1]]);
});
test('a long alternating trace keeps gaps and what-if segments in time order', () => {
  const n=16000, rows=[0,-1,0,n*2,0];
  for (let i=0;i<n;i++) rows.push(1,0,2*i,1,0);
  const {T,X}=fixture({names:['Compile','A'],rows});
  const [a,gap]=T.add(['A','@uncovered'].map(pick),'Compile');
  near(T.msOf(a)[0],n/1000);
  near(T.msOf(gap)[0],n/1000);
  assert.equal(T.stats().mainSlices,2*n);
  T.setFactor(a,.25);
  near(T.project(X.S.factors).total[0],1.25*n/1000);
  near([...T.breakdown().rows[0].values()].reduce((v,x)=>v+x,0),.625);
});
test('nested stacks with self time at every level share ancestors with overlapping recordings',()=>{
  const n=16000, rows=[0,-1,0,10*n,0];
  for (let i=1;i<=n;i++) rows.push(i===n ? 2 : 1,i-1,i,10*n-2*i,0);
  const {T,X}=fixture({names:['Compile','Frame','Leaf'],trees:[{rows},{rows:[
    0,-1,0,100,0, 1,0,20,60,0, 2,1,25,30,0, 1,0,30,60,0,
  ]}]});
  const flat=T.candidates(X.ROOT2);
  near(flat.find(row=>row.label==='Frame').share,(10*n-2+70)/(10*n+100));
  const [frame]=T.add([pick('Frame')],T.rootKey());
  const [leaf]=T.add([pick('Leaf')],frame);
  const [projection]=T.add([pick('Frame')],X.ROOT2);
  for (const id of [frame,projection]) {
    near(T.msOf(id)[0],(10*n-2)/1000);
    near(T.msOf(id)[1],.07);
  }
  near(T.msOf(leaf)[0],8*n/1000);
  near(T.msOf(leaf)[1],.03);
  near(T.project(new Map([[leaf,.5]])).total[0],6*n/1000);
  assert.equal(T.stats().mainSlices,2*n+1+5);
  T.check();
});
test('one independent call leaves the rest of a deep stack compact',()=>{
  const n=16000, rows=[0,-1,0,10*n,0];
  for (let i=1;i<=n;i++) rows.push(i===n ? 2 : 1,i-1,i,10*n-2*i,0);
  // The job overlaps one part of the stack and ends before the root.
  rows.push(3,0,n+1,n,1);
  const {T,X}=fixture({names:['Compile','Frame','Leaf','Job'],rows});
  const [frame,gap]=T.add([pick('Frame'),pick('@uncovered')],T.rootKey());
  const [leaf]=T.add([pick('Leaf')],frame);
  const [job]=T.add([pick('Job')],X.ROOT2);
  near(T.msOf(frame)[0],(10*n-2)/1000);
  near(T.msOf(gap)[0],.002);
  near(T.msOf(leaf)[0],8*n/1000);
  near(T.msOf(job)[0],n/1000);
  near(T.project(new Map([[leaf,.5]])).total[0],6*n/1000);
  T.check();
});
test('repeated overlapping calls retain counts without duplicating interval owners', () => {
  const n=20000, trees=[0,1].map(flag=>{
    const rows=[0,-1,0,2*n,0];
    for (let i=0;i<n;i++) rows.push(1,0,i,n,flag);
    return {rows};
  });
  const {T,X}=fixture({names:['Compile','work'],trees});
  const [main]=T.add([pick('work')],T.rootKey()), [copy]=T.add([pick('work')],X.ROOT2);
  const measured=X.data.measuredColumns[X.data.columnIndex.get(copy)];
  assert.deepEqual([...measured.count],[n,n]);
  assert.ok(T.stats().patterns<=4);
  assert.equal(T.stats().projectionSlices,4);
  near(T.msOf(main)[1],0);
  for (const ms of T.msOf(copy)) near(ms,(2*n-1)/1000);
  const p=T.project(new Map([[main,.5]]));
  near(p.total[0],(n+.5)/1000);
  near(p.total[1],2*n/1000);
  T.check();
});
test('a large mixed unit counts repeated synchronous and independent calls separately',()=>{
  const n=66000, rows=[0,-1,0,n,0];
  for (let r=0;r<n;r++) rows.push(1,0,r,1,r%2);
  const {T,X}=fixture({names:['Compile','work'],rows});
  const [main]=T.add([pick('work')],T.rootKey()), [copy]=T.add([pick('work')],X.ROOT2);
  const count=id=>X.data.measuredColumns[X.data.columnIndex.get(id)].count[0];
  assert.equal(count(main),n/2);
  assert.equal(count(copy),n);
  assert.ok(T.availability(main)[0] && T.availability(copy)[0]);
  near(T.msOf(main)[0],n/2000);
  near(T.msOf(copy)[0],n/1000);
  T.check();
});
test('distinct overlapping calls share a timeline of priority ranges across edits and previews',()=>{
  const n=12000, mid=n/2, rows=[0,-1,0,2*n,0], names=['Compile'];
  for (let i=0;i<n;i++) rows.push(names.push('call'+i)-1,0,i,n,0);
  const {T,add,ms}=simple(names,rows);
  const main=add('call'+mid);
  near(ms(main),n/1000);
  const previews=new Map(T.candidates('Compile').map(r=>[r.label,r]));
  near(previews.get('call'+(mid-1)).share,1/(2*n));
  near(previews.get('call'+(mid+1)).share,.5);
  assert.equal(previews.get('call'+(mid-1)).counted,false);
  assert.equal(previews.get('call'+(mid+1)).counted,true);
  near(T.project(new Map([[main,.5]])).total[0],1.5*n/1000);
  near([...T.breakdown().rows[0].values()].reduce((v,x)=>v+x,0),1);
  const later=add('call'+(mid+1)),gap=add('@uncovered');
  near(ms(main),.001);
  near(ms(later),n/1000);
  near(ms(gap),.001);
  const copy=add('call'+mid,'~two');
  near(ms(copy),n/1000);
  T.check();
});
test('dense clocks preserve scope across a missing caller, independent tails and repeated calls',()=>{
  const n=500, rows=[0,-1,0,2000,0], names=['Compile','A','B','C'];
  for (let i=0;i<n;i++) rows.push(names.push('job'+i)-1,0,i-100,2000,1);
  const first=rows.length/5;
  rows.push(1,0,600,200,0, 2,first,700,600,0, 1,0,1000,200,0,
    3,0,1000,400,0, 3,0,1100,100,0, 3,0,1150,600,0);
  const {T,X,add,ms}=simple(names,rows);
  const a=add('A',X.ROOT2), b=add('B',a), all=add('B',X.ROOT2);
  near(ms(a),.4);
  near(ms(b),.1);
  near(ms(all),.6);
  near(ms(add('C',X.ROOT2)),.75);
  near(ms(add('job499',X.ROOT2)),2);
  near(ms(add('@uncovered')),0);
  near(ms(add('B')),.1);
  const index=X.traceIndex(1);
  X.tasks.finish(index.addSteps(0,{rows},names));
  X.tasks.finish(index.finishSteps());
  const r=name=>index.routesByName.get(name)[0];
  const weights=new Float64Array(index.patterns.length);
  index.eachDuration(index.units[0],false,(p,w)=>{weights[p]+=w;});
  const anchor=new Int32Array(index.routes.length).fill(r('A'));
  // Recorded path intersections count either active A. The scoped
  // projection above can only count the actual caller of B.
  near(index.patterns.byRoute(weights,anchor)[r('B')],300);
  near(index.patterns.byName(weights).get('C'),750);
  let visible=0;
  index.patterns.pickerIndex().forRoute(r('B'),p=>{
    if (index.patterns.includes(p,r('A'))) visible+=weights[p];
  });
  near(visible,300);
  T.check();
});
test('picker intervals keep each subtree together when later units add children or flow roots',()=>{
  const {X}=fixture();
  const parents=[-1,0,-1,0,1,2,1,5,4,0,-1];
  const routes=Array.from({length:70000},(_,id)=>({id,parent:parents[id] ?? id-1}));
  const patterns=routes.map(r=>r.id), n=patterns.length;
  patterns.push([1,1,3],[2,4]);
  const index=X.patternIndex({routes,patterns,overlaps:{ranges:()=>null}});
  const interrupted=index.pickerSteps();
  assert.equal(interrupted.next().done,false);
  const picker=index.pickerIndex();
  assert.equal(X.tasks.finish(interrupted),picker);
  assert.deepEqual([...picker.order.slice(0,11)],[0,1,4,8,6,3,9,2,5,7,10]);
  assert.deepEqual([...picker.end.slice(0,11)],[7,5,10,6,4,10,5,10,4,7,n]);
  const hits=[];
  picker.forRoute(1,p=>hits.push(p));
  assert.deepEqual(hits,[1,4,8,6,n]);
  assert.deepEqual([...picker.matching([routes[1],routes[2]])],[1,2,4,5,6,7,8,n,n+1]);
});
test('binary path order distinguishes a literal separator from a caller boundary',()=>{
  const {X}=fixture();
  const index=X.traceIndex(1);
  X.tasks.finish(index.addSteps(0,{rows:[0,-1,0,5,0, 1,0,0,4,0, 2,1,0,4,0, 3,0,0,4,0, 4,3,0,4,0]},
    ['Compile','A','B\u0001C','A\u0001B','C']));
  const compare=index.comparePaths;
  assert.ok(compare(2,4)<0 && compare(4,2)>0);
  assert.ok(compare(1,2)<0 && compare(4,3)>0 && compare(1,1)===0);
});
test('ending a same-name winner restores the next eligible call and the correct interleaved owner',()=>{
  const {T}=fixture({names:['Compile','A','B'],rows:[
    0,-1,0,100,0, 1,0,0,100,0, 2,0,20,60,0, 1,0,30,20,0,
    1,0,30,10,0, 2,0,30,15,0, 1,0,10,25,0,
  ]});
  const [a,b]=T.add([pick('A'),pick('B')],T.rootKey());
  // A owns 0–20, 30–40, 45–50 and 80–100. B owns the other intervals.
  near(T.msOf(a)[0],.055);
  near(T.msOf(b)[0],.045);
});

test('grouping keeps the first branch position, member order and the Rest slot', () => {
  const {T}=fixture(), parent='Compile', rest='~rest:'+parent;
  const [a,b,c,d,e]=T.add(['Prepare','Other','Optimize','Wait','Annotate IO'].map(pick),parent);
  T.add([rest],parent);
  T.transfer(rest,parent,c);
  const group=T.merge([d,b],'Pair');
  assert.deepEqual([...T.displayOrder(parent)],[a,group,rest,c,e]);
  assert.deepEqual([...T.configuredChildren(group)],[b,d]);
  assert.ok(T.undo());
  assert.deepEqual([...T.displayOrder(parent)],[a,b,rest,c,d,e]);
  const child=T.add([pick('Annotate KQL')],a)[0], mixed=T.merge([e,child],'Across branches');
  assert.deepEqual([...T.displayOrder(parent)],[mixed,a,b,rest,c,d]);
  assert.deepEqual([...T.configuredChildren(mixed)],[child,e]);
});
test('moving a selection preserves order and nesting, rolls back failures, and undoes once', () => {
  const {T}=fixture(), parent='Compile';
  const [a,b,c,d,e]=T.add(['Prepare','Other','Optimize','Wait','Annotate IO'].map(pick),parent);
  const child=T.add([pick('Other')],a)[0];
  const before=JSON.stringify(T.state());
  T.dropSelection([d,child,a],parent,e);
  assert.deepEqual([...T.configuredChildren(parent)],[b,c,a,d,e]);
  assert.deepEqual([...T.configuredChildren(a)],[child]);
  assert.ok(T.undo());
  assert.equal(JSON.stringify(T.state()),before);
  // a can move into e, but its selected sibling below duplicates e's existing child.
  T.add([pick('Other')],e);
  const beforeFailure=JSON.stringify(T.state());
  assert.throws(()=>T.dropSelection([a,b],e));
  assert.equal(JSON.stringify(T.state()),beforeFailure);
  T.undo();
  assert.equal(JSON.stringify(T.state()),before);
  T.dropSelection([d,b],parent,b);
  assert.deepEqual([...T.configuredChildren(parent)],[a,b,d,c,e]);
  T.dropSelection([d,b],'~two');
  assert.deepEqual([...T.configuredChildren('~two')].map(id=>T.label(id)),['Other','Wait']);
  assert.deepEqual([...T.configuredChildren(parent)],[a,b,d,c,e]);
});
test('fresh layout contains only the expanded unit', () => {
  const { T, X } = fixture();
  assert.equal(T.state().main.open, true);
  assert.equal(T.state().main.children.length, 0);
  assert.equal(X.data.columns.length, 0);
  near(T.msOf('Compile')[0], 100);
  T.check();
});
test('batch edits preserve alias ownership, ID order and history at the size limit',()=>{
  const {T,X}=fixture();
  const state=T.state();
  state.main.children=[{id:'n8',span:'Frontend',sources:['Prepare','Other'],children:[],hidden:true}];
  T.load(state);
  const child=name=>({name,pick:true,children:[]});
  const branch=(name,leaf)=>({name,pick:true,children:[child(leaf)]});
  T.addSubtree('Compile',branch('Prepare','Annotate IO'));
  T.addSubtree('Compile',branch('Other','Wait'));
  assert.deepEqual([...T.configuredChildren('Compile')],['n8']);
  assert.deepEqual([...T.configuredChildren('n8')],['n9','n10']);
  assert.ok(T.shown('n8'));
  const picks=['Optimize','Optimize','Wait'].map(pick);
  const before=JSON.stringify(T.state());
  assert.deepEqual([...T.add(picks,'Compile')],['n11','n11','n12']);
  const saved=JSON.stringify(T.state());
  assert.throws(()=>T.add(Array.from({length:20000},(_,i)=>pick('other '+i)),'Compile'),/20,000/);
  assert.equal(JSON.stringify(T.state()),saved);
  assert.ok(T.undo());
  assert.equal(JSON.stringify(T.state()),before);
  assert.deepEqual([...T.add(picks,X.ROOT2)],['n11','n12','n13']);
  T.check();
});
test('only recorded descendants or configured children offer expansion', () => {
  const { T } = fixture(),
    prepare = T.add([pick('Prepare')], 'Compile')[0],
    leaf = T.add([pick('Annotate IO')], prepare)[0],
    other = T.add([pick('Other')], 'Compile')[0];
  assert.ok(T.expandable(prepare));
  assert.equal(T.expandable(leaf), false);
  assert.equal(T.expandable(other), false);
  assert.ok(T.destinations(other).some(n => n.id === leaf));
  T.transfer(other, leaf);
  near(T.msOf(other)[0], 0);
  assert.ok(T.expandable(leaf));
  T.remove([other]);
  assert.equal(T.expandable(leaf), false);
  T.add(['~rest:' + leaf], leaf);
  assert.ok(T.expandable(leaf));
  assert.equal(T.expandable('~rest:' + leaf), false);
  T.hide('~rest:' + leaf);
  assert.equal(T.expandable(leaf), false);
  const group = T.merge([leaf], 'Part');
  T.clearChildren(group);
  assert.ok(T.expandable(group));
  T.check();
});
test('expansion follows the selected occurrence scope, not every same-name path', () => {
  const { T, add } = simple(['Compile', 'A', 'B', 'Same', 'Child'], [
    0,-1,0,100000,0, 1,0,0,50000,0, 3,1,0,50000,0, 4,2,0,10000,0,
    2,0,50000,50000,0, 3,4,50000,50000,0,
  ]);
  const a=add('A'),b=add('B'),withChild=add('Same',a),leaf=add('Same',b);
  assert.ok(T.expandable(withChild));
  assert.equal(T.expandable(leaf),false);
  T.check();
});
test('higher extraction, hidden participation and delete restore scoped shares', () => {
  const { T, add, ms } = malloc(),
    work = add('Work'),
    inner = add('malloc'),
    g = T.merge([work, inner], 'Local');
  near(ms(inner), 10);
  near(ms(work), 90);
  near(ms(g), 100);
  const outer = add('malloc');
  near(ms(outer), 30);
  near(ms(inner), 0);
  near(ms(g), 90);
  T.hide(outer);
  near(ms(inner), 0);
  near(ms(g), 90);
  assert.equal(T.blockedBy(inner), outer);
  T.remove([outer]);
  near(ms(inner), 10);
  near(ms(work), 90);
  near(ms(g), 100);
  T.remove([work]);
  near(ms(g), 30);
  near(ms(inner), 30);
  T.check();
});
test('recursive occurrences re-enter the upper selector', () => {
  const { T, add, ms } = simple(
    ['Compile', 'A', 'B'],
    [0, -1, 0, 100000, 0, 1, 0, 0, 100000, 0, 2, 1, 20000, 60000, 0, 1, 2, 40000, 20000, 0],
  );
  const a = add('A'),
    b = add('B', a),
    inner = add('A', b);
  near(ms(a), 100);
  near(ms(b), 40);
  near(ms(inner), 0);
  near(ms('~rest:' + a), 60);
  T.transfer(b, 'Compile');
  near(ms(a), 60);
  near(ms(b), 40);
  near(ms(inner), 0);
  T.check();
});
test('aliases, order, collapse and hide do not alter computation', () => {
  const { T, add, ms } = malloc(),
    a = add('Work'),
    b = add('malloc'),
    before = [ms(a), ms(b)];
  T.rename(a, 'ZZZ');
  T.move(b, a, false);
  T.expand(a);
  T.hide(a);
  T.collapse(b);
  assert.deepEqual([ms(a), ms(b)], before);
  T.check();
});
test('sibling insertion and adjacent no-ops preserve allocation and collapse', () => {
  const { T } = fixture(),
    ids = T.add(['Prepare', 'Optimize', 'Other'].map(pick), 'Compile'),
    before = JSON.stringify(T.state()),
    times = ids.map(id => Array.from(T.msOf(id)));
  T.move(ids[1], ids[0], true);
  assert.equal(JSON.stringify(T.state()), before);
  T.transfer(ids[2], 'Compile', ids[0]);
  assert.deepEqual(Array.from(T.configuredChildren('Compile')), [ids[2], ids[0], ids[1]]);
  assert.deepEqual(ids.map(id => Array.from(T.msOf(id))), times);
  T.undo();
  assert.equal(JSON.stringify(T.state()), before);
  const group = T.merge(ids, 'Phases');
  T.collapse(group);
  T.transfer(ids[2], group, ids[0]);
  assert.equal(T.open(group), false);
  T.check();
});
test('insertion across levels recomputes scope and cannot move independent work into main', () => {
  const { T, add, ms } = malloc(),
    a = add('Work'), b = add('malloc'), g = T.merge([a, b], 'Local');
  near(ms(b), 10);
  T.transfer(b, 'Compile', g);
  assert.deepEqual(Array.from(T.configuredChildren('Compile')), [b, g]);
  near(ms(b), 30);
  near(ms(g), 90);
  T.transfer(b, g, a);
  near(ms(b), 10);
  near(ms(g), 100);
  T.check();
  const { T: other } = fixture(),
    main = other.add([pick('Prepare')], 'Compile')[0],
    job = other.add([pick('Async')], '~two')[0];
  assert.throws(() => other.move(job, main, true), /Independent work/);
  assert.equal(other.treeOf(job), 2);
  other.check();
});
test('projections are independent and moving re-evaluates current scope', () => {
  const { T, add, ms } = malloc(),
    a = add('Work'),
    b = add('malloc'),
    p = T.copyOver(a);
  near(ms(a), 90);
  near(ms(p), 100);
  T.hide(b);
  near(ms(p), 100);
  T.remove([a]);
  T.transfer(p, 'Compile');
  near(ms(p), 90);
  T.check();
});
test('copy insertion orders independent projections and undoes as one edit', () => {
  const { T, add, ms } = malloc(),
    work = add('Work'), other = add('Elsewhere', '~two'),
    before = JSON.stringify(T.state()), copy = T.copyOver(work, other);
  assert.deepEqual(Array.from(T.configuredChildren('~two')), [copy, other]);
  assert.equal(T.treeOf(work), 1);
  near(ms(copy), 100);
  T.undo();
  assert.equal(JSON.stringify(T.state()), before);
  T.check();
});
test('Rest is a diagnostic of all children and never an input', () => {
  const { T, add, ms } = malloc(),
    a = add('Work'),
    b = add('malloc', a),
    rest = '~rest:' + a;
  near(ms(rest), 90);
  T.add([rest], a);
  T.hide(b);
  near(ms(rest), 90);
  T.hide(rest);
  near(ms(a), 100);
  T.remove([b]);
  near(ms(rest), 100);
  T.check();
});
test('fixed uncovered source is independent of exploration and async work', () => {
  const { T, add, ms } = simple(
    ['Compile', 'A', 'Job'],
    [0, -1, 0, 100000, 0, 1, 0, 10000, 20000, 0, 2, 0, 50000, 20000, 1],
  );
  const gap = add('@uncovered');
  near(ms(gap), 60);
  const a = add('A');
  near(ms(gap), 60);
  T.remove([a]);
  near(ms(gap), 60);
  T.check();
});
test('independent work retains tails in projections', () => {
  const { T, add, ms } = simple(
    ['Compile', 'Job', 'Decode'],
    [0, -1, 0, 100000, 0, 1, 0, 50000, 100000, 1, 2, 1, 60000, 10000, 0],
  );
  assert.ok(!T.candidates('Compile').some((n) => n.label === 'Job'));
  const job = add('Job', '~two'),
    decode = add('Decode', job);
  near(ms(job), 100);
  near(ms(decode), 10);
  T.check();
});
test('deleting expanded groups promotes bases and discards local refiners', () => {
  const { T, add, ms } = malloc(),
    a = add('Work'),
    b = add('malloc'),
    g = T.merge([a, b], 'Local');
  T.remove([g]);
  assert.equal(T.state().main.children.length, 1);
  assert.equal(T.state().main.children[0].id, a);
  near(ms(a), 100);
  assert.equal(ms(b), 0);
  T.check();
});
test('deleting a closed group deletes its exploration', () => {
  const { T, add } = malloc(),
    a = add('Work'),
    b = add('malloc'),
    g = T.merge([a, b], 'Local');
  T.collapse(g);
  T.remove([g]);
  assert.equal(T.state().main.children.length, 0);
  T.check();
});
test('numeric state is independent of edit history and identifiers', () => {
  const first = malloc(),
    second = malloc(),
    a = first.add('Work'),
    m = first.add('malloc'),
    g = first.T.merge([a, m], 'Local');
  second.add('Elsewhere');
  second.T.fresh();
  const b = second.add('Work'),
    h = second.T.merge([b], 'Local'),
    n = second.add('malloc', h);
  near(first.ms(g), second.ms(h));
  near(first.ms(a), second.ms(b));
  near(first.ms(m), second.ms(n));
});
test('unselected instrumentation in an overlapping call cannot change attribution', () => {
  const base = simple(['Compile', 'A', 'B', 'C'], [0, -1, 0, 100000, 0, 1, 0, 0, 80000, 0, 2, 0, 10000, 80000, 0]);
  const extra = simple(
    ['Compile', 'A', 'B', 'C'],
    [0, -1, 0, 100000, 0, 1, 0, 0, 80000, 0, 2, 0, 10000, 80000, 0, 3, 2, 20000, 40000, 0],
  );
  const a = base.add('A'),
    b = extra.add('A');
  near(base.ms(a), 80);
  near(extra.ms(b), 80);
  base.T.check();
  extra.T.check();
});
test('overlapping siblings use deterministic recorded occurrence priority', () => {
  const { T, add, ms } = simple(['Compile', 'A', 'B'], [0, -1, 0, 100000, 0, 1, 0, 0, 60000, 0, 2, 0, 40000, 40000, 0]);
  const a = add('A'),
    b = add('B');
  near(ms(a), 40);
  near(ms(b), 40);
  T.move(a, b, true);
  near(ms(a), 40);
  near(ms(b), 40);
  T.check();
});
test('overlapping duplicate scopes reject atomically', () => {
  const { T, add } = malloc(),
    a = add('Work'),
    b = add('malloc'),
    g = T.merge([a, b], 'A'),
    before = JSON.stringify(T.state());
  const copy = T.copyOver(g);
  const withCopy = JSON.stringify(T.state());
  assert.throws(() => T.transfer(copy, 'Compile'), /selected twice/);
  // A conflicting group copy is rolled back as one edit.
  T.check();
  assert.equal(JSON.stringify(T.state()), withCopy);
});
test('previews match the added selector and deduplicate names', () => {
  const { T, add, ms } = malloc();
  const rows = T.candidates('Compile');
  assert.equal(rows.filter((r) => r.label === 'malloc').length, 1);
  for (const row of rows) {
    const before = T.state(),
      id = T.add([row.id], 'Compile')[0];
    near(row.share, ms(id) / 130);
    T.load(before);
  }
});
test('single-name previews preserve unions, recursion and independent tails', () => {
  const {T, X, ms} = simple(['Compile','A','B'], [
    0,-1,0,100000,0, 1,0,0,60000,0, 1,1,10000,20000,0,
    2,0,40000,40000,0, 1,0,80000,60000,1,
  ]);
  for (const parent of ['Compile',X.ROOT2]) for (const row of T.candidates(parent)) {
    const before=T.state(),id=T.add([row.id],parent)[0];
    near(row.share,ms(id)/100);
    T.load(before);
  }
});
test('picker puts uncounted remainder before larger counted spans', () => {
  const { T, add } = simple(['Compile', 'Work', 'Large', 'Small'], [
    0,-1,0,100000,0, 1,0,0,90000,0, 2,1,0,80000,0, 3,0,90000,10000,0,
  ]);
  assert.ok(T.candidates('Compile').every(r => r.counted === false));
  add('Work');
  const rows = T.candidates('Compile'), large = rows.find(r => r.label === 'Large'), small = rows.find(r => r.label === 'Small');
  assert.equal(large.counted, true);
  assert.equal(small.counted, false);
  assert.ok(small.share < large.share);
  assert.ok(rows.indexOf(small) < rows.indexOf(large));
  for (let i = 1; i < rows.length; i++) {
    assert.ok(!rows[i - 1].counted || rows[i].counted);
    if (rows[i - 1].counted === rows[i].counted) assert.ok(rows[i - 1].share >= rows[i].share);
  }
  assert.equal(T.candidates('Compile', 'large')[0].counted, true);
});
test('picker distinguishes scope remainder, mixed ownership and hidden accounting', () => {
  const { T, add } = malloc(), work = add('Work');
  // malloc takes 10 ms from Work and 20 ms from the root remainder.
  const candidate = parent => T.candidates(parent).find(r => r.label === 'malloc');
  assert.equal(candidate('Compile').counted, true);
  // Inside Work, the same selector only refines Work's own remaining time.
  assert.equal(candidate(work).counted, false);
  T.hide(work);
  assert.equal(candidate('Compile').counted, true);
  T.collapse(work);
  assert.equal(candidate('Compile').counted, true);
  T.remove([work]);
  assert.equal(candidate('Compile').counted, false);
  T.undo();
  assert.equal(candidate('Compile').counted, true);
  T.redo();
  assert.equal(candidate('Compile').counted, false);
});
test('picker counts configured descendants but not unrelated same-name scopes', () => {
  const { T, add, ms } = malloc(), work = add('Work'), inner = add('malloc', work);
  const candidate = T.candidates('Compile').find(r => r.label === 'malloc');
  assert.equal(candidate.counted, true);
  const other = add('Elsewhere');
  const outside = T.candidates(other).find(r => r.label === 'malloc');
  assert.equal(outside.counted, false);
  T.add([outside.id], other);
  near(ms(inner), 10);
  const outer = T.add([candidate.id], 'Compile')[0];
  near(ms(outer), 30);
  near(ms(inner), 0);
});
test('independent projection pickers do not borrow from main or other projections', () => {
  const { T, add } = malloc();
  add('Work');
  const projection = add('Work', '~two');
  add('malloc', '~two');
  assert.ok(T.candidates('~two').every(r => r.counted === false));
  assert.equal(T.candidates(projection).find(r => r.label === 'malloc').counted, false);
  const whole = add('Compile', '~two'), child = add('Work', whole);
  assert.equal(T.candidates(whole).find(r => r.label === 'malloc').counted, true);
  T.hide(child);
  assert.equal(T.candidates(whole).find(r => r.label === 'malloc').counted, true);
});
test('display undo and redo preserve exact snapshots', () => {
  const { T, add } = malloc(),
    a = add('Work'),
    before = JSON.stringify(T.state());
  T.hide(a);
  const after = JSON.stringify(T.state());
  T.undo();
  assert.equal(JSON.stringify(T.state()), before);
  T.redo();
  assert.equal(JSON.stringify(T.state()), after);
  T.check();
});

test('fuzz: every edit conserves time, survives roundtrip and undoes exactly', () => {
  for (let seed = 1; seed <= Number(process.env.FUZZ_SEEDS || 50); seed++) {
    const { T, X, add } = malloc();
    let random = seed;
    const rand = (k) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return (random >>> 8) % k;
    };
    for (let step = 0; step < 150; step++) {
      const state = T.state(),
        nodes = [];
      const visit = (n) => {
        nodes.push(n);
        n.children.forEach(visit);
      };
      visit(state.main);
      state.projections.forEach(visit);
      const n = nodes[rand(nodes.length)],
        id = n.id,
        op = rand(15),
        before = JSON.stringify(state);
      try {
        if (op === 0) add(['Work', 'malloc', 'Elsewhere'][rand(3)], rand(8) === 0 ? '~two' : id);
        else if (op === 1) T.hide(id);
        else if (op === 2) T.add([id]);
        else if (op === 3) T.expand(id);
        else if (op === 4) T.collapse(id);
        else if (op === 5) T.remove([id]);
        else if (op === 6) T.clearChildren(id);
        else if (op === 7) {
          const ds = T.destinations(id);
          const current = T.modelParent(id);
          if (current) ds.push({ id: current });
          if (ds.length) {
            const parent = ds[rand(ds.length)].id, children = T.configuredChildren(parent);
            T.transfer(id, parent, children[rand(children.length + 1)]);
          }
        } else if (op === 8) {
          const choices = nodes.filter((c) => T.canMerge(id, c.id));
          if (choices.length) T.merge([id, choices[rand(choices.length)].id], 'Group');
        } else if (op === 9 && nodes.length < 40) T.copyOver(id);
        else if (op === 10) T.rename(id, 'Label ' + step);
        else if (op === 11) T.add(T.restsOf(id), id);
        else if (op === 12) T.load(state);
        else if (op === 13 && n.group) T.ungroup(id);
        else if (op === 14 && nodes.length < 40) {
          const parent = rand(5) ? nodes[rand(nodes.length)].id : '~two';
          const order = T.displayOrder(parent);
          T.dropSelection([id,nodes[rand(nodes.length)].id],parent,order[rand(order.length+1)]);
        }
      } catch (error) {
        assert.match(error.message, /selected twice|already at|outside this subtree|Independent work/);
        assert.equal(JSON.stringify(T.state()), before, `non-atomic reject ${seed}/${step}`);
      }
      try {
        T.check();
        checkPartition(T, X);
      } catch (error) {
        console.error('fuzz', seed, step, op, id, JSON.stringify(T.state()));
        throw error;
      }
      if (step % 25 === 0) {
        const cold = malloc().T;
        cold.load(T.state());
        const current = [];
        const visit = (n) => {
          current.push(n.id);
          n.children.forEach(visit);
        };
        visit(T.state().main);
        T.state().projections.forEach(visit);
        for (const id of current) near(T.msOf(id)[0], cold.msOf(id)[0]);
        const parent=current[rand(current.length)], original=cold.state();
        for(const candidate of cold.candidates(parent)) {
          const id=cold.add([candidate.id],parent)[0], total=cold.msOf(parent)[0];
          near(candidate.share,total?cold.msOf(id)[0]/total:0);
          cold.load(original);
        }
      }
      const after = JSON.stringify(T.state());
      if (before !== after) {
        T.undo();
        assert.equal(JSON.stringify(T.state()), before, `undo ${seed}/${step}`);
        T.check();
        T.redo();
        assert.equal(JSON.stringify(T.state()), after, `redo ${seed}/${step}`);
        T.check();
      }
    }
  }
});

test('name cycles spanning distinct calls form one recursive component', () => {
  const { T, add, ms } = simple(
    ['Compile', 'A', 'B', 'C'],
    [
      0, -1, 0, 90000, 0, 1, 0, 0, 30000, 0, 2, 1, 10000, 10000, 0, 2, 0, 30000, 30000, 0, 3, 3, 40000, 10000, 0, 3, 0,
      60000, 30000, 0, 1, 5, 70000, 10000, 0,
    ],
  );
  const g = T.merge([add('A'), add('B'), add('C')], 'Cycle');
  near(ms(g), 90);
  T.check();
});
test('containment bridges independent callers and handles wide and deep graphs in bounded steps',()=>{
  const {X}=fixture();
  const paths=[], ids=new Map(), byPath=[];
  function record(name,parent,independent=false) {
    if (!ids.has(name)) ids.set(name,ids.size);
    byPath.push(ids.get(name));
    return paths.push({name,parent,independent})-1;
  }
  const root=record('root',-1), task=record('task',root,true);
  const job=record('job',task,true);
  record('resumed',job);
  const n=70000;
  let prev=root;
  for (let i=0;i<n;i++) {
    record('leaf '+i,root);
    prev=record('level '+i,prev);
  }
  const index=X.nameContainment(paths,function*(){return {byPath,size:ids.size,idOf:id=>ids.get(id)};});
  const paused=index.prepare();
  assert.ok(!paused.next().done);
  assert.ok(!index.has('root','task'));
  assert.ok(index.has('task','resumed'));
  assert.ok(index.has('root','resumed'));
  assert.ok(index.has('level 0','level 69999'));
  assert.ok(!index.has('level 12','level 4'));
  assert.ok(!index.has('leaf 0','leaf 1'));
  assert.ok(index.has('root','leaf 69999'));
  const members=Array.from({length:40},(_,i)=>'level '+i);
  assert.deepEqual([...index.outermost(members.concat('leaf 0','unknown'))],['level 0','leaf 0','unknown']);
  assert.deepEqual([...index.outermost(['root','task','job','resumed','unknown'])],['root','task','unknown']);
  // Abandoning the initial iterator leaves the completed index intact.
  paused.return();
  assert.ok(index.prepare().next().done);
});
test('projection children cannot borrow another occurrence of their parent', () => {
  const { T, add, ms } = simple(
    ['Compile', 'A', 'B'],
    [0, -1, 0, 100000, 0, 1, 0, 0, 20000, 0, 2, 1, 10000, 40000, 0, 1, 0, 40000, 20000, 0],
  );
  const a = add('A', '~two'),
    b = add('B', a);
  near(ms(a), 40);
  near(ms(b), 10);
  T.check();
});
test('dissolving projections retains other independent same-name projections', () => {
  const { T, add } = malloc(),
    a = add('Work', '~two'),
    b = add('malloc', a),
    c = add('Elsewhere', '~two'),
    g = T.merge([a, c], 'Both'),
    copy = T.copyOver(a);
  T.remove([g]);
  assert.ok(T.state().projections.some((n) => n.id === a));
  assert.ok(T.state().projections.some((n) => n.id === copy));
  assert.ok(T.configuredChildren(a).includes(b));
  T.check();
});
test('a group can add a broader base from its containing scope', () => {
  const { T, add, ms } = malloc(),
    m = add('malloc'),
    g = T.merge([m], 'Local'),
    candidate = T.candidates(g).find((r) => r.label === 'Work');
  assert.ok(candidate);
  // The broader base gives malloc a narrower scope, taking 20 ms away from it.
  assert.equal(candidate.counted, true);
  const w = T.add([candidate.id], g)[0];
  near(ms(g), 100);
  near(ms(w), 90);
  near(ms(m), 10);
  near(candidate.share, 0.9);
  T.check();
});
test('deleted identities cannot pass their factors to new violins', () => {
  const { T, X } = fixture(),
    a = T.add([pick('Prepare')])[0];
  T.setFactor(a, 0.5);
  T.remove([a]);
  const b = T.add([pick('Optimize')])[0];
  assert.equal(X.S.factors.has(b), false);
  T.undo();
  T.undo();
  assert.equal(X.S.factors.get(a), 0.5);
  T.check();
});
test('batched standalone projections match nested plans for intervals, counts, zeros, gaps and what-if', () => {
  const {T,X}=fixture({names:['Compile','A','B','C'],trees:[
    {rows:[0,-1,0,100,0, 1,0,1,80,0, 1,1,5,50,0, 2,1,55,0,0, 2,0,81,10,0]},
    {rows:[0,-1,0,100,0, 1,0,3,70,0, 2,0,22,83,1, 1,2,27,45,0, 3,2,83,22,0]},
    {rows:[0,-1,0,100,0, 2,0,12,10,0, 1,0,5,10,0]},
  ]});
  const [a]=T.add([pick('A')],'Compile');
  T.setFactor(a,.5);
  const ids=T.add(['A','B','C'].map(pick),X.ROOT2);
  const [gap]=T.add([pick('@uncovered')],X.ROOT2);
  near(T.msOf(gap)[0],.010);
  assert.deepEqual([...X.data.measuredColumns[X.data.columnIndex.get(ids[0])].count],[2,2,1]);
  function result(id) {
    const k=X.data.columnIndex.get(id), d=X.data.measuredColumns[k], p=T.project(X.S.factors);
    return {iv:d.iv.map(iv=>[...iv]),ms:[...d.ms],count:[...d.count],mask:[...T.availability(id)],
      whatIf:X.data.units.map((_,i)=>p.col[i*X.data.columns.length+k])};
  }
  for (const id of [...ids,gap]) {
    const sparse=result(id);
    const [child]=T.add([pick('Never observed')],id);
    assert.deepEqual(result(id),sparse);
    T.remove([child]);
    assert.deepEqual(result(id),sparse);
  }
  T.check();
});
test('independent projections retain full duration under a main latency scenario', () => {
  const { T, X, add } = simple(
    ['Compile', 'A', 'Job'],
    [0, -1, 0, 100000, 0, 1, 0, 0, 100000, 0, 2, 0, 50000, 100000, 1],
  );
  const a = add('A'),
    j = add('Job', '~two');
  T.setFactor(a, 0.5);
  const p = T.project(X.S.factors),
    k = X.data.columns.findIndex((c) => c.id === j);
  near(p.total[0], 50);
  near(p.col[k], 100);
  T.check();
});
test('unknown destinations reject without losing a subtree', () => {
  const { T, add } = malloc(),
    a = add('Work'),
    before = JSON.stringify(T.state());
  assert.throws(() => T.transfer(a, 'missing'), /Unknown destination/);
  assert.equal(JSON.stringify(T.state()), before);
});
test('scenario parts retain the displayed Rest bucket', () => {
  const { T, X, add } = malloc(),
    a = add('Work'),
    m = add('malloc', a),
    rest = '~rest:' + a;
  T.add([rest], a);
  T.setFactor(a, 0.5);
  const p = T.project(X.S.factors),
    k = X.data.columns.findIndex((c) => c.id === rest);
  near(p.col[k], 45);
  near(p.col[X.data.columnIndex.get(a)]-p.col[X.data.columnIndex.get(m)]-p.col[k], 0);
  near(p.total[0],80);
  checkPartition(T,X);
});
test('scenario cache keys preserve arbitrary IDs and handle invalid factors consistently', () => {
  const {T,X}=fixture();
  const state=T.state();
  state.main.children=['Prepare','Optimize','Wait'].map((span,i)=>({id:['a','b','a=2,b'][i],span,children:[]}));
  T.load(state);
  const one=new Map([['a=2,b',3]]), two=new Map([['a',2],['b',3]]);
  assert.notEqual(T.scenarioKey(one),T.scenarioKey(two));
  assert.equal(T.scenarioKey(two),T.scenarioKey(new Map([...two].reverse())));
  assert.notEqual(T.project(one).total[0],T.project(two).total[0]);
  const bad=new Map([['a',NaN],['b',-1],['a=2,b',Infinity],['unknown',.05]]);
  for (const [id,f] of bad) T.setFactor(id,f);
  assert.equal(X.S.factors.size,0);
  assert.equal(T.scenarioKey(bad),'');
  near(T.project(bad).total[0],100);
});
test('factor changes and their history preserve measurements and simultaneous clock ownership', () => {
  const {T,X}=fixture({names:['Compile','A','B','Job'],trees:[
    {rows:[0,-1,0,100,0, 1,0,10,70,0, 2,1,20,20,0, 3,0,-10,150,1]},
    {rows:[0,-1,0,100,0, 1,0,10,70,0, 2,1,20,20,0]},
    {rows:[0,-1,0,100,0, 2,0,20,20,0, 1,0,10,70,0, 3,0,110,30,1]},
  ]});
  const [a]=T.add([pick('A')],'Compile'), [b]=T.add([pick('B')],a);
  const [copy,job]=T.add([pick('B'),pick('Job')],X.ROOT2);
  T.add(['~rest:'+a],a);
  const version=T.version, columns=X.data.measuredColumns;
  const check=(childFactor)=>{
    const scenario=T.project(X.S.factors), index=X.data.columnIndex;
    for (let i=0;i<3;i++) {
      const read=id=>scenario.col[i*index.size+index.get(id)]*1000;
      const child=i<2 ? childFactor : 1;
      // 30 unmodified, 50 in A only and 20 under both A and projection B.
      const expected=30+50*.5+20*.5*child*3;
      near(scenario.total[i]*1000,expected);
      near(read(a),expected-30);
      near(read(b),i<2 ? 20*.5*child*3 : 0);
      near(read(copy),20*.5*child*3);
      near(read(job),[150,0,30][i]);
      near([...T.breakdown().rows[i].values()].reduce((sum,v)=>sum+v,0)*100,expected);
    }
    assert.equal(T.version,version);
    assert.equal(X.data.measuredColumns,columns);
  };
  T.setFactor(a,.5);
  T.setFactor(copy,3);
  T.setFactor(b,.25);
  check(.25);
  T.undo(); check(1);
  T.redo(); check(.25);
  T.clearFactors();
  for (const ms of T.project(X.S.factors).total) near(ms,.1);
  T.undo(); check(.25);
});
test('mixed projections preserve independent coverage and scenario group sums', () => {
  const { T, X, add } = simple(
    ['Compile', 'A', 'Job'],
    [0, -1, 0, 100000, 0, 1, 0, 0, 100000, 0, 2, 0, 50000, 100000, 1],
  );
  const a = add('A'),
    p = add('A', '~two'),
    j = add('Job', '~two'),
    g = T.merge([p, j], 'Both');
  T.setFactor(a, 0.5);
  const scenario = T.project(X.S.factors),
    value = (id) => scenario.col[X.data.columns.findIndex((c) => c.id === id)];
  near(value(g), 125);
  near(value(p), 25);
  near(value(j), 100);
  T.check();
});
test('hiding respects expansion and reveal restores sibling order', () => {
  const { T, add } = malloc(),
    a = add('Work'),
    b = add('malloc', a);
  const order = T.configuredChildren(T.rootKey());
  for (const open of [false,true]) {
    if (open) T.expand(a); else T.collapse(a);
    T.hide(a);
    assert.equal(T.shown(b), open);
    assert.equal(T.shown(a), false);
    T.unskip(a);
    assert.equal(T.open(a), open);
    assert.equal(T.shown(b), open);
    assert.deepEqual(T.configuredChildren(T.rootKey()), order);
    assert.equal(T.modelParent(b), a);
  }
  T.check();
});
test('Rest can move between siblings without changing its owner or its time', () => {
  const {T,add} = malloc(), work=add('Work'), child=add('malloc',work), rest='~rest:'+work;
  T.add([rest],work);
  const times=Array.from(T.msOf(rest));
  T.transfer(rest,work,child);
  assert.deepEqual(Array.from(T.displayOrder(work)),[rest,child]);
  const saved=T.state(); T.load(saved);
  T.hide(rest); T.unskip(rest);
  assert.deepEqual(Array.from(T.displayOrder(work)),[rest,child]);
  assert.deepEqual(Array.from(T.msOf(rest)),times);
  assert.throws(()=>T.transfer(rest,T.rootKey()),/within its parent/);
  T.transfer(child,work,rest);
  assert.deepEqual(Array.from(T.displayOrder(work)),[child,rest]);
  T.check();
});
test('matching occurrence counts refresh even when allocated intervals are identical', () => {
  const { T, X, add } = simple(
    ['Compile', 'A', 'B'],
    [0, -1, 0, 100000, 0, 1, 0, 0, 100000, 0, 2, 0, 0, 50000, 0, 2, 0, 50000, 50000, 0],
  );
  const id = add('A');
  assert.equal(X.data.measuredColumns[0].count[0], 1);
  const state = T.state();
  state.main.children[0].span = 'B';
  T.load(state);
  assert.equal(X.data.measuredColumns[0].count[0], 2);
  T.check();
});
test('derived intervals count no calls in either clock, including repeated mixed flows', () => {
  const tree = (mixed, repeats) => {
    const rows=[0,-1,0,100,0, 1,0,0,30,0, 1,0,30,20,0];
    if (mixed) rows.push(2,0,60,10,1);
    for (let j=0;j<repeats;j++) rows.push(1,0,80,0,0);
    const derived=new Uint8Array(rows.length/5).fill(1);
    derived[0]=derived[2]=0;
    return {rows,derived,links:[]};
  };
  const {T,X}=fixture({names:['Compile','Parent','Worker'],
    trees:[tree(false,0),tree(true,0),tree(true,65536)]});
  const main=T.add([pick('Parent')],'Compile')[0];
  const [projected,worker]=T.add([pick('Parent'),pick('Worker')],X.ROOT2);
  const counts=id=>Array.from(X.data.measuredColumns[X.data.columnIndex.get(id)].count);
  for (const id of [main,projected]) {
    assert.deepEqual(counts(id),[1,1,1]);
    assert.deepEqual(Array.from(T.msOf(id)),[.05,.05,.05]);
  }
  assert.deepEqual(counts(worker),[0,0,0]);
  assert.deepEqual(Array.from(T.availability(worker)),[0,1,1]);
  for (const i of [1,2]) assert.equal(T.pathsOf(i).flows.reduce((a,b)=>a+b),0);
  T.check();
});
test('generated recursive and overlapping traces agree with cold recomputation', () => {
  for (let seed = 1; seed <= 50; seed++) {
    let random = seed;
    const rand = (n) => ((random = (Math.imul(random, 1664525) + 1013904223) >>> 0) >>> 8) % n;
    const names = ['Compile', ...Array.from({ length: 8 }, (_, i) => 'Function ' + i)];
    const rows = [0, -1, 0, 100000, 0];
    for (let r = 1; r < 65; r++)
      rows.push(1 + rand(8), rand(r), rand(110) * 1000, (1 + rand(45)) * 1000, rand(5) === 0 ? 1 : 0);
    const current = simple(names, rows),
      T = current.T;
    for (const name of names.slice(1)) current.add(name);
    T.addGroup(names.slice(1).map(pick), '~two', 'All functions');
    for (let step = 0; step < 20; step++) {
      const nodes = [],
        visit = (n) => {
          nodes.push(n);
          n.children.forEach(visit);
        };
      visit(T.state().main);
      T.state().projections.forEach(visit);
      const id = nodes[rand(nodes.length)].id;
      try {
        const choices = T.destinations(id);
        if (choices.length) T.transfer(id, choices[rand(choices.length)].id);
        if (step % 3 === 0) T.hide(id);
      } catch (error) {
        assert.match(error.message, /selected twice|already at|Independent work/);
      }
      T.check();
      const cold = simple(names, rows).T;
      cold.load(T.state());
      cold.check();
      for (const n of nodes) near(T.msOf(n.id)[0], cold.msOf(n.id)[0]);
    }
  }
});
test('a dense timeline can skip collapsed phase edges without changing colors or exact visits',()=>{
  const n=24000, rows=[0,-1,0,n,0];
  for (let r=0;r<n;r++) rows.push(1+r%2,0,r,r%7 ? 1 : .25,0);
  const {T,X}=fixture({names:['Compile','Read','Write'],rows});
  T.add([pick('Read'),pick('Write')],'Compile');
  const raw=X.rawSpans(0);
  for (const [a,b] of [[0,n],[432.25,15000.5],[561.031,700.5]]) {
    for (const density of [1,1.25,2]) {
      const edge=t=>Math.ceil(((t-a)*137/(b-a))*density+.375-.5);
      function draw(reduce) {
        const colors=new Int32Array(edge(b)).fill(-1);
        let visits=0;
        T.colors.visit(0,0,a,b,(start,end,part)=>{
          colors.fill(part,edge(start),edge(end));
          visits++;
        },raw,reduce ? edge : undefined);
        return {colors,visits};
      }
      const fast=draw(true), exact=draw(false);
      assert.deepEqual(fast.colors,exact.colors);
      if (!a) {
        assert.equal(exact.visits,n);
        assert.ok(fast.visits<3*fast.colors.length);
      }
    }
  }
});
test('slab colors follow exclusive time, Rest, collapse and independent flow scope', () => {
  const {T,X}=fixture(), prepare=T.add([pick('Prepare')],'Compile')[0],
    io=T.add([pick('Annotate IO')],prepare)[0], rest='~rest:'+prepare;
  T.add([rest],prepare);
  function runs(row,a,b) {
    const out=[];
    T.colors.visit(0,row,a,b,(lo,hi,k)=>out.push([lo,hi,X.data.columns[k].id]));
    return out;
  }
  assert.deepEqual(runs(1,5000,26000),[[5000,10000,rest],[10000,20000,io],[20000,26000,rest]]);
  let totals=T.colors.accumulate(new Map(),0,0);
  near(totals.get(-1),40000);
  near(totals.get(X.data.columns.findIndex(c=>c.id===io)),10000);
  assert.deepEqual(runs(7,20000,100000),[]);
  const async=T.add([pick('Async')],X.ROOT2)[0], child=T.add([pick('Async child')],async)[0];
  assert.deepEqual(runs(7,25000,45000),[[25000,30000,async],[30000,40000,child],[40000,45000,async]]);
  T.collapse(prepare);
  assert.deepEqual(runs(1,0,60000),[[0,60000,prepare]]);
});
test('branch colors follow impact and explicit choices survive folding and undo', () => {
  const {T,X}=fixture();
  const prepare=T.add([pick('Prepare')],'Compile')[0];
  const io=T.add([pick('Annotate IO')],prepare)[0];
  const optimize=T.add([pick('Optimize')],'Compile')[0];
  const before=T.familyOf(prepare);
  assert.ok(before);
  assert.equal(T.familyOf(io),before);
  T.setColor(prepare,'gold');
  T.setColor(io,'cyan');
  assert.equal(T.familyOf(io),'cyan');
  assert.equal(T.familyOf(prepare),undefined);
  assert.equal(T.colorChoice(prepare),'auto');
  T.undo();
  assert.equal(T.familyOf(io),'gold');
  T.setColor(prepare,'none');
  assert.equal(T.familyOf(prepare),undefined);
  assert.equal(T.familyOf(io),undefined);
  const old=T.familyOf(optimize);
  T.collapse(prepare);
  assert.equal(T.familyOf(optimize),old);
  assert.equal(T.familyOf(io),undefined);
  const branch=(id,...children)=>({id,children});
  const roots=[branch('outer',branch('heavy'),branch('small')),branch('second')];
  const weights={outer:.8,heavy:.72,small:.02,second:.12};
  const paint=rows=>X.phaseFamilies(rows,id=>weights[id]);
  const families=paint(roots);
  assert.ok(families.has('heavy') && families.has('second'));
  assert.ok(!families.has('outer') && !families.has('small'));
  assert.deepEqual([...paint(roots.reverse())].sort(),[...families].sort());
  const tiny=branch('rare',branch('unseen'));
  const rare=X.phaseFamilies([tiny],id=>{assert.equal(id,'rare');return .04;});
  assert.equal(rare.size,0);
  tiny.children[0].color='teal';
  assert.equal(X.phaseFamilies([tiny],()=>.04).get('unseen'),'teal');
});
test('adding a subtree reuses IDs, keeps nested repeated names scoped, and undoes in one step', () => {
  const {T}=fixture(), parent=T.add([pick('Prepare')],'Compile')[0];
  const io=T.add([pick('Annotate IO')],parent)[0];
  const prior=JSON.stringify(T.state());
  const branch=(name,...children)=>({name,children});
  const rows=branch('Prepare',branch('Annotate IO',branch('Wait')),branch('Other',branch('Wait')));
  assert.equal(T.addSubtree('Compile',rows),3);
  assert.equal(T.configuredChildren('Compile')[0],parent);
  const [same,other]=T.configuredChildren(parent);
  assert.equal(same,io);
  assert.notEqual(T.configuredChildren(io)[0],T.configuredChildren(other)[0]);
  assert.equal(T.addSubtree('Compile',rows),0);
  T.undo();
  assert.equal(JSON.stringify(T.state()),prior);
});
test('self time matches tick coverage with overlaps, unsorted siblings and separate flows', () => {
  const {X}=fixture();
  for (let seed=1;seed<=500;seed++) {
    let state=seed;
    const random=n=>((state=(Math.imul(state,1664525)+1013904223)>>>0)>>>8)%n;
    const rows=[0,-1,0,100,0], intervals=[[0,100,-1,0]];
    for (let row=1;row<50;row++) {
      const parent=random(row), start=random(120)-10, duration=random(32), separate=random(5)===0?1:0;
      rows.push(0,parent,start,duration,separate);
      intervals.push([start,start+duration,parent,separate]);
    }
    const actual=X.traceFlows({rows}).selfUs;
    intervals.forEach(([start,end],row)=>{
      const kids=intervals.filter(([, ,parent,separate])=>parent===row && !separate);
      let expected=0;
      for(let tick=start;tick<end;tick++) if(!kids.some(([a,b])=>a<=tick && tick<b)) expected++;
      assert.equal(actual[row],expected,`seed ${seed}, row ${row}`);
    });
  }
});
console.log(`${checks} model checks passed`);
