// Async indexing, search and painting can yield at the same time.
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../web/tasks.js'),'utf8');

async function checkPostedTasks() {
  const TX={}, events=[], messages=[], timers=[];
  class MessageChannel {
    port1={};
    port2={postMessage:()=>messages.push(()=>this.port1.onmessage())};
  }
  const setTimeout=(run,delay)=>timers.push({run,delay});
  vm.runInNewContext(source,{window:{TX,MessageChannel},setTimeout});
  TX.yieldTask().then(()=>events.push('index'));
  TX.yieldTask(75).then(()=>events.push('search'));
  TX.yieldTask().then(()=>events.push('paint'));
  assert.deepEqual(timers.map(t=>t.delay),[75]);
  assert.equal(messages.length,2);
  assert.deepEqual(events,[]);
  messages.shift()();
  await new Promise(setImmediate);
  assert.deepEqual(events,['index']);
  messages.shift()();
  timers.shift().run();
  await new Promise(setImmediate);
  assert.deepEqual(events,['index','paint','search']);
}
checkPostedTasks().then(()=>console.log('ok independent batch and debounce callbacks'),error=>{
  console.error(error);
  process.exitCode=1;
});
