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
  "version": 1,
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

IDs are distinct from names. Changing a display name does not change a dataset or
node identity. Views select datasets only: they cannot create, rename, regroup or
reorder layout nodes. A third dataset can be listed in `markers`. The legend uses
the declared view order and contains only that view's datasets.

Inputs may include an expected `sha256`, checked before rendering. Reports embed
actual input, preset, manifest and tool-source hashes, plus the caller's optional
`provenance` object. Report inputs are inspectable in the UI. `paired: true` rejects
different query-label/repeat-count multisets within a view. It does not silently
intersect cohorts and does not establish that two binaries or SQL texts are equal.
Collection provenance must establish those facts separately.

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
