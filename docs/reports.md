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

The toolbar shows the current preset and active datasets in manifest order. Open this control to choose a preset and edit individual dataset roles in the same panel. Give each dataset a unique full display name.
An optional input `color` accepts a six-digit hex colour. Version 2 requires unique display names. For version 1, the viewer resolves conflicting names with dataset IDs. Use the selector next to each dataset to choose
left fill, right fill, left outline, right outline, dots, or disabled. Each filled side pools its
recordings. Each outline has its own distribution and colour. Solid curves show measured values.
A dashed curve of the same colour shows a changed what-if distribution.

A dataset preset stores its dataset
assignments and flame graph mode. The dataset and phase layout libraries use the same controls.
Use the grip to drag an entry or focus its name and press Alt+Up or Alt+Down. Use F2 to rename
it. The browser saves both libraries locally. Download the HTML to carry the dataset presets and current layout to another browser.

Lock a layout to protect its tree. The first edit creates an unlocked copy beside the original.
Unlock the original to edit it directly. Fold a branch before hiding it to hide all its children.
Hide an open branch to keep its children visible. Reveal the branch to recover its place and fold state.
Drag a violin into a gap to move it. At a shared gap, move the pointer from left to right to go
from deeper to shallower levels. Drop onto a sibling name to group the two phases. You can move
**Rest** among its own siblings.

In the **+** menu, select paths in **Tree** or **Flame graph**. Check a caller and its children to add them together. Unchecked intermediate callers are skipped. The nearest checked caller determines each path’s destination. Identical names at the same destination become one violin. **All shown** follows the current view and search. One undo restores the previous tree.

Automatic phase colors use the largest share of total unit time that a branch has in any one dataset. A branch qualifies at 5%. If a child accounts for at least 85% of its parent's score, the viewer considers the children individually. Up to eight branches receive a hue. Reordering violins, folding rows, changing dataset roles and filtering queries preserve these choices. Open a violin's card and select its color dot to choose a palette color, **No color**, or **Auto**. A manual choice applies to the whole branch and replaces overlapping overrides. The layout stores that choice.

A manifest view accepts `left`, `right`, `leftOutlines`, `rightOutlines`, and `markers`.
The left fill is blue and the right fill is orange. Each outline or dots dataset has its own accent. Omitted datasets start disabled. Set `flameMode` to `merged` (default) or `compare`.

**Flame graph → Compare** displays the filled sides on one flame graph. It shares the minimap, pan and zoom
controls with Merged. The width represents the mean of the two profiles. Green means that the
right side took less time. Orange means that it took more time. Stronger colours indicate larger
ratios. Hover over a span for both times and the ratio. The legend dims datasets outside the two fills.

**Phases → Table** shows the same tree as the violins. Each filled side gets one column.
Each active outline or dots dataset gets its own column. Click a column header to sort
siblings. Click again to reverse the order and a third time to restore layout order.
Drag the right edge of a column to resize it. In the phase table, drag the edge after **Speedup** to resize the value and speedup as a pair. The waterfall has a divider between the names and the time axis. Double-click a divider to restore its automatic width. With the divider in focus, use the arrow keys to resize it or Home to reset it. Widths last for the open page.

The automatic Timeline uses **Wall clock** for sequential units. It selects **By unit** when two units on the same recorded clock overlap by at least 10 µs and 5% of the shorter duration, or when an idle gap exceeds both 10 seconds and five times the longer adjacent duration. Manual order settings take priority. In the Waterfall, the route icon toggles the critical path.

Search for part of a phase or span name to highlight matches. The phase search also looks inside folded branches and shows their ancestors. Clearing the search restores the original folds.
Use the arrows beside **Phase** to fold or expand the tree. A line indicates that every
positive observation has one continuous interval. Three dots indicate a gap in at least one.

**Share | Share of parent | Time** sets the units. **Median | Mean | Total** sets the statistic in the table
and below the violins. Each observation counts once. Total share divides the sum of the
phase times by the sum of the corresponding unit times. **Share of parent** uses the nearest visible ancestor in the layout. Mean and median use the ratios for individual units. Total divides the two sums over the same units. A missing or zero parent duration has no ratio. A root with no parent shows **N/A**. A what-if curve uses projected times for both the phase and its parent. The scale changes the violin axis.
Choose the statistic below the violins and the scale beside the vertical axis. The horizontal mark on each violin shows its median.

