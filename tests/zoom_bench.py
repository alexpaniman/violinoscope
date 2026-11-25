"""Measure a repeatable Ctrl-wheel zoom from the full flame chart into one compilation."""
import argparse
import asyncio
import json
from collections import Counter
from pathlib import Path
from playwright.async_api import async_playwright
from browser_check import ARGS


async def sample(browser, report, preset, view, profile, settle):
    page = await browser.new_page(viewport={'width': 1500, 'height': 900}, offline=True)
    try:
        await page.goto(report.resolve().as_uri(), timeout=180000)
        await page.wait_for_function('window.TX?.violins?.G && TX.layout.ready', timeout=180000)
        await page.evaluate("""async ([preset, view]) => {
          TX.report.select(preset);
          TX.go(...(view==='chart' ? ['timeline','chart'] : ['profile','flame']));
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
        }""", [preset, view])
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
        values = await page.evaluate("""async () => {
          const canvas=document.querySelector('#flame-canvas'), frame=()=>new Promise(requestAnimationFrame);
          const frames=[], windows=[];
          await frame();
          for(let step=0;step<18;step++){
            const a=performance.now();
            canvas.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,ctrlKey:true,
              deltaY:-110,clientX:680,clientY:360}));
            await frame();
            frames.push(performance.now()-a);
            windows.push(TX.S.flame==='heavy' ? TX.flame.heavyWindow() : TX.nav.win().slice());
          }
          await frame();
          return {frames,windows};
        }""")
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
        if values['windows'][0]==values['windows'][-1]:
            raise AssertionError("Wheel gestures did not zoom the chart")
        return values
    finally:
        await page.close()


async def run(args):
    samples = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=ARGS)
        for i in range(args.repeat):
            for report in args.reports[i % len(args.reports):] + args.reports[:i % len(args.reports)]:
                values = await sample(browser, report, args.preset, args.view, args.profile, args.settle)
                print(report.name, i, values['cpu_ms'], [round(t) for t in values['frames']], flush=True)
                samples.append({'report': str(report), **values})
        await browser.close()
    args.output.write_text(json.dumps(samples, indent=2)+'\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reports', type=Path, nargs='+')
    parser.add_argument('--preset', default='suite')
    parser.add_argument('--view', choices=['chart','flame'], default='chart')
    parser.add_argument('--repeat', type=int, default=3)
    parser.add_argument('--profile', action='store_true')
    parser.add_argument('--settle', type=int, default=0, help='Wait this many ms after opening the view before starting to zoom')
    parser.add_argument('--output', type=Path, required=True)
    asyncio.run(run(parser.parse_args()))
