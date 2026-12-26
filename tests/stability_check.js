'use strict';
const {fixture,assert}=require('./tree_fixture');
const fs=require('fs'),vm=require('vm');
const context={window:{TX:{}}};
for(const f of ['definition-model','tree-model','layout-files'])vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/${f}.js`,'utf8'),context);
const F=context.window.TX.layoutFiles;
const state={v:7,unit:'Compile',main:{id:'Compile',span:'Compile',open:true,children:[
  {id:'metadata',group:'Metadata',open:true,children:[
    {id:'metadata.load',span:'Load',children:[]},
    {id:'metadata.wait',span:'Wait',children:[]},
  ]},
  {id:'absent',span:'Absent',children:[]},
  {id:'zero',span:'Zero',children:[]},
]},projections:[]};
const doc={unit:'Compile',name:'Human preset',layout:state,view:{mode:'ms',linear:true,range:[0,200],axisMs:[0,150]}};
assert.equal(JSON.stringify(F.decode(F.encode(doc))),JSON.stringify(doc));
const encoded=F.encode(doc);
const original=JSON.stringify(encoded);
const imported=F.decode(encoded);
assert.equal(JSON.stringify(encoded),original,'normalizing omitted child lists cannot mutate a saved preset');
assert.equal(JSON.stringify(F.encode(imported)),original);
encoded.tree.children.unshift({id:'unrelated',span:'Unrelated',children:[]});
assert.equal(F.decode(encoded).layout.main.children[1].children[1].id,'metadata.wait');
const old={format:'violinoscope-layout',version:4,unit:'Compile',tree:{span:'Compile',children:[{span:'Wait'}]}};
const identity=F.decode(old).layout.main.children[0].id;
old.tree.children.unshift({span:'Unrelated'});
assert.equal(F.decode(old).layout.main.children[1].id,identity);
const legacyGroups={...old,projections:['A','B'].map(span=>({group:'Stage',children:[{span}]}))};
const migrated=F.decode(legacyGroups);
assert.equal(migrated.layout.projections[1].children[0].id,
  'legacy:'+JSON.stringify(['projections',['group','Stage',2],['span','B',1]]));
assert.deepEqual(F.decode(F.encode(migrated)),migrated);
const names=['Compile','Load','Wait','Unrelated','Zero'];
const main={rows:[0,-1,0,100000,0,2,0,10000,20000,0,4,0,40000,0,0],links:[]};
const candidate={rows:[0,-1,0,100000,0,1,0,0,70000,0,2,1,10000,20000,0],links:[]};
const unrelated={rows:[0,-1,0,100000,0,3,0,0,50000,0],links:[]};
for(const trees of [[main],[main,candidate],[unrelated,candidate,main]]) {
  const {T}=fixture({names,trees});T.load(state);
  const i=trees.indexOf(main);
  assert.equal(T.msOf('metadata.wait')[i],20);
  assert.equal(T.msOf('metadata')[i],20);
  assert.equal(T.msOf('~rest:Compile')[i],80);
  assert.equal(T.availability('absent')[i],0);
  assert.equal(T.availability('zero')[i],1);
  assert.equal(T.msOf('zero')[i],0);
  const before=Array.from(T.msOf('metadata'));
  T.collapse('metadata');T.expand('metadata');T.hide('metadata.wait');
  assert.deepEqual(Array.from(T.msOf('metadata')),before);
  T.check();
}
// A declared scope is retained even when another recording has different ancestry.
const scoped=JSON.parse(JSON.stringify(state));scoped.main.children[0].scope=['Load'];
const {T}=fixture({names,trees:[main,candidate]});T.load(scoped);
assert.deepEqual(Array.from(T.msOf('metadata.wait')),[0,20]);
assert.deepEqual(Array.from(T.msOf('metadata')),[0,70]);
// Explicit aliases retain the node identity and display name, without extra wrappers.
const aliases=JSON.parse(JSON.stringify(state));aliases.main.children[0].children[0].sources=['Load','Unrelated'];
T.load(aliases);assert.equal(T.msOf('metadata.load')[1],50);
console.log('Stable IDs, explicit scopes, input independence, presentation independence and missing/zero checks passed');
{
  const {T}=fixture(),old=T.add(['~pick:Prepare'],'Compile')[0];
  T.remove([old]);
  const saved=F.decode(F.encode({unit:'Compile',layout:T.state()}));
  T.load(saved.layout);
  assert.notEqual(T.add(['~pick:Optimize'],'Compile')[0],old,'Deleted IDs must not be recycled after saving');
}

// Imported IDs are strings. A timestamp-sized suffix cannot advance the numeric counter.
{
  const {T}=fixture(), state=T.state(), foreign='n1700000000000000000';
  state.main.children=[{id:foreign,span:'Wait',children:[]}];
  T.load(state);
  assert.equal(T.add(['~pick:Prepare'],'Compile')[0],'n1');
  const saved=F.decode(F.encode({unit:'Compile',layout:T.state()})).layout;
  assert.equal(saved.main.children[0].id,foreign);
  saved.nextId=Number.MAX_SAFE_INTEGER-1;
  T.load(saved);
  const before=JSON.stringify(T.state());
  assert.throws(()=>T.addSubtree('Compile',{name:'Optimize',children:[{name:'Other',children:[]}]}),/counter exhausted/);
  assert.equal(JSON.stringify(T.state()),before);
}