The **Speedup** column shows the left time divided by the time for that column. A value above
one means that the comparison dataset was faster. Both the comparison flame graph and the
table use the global query selection. A query key combines the input workload with its unit
label or query fingerprint. When the cohorts share query keys, each speedup uses keys with observations on both sides.
For Mean and Total, the ratio compares the sums of the per-query means. For Median it
compares the medians of the per-query medians. This gives each matched query equal weight
even when one side has more runs. The value columns include unmatched observations. An
observed zero counts. When the two fills have no shared queries and the query selector is clear, each side uses its own queries. Each query has equal weight on its side. The tooltip identifies this independent comparison. An absent selector shows **N/A**.

Open the unit time chart and drag its lower left corner to give the breakdown more space.
The viewer can then show more labels. If only some children of a phase fit, its remaining time
stays in a band named for that phase. Use the image button to copy the chart, or Shift-click to
save a PNG.

Optional input `sha256` values are checked before rendering. The page retains the actual input,
preset, manifest and tool-source hashes and the manifest's `provenance` in its embedded data.
The `paired` option requires a query key for every observation in a comparison. It checks the full workload and query key and the repeat count for each dataset before it writes the report.

A v5 preset keeps persistent IDs. `span` is the exact default selector;
`name` is a human label. An explicit `sources: ["old spelling", "new spelling"]`
selects alternate recorded names. It does **not** assert that different phase
boundaries are semantically equivalent. Groups carry their own `scope`; loading
different data cannot redefine it. There is no automatic name matching or grouping.

Optional preset `view` settings preserve measure, scale, filtering and fixed axes:

```json
"view": {"mode": "ms", "linear": true, "range": null, "axisMs": [0, 1000]}
```

`stat` accepts `median` (default), `mean`, or `total`. `range` filters unit duration in milliseconds. `axisMs` fixes the plotted time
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

## Match span paths

Use **Setup** when two recordings describe the same work with different names or wrappers. A match means that every name from the unit to the span agrees. The badge counts paths found on just one side of the current comparison. Some differences are real changes in the work. Leave those unmatched.

To investigate a particular violin, open its detail card and choose **Find in Setup**. This works for a single recorded name, even if you changed the violin’s label. If you highlighted a span in Spans, Flame graph or Timeline, open Setup and choose **Find** followed by its name in the path editor. Clear the current path selection first if needed.

A unique path opens directly. When a name appears under several callers, pick a row to review the context. You can also type a name in double quotes, such as `"Frontend"`, for the same case-sensitive search. An unquoted search includes descendants.

1. Choose left and right fills in the dataset menu. Outlines and dots are excluded from matching. The graph shows left-only paths in blue, right-only paths in orange and shared paths in gray. One fill is enough to rename, move or skip spans.
2. Start with **Unmatched**. The longest total durations come first. Click either dataset heading to rank paths by that side alone. Click again to reverse the order. Times include child calls. A recorded zero sorts before a dash, which means no observations on that side. **Find a path** searches both current and original names, including paths narrower than a pixel. Use **Unmatched** again to narrow the results.
3. Choose a bar or row. The editor shows the selected path, total time on each side and the datasets the rule will affect. A rule applies to every run in the named dataset, including all groups from the same input. The duration filter limits the preview.
4. Choose an edit below. Check the preview and **Review changes**. **Undo**, **Redo** and **Discard** change the draft. **Apply rules** updates Phases, Flame graph and Spans together. While the update runs, choose **Cancel** or press **Esc** to keep your draft and leave the report unchanged.

Timeline keeps the original calls, links and clocks. Removing a rule and applying again restores its recorded path.

### Try the checkout comparison

Generate a small, offline report from the project root. The [example](../examples/setup/checkout.py) replays 48 synthetic orders before and after a checkout change, using the same [phase layout](../examples/setup/checkout.layout.json).

```sh
python3 examples/setup/checkout.py -o out-checkout.html
```

Open `out-checkout.html`. **Pay by card** appears to have disappeared from After. Checkout took longer. Use **Setup** to separate instrumentation changes from new work.

