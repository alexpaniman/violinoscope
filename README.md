# Violinoscope

Violinoscope turns traces and sampled profiles into an interactive, offline HTML report. Compare two recordings on the same violin, spot outliers and follow any dot back to the calls that made it slow.

[**Open the Clang demo**](https://raw.githack.com/alexpaniman/violinoscope/main/docs/clang.html) · [Use your own traces](#use-your-own-traces) · [Try a checkout regression](#what-made-checkout-slower) · [Performance](docs/development.md#interactive-results)

[![Clang compilation phases. Blue build samples and orange unit-test samples share each violin. Bands below the phase names show when the work runs.](docs/clang-phases.png)](docs/clang-phases.png)

Each dot is one compilation. Wider sections mean more compilations clustered at that value. In this sample, **Optimization** takes a median **6%** of compilation time for Clang itself (blue, left) and **10%** for its unit tests (orange, right). Switch from **Share** to **Time** to compare durations.

The [offline demo](docs/clang.html) includes 832 compilations. Set the regression tests to **Extra** to see a third distribution beside the blue and orange halves. The speedup still compares Clang with its unit tests. [How the sample was collected](examples/clang/README.md)

## Use your own traces

Run this from the repository with **Python 3.9+**. The converter uses the standard library. Open the resulting HTML file directly in a browser, even offline.

```sh
python3 violinoscope.py Before=before.jsonl After=after.jsonl \
  --unit "Handle request" --group-by dataset --left Before --right After \
  -o report.html
```

Set `--unit` to the name of the span that represents one measurement. Omit it to use the root of each trace. Inputs can be files, directories, quoted globs or gzip files.

[OpenTelemetry](docs/collecting.md#opentelemetry-collector) · [Jaeger](docs/collecting.md#jaeger) · [Tempo](docs/collecting.md#grafana-tempo-and-other-backends) · [Clang and Chrome](docs/collecting.md#clang-and-chrome-traces) · [Linux perf](docs/collecting.md#linux-perf)

1. In **Phases**, choose **Layouts → Suggest layout** or use **+** to pick spans. Drag one violin onto a sibling to group them.
2. Open the duration chart and drag across the slow end of the histogram. Both recordings use the same range. Double-click to clear it.
3. Click a phase name to check total time, call count and time per call. Switch from **Median** to **Total** below the violins to see how much of the whole workload that phase accounts for.
4. Click a dot and open **Timeline → Waterfall** to see where that run spent its time. Press **/** to find a call by name, or paste a run label or trace ID to select it.

[![Waterfall for PassBuilder.cpp. Of the 33.4 seconds spent compiling, 10.6 seconds went to the optimizer and 5.62 seconds to code generation.](docs/clang-waterfall.png)](docs/clang-waterfall.png)

Here, `PassBuilder.cpp` took **33.4 s** to compile. Expand **Backend** to see the **10.6 s** spent in **Optimizer**. Use **Flame graph → Compare** to check whether the same call path changed across recordings.

<details>
<summary><b>Explore by duration, execution order or call path</b></summary>

**Duration** groups runs by how long they took. Read across to see which phases dominate the slow runs. The color key below the plots also appears in exported pictures.

[![Two duration histograms with phase shares below them, one for each Clang recording.](docs/clang-time.png)](docs/clang-time.png)

**Timeline → Flame chart** keeps calls in execution order. Double-click a span to zoom in and press **F** to fit the view.

[![Flame chart of PassBuilder.cpp with individual calls in time order.](docs/clang-flame-chart.png)](docs/clang-flame-chart.png)

**Flame graph → Merged** combines calls with the same path. Repeated work becomes a single bar.

[![The same compilation grouped by call path, with the heaviest branches first.](docs/clang-flame-graph.png)](docs/clang-flame-graph.png)

</details>

## What made checkout slower?

This example replays 48 synthetic orders before and after a change. Price loading moved under a new caller, card payment changed names and a fraud check appeared. Only one of those changes added time.

```sh
python3 examples/setup/checkout.py -o out-checkout.html
```

Open **Setup** in `out-checkout.html`. Colored marks show where the recordings diverge. In **After**, the new **Catalog client** wraps **Load prices**.

[![Setup shows the original checkout tree alongside a version that wraps price loading, renames payment and adds a fraud check. Catalog client is selected.](docs/checkout-setup.png)](docs/checkout-setup.png)

Select **Catalog client → Remove level**, then drag **Card payment** onto **Pay by card**. Leave **Fraud check** separate. In **Phases → Table**, the two payment medians match at **52 ms**. The new check accounts for the entire increase, adding **10–25 ms** per order with a median of **16 ms**.

[![Matched checkout phases. Load prices and Pay by card have identical timings on both sides. Fraud check has no Before measurement.](docs/checkout-times.png)](docs/checkout-times.png)

**N/A** means there was no matching measurement. A recorded zero still counts. **Timeline** preserves the original calls. Undo an edit with **Ctrl+Z** or **⌘Z** from any tab.

[How to match paths](docs/reports.md#match-span-paths) · [Align four recordings](docs/reports.md#try-four-synthetic-compiler-recordings) · [Choose a violin display](docs/reports.md#violin-displays)

## Save and share

Download the HTML to keep the recording, layout, dataset presets and path edits together. The picture button copies a PNG. Shift-click it to download one. Query text is omitted unless you pass `--with-text`. Review span names, labels and metadata before sharing.

For repeated comparisons, reuse a layout with `--layout` or define the inputs and presets in a [report manifest](docs/reports.md). For large recordings, `--split-data -o out-report` writes `index.html` and a companion `data/` directory. Keep them together.

[Counting time](docs/model.md) · [Collecting traces](docs/collecting.md) · [Tests and benchmarks up to 50 million spans](docs/development.md#reproduce-the-large-report-measurements) · [MIT license](LICENSE)
