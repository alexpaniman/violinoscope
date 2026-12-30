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

The toolbar shows the current preset and active datasets in manifest order. Open this control to choose a preset and edit individual dataset roles in the same panel. Give each dataset a unique full display name. If every active name starts with the preset and a middle dot, the toolbar shows that prefix once. For example, the **Suite** preset can show **Baseline** and **Candidate** while the menu retains the full names and counts.
An optional input `color` accepts a six-digit hex colour. Version 2 requires unique display names. For version 1, the viewer resolves conflicting names with dataset IDs. Each dataset has one role.

| Role | What it contributes |
| --- | --- |
| **Left** | A sample in the blue reference group. |
| **Right** | A sample in the orange group compared with Left. |
| **Extra** ◆ | A separate distribution, table column and histogram outline in the recording’s own color. |
| **Off** | Hidden from the active view. The menu still shows how many observations match the duration range. |

All recordings on each side form a single sample pool. Each Extra stays independent. Select a dot to inspect an Extra in Spans and Flame graph. Timeline keeps the individual recordings. Speedup, comparison profiles and phase averages in the duration chart use only Left and Right.

Set `"mixedViolinsOnly": true` to lock a report to the default Split display. This existing manifest option also hides the display menu. Dataset roles remain editable.

A dataset preset stores its dataset
assignments and flame graph mode. The dataset and phase layout libraries use the same controls.
Use the grip to drag an entry or focus its name and press Alt+Up or Alt+Down. Use F2 to rename
it. The browser saves both libraries locally when storage is available. Download the HTML to carry the dataset presets and current layout to another browser.

Some embedded previews disable browser storage, clipboard access and downloads. Use the host’s download control to save the original HTML. To transfer an edited layout, click the download icon in the viewer and copy the selected layout text. Open the saved file in a browser, click outside any text field, paste, then download the updated HTML. Layout text carries the phase tree and view settings. Save changes to Setup or dataset presets in the local file.

Lock a layout to protect its tree. The first edit creates an unlocked copy beside the original.
Unlock the original to edit it directly. Fold a branch before hiding it to hide all its children.
Hide an open branch to keep its children visible. Reveal the branch to recover its place and fold state.
Drag a violin into a gap to move it. At a shared gap, move the pointer from left to right to go
from deeper to shallower levels. Drop onto a sibling name to group the two phases. You can move
**Rest** among its own siblings.

The **+** menu opens on **Flame graph**. Colors show existing phase coverage through the stack. Select paths there or switch to **Tree**, which also shows zero-duration paths. Check a caller and its children to add them together. Unchecked intermediate callers are skipped. The nearest checked caller determines each path’s destination. Identical names at the same destination become one violin. **All shown** follows the current view and search. One undo restores the previous tree.

Automatic phase colors use the largest share of total unit time that a branch has in any one dataset. A branch qualifies at 5%. If a child accounts for at least 85% of its parent's score, the viewer considers the children individually. Up to eight branches receive a hue. Reordering violins, folding rows, changing dataset roles and filtering queries preserve these choices. Open a violin's card and select its color dot to choose a palette color, **No color**, or **Auto**. A manual choice applies to the whole branch and replaces overlapping overrides. The layout stores that choice.

Use the arrays `left`, `right` and `extra` in each manifest view. Omitted datasets start Off. Earlier reports using `leftOutlines`, `rightOutlines` or `markers` open with those recordings assigned to Extra. A paired report checks query identities and repeat counts on Left and Right. Set `flameMode` to `merged` (default) or `compare`.

**Flame graph → Compare** displays Left and Right on one graph. The width represents the mean of the two profiles. Green means that Right took less time. Orange means it took more. Stronger colors indicate larger ratios. Hover over a span for both times and the ratio.

**Phases → Table** uses the violin tree. Each active side and each Extra gets one column. Click a column header to sort
siblings. Click again to reverse the order and a third time to restore layout order.
Drag the right edge of a column to resize it. In the phase table, drag the edge after **Speedup** to resize the value and speedup as a pair. The waterfall has a divider between the names and the time axis. Double-click a divider to restore its automatic width. With the divider in focus, use the arrow keys to resize it or Home to reset it. Widths last for the open page.

The automatic Timeline uses **Wall clock** for sequential units. It selects **By unit** when two units on the same recorded clock overlap by at least 10 µs and 5% of the shorter duration, or when an idle gap exceeds both 10 seconds and five times the longer adjacent duration. Manual order settings take priority. In the Waterfall, the route icon toggles the critical path.

Search for part of a phase or span name to highlight matches. The phase search also looks inside folded branches and shows their ancestors. Clearing the search restores the original folds.
Use the arrows beside **Phase** to fold or expand the tree. A line indicates that every
positive observation has one continuous interval. Three dots indicate a gap in at least one.

