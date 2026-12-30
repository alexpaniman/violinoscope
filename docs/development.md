# Development and performance

The converter uses Python 3.9+ and the standard library. The browser runs the scripts in `web/index.html` in order. There is no JavaScript build step.

Jump to the [measurements](#interactive-results), [sustained scrolling and zoom](#sustained-input), [largest reports](#beyond-ten-million-spans) or [conversion and memory limits](#conversion-and-memory-limits). The [workload commands](#reproduce-the-large-report-measurements) and [regression checker](#catch-regressions) let you repeat the tests on another machine.

## Where changes belong

| Responsibility | Code and invariants |
| --- | --- |
| Convert | `trace_formats.py` and `violinoscope.py` normalize the inputs. `trace_store.py` groups interleaved fragments in first-seen trace order. A duplicate span keeps its position and takes the last value. |
| Package | `report_io.py` writes one chunk at a time. A unit belongs to exactly one chunk. The HTML writer replaces its destination only after all chunks succeed. A directory rebuild installs the index last and restores previous files after a failed rename. |
| Preserve the source | `model.js` treats the recording summary as read-only. Editable presets belong to `report.js`. For an offline copy, `download.js` reuses the recorded units and writes new metadata for the current view and applied rules. |
| Read a recording | `chunk-codec.js` decodes portable data and transfers typed rows from a worker when available. `recording.js` owns the original chunks. The unit field `k` gives the chunk number, starting at zero with no gaps. `flows.js` checks that parents precede children and calculates flow boundaries, clipped clocks and self time. Timeline always uses the original calls. |
| Match paths | `path-matching.js` resolves rules keyed by input and original path. `alignment-review.js` projects distinct paths for the preview. `alignment.js` applies the same rules to individual calls and publishes the index and measurements together. Chart roles and duration filters never affect either projection. |
| Edit the shared tree | `setup-model.js` translates edits to original-path rules. `setup-tree.js` owns traversal, grouping and merge suggestions. `setup-table.js` mounts the visible rows and columns. `setup-paths.js` handles gestures. `setup.js` stages updates and handles cancellation and pending navigation or downloads. |
| Restore edits | `history.js` orders undo and redo across the report. Layout snapshots belong to the active preset. Setup snapshots belong to the report. A failed path update restores only its path history. |
| Find in a view | `find.js` shares a toolbar across views. Each table owns its filtering. Graph searches count matches by block and rescan one block per jump. Timeline searches the recorded name dictionaries. The Spans tree retains the display order as node IDs with one byte of flags per node. Only the visible window needs row objects. |
| Index time | `trace-index.js` interns parent and name pairs. Routes distinguish flow boundaries on the same path. `patterns.js` resolves the active calls over each half-open interval. A nested stack needs only its deepest route. `overlap.js` stores ranges for large sets of concurrent calls. Main and projection clocks share boundaries inside the unit. |
| Edit and measure | `tree-model.js` owns the saved tree, edits and selector priorities. `measurements.js` assigns intervals and counts independently of visibility, filters and display order. A zero-duration observation is present. A missing selector is unavailable. `layout.js` publishes measurements, manages history and invalidates dependent caches. |
| Choose spans | `edit.js` handles existing violin controls. `picker.js` owns the add dialog and pending selection. `picker-table.js` and `picker-plot.js` render just the visible rows or bars. `picker-scope.js` builds the available paths for an edit. `containment.js` indexes name relationships once per recording, including recursive groups. |
| Explore alternatives | `phase-authoring.js` previews interactive changes under the same selector rules. `selector-preview.js` supports scripts that request every name at once. `scenario.js` changes weights on existing intervals for what-if analysis. Factors never change ownership or the recorded clocks. |
| Navigate | `profile.js` provides merged profiles, call relationships and span totals. `time-axis.js` and `nav.js` own time transforms and navigation. `waterfall.js` maps visible rows to calls and folds. `rows.js` indexes sorted tables. |
| Compare | `comparison.js` matches queries and counts observations. For independent queries with a single nested run each it sums by path before building the graph. Repeated runs, paired queries and overlapping calls require per-query means. Graph widths include absent runs as zero. Timing means exclude them. |
| Compare duration ranges | `range-data.js` bins each side and builds a shared phase partition. `range-layout.js` orders the bands and fits their labels. `range.js` draws the SVG and its legend, previews drags and commits a shared filter on release. |
| Draw Phases | `phase-data.js` defines cohorts and visible values. `render.js` computes distributions and dot geometry. `violin-display.js` prepares the chosen display without changing saved roles or measurements. `violins.js` supplies the visible columns to `phase-svg.js` for curves and labels. `gl.js` draws dots with WebGL or a tiled software renderer. Hit tests use the last complete set of visible points. |
| Draw calls | `flame-geometry.js` indexes the intervals on each row. `flame-paint.js` paints visible bars in the merged graph and the span picker. The graph and Timeline use the same pixel boundaries for rendering and hit tests. |
| Schedule | `tasks.js` runs the same iterations synchronously or in batches. `view-loader.js` owns the pending view request. A canceled build cannot publish stale results. A staged layout has its own path index and measurements until commit. |

See the [counting model](model.md) for user-visible semantics and [reports](reports.md) for portable preset and rule formats.

## Run checks

```sh
python3 -m unittest discover tests
FUZZ_SEEDS=500 node tests/layout_check.js
node tests/critical_check.js
```

The layout command includes 75,000 random edits, cold recomputation, exact history checks, picker predictions, deep stacks and concurrent calls. The critical-path checks cover fork and join graphs, resumption delay, missing links and cycles.

For the browser checks, install Playwright and its Chromium build in a development environment. The runner creates a temporary offline report, runs each suite in a separate process and reports all failures. Use the second command for a focused run.

```sh
python3 tests/run_browser.py
python3 tests/run_browser.py setup picker controls
python3 tests/setup_check.py --engine webkit
python3 tests/toolbar_check.py --engine webkit
python3 tests/violin_modes_check.py --engine webkit
```

`tools/with-browser.sh` can read machine-specific browser paths from the ignored `tools/browser.env`. To refresh a report after changing `web/`, use either its output directory or its portable HTML. The latter requires an explicit destination. Both preserve recording data and layout.

```sh
python3 tools/write_page.py out-report
python3 tools/write_page.py old.html --output refreshed.html
python3 tools/check_report.py refreshed.html --compare old.html
```

Portable reports embed the unit list in a JSON script called `recording-summary`. Split reports still load `data/summary.js`. Use the current `tools/write_page.py` for refreshes. It understands both the new format and older portable reports that used a JavaScript assignment.

Both reports in an audit must expose observation masks through `TX.layout.availability`. For an older viewer, refresh the HTML first. That checks the recording under the current viewer. Comparing the old and new implementations also requires a compatible baseline.

## Reproduce the large-report measurements

Use fresh output directories. The first three commands scale the bundled 832-unit Clang example. The last creates synthetic CPU profiles with 14 samples per unit and 24 frames per stack. All datasets are enabled. These are repeatable stress fixtures. They do not measure the full original LLVM recording.

```sh
python3 tests/large_report.py out-repeat --copies 12
python3 tests/large_report.py out-paths --copies 12 --unique-every 8
python3 tests/large_report.py out-units --copies 67 --stride 16
python3 tests/large_report.py out-stacks --stacks 30000 --units 31000
```

| Fixture | What changes | Spans | Units | Distinct paths |
| --- | --- | ---: | ---: | ---: |
| Repeat | Repeated Clang calls and timings | 9,884,292 | 9,984 | 884 |
| Paths | Unique labels on sampled terminal calls | 9,884,292 | 9,984 | 466,721 |
| Units | Every 16th call plus its ancestors | 10,013,954 | 55,744 | 509 |
| Stacks | 30,000 synthetic stacks with shared prefixes | 10,049,339 | 31,000 | 613,378 |

Run the following on an otherwise idle machine. Change the directory for each fixture. For Stacks use `--query ParseDeclaration --query Allocate --query 'Function 304'`. Use `--group Class` on Repeat and Units, `--group Code` on Paths and `--group a` on Stacks. When testing a different report, choose searches that return selectable paths.

```sh
python3 tests/workload_bench.py out-repeat/index.html --runs 3 --steps 12 --edits 3 \
  --query ParseDeclaration --query ParseClass --query OptFunction \
  --extended --stress --group Class --output out-repeat/interactions.json
python3 tests/performance_check.py out-repeat/index.html --stress --output out-repeat/actions.json
python3 tests/workload_bench.py out-repeat/index.html --runs 3 --steps 24 --edits 1 \
  --query ParseDeclaration --extended --stress --continuous --group Class --output out-repeat/continuous.json
python3 tests/workload_bench.py out-units/index.html --runs 3 --steps 24 --edits 1 \
  --query ParseDeclaration --extended --stress --density 2 --output out-units/retina.json
python3 tests/zoom_bench.py out-repeat/index.html --repeat 3 --view chart --round-trip \
  --renderer default --output out-repeat/zoom.json
python3 tests/zoom_bench.py out-stacks/index.html --repeat 3 --view flame --round-trip \
  --renderer swiftshader --output out-stacks/zoom.json
```

To measure the shared toolbar in every pane, add `--find` with a query. The timer starts at the trusted input event. Each `find…` measurement ends at the second animation frame. Its `Full` measurement waits for the result count, including any typing delay. `MaxFrameGap` records the longest interval between frames during that search, including the delay to its first frame. The regression checker requires the same search term in both runs.

### Check another browser

Both `tools/check_report.py` and `tests/workload_bench.py` accept `--engine chromium`, `--engine webkit` or `--engine firefox` with the corresponding Playwright browser installed. For a functional check of local decoding, native scrolling, selection and editing, try the following.

```sh
python3 tools/check_report.py docs/clang.html --engine webkit
python3 tests/workload_bench.py out-repeat/index.html --engine webkit \
  --runs 1 --steps 6 --edits 2 --query ParseDeclaration --query ParseClass \
  --extended --stress --group Class --output out-repeat/webkit.json
```

Chromium uses the event timestamp. Other engines start at the capturing event listener because injected events can use a different clock. Only compare results from the same browser build and clock. Unsupported heap counters and long tasks are recorded as `null`. WebKit blocks local files in its offline emulation, so the driver opens the local HTML normally and fails the run on any HTTP request.

WebKit 26.4 passed one extended replay on the Clang example and each of the four fixtures above. Chromium and WebKit agreed on the Clang example’s values and observation masks across 832 units and 21 layout nodes. The performance tables use Chromium. Firefox could not launch in this test environment.

On the Units fixture, keep grid snapping for “When it runs” separate from
recording lookups. For browsers without `scheduler.postTask`, a message
channel avoids the minimum delay on nested timers. The viewer keeps
explicit search delays on timers. To reproduce this WebKit check, run

```sh
python3 tests/workload_bench.py out-units/index.html --engine webkit \
  --runs 3 --steps 4 --edits 1 --query ParseDeclaration --duration-cycles 2 \
  --output out-units/webkit.json
```

In a three-run comparison with `d0c8689`, median time to open fell from
6.51 to 4.82 s. Median time to finish adding a violin fell from 1,298 to
430 ms and applying a duration filter fell from 1,537 to 308 ms. The p95
for selecting a dot fell from 29 to 27 ms. Timeline zoom varied more,
with a p95 of 53 and 68 ms across 12 events per build.

### Catch regressions

`tools/check_workload.py` reads the saved results with the Python standard library. Run the same workload before and after a viewer change using separate output files on the same machine. Reuse the same input recording, dataset roles, preset and browser. The checker compares settings, report counts, chosen paths, selectors, plotted points, scroll distances and actions. It checks sample counts for discrete gestures. Continuous input can coalesce differently across runs. Two recordings with identical counts can still contain different data.

```sh
python3 tools/check_workload.py out-repeat/interactions.json
python3 tools/check_workload.py out-repeat/interactions.json --compare before.json
python3 tools/check_workload.py out-repeat/interactions.json \
  --p95 selectDot=30 --p95 zoomTimeline=50 --p95 addViolinFull=350
```

The example budgets are in milliseconds. Choose limits for the target device and trace. The command exits with status 1 when a p95 exceeds its limit and 2 for invalid input, missing actions or incompatible workloads. Use `addViolinFull` to cover the finished redraw, `addViolin` for the first response and `zoomTimelineFrameGap` in continuous runs for the spacing of visible updates. Look at individual samples before treating a small difference as a regression.

## Interactive results

### Selecting, scrolling and editing large recordings

We ran each Clang fixture three times with viewer `7d7c278` in Chromium
147.0.7727.15, using Canvas 2D at 1500 × 900 on an Apple M3 Pro with 36 GiB
of memory. The [Units fixture](#reproduce-the-large-report-measurements) has
10,013,954 spans across 55,744 compilations. The [50 million span fixture](#fifty-million-spans)
has 50,245,151 spans across 50,752 compilations. Both start with 23 columns.
The smaller recording keeps every sixteenth call and its ancestors.
The larger one keeps every call. They have 509 and 884 distinct paths
respectively. See [the high path count tests](#beyond-ten-million-spans) for
recordings with many different names.

Times are in milliseconds. Opening starts at local navigation and ends with
a populated chart. Selection and scrolling include two animation frames.
A completed edit includes the new measurements and dots. With three samples,
p95 is the slowest run.

| Action | Samples per fixture | 10M median | 10M p95 | 50M median | 50M p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Open the report | 3 | 3,135 | 3,193 | 11,988 | 12,935 |
| Select a dot | 36 | 14.3 | 14.6 | 14.2 | 14.6 |
| Zoom Phases | 36 | 30.7 | 33.0 | 23.3 | 33.7 |
| Zoom Timeline | 36 | 30.4 | 39.7 | 30.1 | 39.0 |
| Scroll Waterfall | 36 | 22.2 | 22.9 | 22.5 | 22.9 |
| Scroll Spans | 36 | 29.1 | 30.5 | 27.6 | 30.1 |
| Add a violin, first response | 9 | 26.7 | 27.1 | 27.5 | 28.2 |
| Add a violin, all dots visible | 9 | 237.5 | 350.1 | 575.5 | 985.6 |
| Open the phase table | 3 | 113.6 | 114.5 | 118.1 | 121.3 |
| Open Setup | 3 | 40.1 | 44.7 | 40.9 | 49.7 |
| Apply a rename in Setup | 3 | 565.7 | 575.6 | 1,476 | 1,534 |
| Apply Only shared paths | 3 | 930.7 | 959.5 | 4,141 | 4,144 |

Selecting a dot took 14.6 ms at p95 on both fixtures. Recomputing phase
totals after a path edit was slower. On 50 million spans, **Only shared paths**
responded in 16 ms at the median and finished in 4.14 s. Adding a violin
produced one 52 ms main-thread task across the three runs. The other long
tasks during interaction came from the test script adding 75 columns in a
single synchronous call, which took up to 1.74 s.

After opening the 50 million span fixture, Chromium reported 851 MiB of
JavaScript heap and 3,149 MiB of backing storage. Total browser memory also
includes the rendering surfaces and other browser processes.

To repeat these measurements, first generate `out-units` and `out-fifty` using
the commands linked above. Use the same options on each recording.

```sh
for report in out-units out-fifty
do
  python3 tests/workload_bench.py "$report/index.html" --runs 3 --steps 12 \
    --extended --stress --find Parse --group Class --edits 3 \
    --query ParseDeclaration --query ParseClass --query OptFunction \
    --output "$report/interactions.json"
  python3 tools/check_workload.py "$report/interactions.json"
done
```

### Flame picker and paired duration charts

The following two tables cover three fresh Chromium 147.0.7727.15 runs
per fixture. Viewer `951cc60` used the 2D renderer at 1500 × 900 and
1× density. Use the extended stress command above. Add
`--find Parse` for Repeat, Paths and Units, `--find Allocate` for Stacks and
`--find Function` for Million paths (generated below). The picker opens on
the flame graph. The workload switches to Tree to add a named selector.

| Median completion, ms | Repeat | Paths | Units | Stacks | Million paths |
| --- | ---: | ---: | ---: | ---: | ---: |
| Open report | 2,545 | 3,141 | 3,219 | 3,102 | 5,406 |
| First open of + | 28 | 283 | 49 | 354 | 628 |
| Add one violin, including dots | 134 | 198 | 250 | 282 | 467 |
| Open duration breakdown | 46 | 282 | 116 | 293 | 507 |
| Open Setup | 24 | 331 | 41 | 537 | 1,065 |
| Rename in Setup | 436 | 735 | 550 | 760 | 1,353 |
| Apply Only shared paths | 1,141 | 1,563 | 1,091 | 1,655 | 3,051 |

| 95th percentile, ms | Repeat | Paths | Units | Stacks | Million paths |
| --- | ---: | ---: | ---: | ---: | ---: |
| Select a dot | 14.7 | 14.7 | 14.7 | 14.6 | 16.4 |
| Zoom Phases | 33.7 | 33.5 | 33.7 | 34.0 | 33.6 |
| Zoom Timeline | 34.8 | 38.0 | 36.8 | 43.0 | 41.5 |
| Scroll Waterfall | 23.1 | 23.1 | 24.2 | 23.1 | 23.2 |
| Scroll Spans | 28.5 | 26.6 | 30.8 | 27.3 | 27.0 |
| Add one violin, including dots | 223.4 | 299.0 | 374.5 | 346.7 | 668.2 |

The add rows use nine edits. The input rows use 36 or more events. Wheel
and selection measurements run through the second animation frame. A cold
picker on Million paths took 777–845 ms before sharing the packed rows and
combining the clock and presence passes, then 664–743 ms. Its p95 zoom
fell from 30.6 to 24.7 ms. Caching the row index costs memory while browsing.
In two profiled openings, JavaScript heap growth at the first displayed
graph fell from 383 to 191 MiB. After forced collection the graph retained
110 MiB of heap and 55 MiB of buffers, up from 106 and 38 MiB.

On Million paths, adding a violin took a median 27 ms to respond and 467 ms
through the final dots. The longest observed main-thread pause was 116 ms
opening the duration chart. This excludes the harness constructing a
75-column layout. A well-timed response to a gesture can still be followed
by a missed frame during a calculation or garbage collection.

Two separate memory checks on that fixture used forced garbage collection
before and after each action. They measure Chromium's JavaScript heap and
backing stores, which exclude other browser memory.

* After the same global rename in both datasets, enabling **Only shared
  paths** took 27 ms to respond and 3.05 s to finish in the timing runs.
  The filter still rebuilds measurements. Reusing the proven name mapping
  reduced the extra retained heap from 334 to 5 MiB. Backing storage grew
  by 4 MiB in both cases. Five successive toggles stayed within 1 MiB
  when comparing visits to the same state.
* Opening the two duration charts builds a cached breakdown. Compact
  parent and sibling indices reduced the extra heap from 93 to 34 MiB.
  Backing storage rose from 49 to 61 MiB. Both versions produced identical
  SVG in a replay before the change to inherited branch colors.

### Switching between separate and combined duration charts

The chart reads one unit at a time from the two visible sides. It keeps
phase totals for each of the 64 duration bins on each side. Switching
to **Together** combines those totals and the sample counts before
regrouping sparse bins. A gap of at least two empty bins keeps a distant
outlier separate. Each unit has the same weight. Extra recordings appear
as histogram outlines and do not enter the phase calculation. Resizing can
change the number of labels without reading any trace rows. When
considering a wide branch for a label the viewer retains child IDs and
scores. Only displayed bands need complete tooltip details.

Use the same fixtures, browser and viewport as above. Each run opens
the chart once and changes the display six times. The benchmark checks
the number of plots, visible labels, range selection and clearing.

```sh
python3 tests/workload_bench.py out-million-paths/index.html \
  --runs 3 --steps 4 --edits 1 --query ParseDeclaration --duration-cycles 3 \
  --output out-million-paths/duration.json
python3 tools/check_workload.py out-million-paths/duration.json
```

Median completion times in milliseconds include the chart redraw.
Each cell compares `951cc60` with the version that caches duration bins.
There were three openings and nine switches in each direction per fixture.

| Fixture | Open | Together | Separate |
| --- | ---: | ---: | ---: |
| Units | 99 → 63 | 24 → 24 | 25 → 24 |
| Paths | 283 → 185 | 209 → 138 | 170 → 104 |
| Million paths | 478 → 463 | 249 → 195 | 317 → 244 |

On Million paths, the first response to **Separate** took 27 ms at the
median. The p95 through the full redraw fell from 364 to 267 ms.

In a separate memory check with forced garbage collection, the median
extra JavaScript heap after opening the chart on Million paths fell from
33.7 to 8.0 MiB. Backing storage rose from 52.8 to 58.2 MiB. On Paths the
heap grew by 7.5 MiB, down from 38.4 MiB. On Units it grew by 1.2 MiB,
down from 19.5 MiB. All five synthetic fixtures rendered identical SVG
before and after this change in both display modes.

### Switching violin displays

One cycle visits the five displays in **Phases → Violins → …**. Each click
changes the geometry for the same observations. Split pools recordings by
side. Pooled draws one density across both sides. Extra recordings keep
separate lanes throughout. These two fixtures exercise the main sides.

Run the commands below after building [Units](#reproduce-the-large-report-measurements)
and [Million paths](#shared-search-and-toolbar) with the viewer under test.

```sh
python3 tests/workload_bench.py out-units/index.html --runs 3 --steps 12 --edits 1 \
  --extended --stress --query ParseDeclaration --find Parse --renderer canvas \
  --display-cycles 1 --duration-cycles 1 --output out-units/displays.json
python3 tests/workload_bench.py out-million-paths/index.html --runs 3 --steps 12 --edits 3 \
  --extended --stress --query ParseDeclaration --query Allocate --query 'Function 304' \
  --group a --find Function --renderer canvas --display-cycles 1 --duration-cycles 1 \
  --output out-million-paths/displays.json
python3 tools/check_workload.py out-units/displays.json
python3 tools/check_workload.py out-million-paths/displays.json
```

Each fixture opened in three fresh Chromium 147.0.7727.15 sessions with
Canvas 2D at 1500 × 900. Times are milliseconds. Selection, scrolling,
zooming and first response include two animation frames. Completion waits
for the new dots or chart. Timing a display change starts at the menu click.
For actions with three samples the p95 is the slowest run.

| Action | Samples | Units median | Units p95 | Million paths median | Million paths p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Open report | 3 | 3,162.5 | 3,193.5 | 5,440.5 | 5,468.1 |
| Select dot | 36 | 14.3 | 14.7 | 14.2 | 14.5 |
| Scroll wide layout | 72 | 24 | 37.4 | 25.4 | 34.8 |
| Zoom phases | 36 | 27.5 | 33 | 23.1 | 33.5 |
| Zoom timeline | 36 | 29.5 | 33.8 | 30.8 | 40.9 |
| Change display, first response | 15 | 19.8 | 20.1 | 19.3 | 70 |
| Change display, complete | 15 | 76 | 183.1 | 131.7 | 288.9 |
| Add violin | 3 / 9 | 341.4 | 346.4 | 467.3 | 608 |
| Open duration chart | 3 | 61.7 | 65.6 | 556.2 | 564.9 |
| Combine charts | 3 | 24.3 | 24.4 | 260.2 | 319.8 |
| Separate charts | 3 | 24.3 | 24.3 | 311.4 | 357.9 |
| Open Setup | 3 | 43.1 | 43.9 | 1,058.8 | 1,074.4 |
| Apply path filter | 3 | 932 | 945.4 | 3,059.3 | 3,101.4 |

The two fixtures have similar unit counts. Their path counts differ
from 509 to 1,142,427. Selection and scrolling have similar costs on both.
First visits to Setup and filters across paths take longer on Million paths.
These are local synthetic timings. Neither fixture predicts the cost of
every recording with the same span count.

### Shared search and toolbar

The Million paths fixture has 16,600,367 spans, 51,200 units and 1,142,427 distinct paths. Try a broad search that matches over a million paths. Regenerate the fixture after editing the viewer because each report embeds its own copy.

```sh
python3 tests/large_report.py out-million-paths --stacks 56000 --units 51200
python3 tests/workload_bench.py out-million-paths/index.html --runs 3 --steps 10 --edits 3 \
  --extended --stress --query ParseDeclaration --query Allocate --query 'Function 304' \
  --group a --find Function --renderer canvas --output out-million-paths/search.json
python3 tools/check_workload.py out-million-paths/search.json
```

Three fresh Chromium 147.0.7727.15 runs at 1500 × 900, 1×, with the 2D renderer gave the following times in milliseconds. Each search begins after the view opens. The last column is the worst frame gap across all three searches in that view.

| Search | Median first response | Median through count | Largest frame gap |
| --- | ---: | ---: | ---: |
| Phases | 33.9 | 33.9 | 23.4 |
| Phase table | 12.0 | 12.0 | 8.3 |
| Timeline | 41.5 | 376.5 | 38.9 |
| Waterfall | 9.3 | 385.4 | 20.1 |
| Flame graph | 22.3 | 155.9 | 19.6 |
| Spans list | 12.9 | 12.9 | 12.0 |
| Spans tree | 14.2 | 166.0 | 16.7 |
| Setup | 8.9 | 201.6 | 19.7 |

Timeline and Waterfall count recorded occurrences. They store counts for blocks of up to 4,096 calls and revisit one block to jump to a match. The Spans tree holds compact row IDs and flags, then builds cells for the visible rows. The phase table reuses statistics when the query changes. The first visit to that table took a median 309 ms through all measurements.

In the same runs, opening the report took a median 5.71 s. The p95 times for selecting a dot, scrolling Spans, scrolling Setup and zooming Timeline were 14.4, 26.8, 30.4 and 37.7 ms. Adding a violin took a median 27 ms to respond and 617 ms to finish drawing.

**Only shared paths** rebuilds the index and measurements. The median response took 27 ms and completion took 4.16 s. Individual long tasks reached 260 ms during the filter, 113 ms during Timeline zoom and 99 ms when opening the profile. A separate instrumented replay caught a 203 ms pause while indexing paths, including 191 ms of Chromium garbage collection. These pauses remain a limit on consistent frame times with large reports.

### Shared Setup tree

This earlier baseline predates the shared toolbar. It used three fresh Chromium 147.0.7727.15 runs per fixture at 1500 × 900, 1×, with the 2D renderer. Use the extended stress command above for Repeat. For [Million paths](#beyond-ten-million-spans) use the Stacks queries and group. Both use 12 steps and three violin additions per run. Times are milliseconds. p95 for a three-sample action is its slowest run.

| Action | Repeat median | Repeat p95 | Million paths median | Million paths p95 |
| --- | ---: | ---: | ---: | ---: |
| Open report | 2,552.9 | 2,577.3 | 5,507.1 | 5,513.2 |
| Select dot | 14.3 | 14.7 | 14.4 | 14.7 |
| Zoom Timeline or Samples | 27.4 | 42.8 | 30.5 | 37.4 |
| Zoom comparison | 22.7 | 23.3 | 23.1 | 31.2 |
| Add violin through dots | 135.6 | 222.2 | 508.7 | 624.3 |
| Open Setup through first tree | 24.0 | 31.5 | 1,084.6 | 1,110.2 |
| Expand all | 24.2 | 24.2 | 26.0 | 31.3 |
| Select path | 16.2 | 16.3 | 16.0 | 16.3 |
| Scroll paths | 29.9 | 31.0 | 28.7 | 30.5 |
| Rename through measurements | 445.2 | 447.1 | 1,342.6 | 1,375.4 |
| Filter through measurements | 1,159.0 | 1,191.5 | 3,624.1 | 3,715.7 |

The first visit builds a tree of distinct paths across recordings. A fold or search reuses it. The DOM holds a window of rows and columns. A rename or filter can require rebuilding the call index, including measurements hidden from the current view. These completion times include the 160 ms delay that combines rapid edits. On Million paths, the first responses to rename and filter took a median 27.4 and 26.4 ms.

One filter run on Million paths had a 168 ms main-thread task. A separate continuous-input run during development showed a 293 ms pause at that step. Two instrumented replays did not reproduce it. The medians describe these workloads and cannot guarantee a fixed frame time on every recording.

### Earlier viewer measurements

The historical measurements below used the previous Setup chart. The current driver times `openSetupFull` through the first shared tree, `showAllSetupPathsFull` through expansion, `scrollSetupPaths` for the virtualized rows, and `renameSetupFull` and `applyFilterFull` through the automatic measurement update. It no longer times a separate Apply button or zooming a second chart. Use the same driver and viewer revision for both sides of a repeatability check.

The repeated Clang benchmark opened 9.88 million spans in a median 2.57 seconds. Adding a violin took 135 ms including the new dots. Across the four extended workloads the highest p95 was 15.5 ms for dot selection and 44.4 ms for Timeline zoom. The first visit to Setup took longer as the number of distinct paths grew. Applying a matching filter can rebuild the entire index. See [response and completion](#response-and-completion) for both the initial response and the wait for the finished calculation.

The tables use viewer `c6e6a69` on a Mac with an Apple M3 Pro and 36 GiB of memory. Each of three runs launched a fresh headless Chromium 147.0.7727.15 with a 1500 × 900 viewport at 1×. The violin layer used the 2D canvas renderer. Opening runs from local navigation to a populated chart and two animation frames. It excludes browser launch and conversion.

`workload_bench.py` sends trusted browser input and checks that selection, scrolling, zooming and edits took effect. Timing starts at the event timestamp and ends at the second animation frame. This includes a paint opportunity. It excludes physical input, display latency and animation completion. Entries ending in `Full` also wait for pending work such as deferred dots, a cold profile, a duration breakdown or a Setup update, then allow another paint opportunity. Tables use these completion times where available. The JSON includes individual samples, long tasks and selected paths.

For the baseline comparison, use Repeat with the same labels and layout, omitting `--extended --stress --group Class`. The two builds chose different software renderers under the same Chromium defaults. Revision `ea60757` chose WebGL. The current viewer chose Canvas after checking for a slow WebGL context. Each view opening has three samples and each single add has nine. At either sample size the nearest-rank p95 equals the slowest sample.

**Selection accuracy matters here.** On the original viewer, 18 out of 36 clicks selected a different unit from the hovered dot. This happened with both renderer settings. A diagnostic copy of the driver at `0256d54` recorded the mismatches and reported failure at the end so we could time the remaining actions. The updated viewer passed all 36 clicks in each mode. The selection row times a response even when the original viewer chose the wrong unit. Both viewers used the same frame and completion criteria, starting layout and three added names.

A separate audit compared all 209,664 combinations of 9,984 units and 21 layout nodes in Repeat. Every measured duration and observation flag matched the original viewer.

The table compares the common actions through opening Setup. Only the new viewer has the path list used in the subsequent selection, Fit and zoom steps. The regression checker rejects a direct comparison of the two complete files because those action sets differ.

| Repeat, default renderer | Before median | After median | Before p95 | After p95 |
| --- | ---: | ---: | ---: | ---: |
| Open complete chart | 20.02 s | 2.57 s | 20.06 s | 2.58 s |
| Select dot | 14.9 ms | 14.3 ms | 61.7 ms | 15.0 ms |
| Zoom Phases | 81.5 ms | 23.4 ms | 154.6 ms | 33.6 ms |
| Pan Phases | 49.9 ms | 26.9 ms | 70.1 ms | 32.9 ms |
| Open picker | 751 ms | 24 ms | 774 ms | 43 ms |
| Search picker | 22 ms | 21 ms | 22 ms | 23 ms |
| Add one violin, including dots | 1,996 ms | 135 ms | 2,149 ms | 218 ms |
| Undo, including dots | 1,338 ms | 33 ms | 1,452 ms | 36 ms |
| Open Timeline | 24 ms | 31 ms | 24 ms | 32 ms |
| Zoom Timeline | 77.8 ms | 29.7 ms | 100.9 ms | 37.6 ms |
| Pan Timeline | 56.4 ms | 23.2 ms | 62.1 ms | 24.1 ms |
| Scroll waterfall | 23.3 ms | 23.4 ms | 23.8 ms | 23.7 ms |
| Open merged profile | 2,374 ms | 23 ms | 2,416 ms | 24 ms |
| Open Spans | 316 ms | 24 ms | 316 ms | 25 ms |
| Scroll Spans | 25.5 ms | 26.1 ms | 32.0 ms | 31.1 ms |
| Open Setup | 32 ms | 32 ms | 33 ms | 33 ms |

The first Setup preview on Repeat took a median 32 ms in both builds. The updated view also prepares the ranked path list. Opening Timeline took a median 31 ms, up from 24 ms. Picker search took 23 ms at p95, up from 22 ms. With only three openings per view, a single frame makes a visible difference to the results.

The driver also records animation frame gaps while the report opens. The largest observed gap across three runs fell from 2,936.6 ms to 28.0 ms. A frame can run without changing the displayed progress. This measure helps spot blocked rendering during startup.

With `--renderer canvas` on both builds, the median opening time went from 19.39 s to 2.62 s. Median phase zoom went from 151 to 24 ms and adding one violin went from 2,082 to 142 ms.

### How the workload changes the result

Times below are milliseconds from the extended runs. These include group edits, a what-if change and a duration filter before opening Timeline. On Repeat, opening Timeline after that sequence took a median 133 ms compared with 31 ms in the shorter replay above.

Each gesture p95 covers 36 inputs, or 72 for wide scrolling. Each single add and undo statistic covers nine edits, three different selectors per run. Each first opening, group edit or rule change has three samples. Use medians for these infrequent actions.

The group test clicks the top-level add control, searches, checks all matches, adds the group, scrolls to the last column and back if necessary, then undoes the edit. The driver switches to Tree to test named selections and verifies that undo restores the original preset. Repeat and Units added three selectors each, which fit the viewport. Paths added 1,130 selectors and reached 1,154 columns, spanning 54,089 pixels of scrolling. On Stacks, 40,266 checked paths collapsed into 43 selectors because equal names shared a destination. That chart displayed 1,104,065 dots. A dash means the chart fit without scrolling.

| Gesture p95, ms | Repeat | Paths | Units | Stacks |
| --- | ---: | ---: | ---: | ---: |
| Select dot | 15.3 | 15.2 | 15.2 | 15.5 |
| Zoom Phases | 33.4 | 34.3 | 33.7 | 34.4 |
| Pan Phases | 32.3 | 32.7 | 31.8 | 32.8 |
| Scroll picker tree | 31.1 | 31.7 | 31.1 | 32.5 |
| Zoom picker graph | 24.5 | 24.0 | 24.0 | 24.0 |
| Scroll new group | — | 34.0 | — | 39.7 |
| Zoom Timeline | 38.2 | 37.5 | 34.8 | 44.4 |
| Pan Timeline | 24.2 | 27.6 | 29.8 | 24.2 |
| Scroll waterfall | 23.8 | 24.0 | 23.9 | 23.8 |
| Zoom comparison | 24.2 | 24.2 | 24.5 | 25.1 |
| Pan comparison | 24.2 | 23.9 | 24.1 | 25.1 |
| Scroll Spans | 26.8 | 27.3 | 31.1 | 27.4 |
| Zoom Setup | 24.2 | 24.0 | 24.0 | 24.0 |
| Scroll Setup paths | 31.2 | 31.0 | 31.2 | 31.4 |
| Scroll 77 columns horizontally | 34.5 | 34.5 | 33.7 | 37.6 |

| Action median, ms | Repeat | Paths | Units | Stacks |
| --- | ---: | ---: | ---: | ---: |
| Open complete chart | 2,586 | 3,150 | 3,210 | 3,047 |
| Open picker | 25 | 42 | 32 | 66 |
| Search picker | 21 | 60 | 22 | 27 |
| Search for `a` | 22 | 170 | 31 | 147 |
| Open picker graph | 24 | 265 | 24 | 280 |
| Add one violin, including dots | 141 | 208 | 244 | 316 |
| Undo, including dots | 33 | 30 | 89 | 95 |
| Check all matches | 16 | 16 | 16 | 15 |
| Group checked paths | 157 | 540 | 283 | 702 |
| Undo group | 31 | 113 | 88 | 106 |
| Change a what-if factor | 39 | 71 | 114 | 126 |
| Open duration breakdown | 42 | 287 | 116 | 219 |
| Open Timeline | 133 | 158 | 100 | 68 |
| Fold a branch | 16 | 16 | 16 | 16 |
| Fold one level | 17 | 17 | 42 | 27 |
| Filter by duration | 116 | 113 | 263 | 126 |
| Open merged profile | 24 | 607 | 42 | 663 |
| Color through the stack | 24 | 66 | 24 | 35 |
| Open comparison | 24 | 292 | 41 | 236 |
| Open Spans | 24 | 468 | 31 | 211 |
| Open Setup through preview | 33 | 764 | 55 | 635 |
| Preview a rename | 24 | 518 | 24 | 326 |
| Apply rename | 274 | 412 | 391 | 406 |
| Apply matched-path filter | 1,195 | 1,754 | 1,452 | 1,602 |

The slowest single add in each fixture took 227, 295, 383 and 374 ms respectively. The 2× Units run exercised 611,710 visible dots after the filter and bulk edit. Over 144 horizontal wheel events the median was 31.5 ms, p95 was 43.5 ms and the maximum was 47.3 ms. Adding a violin took a median 501 ms there. That run adds only the first selector, so repeated edits and density both differ from the 1× table.

### Response and completion

The next table stops at the second animation frame for the same events. A first response can show progress while work continues. On Paths, for example, the initial Setup response took 17 ms. The graph and list were ready after 764 ms. Applying the matched-path filter can require rebuilding the entire trace index. The editor keeps the old measurements available until the new recording is complete.

| Response median, ms | Repeat | Paths | Units | Stacks |
| --- | ---: | ---: | ---: | ---: |
| Add a violin | 26 | 27 | 26 | 27 |
| Group checked paths | 28 | 29 | 27 | 27 |
| Open Timeline | 21 | 20 | 45 | 59 |
| Open merged profile | 17 | 27 | 28 | 27 |
| Open comparison | 16 | 26 | 26 | 26 |
| Open Spans | 16 | 21 | 29 | 29 |
| Open Setup | 25 | 17 | 20 | 17 |
| Preview a rename | 16 | 16 | 16 | 29 |
| Apply matched-path filter | 20 | 24 | 21 | 24 |

The number of distinct paths affects the first visit to a profile, the picker or Setup. Unit count and display density affect the time to redraw dots. Across the four extended workloads at 1×, the longest main-thread task Chromium reported during an interactive action was 63 ms.

Preparing the 77-column scrolling fixture took up to 981 ms in one task. That scripted step clears the preset, enumerates every projection and adds 75 names synchronously through the model API. The interactive group operation is timed separately above.

On Repeat, after garbage collection following first paint, Chromium reported 544 MiB of used JavaScript heap and 1,183 MiB of backing storage at the baseline. The new build reported 170 and 627 MiB. On Stacks those counters reached 689 and 785 MiB after the extended workload. `Runtime.getHeapUsage` reports these separately. They do not measure total process or GPU memory.

### Sustained input

`--continuous` sends 24 wheel inputs per burst with no explicit paint wait between events. Chromium can coalesce them. The driver records the time between animation frames with a change in the relevant scroll position or zoom window. A gap measures how often the picture changes. The single-input results above measure how long an individual event takes to reach the second frame.

| Frame gap p95, ms | Repeat | Paths | Units | Stacks | Repeat ×30 | Million paths |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Zoom Phases | 21.5 | 21.7 | 25.1 | 22.9 | 21.2 | 24.8 |
| Pan Phases | 17.0 | 17.2 | 17.1 | 24.7 | 17.0 | 17.0 |
| Scroll new group | — | 25.0 | — | 25.9 | — | 27.0 |
| Scroll 77 columns | 24.9 | 25.2 | 25.2 | 25.0 | 25.3 | 25.0 |
| Scroll picker tree | 25.8 | 25.6 | 25.6 | 25.7 | 25.7 | 26.0 |
| Zoom picker graph | 17.3 | 17.8 | 17.3 | 19.1 | 17.5 | 19.9 |
| Zoom Timeline | 25.1 | 25.2 | 25.1 | 17.3 | 25.0 | 24.9 |
| Pan Timeline | 17.7 | 17.6 | 17.7 | 17.0 | 17.8 | 17.5 |
| Scroll waterfall | 17.5 | 17.6 | 16.9 | 17.1 | 17.3 | 17.2 |
| Zoom comparison | 17.6 | 17.6 | 17.4 | 17.4 | 17.7 | 17.9 |
| Pan comparison | 17.7 | 17.6 | 17.0 | 17.5 | 17.6 | 17.0 |
| Scroll Spans | 17.6 | 17.1 | 17.4 | 17.1 | 17.2 | 17.6 |
| Zoom Setup | 17.3 | 17.8 | 17.1 | 18.5 | 17.5 | 18.5 |
| Scroll Setup paths | 25.3 | 25.2 | 25.4 | 25.2 | 25.2 | 25.1 |

The separate round-trip test changes zoom by larger increments. It dispatches 18 synthetic Ctrl-wheel events in and 18 out, one per animation frame, on three runs per view and renderer. These values measure dispatch to the next frame, 108 samples per cell. The earlier revision is `1574116`, which already includes most indexing changes. SwiftShader stresses software graphics. These numbers cannot predict hardware GPU performance.

| Round trip, ms | Earlier p95 | Current p95 | Earlier max | Current max |
| --- | ---: | ---: | ---: | ---: |
| Timeline on Repeat · defaults | 19.1 | 14.0 | 28.3 | 21.3 |
| Timeline on Repeat · SwiftShader | 134.4 | 14.4 | 473.5 | 22.9 |
| Merged profile on Stacks · defaults | 13.5 | 14.9 | 21.4 | 22.1 |
| Merged profile on Stacks · SwiftShader | 470.5 | 13.9 | 480.4 | 16.2 |

### Beyond ten million spans

Use the extended workload with `--stress` and the respective Repeat and Stacks queries and groups. For the last two columns in the frame-gap table, repeat the `--continuous` command with the same groups and only the `ParseDeclaration` query. Repeat ×30 contains 24,710,730 spans across 24,960 units with 884 paths. Million paths contains 16,600,367 spans across 51,200 units with 1,142,427 distinct paths.

```sh
python3 tests/large_report.py out-repeat-30 --copies 30
python3 tests/large_report.py out-million-paths --stacks 56000 --units 51200
```

| Action, ms | Repeat ×30 median | Repeat ×30 p95 | Million paths median | Million paths p95 |
| --- | ---: | ---: | ---: | ---: |
| Open complete chart | 6,246 | 6,437 | 5,801 | 6,126 |
| Open picker | 24 | 97 | 107 | 458 |
| Add one violin | 317 | 512 | 524 | 660 |
| Group checked paths | 350 | 358 | 1,332 | 1,424 |
| Open merged profile | 29 | 30 | 1,366 | 1,542 |
| Open comparison | 24 | 25 | 619 | 674 |
| Open Setup | 41 | 41 | 1,488 | 1,544 |
| Preview a rename | 26 | 26 | 668 | 691 |
| Apply rename | 691 | 691 | 863 | 1,029 |
| Apply matched-path filter | 2,968 | 3,003 | 3,080 | 3,098 |
| Select dot | 14.8 | 15.4 | 14.8 | 15.2 |
| Scroll picker tree | 30.5 | 31.7 | 31.0 | 31.9 |
| Zoom picker graph | 23.5 | 25.5 | 23.7 | 25.5 |
| Zoom Phases | 23.6 | 34.1 | 23.5 | 34.2 |
| Pan Phases | 26.2 | 31.8 | 28.1 | 31.9 |
| Zoom Timeline | 24.2 | 34.1 | 30.5 | 39.8 |
| Pan Timeline | 23.1 | 25.0 | 23.4 | 30.1 |
| Scroll waterfall | 23.4 | 24.6 | 23.4 | 23.9 |
| Zoom comparison | 23.7 | 24.0 | 24.1 | 33.6 |
| Pan comparison | 23.4 | 25.2 | 23.5 | 24.2 |
| Scroll Spans | 25.8 | 26.9 | 26.5 | 27.8 |
| Zoom Setup | 23.6 | 24.2 | 23.6 | 25.2 |
| Scroll Setup paths | 30.7 | 31.9 | 30.7 | 31.1 |

The grouping action checked 6 paths in Repeat ×30. In Million paths it checked 75,114 paths that resolved to 43 selectors. At the end of the extended workload, Repeat ×30 used 863 MiB of JavaScript heap and 1,766 MiB of backing storage. Million paths used 1,192 MiB and 1,297 MiB respectively.

On Million paths, the new group displayed 1,825,708 dots. Applying the matched-path filter gave an initial response in a median 31 ms. Completing the update took 3.08 seconds.

While scrolling through the picker, an earlier version (`7206aa4`) restarted a costly preview as the same span crossed successive rows. Retaining completed timings and deferring new calculations during scrolling reduced the p95 gap between visible updates from 54.8 to 26.0 ms on this recording.

The three ordinary Million paths runs had no main-thread task reaching 50 ms during the filter update. Five extra runs with Chromium garbage collection tracing exposed occasional pauses. Four filter updates contained tasks lasting 55, 59, 66 and 177 ms. Major collections overlapped 51, 55, 58 and 166 ms of those tasks respectively. On the earlier viewer (`7206aa4`), three of five traced updates had tasks lasting 201–238 ms, including 197–211 ms of major collection.

Tracing affects timing. These small samples show how a pause can arise even when the viewer yields between batches. They cannot establish its frequency. The longest interactive task in the three standard Million paths replays lasted 82 ms while adding a violin. This excludes the scripted 77-column fixture. See [capacity planning](#capacity-planning).

### Fifty million spans

The 515 MiB portable fixture repeats the Clang example 61 times. Its
50,245,151 spans cover 50,752 units but only 884 distinct paths. Use
Million paths as well to exercise the costs of many different names.

```sh
python3 tests/large_report.py out-fifty --copies 61
python3 tests/workload_bench.py out-fifty/index.html --runs 3 --steps 12 \
  --extended --stress --find Parse --group Class --duration-cycles 2 --display-cycles 1 \
  --edits 3 --query ParseDeclaration --query ParseClass --query OptFunction \
  --output out-fifty/actions.json
python3 tests/workload_bench.py out-fifty/index.html --runs 3 --steps 24 \
  --extended --stress --find Parse --group Class --continuous --edits 1 \
  --query ParseDeclaration --output out-fifty/continuous.json
```

Chromium 147.0.7727.15 used Canvas 2D. Each discrete action starts at
the input event. Completion includes the asynchronous work for that view.
With three observations p95 is the slowest run.

| Action | Samples | Median ms | p95 ms |
| --- | ---: | ---: | ---: |
| Open the complete page | 3 | 12,520 | 12,568 |
| Select a dot | 36 | 14.3 | 14.7 |
| Zoom violins | 36 | 23.4 | 33.0 |
| Switch violin display, complete | 36 | 156 | 454 |
| Open the flame picker, complete | 9 | 32.3 | 62.7 |
| Add a violin, first response | 9 | 26.9 | 28.5 |
| Add a violin, complete | 9 | 614 | 956 |
| Apply a duration range, complete | 3 | 448 | 456 |
| Zoom Timeline | 36 | 33.0 | 42.9 |
| Scroll Waterfall | 36 | 22.4 | 22.9 |
| Collapse one level | 3 | 16.2 | 17.3 |
| Scroll Spans | 36 | 25.5 | 31.1 |
| Open Setup, complete | 3 | 40.7 | 44.8 |
| Apply Setup rename, complete | 3 | 1,536 | 1,538 |
| Restrict a dataset to chosen paths, complete | 3 | 4,234 | 4,427 |
| Scroll 77 columns | 72 | 25.0 | 34.7 |

With continuous wheel input the p95 gap between frames that moved was
16.9 ms for Setup and Waterfall, 24.4 ms for Spans and 25.1 ms
across the 754,692 dots in the wide layout. The corresponding gaps while
zooming were 21.8 ms for violins and 32.6 ms for Timeline.

The Waterfall now counts rows by depth only for trees that may lose
rows at the selected level. The first collapse previously took 66.4 ms
at the median on `0fc5c50`. The only observed tasks over 50 ms during
the interactive replay followed the scripted construction of the wide
layout. This setup step calls the synchronous model API directly and
took up to 1.83 s.

After garbage collection the open report retained 851 MiB on the
JavaScript heap and 3,149 MiB in backing storage. With the wide layout
at the end of the run those values were about 885 and 3,197 MiB.
These counters omit browser and GPU overhead.

After a shared rename, Setup can reuse the original rows of unaffected
recordings even when the filter specifies individual paths. Reuse requires
every segment of the accepted path to match the shared rename. Before
this check the same filter took a median 5.10 s and retained 1,444 MiB
of JavaScript heap at the end of the run.

### Repeated edits

Each session adds the same violin 60 times with a real picker click and undoes it after every add. Each Undo must restore the starting layout exactly. These are consecutive edits in one browser per fixture, so the first ten include initial cache construction.

```sh
python3 tests/workload_bench.py out-units/index.html --runs 1 --steps 12 --edits 60 \
  --repeat-path --query ParseDeclaration --output out-units/repeated.json
python3 tests/workload_bench.py out-million-paths/index.html --runs 1 --steps 12 --edits 60 \
  --repeat-path --query ParseDeclaration --output out-million-paths/repeated.json
python3 tests/workload_bench.py out-million-paths/index.html --runs 1 --steps 12 --edits 60 \
  --query ParseDeclaration --query Allocate --query 'Function 304' --memory-every 10 \
  --output out-million-paths/memory.json
python3 tools/check_workload.py out-million-paths/memory.json
```

| Action, ms | First 10 median | Last 10 median | All 60 p95 | Maximum |
| --- | ---: | ---: | ---: | ---: |
| Units · Add | 99.2 | 98.5 | 106.0 | 382.4 |
| Units · Undo | 92.9 | 92.0 | 98.4 | 101.8 |
| Million paths · Add | 157.5 | 157.5 | 161.4 | 517.2 |
| Million paths · Undo | 148.6 | 147.6 | 150.6 | 153.0 |

In a separate session on Million paths, the driver cycled the three Stacks searches and sampled memory after explicit garbage collection. Edits 30 and 60 ended on the same path. JavaScript heap use at these checkpoints was 538.1 and 538.2 MiB. Both had 1,318.5 MiB of backing storage and 2,245 DOM nodes. Forced collections affect timing. The table excludes this session and the checker keeps these runs separate.

### Reapplying Setup filters

Use a report with at least two recordings and no path filters applied. Start with the small Clang example to check the workflow before using the larger fixtures.

```sh
python3 tests/filter_cycles.py docs/clang.html --cycles 2
python3 tests/filter_cycles.py out-paths/index.html --cycles 5 --output out-paths/filters.json
python3 tests/filter_cycles.py out-million-paths/index.html --cycles 6 --output out-million-paths/filters.json
```

The check toggles **Only shared paths** for the first available recording and waits for the measurements. It keeps the first filtered and unfiltered snapshots. Each later visit to either state must reproduce its layout and every unit’s phase durations and observation flags exactly. A cycle turns the filter on and then off.

With the shared tree, three cycles on Million paths reproduced all 5,376,000 unit and phase results. The filter reduced 1,142,427 paths to 1,140,943. After the first and third return to the unfiltered report, Chromium reported 702.3 and 702.4 MiB of used heap. Both checkpoints had 1,164.1 MiB of backing storage and 2,433 DOM nodes. The two comparison snapshots stayed in the page for this check.

## Bulk actions

`performance_check.py --stress` uses a separate 1600 × 1050 Chromium session with SwiftShader launch flags. It calls the model directly for many actions, waits two animation frames and records synchronous model time separately. The all-name API enumerates every possible candidate. The interactive picker asks only for the rows it displays. Creating 75 names here adds a single group of independent projections in one edit.

| Fixture | All names under unit | All names under group | Add 75 | Expand 75 | Move | Reorder |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Repeat | 22 | 16 | 418 | 199 | 74 | 26 |
| Paths | 810 | 925 | 513 | 116 | 126 | 26 |
| Units | 28 | 16 | 521 | 200 | 100 | 440 |
| Stacks | 1,198 | 1,176 | 303 | 58 | 293 | 43 |

Times are milliseconds from one run per fixture. Each suite passed the existing 2,000 ms action limit. The largest measured drag handler took 6.5 ms against a 50 ms limit. Neither limit covers initial load. The interactive workload measures deferred dot drawing more strictly than this suite.

## Conversion and memory limits

The converter batches 50,000 normalized spans. Each temporary store spills to disk after 8 MiB. The writer groups up to 200 complete units, targeting 8 MiB of packed input before name interning. One unit can exceed this target. It streams large trees to disk in batches. The converter keeps trace offsets and unit summaries, and can still require memory proportional to one complete trace. A single JSON document has to fit in memory. JSON Lines permits incremental reading. Temporary disk usage grows with the input.

These are individual measurements on the same Mac, including HTML generation for the conversion rows. Peak resident memory is for the Python child process. The JSON Lines and packaging baselines use `ea60757`. The perf baselines already include the first compact stack converter. Their changes measure the later batching, clock storage and writer changes. Before and after produced the same unit metadata and ordered calls after allowing for the generation time, chunk boundaries and JSON key order.

| Operation | Before | After | Peak MiB before | Peak MiB after |
| --- | ---: | ---: | ---: | ---: |
| 20,000 JSON Lines requests, 391,913 spans | 13.67 s | 5.31 s | 619 | 130 |
| 32,000 threads, 10,112,000 spans | 76.29 s | 34.92 s | 293 | 279 |
| One thread, 10,005,336 spans | 83.22 s | 34.24 s | 4,900 | 455 |
| Repackage Repeat from split data | 10.1 s | 12.1 s | 1,146 | 272 |

Refreshing from an existing directory took about two seconds longer in this run. The writer validates each part and keeps one compressed chunk in memory at a time. The packaged HTML was byte-identical to the report used for the Repeat benchmark.

Use the platform’s peak RSS measurement around the converter and packaging commands. The two perf inputs each have 448,000 samples and take about 381 MiB of disk space. The 32,000-thread test deliberately opens a preset with missing selectors to exercise recovery. The single-thread test starts with no preset.

```sh
python3 tests/synth.py out-repeat/requests.jsonl --traces 20000
python3 violinoscope.py out-repeat/requests.jsonl -o out-requests
python3 tools/write_page.py out-repeat --output out-repeat/refreshed.html
python3 tests/perf_script.py many.perf.txt --threads 32000 --samples 14
python3 tests/perf_script.py one.perf.txt --threads 1 --samples 448000
python3 violinoscope.py many.perf.txt --unit 'Sampled CPU' \
  --layout examples/clang/cpu.layout.json -o out-many
python3 violinoscope.py one.perf.txt --unit 'Sampled CPU' -o out-one
python3 tests/workload_bench.py out-many/index.html --runs 3 --steps 12 --edits 2 \
  --suggest --query 'work 1::' --query 'work 0::' --output out-many/interactive.json
python3 tests/workload_bench.py out-one/index.html --runs 3 --steps 12 --edits 2 \
  --suggest --query 'work 1::' --query 'work 0::' --extended --output out-one/interactive.json
```

When the browser supports workers, the single-file viewer starts one for reports with eight or more parts or a part with at least 4 MiB of Base64 text. It can decode one part ahead of indexing. A blocked worker falls back to local decoding on the main thread.

### Exploring sampled CPU reports

The single-thread run adds `--extended` to exercise selecting a call and zooming within the selection. Both reports record 63,048 distinct paths. On the 32,000-thread fixture the driver verified 21 dot selections across three runs. With one thread there is only one possible unit selection per run.

| Action median, ms | 32,000 threads | One thread |
| --- | ---: | ---: |
| Open complete report | 2,505 | 2,417 |
| Suggest layout | 262 | 57 |
| Add one violin | 145 | 32 |
| Open Timeline | 41 | 154 |
| Open merged profile | 151 | 78 |
| Open Setup | 137 | 77 |

| Gesture p95, ms | 32,000 threads | One thread |
| --- | ---: | ---: |
| Select a dot | 15.0 | 14.1 |
| Zoom Phases | 32.1 | 32.6 |
| Pan Phases | 26.7 | 26.5 |
| Zoom Timeline | 32.5 | 38.5 |
| Pan Timeline | 31.8 | 24.0 |
| Scroll waterfall | 23.9 | 24.0 |
| Scroll Spans | 28.0 | 28.0 |

On the single thread, the median click on a Timeline call took 15.0 ms. Zooming the selected unit took 24.4 ms at p95. The first wheel event over the whole thread previously spent much of its time on hundreds of thousands of color transitions that projected onto the same pixels. Skipping those invisible transitions reduced zoom p95 from 59 ms at `137b96f` to 38.5 ms. Rendering comparisons covered 102 frames at 1×, 1.25× and 2× with the original thread and a version with an asynchronous branch. Every pixel matched.

The asynchronous version is an artificial stress test. Marking the first Backend call as a separate flow forced this entire unit through the more general interval sweep. Median opening time rose from 2.42 to 6.27 seconds. Opening Timeline took 522 ms in one run and 159 and 160 ms in the other two. Chromium reported no main-thread task of 50 ms or more during those openings. The perf importer does not produce those flow boundaries.

In a separate reload check, a saved move introduced an extra parent above Backend. The parent had exactly the same inclusive duration after reloading all 10,005,336 original calls. Batching that reconstruction reduced the initial Setup call from 609 ms to 16 ms and total preview time from 940 ms to 516 ms in one before-and-after run.

### Capacity planning

To reduce the browser’s memory use, narrow the input recording before conversion. A split report stores calls in separate files, but the viewer still indexes them all. For a large comparison, start with a small set of phases. Add columns where the distributions differ. Open Setup when a name or caller changed between recordings.

The browser retains original calls for navigation. Memory grows with spans, unique paths, concurrent calls, cached views and measured columns. Original and projected data can coexist while Setup prepares a change. These measurements do not establish a maximum report size or guarantee a frame rate on other hardware. Test real recordings on target devices, including a hardware GPU and a lower-memory machine, before setting a capacity target.
