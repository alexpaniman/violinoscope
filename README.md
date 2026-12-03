# Violinoscope

Compare where time goes across requests, compilations or sampled profiles. Each dot is one run; each violin is a phase you choose.

```sh
python3 violinoscope.py before.jsonl after.jsonl --unit "Handle request" -o report.html
```

Open `report.html` in a browser. It is self-contained and works offline. Generating it requires Python 3.9+; no server or JavaScript build step.

[**Open the Clang example**](https://raw.githack.com/alexpaniman/violinoscope/main/docs/clang.html) · [Collect your own](examples/clang/README.md)

The example samples 832 compilations from a full Clang build and test run. Blue is the build; orange is unit-test compilation. Templates are extracted into a group, with independent projections on the right.

[![Clang phases: parsing, templates, optimization and code generation, with 23 violin columns](docs/clang-phases.png)](docs/clang-phases.png)

<table>
  <tr>
    <td width="50%"><b>Time breakdown</b> · how costs change with compilation duration</td>
    <td width="50%"><b>Waterfall</b> · PassBuilder.cpp, folded to its main stages</td>
  </tr>
  <tr>
    <td><a href="docs/clang-time.png"><img src="docs/clang-time.png" alt="The time popup, showing the duration histogram and phase shares"></a></td>
    <td><a href="docs/clang-waterfall.png"><img src="docs/clang-waterfall.png" alt="PassBuilder.cpp waterfall with front-end, optimizer and code generation bars"></a></td>
  </tr>
  <tr>
    <td><b>Flame chart</b> · calls in execution order</td>
    <td><b>Flame graph</b> · repeated call paths combined</td>
  </tr>
  <tr>
    <td><a href="docs/clang-flame-chart.png"><img src="docs/clang-flame-chart.png" alt="Flame chart of the selected Clang compilation with its minimap"></a></td>
    <td><a href="docs/clang-flame-graph.png"><img src="docs/clang-flame-graph.png" alt="Flame graph of the same compilation, grouped by call path"></a></td>
  </tr>
</table>

Accepts **OpenTelemetry** OTLP/Collector JSON, Jaeger JSON, Chrome/Clang time traces and time-based Linux **perf** exports. Inputs can be files, directories, quoted globs or gzip files. Dataset names come from trace metadata or filenames; `baseline=before.jsonl` overrides a name. Omit `--unit` when trace roots share a name.

```sh
# Clang: one compilation per dot
python3 violinoscope.py 'build/*.json' --unit ExecuteCompiler --timeline unit -o clang.html

# perf: functions become span names
perf record -e cpu-clock:u -F 99 --call-graph dwarf -o cpu.data -- ./program
perf script --no-inline -i cpu.data -F comm,pid,tid,time,period,event,ip,sym,dso > cpu.perf.txt
python3 violinoscope.py cpu.perf.txt -o cpu.html
```

Use **+** to explore. Drag to reorder, group siblings or extract a span to a higher level. Shift-click phases and drag any selected phase to move the selection in layout order. For siblings, the selection bar also has arrows. **Group** places the new group at the first selected branch. Projections give independent views. × deletes; hide preserves the calculation. Ctrl+Z undoes edits; Ctrl+Shift+Z redoes them.

The **+** picker shows recorded call paths inside the selected phase. Each branch shows its longest children first. **In parent** gives the recorded time on that path. **In violin** gives the time for the whole violin after subtraction. Choose **Left** or **Right** to browse one side’s call paths and values. Select paths in **Tree** or **Flame graph**, then press **Add**. Each path goes under its nearest selected caller. If you skip all its callers, it goes directly under the phase whose **+** you opened. Paths with the same span name and the same destination share one violin. The flame graph uses gray for time that another phase already owns in this scope. **All shown** selects the paths in the current view and search. A single undo restores the previous layout. **Added** marks an existing violin. **In layout** means the span already has a violin elsewhere and you can add a selector for this scope. Expand a branch or search for a name. Hover or focus a row to highlight matching paths and the phases that supply time. Hover over a violin to see where its time returns when you remove it. Use the horizontal scrollbar or Shift-scroll to reach more columns.

The flame chart and waterfall color each interval by its visible phase. Open **Flame graph → Merged** to see call paths with the heaviest child first. By default, each bar has one color from its call path’s visible phase. In either view, open **⋯ → Phase colors** to choose **One color per span** or **Through the stack**. In the merged graph, children occupy the left of each bar. The remaining width shows the phase mix for the bar’s own time. Each color extends through the frames above it. Hover over a bar to see how its time splits between phases. **Compare** uses color for speedup. The dataset control shows the current preset and active datasets. Open it to choose a preset or change a dataset’s display role.

**Layouts → Suggest layout** creates an editable preset from the selected datasets. It uses recorded names and favors phases with a large time share, peaks in slow units, or a large left/right difference. You can switch back to your previous layout in the same menu.

Timeline starts in **By unit** if unit spans overlap in one recording or if the gap between them is more than ten seconds. Otherwise it starts in **Wall clock**. Open **Timeline options** (⋯) or pass `--timeline wall` or `--timeline unit` to choose one. Shift-scroll pans horizontally. Click a span in the flame chart or waterfall to select it, or double-click to zoom. The layout icon saves and imports layouts; `--layout overview.layout.json` sets the initial layout. The picture button copies the phases view; Shift-click downloads it. Downloading the HTML keeps the current layout.

[Collection guide](docs/collecting.md) · [Counting model](docs/model.md) · [Development](docs/development.md) · [MIT license](LICENSE)

Run `python3 violinoscope.py --help` for options. Query text is omitted unless `--with-text` is given.

For repeatable comparisons, use a [report manifest and persistent preset](docs/reports.md).
Dataset views, provenance and sanity checks are supported by the tool; generated HTML needs no post-processing.