**Share | Share of parent | Time** sets the units. **Median | Mean | Total** sets the statistic in the table
and below the violins. The short horizontal mark on the violin always shows the median.

- **Total** adds measured durations. For **Share**, it divides by the full duration of the visible units, including those where this phase is missing. **Share of parent** uses the visible parent’s full measured duration.
- **Mean** and **Median** use only observed values, including recorded zeros. For a share, each observation first gets its own ratio. Missing or zero denominators have no ratio.
- A phase that never ran shows **N/A**. A root has no parent. Projected ratios use projected durations.

If one 10 ms request spends 5 ms parsing and a 90 ms request has no parse measurement, **Total** share is 5%. **Mean** and **Median** share are both 50%. The violin contains one dot.

Click a phase name to see its total **Time**, **Calls** and **Time / call** for each recording group. Time per call divides attributed time by the number of recorded calls. Synthetic groups and remainders show observation counts. A phase with inferred time has no reliable per-call duration.

The **Speedup** column shows Left time divided by Right time. A value above
one means that the comparison dataset was faster. Both the comparison flame graph and the
table use the global query selection. A query key combines the input workload with its unit
label or query fingerprint. When the cohorts share query keys, each speedup uses keys with observations on both sides.
For Mean and Total, the ratio compares the sums of the per-query means. For Median it
compares the medians of the per-query medians. This gives each matched query equal weight
even when one side has more runs. The value columns include unmatched observations. An
observed zero counts. When the sides have no shared queries and the query selector is clear, each side uses its own queries. Each query has equal weight on its side. The tooltip identifies this independent comparison. An absent selector shows **N/A**.

## Violin displays

Open **Phases → Violins → …** in a multi-dataset report. Each Extra keeps its own position in every display. Vertical lines separate phases when there are multiple shapes in a column. Changing the display keeps dataset roles and measurements intact. Downloaded reports reopen in the chosen display.

| Display | What to read |
| --- | --- |
| **Split** (default) | Left and Right form the two halves of one violin. |
| **Pooled** | One density combines both sides, with dots colored by side. |
| **Intervals** | A median mark, the middle 50% and the 10th to 90th percentiles. |
| **Parallel** | A full violin for each side. |
| **Raincloud** | A density beside individual observations for each side. |

Solid curves show measured values. A dashed curve shows a changed what-if distribution.

