# Development

Python standard library; plain JavaScript, SVG and canvas. No build step for the page. `web/tree-model.js` contains the saved tree and edit operations; `web/layout.js` derives occurrence allocation and measurements. `definition-model.js` is retained for importing older layouts and interval factor composition.

```sh
python3 -m unittest discover tests
FUZZ_SEEDS=500 node tests/layout_check.js
```

The model checks include recursion, scoped extraction, independent projections, mixed async flows, interval bounds, exact undo/redo and cold-recompute comparisons. The command above runs 75,000 random edits. Python and browser layout validators share acceptance fixtures.

Install Playwright and Chromium in your development environment, then:

```sh
python3 tests/synth.py /tmp/spans.jsonl --traces 200
python3 violinoscope.py /tmp/spans.jsonl --unit 'Handle request' -o out-synthetic
python3 tests/browser_check.py out-synthetic
python3 tests/layout_files_check.py
python3 tests/parts_check.py out-synthetic
python3 tests/flows_check.py
python3 tests/flame_check.py
python3 tests/leaf_check.py
```

`tools/with-browser.sh` can load local browser paths from the ignored `tools/browser.env`. For an existing report directory, `python3 tools/write_page.py OUT_DIR` refreshes the self-contained HTML without converting traces again.

Measure a real report with:

```sh
python3 tests/performance_check.py report.html --stress --output performance.json
```

