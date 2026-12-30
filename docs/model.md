# Time and layouts

Each occurrence of the chosen `--unit` span is one measurement, even when units overlap. Its label comes from that span, its enclosing request, then its descendants. The root measures elapsed time. Perf imports instead measure sampled CPU time per thread. The Samples chart and waterfall concatenate units on a CPU-time axis in recorded order; they do not show wall-clock gaps, waits or concurrency.

## The tree

A normal violin selects **a recorded span name within its scope**. An explicit `sources` list can select alternate recorded names without changing its identity or display label. A group contains other nodes and has a small group mark. Both can have aliases; Made of shows the recorded name or the group's immediate members.

Higher selections take precedence over lower occurrences of the same name. Adding `malloc` beside `Compile` extracts malloc from Compile. Deleting that selection returns its time. Inside a group `{Compile, malloc}`, malloc selects only calls within that group's Compile domain. A root malloc selection shadows the inner one; deleting it makes the local selection count again.

Group domains belong to the preset. An unscoped group is a union of its members; an explicit `scope` lists the members that establish its domain. Loading another recording never re-infers that list. A structural editing action (grouping, adding/removing a member, changing parent) captures the broader members once using the current recording's name ancestry; recursive names form one component. Export retains that choice. Removing the last declared base leaves a union of the remaining members. Presentation-only edits never recapture scope.

Allocation follows actual call occurrences, including recursion. For `A[0,100] → B[20,80] → A[40,60]`, an A→B layout gives A100, B40 and Rest of A60. Recursive re-entry belongs to the upper A. A further A selected beneath B remains visible at zero.

Sibling allocations are disjoint. Parents contain their children's allocations plus their own remainder; groups are the union of their members. For truly overlapping calls, the deepest selected occurrence wins, then latest start, earliest end and binary call-path order break ties. This is deterministic attribution, not a critical-path calculation. Unselected instrumentation cannot steal time from a selection.

Each top-level projection is an independent analysis with the same rules and no visible unit root. Copies contain the configured subtree, evaluated afresh in their destination. Grouping projections combines them into one analysis. No projection changes the main tree.

## Editing

| Action | Result |
| --- | --- |
| + → Tree or Flame graph | Check individual recorded paths. **Add** puts each one under its nearest checked caller or under the current phase. Equal names at the same destination share a selector. |
| + → Hidden | Reveal existing hidden nodes or Rest. |
| Triangle | Open or close the display; measurements stay fixed. Recorded leaves have no triangle until children or Rest are configured. Rest is also available through + in a leaf's card. |
| Hide | Keep the node in the calculation and lift its children visually. Reveal it from + or the eye on its connection; one hidden parent returns immediately, several offer a searchable list. Its previous collapse state returns. |
| × on a span or closed group | Delete that subtree and its exploration. |
| × on an open group / Split up | Remove the wrapper, promote its base members, discard local refiners. An existing same-name destination source is kept; independent projection roots remain separate. |
| Drag onto a sibling's name | Group them. |
| Drag between columns or their slanted labels | Insert at the marked position and branch level. Start from a name or violin body. Within siblings this only reorders; changing parent recomputes scope. |
| Drag onto another parent's name or + | Move the subtree into that parent. Drop on the projection + to copy from the main tree. |
| Shift-select → Group | Lift selected branches to their common containing level and group them. Conflicting duplicate names are rejected. |
| Branch × | Delete all configured children, including hidden ones. |
| Layout's clear icon | Keep only the expanded unit root. |

Reordering, aliases, collapse and hiding do not change allocation. A highlighted ring around **+** indicates hidden contributors. Use **+ → Hidden** to see them. Zero-valued selections remain available to inspect or delete. Undo and redo follow the order of layout, what-if and path edits across all views. Deleted nodes cannot pass factors to newly created nodes. Switching layouts clears the previous layout's history. Path edits belong to the whole report and remain undoable.

**Rest of P** is P minus all configured children, including hidden ones. Every span node has one, initially hidden. It can only be hidden or revealed; groups have none. It never claims time or highlights +.

**Not covered by spans** measures the unit interval minus all proper descendant intervals, including independent work. It behaves like a name selector and does not change when the layout changes.

## Recorded and matched paths

