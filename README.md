# Violinoscope

Compare where time goes across requests, compilations or sampled profiles. Each violin shows a phase you choose. Each dot represents one occurrence of the measured unit, such as a request or compilation.

```sh
python3 violinoscope.py before.jsonl after.jsonl --unit "Handle request" -o report.html
```

Open `report.html` in a browser. It is self-contained and works offline. The converter needs Python 3.9+. The viewer needs no server or JavaScript build step.

[**Open the Clang example**](https://raw.githack.com/alexpaniman/violinoscope/main/docs/clang.html) · [Collect your own](examples/clang/README.md)

The example samples 832 compilations from a full Clang build and test run. Blue shows the build and orange shows unit-test compilation. Templates are extracted into a group, with independent projections on the right.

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

Accepts **OpenTelemetry** OTLP/Collector JSON, Jaeger JSON, Chrome/Clang time traces and time-based Linux **perf** exports. Inputs can be files, directories, quoted globs or gzip files. Dataset names come from trace metadata or filenames. Use `baseline=before.jsonl` to override a name. Omit `--unit` when trace roots share a name.

```sh
# Clang: one compilation per dot
python3 violinoscope.py 'build/*.json' --unit ExecuteCompiler --timeline unit -o clang.html

# perf: functions become span names
perf record -e cpu-clock:u -F 99 --call-graph dwarf -o cpu.data -- ./program
perf script --no-inline -i cpu.data -F comm,pid,tid,time,period,event,ip,sym,dso > cpu.perf.txt
python3 violinoscope.py cpu.perf.txt -o cpu.html
```

## Explore a trace

1. Open **Phases**. **Suggest layout** creates an editable preset using prominent phases, peaks in slow units and differences between the two sides. **Choose spans** starts with your own selection. For a trace with only independent work, start with **Choose projections**.
2. Open **+** on a phase to explore its recorded calls. The picker opens on **Flame graph**, with phase colors carried up the stack. Choose paths there or in **Tree** and press **Add**. Each path goes under its nearest selected caller or directly under the phase. Equal names at the same destination share a violin. **In parent** shows recorded time on this path. **In violin** previews the whole phase after subtraction.
3. Click a dot to follow one unit. Open **Timeline** to inspect its calls in execution order or **Flame graph → Merged** to see repeated paths combined. The time view for sampled CPU profiles is called **Samples**. Double-click a span to zoom. Shift-scroll pans horizontally. Press **F** to fit the view and **?** for shortcuts.
4. Use the dataset menu to choose which recordings fill the left and right sides. **Flame graph → Compare** colors the difference. Open the duration chart to compare the two sides. Drag across either plot to filter both. Double-click to clear the range.

Drag a violin to reorder it, group siblings or extract a span to a higher level. Shift-click several phases to move them together. **Hide** keeps a phase in the calculation. **×** deletes it. Ctrl/⌘+Z undoes an edit and Ctrl/⌘+Shift+Z redoes it. [How phases and projections count time](docs/model.md)

Press **/** to find a phase, span or path in the current view. Tables filter as you type. In charts and Setup, use **Enter** and **Shift+Enter** to move between matches. **Esc** closes search.

In a report with multiple datasets, open **Mixed** next to the legend to preview 12 violin displays. **Parallel** gives each dataset its own narrow violin. **Difference** shows where one side has more density. Changing the display keeps dataset choices and measurements intact. You can also try the [standalone gallery](examples/violin-modes.html) with synthetic samples.

## Match paths when instrumentation differs

Use **Setup** when different recordings put the same work under different callers or names. A single call tree shows all recordings. Colored marks show where a branch differs, dots follow the parent, and a dash means a recording lacks that path.

Drag a name onto the path you want to keep. Drag a mark to move just one recording. Drop it in empty space to restore its original path or give it a separate name. For identical branches in several locations, click the destination name and press **M** to bring the highlighted branches together. Shared parents are editable too. Leave genuine differences alone.

Phases, Flame graph and Spans update automatically. Use **Ctrl+Z** or **⌘Z** to undo from any tab. Add **Shift** to redo. **Reset paths** restores all original paths. Timeline always shows the original calls. [Matching guide](docs/reports.md#match-span-paths)

[Try four query compilers](docs/reports.md#try-four-query-compilers) with three paths to the same optimization, or [compare two checkouts](docs/reports.md#try-the-checkout-comparison) to find what made orders slower.

[![Setup showing a shared call tree across Clang builds, unit tests and regression tests](docs/clang-setup.png)](docs/clang-setup.png)

## Save and share

Use **Layouts** to save or import a layout. Pass `--layout overview.layout.json` to reuse it on another trace. The picture button copies a PNG and Shift-click downloads it. Download the HTML to take the recording, current layout, dataset presets and applied path rules to another browser.

For repeatable comparisons, use a [report manifest and persistent preset](docs/reports.md). Run `python3 violinoscope.py --help` for options. Query text is omitted unless `--with-text` is given.

## Large recordings

Opening a report indexes all recorded calls. Start with a few phases and add detail where you see a difference. The number of distinct paths affects the first visit to Setup and Flame graph. More units and visible phases increase the cost of drawing dots. [See timings for 10–25 million spans and run the same checks on your traces](docs/development.md#interactive-results).

Use `--split-data -o out-report` to write the recording separately. Open `out-report/index.html` and keep its `data/` directory alongside it. Use the default single HTML file when you need to share a portable report.

[Collection guide](docs/collecting.md) · [Counting model](docs/model.md) · [Development and performance](docs/development.md) · [MIT license](LICENSE)