Press **/** to search the current view. Use **↑** and **↓** to move between matches on charts and in Setup. **Enter** or clicking away folds the field and keeps your result. **Esc** clears it. Paste an exact unit label or trace ID outside a text field to select a visible recording. Short labels work. Fingerprint prefixes need at least six characters. Paste again to cycle through duplicate matches.

## Duration chart

Each histogram shows the fraction of a recording group’s observations in each duration bucket before filtering. Hover for counts. **Separate** aligns two breakdowns on common scales with the same phase order. **Together** pairs the bars over one breakdown of the two sides. Drag over either plot to filter all views. Choose **All** or double-click the plot to clear the filter.

The chart keeps colors together where labels fit. **Group colors** appears when strict grouping would cost label space. Select it to keep each color contiguous. Drag the lower left corner for more detail. Hover a band to see the underlying recorded steps and how many samples support the estimate. The key below the plots appears in copied and saved pictures. Click the image button to copy, or Shift-click to download a PNG.

For recordings with only unit spans, use **Time** to compare durations. Each observation appears in the root violin. The range control shows histograms. Use **Phases → Table** to compare the active datasets and hover over **Speedup** to check how many queries matched.

## Reproducibility

Optional input `sha256` values are checked before rendering. The page retains the actual input,
preset, manifest and tool-source hashes and the manifest's `provenance` in its embedded data.
The converter omits manifest input paths from this metadata. Review dataset names, labels,
span names and any custom provenance before sharing a report.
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

Use **Setup** if the same work appears under different names or callers. If the recordings already agree, go straight to analysis. A genuine new step can stay visible in just one recording.

Every row is one path from the unit to a call. Each column represents a recording. A colored mark shows where the branch first differs from its parent. A dot means that recording follows the parent here. A dash means it lacks the path. Hover a mark to see the total recorded time, including child calls. A zero is an observation. A parent inferred from child calls is identified separately.

Setup uses all input recordings, including those hidden in a chart. Changing sides, dataset presets or the duration range leaves this tree and its edits alone. Groups produced from one input share a column. With more than six inputs, identical trees share a heading such as **Main +2**. Click that heading to edit the recordings individually.

### Try four synthetic compiler recordings

The [compiler example](../examples/setup/compilers.py) runs the same 64 synthetic queries in Main, Next, Lab and Fork. Each compiler runs the same three rules, but the instrumentation puts **Run rules** in three different places.

```sh
python3 examples/setup/compilers.py -o out-compilers.html
```

1. Open **Setup**. Main and Next record **Run rules** under **Rewrite**, Lab records it under **Optimize**, and Fork records it directly under **Compile query**.
2. Click the **Run rules** name at the location you want to keep. Check the two highlighted alternatives and press **M**. The three branches become one row with four dots. **Verify plan** remains unique to Fork.
3. Open **Flame graph → Compare**. Before alignment each location lacked a comparison. Hover **Run rules** to see a speedup of 1.29× across 64 queries. Its **Push predicates** child shows 2.05×.
4. Press **Ctrl+Z** or **⌘Z** to see the comparison revert. Return to **Setup** and click the Main mark on the shared **Rewrite** row. Choose **Remove level** to move only Main's children up. Clicking the name instead changes all four recordings.

### Try the checkout comparison

The [checkout example](../examples/setup/checkout.py) replays 48 synthetic orders before and after a checkout change, using the same [phase layout](../examples/setup/checkout.layout.json).

```sh
python3 examples/setup/checkout.py -o out-checkout.html
```

1. Open **Setup**, click **Catalog client** and choose **Remove level**. This wrapper covers exactly the same interval as its only child, **Load prices**. Both versions now put **Load prices** directly under Checkout.
2. Drag **Card payment** onto **Pay by card**, or click **Card payment**, choose the pencil and enter `Pay by card`. The button changes to **Merge**.
3. Leave **Fraud check** alone. In **Phases → Time**, the two sides of **Pay by card** agree. Only After has **Fraud check**. It adds 10–25 ms per order, with a median of 16 ms, and accounts for the entire increase. Select an After dot and open **Timeline** to see the original calls.

### Choose an edit

Click a name to edit every recording at that path. Click a mark to edit only the recording or group in its column. Either works on shared paths. The unit stays fixed.

| Goal | Action |
| --- | --- |
| Bring identical branches together | Drag them to the destination or click the destination name and press **M** to merge the highlighted alternatives. Setup highlights a name with one location per recording and the same subtree in different places. Check that they represent the same work. |
| Join differently named branches | Drag a name or mark onto the destination. With a keyboard, select a source, move with the arrows and press Shift+Enter on the destination. A drag requires different recordings at the two ends. |
| Separate a recording | Drag its mark into empty space. A moved mark returns to its original path. If there is no distinct original path, enter a new name to split it off. Press **Esc** to cancel. |
| Rename a span | Double-click the name, click the pencil or press **F2**. Enter a name, then press **Enter**. A name already present under that caller merges the paths. |
| Remove an extra wrapper or leaf | Choose **Remove level** to lift its children, or **Skip** for a leaf. **Delete** does either. |
| Move a branch to a new location | Choose the route icon and click an existing destination or enter a full path. Begin with the unit. Separate names with `/` and escape literal slashes and backslashes as `\/` and `\\`. Missing parents are inferred. |

Press **/** to search current and original names. Put a name in double quotes, such as `"Frontend"`, for an exact case-sensitive match. Use **↑** and **↓** to step through matches with their callers. A violin's **Find in Setup** action searches for its underlying span, even after changing the violin label. Clear the search to return to the previous folds.

The tree previews each edit. Phases, Flame graph and Spans update automatically. On large reports, switching views or downloading waits for the measurements. **Cancel** during an update returns to the last completed state. Press **Ctrl+Z** or **⌘Z** to undo a path or layout edit from any tab. Add **Shift** to redo. **Reset paths** restores all original paths. To restore just one recording, click its heading and choose **Restore**. Timeline always keeps the original calls, links and clocks.

### Keep only matched paths

Click a recording heading and check **Only shared paths** to keep the unit, explicit translations and paths present in every recording at that moment. Other calls in that recording are skipped and their children move up. Uncheck to remove the filter. To recalculate it after further edits, turn it off and on again.

### Save an alignment

Each rule addresses an input ID and an exact **original** path. A rule with `"to": null` skips the path. For a previously moved path, `promoteTo` can set the parent of its children. A missing shared parent covers the union of its children's intervals.

A report manifest can supply the same rules in the top-level `pathMatching` field.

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

Download the HTML to take the applied rules and original recordings to another browser. A layout file stores phase definitions separately. Renaming a span in Setup can leave a phase without matches. Use **Undo** to restore it or set explicit `sources` in the preset.

For large reports, the viewer saves a matched-path filter with `only: true` and either an `admitted` list of explicit path translations or a `subtrees` list of recorded paths with a Boolean `keep` flag. The latter starts by keeping the unit and inherits the nearest ancestor’s flag. Explicit rules take priority. These encodings describe the comparison at the time the filter was created.