The Timeline always shows the original calls, links and clocks. [Setup](reports.md#match-span-paths) can project exact paths into a shared hierarchy for the other views. A rule addresses a dataset and an original path, including the unit. It applies to every occurrence on that path, even outside the current duration range. Descendants inherit the translation unless they have an explicit rule. Missing parents are derived from child intervals. Skipping a call promotes its children and preserves independent flow boundaries.

An inferred parent contributes time and can match a phase. Only recorded calls count toward the number of runs. The phase card omits time per run when the total includes inferred intervals.

The editor previews a draft. Applying it prepares the new index and phase measurements before switching views to that recording. The phase definitions keep their selectors, so renaming the last occurrence of a selected span can leave a phase unavailable. Removing the rule restores the original path.

## Causal spans and what-if

Violinoscope treats ordinary parent/child spans as sequential calls. OpenTelemetry parentage alone does not guarantee that: applications with concurrency can supply these optional **custom attributes**, on spans and span links:

| Where | Attribute | Meaning |
| --- | --- | --- |
| Independently progressing child | `parent.relation=spawn` | The parent launches this work. Record dispatch through result availability. Descendants inherit its separate flow. |
| Link from an ordinary waiting span to each required result | `link.relation=depends_on` | All linked results must finish before this wait ends. Record the actual wait through resumption. |
| Link from a later span to a prerequisite | `link.relation=follows_from` | The prerequisite must finish before this span starts. Useful across flows; ordinary sequential calls need no links. |

The wait remains in its caller's flame chart and main-tree allocation. Spawned work appears on separate tracks and in Projections; it can still be critical. No recorded name is special-cased. Attribute names are configurable with `--parent-relation-attr` and `--link-relation-attr`.

The waterfall's **Critical path** toggle follows one longest recorded dependency chain across flows, marking exclusive intervals on open rows. It includes work launched before a wait and delay between readiness and resumption. Results are cached per trace. Tied paths can have more than one valid answer. Missing prerequisites, legacy waits, overlapping ordinary siblings and inconsistent clocks produce an estimate, identified in the tooltip; cycles produce no highlight. Highlighting uses measured timings, including when a what-if is active.

Older `span.flow=async` and `span.link.relation` recordings still import. An old async group linked to its child flows can count within the main phase, but does not identify the actual suspended interval. Jaeger's legacy `FOLLOWS_FROM` is retained as a contextual reference, not treated as a strict completion dependency.

What-if factors scale attributed main-flow intervals. Independent measurements remain unchanged, including inside mixed groups. Factors from independent analyses multiply where their eligible intervals intersect. Hidden factors still apply. This is an attribution-based estimate: it does not reschedule the causal graph or predict a change of critical path.

## Navigate the timeline and profiles

The flame chart, waterfall, callers, callees and table retain logical flow boundaries. Selecting a unit scrolls the waterfall to its calls. Zooming and selection keep the row list stable. Filtering datasets and folding branches change which rows appear. Open **Timeline options** to choose **Wall clock** or **By unit**. You can also set the initial order with `--timeline wall` or `--timeline unit`. Sampled CPU profiles use their own CPU-time axis.

The Flame graph tab contains Merged, Compare, and the Callers and Callees views for a selected name. Each bar uses the color of the visible phase that owns its call path. A span inherits its parent’s phase unless the layout assigns it another. The root of the main stack and spans without a visible owner use gray. Timing changes affect bar width. The tooltip shows measured time by phase. Overlapping children keep their fitted graph widths. All three profile graphs share click-to-select, double-click-to-zoom, pan, keyboard navigation and the minimap. The root bar identifies the focus; selecting a bar highlights it without changing that root. Click a Callers or Callees tab to focus the newly selected name. A selected query limits the graph to that query. Independent flows remain separate, on the same duration axis.

**Through the stack** uses one color for each phase interval across the stack. The Timeline uses recorded time. The merged graph packs children in graph order and distributes the remaining width by phase. A one-pixel separator sits on the shared edge of two adjacent slabs in the same row. The line does not extend into ancestor rows. The renderer omits the line if either slab is three CSS pixels wide or less.

## Authoring a layout

The picker starts at the recorded children of a span, or at the recorded base spans of a group. Each set of siblings is sorted by recorded time, heaviest first. With two filled sides the picker opens on **Left**. Select **Right** to browse its recorded paths. The sort gives equal weight to each query on the selected side. With one filled side the picker opens directly on that side. A tie uses the recorded name and call path. Search keeps the matching paths in this order.

Checking a path chooses where to put the new name selector. To keep two occurrences of the same name separate, check their callers as well. **All shown** includes matching paths outside the visible rows. Switching searches or sides preserves your choices. Use the × beside the selected count to clear them.

Adding several paths is one undoable edit. If two phases would claim the same span, **Find paths** shows where it occurs. Uncheck a path and retry. On large traces, **Cancel** or **Esc** stops a pending addition and keeps the checks in the picker. Closing the picker cancels the addition and clears the choices. The previous layout stays active until the new measurements are ready.

The selected side has two columns. Switching sides keeps the search, expanded paths, and checked selectors. Adding a selector updates the shared layout. **In parent** measures the time covered by this call path inside the selected parent's recorded intervals. Overlapping occurrences of the same path count once. **In violin** uses the current layout or previews the addition of one selector. It includes all paths that the selector matches after subtraction. The same name under two callers can have different values for **In parent** and the same value for **In violin**. **Added** marks an existing violin. **In layout** marks a span selected elsewhere when you can add a selector with a different scope. Hover or focus a row to highlight other matching paths and the phases affected by the edit. Selecting several names applies them together.

Both columns use the Phases unit and statistic. For a share of parent, the recorded value uses the parent's recorded time. The violin value uses its allocated parent time after the edit. Each mean or median share uses the denominator of its own observation. Total share divides the attributed time by the sum of all available positive denominators, including those for missing children.

On a large recording, you can check paths while their timings load. An ellipsis means the preview is still being calculated. A dash means the value is unavailable. An observed zero counts.

**Suggest layout** creates a separate preset. Each side contributes its mean share, the frequency of large shares, and peaks in the slowest tenth of units. A difference between the sides can also select a phase. The suggestion examines recorded children, passes through near-total wrappers when looking for a split, and limits the number of rows and depth. If many small siblings fall below the threshold, the suggestion can use up to three leading names from each side. Suggested IDs use recorded paths. Each saved preset keeps the choices made at creation.

## Automatic breakdown and saved layouts

The duration chart also explains unexpanded recorded steps. Chart width and height set the label budget. The chart divides the largest meaningful branches, using both mean and peak share across durations. Complete steps retain their names. Leftover time is combined once per colored branch, and remaining gray time goes into a single neutral band. When a branch has no other visible part, the band carries the branch name. Otherwise it reads **Rest of** that branch on hover. The color key applies to both plots. Sparse samples pool across at most one empty bin. Hover over a band to distinguish observations from interpolation.

The layout menu autosaves edits to the selected entry. Double-click or F2 renames it; drag its handle or use Alt+↑/↓ to reorder. Header icons copy/paste JSON; Shift-click uses files. The picture icon copies PNG including what-if labels; Shift-click downloads it. Successful copies briefly show ✓.

Portable v5 layouts retain explicit node IDs, recorded selectors, scopes, human names, hierarchy, order, display flags and optional view settings (`mode`, `stat`, `linear`, duration `range`, `axisMs`). IDs do not get regenerated on export/import. Version 4 imports receive deterministic selector-path IDs. Inserting an unrelated sibling does not renumber them. Legacy path layouts still import as name trees. Review their broader name matching.

An unmatched selector is unavailable, not a measured zero. Violin distributions and medians use matched units; N/A means no match in that side. Median tooltips give the observed/total counts. A recorded zero-duration span remains a matched zero. Groups union the observed member coverage; a partially instrumented group is not proof of complete phase coverage. `TX.report.audit()` lists counts by node and dataset for review. Accounting APIs retain zero for absent coverage so conservation still holds; availability is a separate mask.

Ordinary reports restore a local working copy only for the same embedded default. Declarative `--report` comparisons always open with the embedded preset, even after earlier browser edits. Without a supplied layout, a new ordinary report starts with only its expanded unit root. See [stable reports](reports.md) for legacy scope migration and reproducibility checks.
