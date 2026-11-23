# Stable comparisons

Keep two reviewable inputs: a human-authored layout and a report manifest. Generate
HTML from those inputs; do not patch generated HTML. Presentation changes belong
in `web/`, selection rules in the preset, and dataset/cohort choices in the manifest.

```sh
python3 violinoscope.py --report comparison.report.json -o comparison.html
```

Minimal `comparison.report.json` (paths are relative to this file):

```json
{
  "format": "violinoscope-report",
  "version": 2,
  "unit": "Compile query",
  "layout": "compilation.layout.json",
  "inputs": [
    {"id": "suite-baseline", "path": "baseline.jsonl", "name": "M"},
    {"id": "suite-candidate", "path": "candidate.jsonl", "name": "P"}
  ],
  "views": [
    {"id": "suite", "name": "Suite", "left": ["suite-baseline"], "right": ["suite-candidate"]}
  ],
  "paired": true,
  "options": {"label_attr": "query.name", "timeline": "unit"}
}
```

The legend shows every dataset in manifest order. Give each dataset a unique full display name.
An optional input `color` accepts a six-digit hex colour. Version 2 requires unique display names. For version 1, the viewer resolves conflicting names with dataset IDs. Use the menu on a dataset to select
left fill, right fill, left outline, right outline, dots, or disabled. Each filled side pools its
recordings. Each outline has its own distribution and colour. Solid curves show measured values.
A dashed curve of the same colour shows a changed what-if distribution.

The selector before the unit time control applies a dataset preset. A preset stores the assignments
and the flame graph mode. Use the same selector to save changes, copy, rename, reorder or delete a
preset. The browser saves the library locally. Download the HTML to carry the library and the current
assignment to another browser. The phase layout has its own library.

A manifest view accepts `left`, `right`, `leftOutlines`, `rightOutlines`, and `markers`.
Omitted datasets start disabled. Set `flameMode` to `merged` (default) or `compare`.
Use **Spans → Compare** to compare the filled sides. The graph matches full recorded call paths
within each track. It displays both profiles on a common scale. Orange shows time added on the
right. Green shows time saved. Click a span to inspect its children. Choose **Phase table** for
the same calculation on the layout's measurement definitions. The table can also compare an
individual dataset with the filled left side.

Comparisons use measured times. A query key consists of the optional input `workload` and the
unit label or query fingerprint. Supply `workload` when different workloads reuse a query name.
The viewer shows unmatched query counts. Within each common query it averages repeated runs
on each side, then gives each query equal weight. A row's difference uses queries with an
observed measurement on both sides. One-sided measurements remain visible. Missing differences
show N/A. An observed zero remains zero.

Optional input `sha256` values are checked before rendering. The page retains the actual input,
preset, manifest and tool-source hashes and the manifest's `provenance` in its embedded data.
The `paired` option checks query labels and repeat counts before the page is generated.

A v5 preset keeps persistent IDs. `span` is the exact default selector;
`name` is a human label. An explicit `sources: ["old spelling", "new spelling"]`
selects alternate recorded names. It does **not** assert that different phase
boundaries are semantically equivalent. Groups carry their own `scope`; loading
different data cannot redefine it. There is no automatic name matching or grouping.

Optional preset `view` settings preserve measure, scale, filtering and fixed axes:

```json
"view": {"mode": "ms", "linear": true, "range": null, "axisMs": [0, 1000]}
```

`range` filters unit duration in milliseconds. `axisMs` fixes the plotted time
range independently of datasets in view; omit it for automatic time scaling.
Shares retain the usual share axis. Browser layout export includes these settings.

## Migrating an existing example

Old reports inferred group scope from the union of their recording paths. To
preserve that original choice, capture it once from the original report:

```sh
python3 tools/export_layout.py original.html compilation.layout.json --freeze-legacy-scopes
```

This reads the original HTML, retains IDs/names/order/flags, and writes JSON. It
does not modify the HTML or borrow ancestry from the new comparison recordings.
An old layout JSON with no recording cannot recover those historical relationships;
its unscoped groups are unions. Review or declare scope before using it as a locked
comparison preset.

## Sanity checks

```sh
python3 -m unittest discover tests
FUZZ_SEEDS=500 node tests/layout_check.js
python3 tools/check_report.py comparison.html --preset compilation.layout.json \
  --compare main-alone.html --output audit.json --screenshot comparison.png
```

The last command needs Playwright/Chromium. It checks the exact preset, export,
dataset-view independence, conservation and restoration of the preset after local
browser edits. It compares every shared unit's allocation and availability by
dataset/trace/root-span identity. Generate `main-alone.html` with the same preset
and dataset IDs but fewer inputs. No per-unit attribution may change. `audit.json`
also reports observed/total units per node and dataset, making unavailable or
partially observed selectors reviewable. These checks cannot prove the semantic
equivalence of manually declared aliases; that remains a review of instrumentation.