1. In **Unmatched 6**, choose **Catalog client**. This new wrapper covers exactly the same interval as **Load prices**. Choose **Skip span** to promote its child. Both versions now put **Load prices** directly under Checkout. Three unmatched paths remain.
2. Select **Card payment**. In the name field, replace it with `Pay by card`. Choose **Merge**. Both names describe the same operation in these recordings.
3. Leave **Fraud check** unmatched. Choose **Review changes** and then **Apply rules**.
4. Return to **Phases → Time**. The two sides of **Pay by card** now agree. Only After has **Fraud check**. It adds 10–25 ms per order, with a median of 16 ms, and accounts for the entire increase. Select an After dot and open **Timeline** to find the original **Catalog client** and **Card payment** calls.

To repeat the exercise, remove both entries under **Path rules** in Setup and apply again.

### Choose an edit

| When | Action |
| --- | --- |
| The same work has a different name under the same caller | **Rename**. The button changes to **Merge** if that name already exists there. |
| The saved layout expects a name missing from this recording | **Use layout name…** fills the name field with a missing selector. Check the caller and choose **Rename** to update the draft. |
| A span already has the desired path in another branch | **Merge into…** shows same-name destinations first. Search or use the arrow keys and Enter. You can also drag a bar onto another color in a sibling branch. |
| A wrapper was added around otherwise identical work | **Skip span** removes the wrapper and promotes its children. The unit itself is fixed. |
| The destination needs a missing parent | Choose **Merge into… → Enter full path…** or **Set path…** in a single recording. Begin with the unit. Separate names with `/` and escape literal slashes and backslashes as `\/` and `\\`. |

For example, move `Request / SQL` onto `Request / Wrapper / Middle / SQL` to add both missing parents at once. The children of SQL follow it. To move just SQL in the other direction, select Wrapper, then Shift-click SQL or use **Select chain** and tap SQL. Choose the destination in the sibling branch of Wrapper. Other children of Wrapper stay in place.

**Review possible matches** appears when a name occurs on exactly one path on each side and has no shared path. Review is available with the time filter cleared. Compare the selected path with the proposed destination. **Swap** reverses the direction and **Next** skips a suggestion. If the calls measure the same work, choose **Preview merge**. Check how the unmatched count changes beside **Review changes**. Only **Apply rules** updates the report.

With no suggestion or highlighted span, **Inspect longest unmatched path** jumps to the longest one-sided path in the current comparison. The percentage beside a duration compares the path's inclusive time with the sum of visible unit durations on that side. A zero denominator hides the percentage. Nested and concurrent calls can overlap, so avoid adding these percentages together.

Double-click a frame to zoom, drag in the overview to select a range, or use **Fit** to see the full graph. On small screens **Find** and **Rules** jump to the path list and rule editor. **Esc** cancels a drag. Use **F2** to rename a selected frame.

### Keep only matched paths

Select both fills and check the datasets to filter. The rule keeps the unit, explicit translations and paths shared across the full comparison when the checkbox is selected. Other spans are skipped and their children move up. Changing the duration filter or the displayed datasets does not redefine the saved set. Uncheck the dataset to remove the filter, even if it is now hidden.

Each rule addresses an input ID and an exact **original** path. A rule with `"to": null` skips the path. For a previously moved path, `promoteTo` can set the parent of its children. A missing shared parent covers the union of its children's intervals.

A report manifest can supply the same rules in a top-level field. For example:

```json
"pathMatching": {
  "suite-candidate": {
    "rules": [{
      "from": ["Compile query", "Optimize query", "Run rules"],
      "to": ["Compile query", "Run rules"]
    }]
  }
}
```

A downloaded report includes the applied rules and original recordings for offline editing. If a draft is still open, choose whether to apply it or download the last applied version. A layout file stores phase definitions separately. Renaming a span in Setup can leave a phase without matches. Review the warning or add explicit `sources` to the preset.

For large reports, the viewer saves a matched-path filter with `only: true` and either an `admitted` list of explicit path translations or a `subtrees` list of recorded paths with a Boolean `keep` flag. The latter starts by keeping the unit and inherits the nearest ancestor’s flag. Explicit rules take priority. These encodings describe the comparison at the time the filter was created.
