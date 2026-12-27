// One order for report edits. Each owner keeps its own snapshots so a new
// layout preset can forget its edits and a failed path update can roll back
// without restoring an unrelated layout. Only user edits branch the history.
(function () {
  'use strict';
  const X=window.TX;
  let serial=0;
  function journal() {
    let past=[],future=[],branch=0;
    function push(stack,value) {
      stack.push({order:++serial,value});
      if (stack.length>100) stack.shift();
    }
    return {
      get undo(){return past.at(-1);},
      get redo(){
        // A later edit in either journal invalidates an older redo. Keep
        // this reversible until a staged path edit actually succeeds.
        const top=future.at(-1);
        if (top && top.order>Math.max(layout.branch,setup.branch)) return top;
      },
      get branch(){return branch;},
      record(value) {
        push(past,value);
        branch=serial;
        future.length=0;
      },
      step(direction,value) {
        const undo=direction==='undo';
        (undo?past:future).pop();
        push(undo?future:past,value);
      },
      clear(){past.length=future.length=0;},
      snapshot(){return {past:past.slice(),future:future.slice(),branch};},
      restore(saved){past=saved.past.slice();future=saved.future.slice();branch=saved.branch;},
    };
  }
  const layout=journal(),setup=journal();
  function next(direction) {
    const a=layout[direction], b=setup[direction];
    if (b && (!a || b.order>a.order)) return 'setup';
    if (a) return 'layout';
  }
  X.history={layout,setup,next};
})();
