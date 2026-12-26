"""Measure a repeatable Ctrl-wheel zoom from the full flame chart into one compilation."""
import argparse
import asyncio
import json
from collections import Counter
from pathlib import Path
from playwright.async_api import async_playwright
from browser_check import ARGS


async def sample(page, preset, args):
    view, highlight, settle = args.view, args.highlight, args.settle
    profile, round_trip = args.profile, args.round_trip
    await page.evaluate("""async ([preset, view, highlight]) => {
      if (preset !== null) TX.report.select(preset);
      if (highlight) TX.spans.pick(highlight);
      TX.go(...(view==='chart' ? ['timeline','chart'] : ['profile','flame']));
    }""", [preset, view, highlight])
    # A cold merged graph can take several frames to finish. While its
    # overlay is visible wheel events would measure the loading screen.
    await page.wait_for_function('!(TX.viewLoader ?? TX.profileLoader)?.busy', timeout=180000)
    await page.evaluate("""async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    }""")
    if settle:
        await page.wait_for_timeout(settle)
    cdp = await page.context.new_cdp_session(page)
    await cdp.send('Performance.enable')
    async def cpu():
        return next(m['value'] for m in (await cdp.send('Performance.getMetrics'))['metrics']
                    if m['name']=='TaskDuration') * 1000
    if profile:
        await cdp.send('Profiler.enable')
        await cdp.send('Profiler.setSamplingInterval', {'interval': 250})
        await cdp.send('Profiler.start')
    start = await cpu()
    values = await page.evaluate("""async roundTrip => {
      const canvas=document.querySelector('#flame-canvas'), frame=()=>new Promise(requestAnimationFrame);
      const frames=[], windows=[];
      let previous=await frame();
      const intervals=[];
      for(let step=0;step<(roundTrip ? 36 : 18);step++){
        const a=performance.now();
        canvas.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,ctrlKey:true,
          deltaY:step<18 ? -110 : 110,clientX:680,clientY:360}));
        const now=await frame();
        intervals.push(now-previous); previous=now;
        frames.push(performance.now()-a);
        windows.push(TX.S.flame==='heavy' ? TX.flame.heavyWindow() : TX.nav.win().slice());
      }
      await frame();
      return {frames,intervals,windows};
    }""", round_trip)
    values['gesture_cpu_ms'] = round(await cpu()-start, 2)
    # Include the final detailed frame after a continuous zoom.
    await page.wait_for_timeout(120)
    await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    values['cpu_ms'] = round(await cpu()-start, 2)
    if profile:
        p = (await cdp.send('Profiler.stop'))['profile']
        names = {n['id']: n['callFrame']['functionName'] for n in p['nodes']}
        samples = Counter()
        for n, t in zip(p['samples'], p['timeDeltas']):
            samples[names[n]] += t / 1000
        values['profile_ms'] = samples.most_common(24)
    if round_trip and values['windows'][-1][1]-values['windows'][-1][0] <= values['windows'][0][1]-values['windows'][0][0]:
        raise AssertionError("The chart did not zoom back out")
    if values['windows'][0]==values['windows'][17]:
        raise AssertionError("Wheel gestures did not zoom the chart")
    await cdp.detach()
    return values


async def run(args):
    samples = []
    presets = args.presets or [args.preset]
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=ARGS if args.renderer=='swiftshader' else [])
        for i in range(args.repeat):
            for report in args.reports[i % len(args.reports):] + args.reports[:i % len(args.reports)]:
                page = await browser.new_page(viewport={'width':1500,'height':900},
                                              device_scale_factor=args.device_scale, offline=True)
                errors = []
                page.on('pageerror', lambda e: errors.append(str(e)))
                try:
                    await page.goto(report.resolve().as_uri(), timeout=180000)
                    await page.wait_for_function('window.TX?.violins?.G && TX.layout.ready', timeout=180000)
                    first = i % len(presets)
                    for preset in presets[first:] + presets[:first]:
                        values = await sample(page, preset, args)
                        if errors:
                            raise AssertionError(errors)
                        print(report, preset, i, values['cpu_ms'], [round(t) for t in values['frames']], flush=True)
                        samples.append({'report':str(report), 'preset':preset, 'device_scale':args.device_scale,
                                        'renderer':args.renderer, 'view':args.view,
                                        'highlight':args.highlight, 'iteration':i, **values})
                finally:
                    await page.close()
        await browser.close()
    args.output.write_text(json.dumps(samples, indent=2)+'\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reports', type=Path, nargs='+')
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument('--preset', help='Dataset preset ID. Defaults to the initial view.')
    selection.add_argument('--presets', nargs='+')
    parser.add_argument('--view', choices=['chart','flame'], default='chart')
    parser.add_argument('--renderer', choices=['default','swiftshader'], default='swiftshader')
    parser.add_argument('--repeat', type=int, default=3)
    parser.add_argument('--round-trip', action='store_true', help='Zoom back out over the same 18 steps')
    parser.add_argument('--device-scale', type=float, default=1)
    parser.add_argument('--highlight', help='Highlight this recorded span name during zoom')
    parser.add_argument('--profile', action='store_true')
    parser.add_argument('--settle', type=int, default=0, help='Wait this many ms after opening the view before starting to zoom')
    parser.add_argument('--output', type=Path, required=True)
    asyncio.run(run(parser.parse_args()))
