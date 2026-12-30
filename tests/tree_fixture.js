// Run the real layout model against small traces with independently known timings.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(`${__dirname}/../web/layout.js`, 'utf8');
const sep = '\u0001',
  copy = (s) => '\u0002' + s;
function fixture(extra = {}) {
  const names = extra.names || [
    'Compile',
    'Prepare',
    'Annotate IO',
    'Optimize',
    'Annotate KQL',
    'Other',
    'Wait',
    'Async',
    'Async child',
  ];
  const rows = extra.rows || [
    0, -1, 0, 100000, 1, 1, 0, 0, 60000, 0, 2, 1, 10000, 10000, 0, 5, 1, 25000, 5000, 0, 3, 0, 60000, 40000, 0, 4, 4,
    65000, 5000, 0, 6, 4, 80000, 20000, 0, 7, 0, 20000, 80000, 1, 8, 7, 30000, 10000, 0,
  ];
  const trees = extra.trees || Array.from({length: extra.count || 1}, () => ({rows, links: extra.links || []}));
  const count = trees.length,
    data = { units: trees.map(t => ({ ms: t.rows[3] / 1000, k: 0 })) };
  const X = {
    data,
    S: { factors: new Map() },
    meta: { unit: 'Compile', chunk: count },
    NU: count,
    ROOT: '~root',
    ROOT2: '~two',
    checkLayout: true,
    chunk: () => ({ names, trees }),
    emit: () => {},
    storeLocal: () => {},
    render: () => {},
    tokens: () => {},
    chunksLoaded: () => 1,
    chunkCount: 1,
    chunkStart: k => k*count,
    reindex: () => {
      data.columnIndex = new Map(data.columns.map((c, k) => [c.id, k]));
    },
  };
  const context = { window: { TX: X }, localStorage: { getItem: () => null, setItem: () => {} } };
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/tasks.js`, 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/history.js`, 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/rows.js`, 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/flows.js`, 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/definition-model.js`, 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/tree-model.js`, 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/patterns.js`, 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/overlap.js`, 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/containment.js`, 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/trace-index.js`, 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/phase-colors.js`, 'utf8'), context);
  X.rawSpans = i => ({tree:trees[i],names,flat:trees[i].rows,flow:X.traceFlows(trees[i])});
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/measurements.js`, 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/scenario.js`, 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(`${__dirname}/../web/selector-preview.js`, 'utf8'), context);
  vm.runInNewContext(source, context);
  X.layout.indexChunk(0, X.chunk(0));
  const T = X.layout,
    path = (...xs) => xs.join(sep),
    root = 'Compile';
  return {
    X,
    T,
    root,
    a: path(root, 'Prepare'),
    b: path(root, 'Optimize'),
    x: path(root, 'Prepare', 'Annotate IO'),
    y: path(root, 'Optimize', 'Annotate KQL'),
    z: path(root, 'Prepare', 'Other'),
    async: path(root, 'Async'),
  };
}

module.exports = { fixture, assert };
