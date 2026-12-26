#!/usr/bin/env python3
"""Replay offline report interactions with trusted Chromium mouse, wheel and keyboard input.

The latency proxy runs from the event timestamp to the second animation frame.
This includes handlers and an opportunity to paint. Edits also record the next
paint opportunity after deferred dots are visible. This does not measure display
scanout, OS input latency or completion of animations. Use a fresh browser for
each run to avoid mixing local presets or JIT state between measurements.
"""
import argparse
import asyncio
from collections import defaultdict
import json
import math
from pathlib import Path
import statistics
import sys
import time

from playwright.async_api import async_playwright

from browser_check import ARGS, READY


OBSERVE = """
window.probe = {tasks:[], renderer:'unknown'};
new PerformanceObserver(list=>{
  for (const task of list.getEntries()) probe.tasks.push(Math.round(task.duration));
}).observe({type:'longtask',buffered:true});
const context=HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext=function(mode,...args) {
  const result=context.call(this,mode,...args);
  if (this.id==='v-dots' && result) probe.renderer=mode;
  return result;
};
probe.arm=([type,settleOn])=>{
  probe.done=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Timed out waiting for '+type+' and its render')),30000);
    function start(event) {
      if (!event.isTrusted) return;
      window.removeEventListener(type,start,true);
      const at=event.timeStamp;
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        const first=performance.now()-at;
        if (!settleOn) { clearTimeout(timer); resolve({first}); return; }
        function settle() {
          const g=TX.violins.G;
          const waiting=settleOn==='setup' ? TX.setup.busy || TX.setup.preparing :
            !g || g.pts.length!==g.n || document.querySelector('#v-dots').hidden;
          if (waiting) {
            requestAnimationFrame(settle);
            return;
          }
          requestAnimationFrame(()=>{
            clearTimeout(timer);
            resolve({first,full:performance.now()-at});
          });
        }
        settle();
      }));
    }
    window.addEventListener(type,start,{capture:true,passive:true});
  });
};
"""
DOTS = """limit=>{
  const g=TX.violins.G, {left,top}=document.querySelector('#stage').getBoundingClientRect();
  const points=[], seen=new Set();
  for (const col of g.pts) {
    for(let i=0;i<col.x.length;i++) {
      const x=left+col.x[i], y=top+col.y[i];
      if (x<70 || x>innerWidth-30 || y<g.V.y0+3 || y>g.V.y1-3) continue;
      const key=Math.round(x/8)+','+Math.round(y/8);
      if (seen.has(key)) continue;
      seen.add(key);points.push([x,y]);
      if (points.length===limit) return points;
    }
  }
  return points;
}"""


def stats(values):
    ordered = sorted(values)
    return dict(n=len(ordered), p50=round(statistics.median(ordered), 1),
                p95=round(ordered[math.ceil(.95*len(ordered))-1], 1), max=round(ordered[-1], 1))


async def memory(session):
    await session.send('HeapProfiler.collectGarbage')
    result = await session.send('Runtime.getHeapUsage')
    return {k: round(result[k] / 2**20, 1)
            for k in ('usedSize', 'backingStorageSize', 'embedderHeapUsedSize')}


async def exercise(page, args):
    measurements = defaultdict(list)
    chosen = []
    settle = {'addViolin': 'dots', 'undoViolin': 'dots', 'applyRules': 'setup',
              'openSetup': 'setup', 'draftRename': 'setup'}

    async def perform(label, event, action, *params):
        await page.evaluate('args=>probe.arm(args)', [event, settle.get(label)])
        await action(*params)
        elapsed = await page.evaluate('probe.done')
        measurements[label].append(round(elapsed['first'], 2))
        if 'full' in elapsed:
            measurements[label+'Full'].append(round(elapsed['full'], 2))

    async def click(label, selector):
        await perform(label, 'click', page.locator(selector).first.click)

    async def wheel(label, dx, dy, zoom=False):
        if zoom:
            await page.keyboard.down('Control')
        try:
            for _ in range(args.steps):
                await perform(label, 'wheel', page.mouse.wheel, dx, dy)
        finally:
            if zoom:
                await page.keyboard.up('Control')

    points = await page.evaluate(DOTS, args.steps)
    assert len(points) >= 2, 'Use a populated layout with at least two visible dots'
    selected = set()
    for x, y in points:
        await perform('hoverDot', 'pointermove', page.mouse.move, x, y)
        await perform('selectDot', 'click', page.mouse.click, x, y)
        selected.add(await page.evaluate('TX.S.sel'))
    assert None not in selected and len(selected) > 1, selected
    await page.keyboard.press('Escape')
    await page.wait_for_function('TX.S.sel===null')
    await page.mouse.move(640, 320)
    await wheel('zoomPhases', 0, -8, True)
    assert await page.evaluate('TX.violins.zoomed')
    transform = "document.querySelector('#v-over').viewBox.baseVal.x"
    before = await page.evaluate(transform)
    await wheel('panPhases', 11, 0)
    assert await page.evaluate(transform) != before, 'The phase view did not pan'
    await page.keyboard.press('f')
    await page.wait_for_function('!TX.violins.zoomed')

    # Add a real selectable path to the unit, then return to the exact preset.
    initial = await page.evaluate('JSON.stringify(TX.layout.state())')
    for edit in range(args.edits):
        await click('openPicker', '#v-over [data-add]')
        query = args.query[edit % len(args.query)]
        if query:
            await perform('searchPicker', 'input', page.locator('#v-add [data-filter]').fill, query)
        choices = page.locator('#v-add .add-row input[data-id]:enabled')
        labels = await choices.evaluate_all("rows=>rows.map(e=>e.closest('.add-row').querySelector('.nm').title)")
        assert labels, f'No selectable paths for {query!r}'
        index = 0 if args.repeat_path else next((i for i, name in enumerate(labels) if name not in chosen), 0)
        chosen.append(labels[index])
        await perform('choosePath', 'click', choices.nth(index).click)
        await click('addViolin', '#v-add [data-do=add]')
        assert await page.evaluate('JSON.stringify(TX.layout.state())') != initial, 'No violin added'
        await perform('undoViolin', 'keydown', page.keyboard.press, 'Control+z')
        assert await page.evaluate('JSON.stringify(TX.layout.state())') == initial, 'Undo changed the layout'

    if args.extended:
        target = await page.evaluate("""()=>{
          const g=TX.violins.G, {left,top}=document.querySelector('#stage').getBoundingClientRect();
          const c=g.p.cols.findIndex(col=>!col.root && !col.independent && !TX.layout.isRest(col.id));
          return [left+g.xOf(c),top+(g.V.y0+g.V.y1)/2];
        }""")
        await page.mouse.move(*target)
        await click('openWhatIf', '#v-whatif')
        await page.locator('#v-factor-menu input').fill('0.5')
        await perform('setWhatIf', 'keydown', page.keyboard.press, 'Enter')
        assert await page.evaluate('TX.scenarioOn()')
        await perform('undoWhatIf', 'keydown', page.keyboard.press, 'Control+z')
        assert await page.evaluate('!TX.scenarioOn()')
        await click('openDuration', '#range-chip')
        cutoff = await page.evaluate("""()=>{
          const times=TX.allInView().map(i=>TX.data.units[i].ms).sort((a,b)=>a-b);
          return String(times[Math.floor(times.length/2)]);
        }""")
        await page.locator('#range-lo').fill(cutoff)
        await perform('filterDuration', 'keydown', page.keyboard.press, 'Enter')
        assert await page.evaluate('TX.S.range!==null')
        await click('clearDuration', '#range-all')
        assert await page.evaluate('TX.S.range===null')
        await page.keyboard.press('Escape')

    await click('openTimeline', '[data-tab=timeline]')
    await page.keyboard.press('f')
    await page.wait_for_timeout(350)
    await page.mouse.move(740, 412)
    original = await page.evaluate('TX.nav.win()')
    await wheel('zoomTimeline', 0, -30, True)
    zoomed = await page.evaluate('TX.nav.win()')
    assert zoomed[1]-zoomed[0] < original[1]-original[0]
    await wheel('panTimeline', 18, 0)
    assert await page.evaluate('TX.nav.win()') != zoomed
    await click('openWaterfall', '[data-tl=waterfall]')
    await page.mouse.move(880, 400)
    before = await page.evaluate("document.querySelector('#timeline').scrollTop")
    await wheel('scrollWaterfall', 0, 390)
    assert await page.evaluate("document.querySelector('#timeline').scrollTop") > before
    assert 0 < await page.locator('.tl-row').count() < 100

    await click('openProfile', '[data-tab=profile]')
    if args.extended and await page.locator('[data-prof=compare]').is_enabled():
        await click('openComparison', '[data-prof=compare]')
        assert await page.evaluate('!!TX.flame.profileModel().comparison')
        await page.mouse.move(640, 280)
        original = await page.evaluate('TX.flame.heavyWindow()')
        await wheel('zoomComparison', 0, -8, True)
        zoomed = await page.evaluate('TX.flame.heavyWindow()')
        assert zoomed[1]-zoomed[0] < original[1]-original[0]
        await wheel('panComparison', 18, 0)
        assert await page.evaluate('TX.flame.heavyWindow()') != zoomed
    await click('openSpans', '[data-tab=spans]')
    await click('pickName', '#spans tr[data-name] td.name')
    assert await page.evaluate('TX.S.name!==null')
    await page.mouse.move(710, 430)
    await wheel('scrollSpans', 0, 84)
    assert await page.evaluate("document.querySelector('#spans').scrollTop > 0")
    assert 0 < await page.locator('#spans tr[data-name]').count() < 100

    await click('openSetup', '#open-setup')
    assert await page.evaluate("TX.S.view==='setup'")
    if await page.locator('.setup-path-row').count():
        if args.extended and await page.locator('#setup-all').is_visible():
            await click('showAllSetupPaths', '#setup-all')
        await click('selectSetupPath', '.setup-path-row')
        assert await page.locator('#setup-name').is_visible()
        await click('fitSetup', '#setup-fit')
        await page.mouse.move(340, 210)
        await wheel('zoomSetup', 0, -24, True)
        assert await page.evaluate('TX.setup.window()[1]-TX.setup.window()[0]<1')
        if args.extended:
            await page.locator('#setup-name').fill('Benchmark phase')
            await click('draftRename', '#setup-rename')
            assert await page.evaluate('TX.setup.dirty')
            await click('applyRules', '#setup-apply')
            assert await page.evaluate('!TX.setup.busy && !TX.setup.dirty')
    return dict(measurements), chosen


async def run(pw, args, index):
    flags = {'default': [], 'canvas': ['--disable-webgl'], 'swiftshader': ARGS}
    browser = await pw.chromium.launch(args=flags[args.renderer])
    try:
        page = await browser.new_page(viewport={'width': 1500, 'height': 900},
                                      device_scale_factor=1, offline=True)
        page.set_default_timeout(12000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        await page.add_init_script(OBSERVE)
        session = await page.context.new_cdp_session(page)
        begin = time.perf_counter()
        await page.goto(args.report.resolve().as_uri(), timeout=180000)
        await page.wait_for_function(READY, timeout=180000)
        await page.evaluate('()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
        elapsed = round(1000*(time.perf_counter()-begin), 1)
        info = await page.evaluate("""()=>({renderer:probe.renderer,units:TX.NU,
          columns:TX.violins.G.n, index:TX.layout.stats(), roles:TX.S.side})""")
        await page.wait_for_timeout(300)
        startup = await page.evaluate('probe.tasks.splice(0)')
        initial = await memory(session)
        print(f'Run {index} opened in {elapsed} ms, {info["index"]["paths"]} paths', file=sys.stderr, flush=True)
        await page.evaluate('probe.tasks.length=0')
        results, chosen = await exercise(page, args)
        await page.wait_for_timeout(150)
        assert not errors, errors
        return dict(browser=browser.version, report=info, openMs=elapsed,
                    startupTasksMs=startup, interactionTasksMs=await page.evaluate('probe.tasks'),
                    initialMiB=initial, finalMiB=await memory(session), actionsMs=results, paths=chosen)
    finally:
        await browser.close()


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path)
    parser.add_argument('--runs', type=int, default=3)
    parser.add_argument('--steps', type=int, default=12)
    parser.add_argument('--edits', type=int, default=3)
    parser.add_argument('--repeat-path', action='store_true', help='Re-add the same path to measure warm edits')
    parser.add_argument('--extended', action='store_true', help='Exercise what-if, duration and a draft and applied path rule')
    parser.add_argument('--query', action='append', help='Search in the root picker, repeat to cycle or pass empty to omit')
    parser.add_argument('--renderer', choices=('default', 'canvas', 'swiftshader'), default='default')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if not args.query:
        args.query = ['Parse']
    if args.repeat_path and len(args.query)>1:
        parser.error('Choose one query to repeat a path')
    if args.runs < 1 or args.steps < 2 or args.edits < 1:
        parser.error('Use at least one run, two steps and one edit')
    async with async_playwright() as pw:
        runs = [await run(pw, args, j+1) for j in range(args.runs)]
    samples = defaultdict(list)
    for result in runs:
        samples['open'].append(result['openMs'])
        for label, series in result['actionsMs'].items():
            samples[label].extend(series)
    report = dict(renderer=args.renderer, steps=args.steps, edits=args.edits, query=args.query,
                  repeatPath=args.repeat_path, extended=args.extended,
                  summaryMs={key: stats(values) for key, values in samples.items()}, runs=runs)
    if args.output:
        args.output.parent.mkdir(exist_ok=True, parents=True)
        args.output.write_text(json.dumps(report, indent=2)+'\n')
    print(json.dumps(report['summaryMs'], indent=2))


if __name__ == '__main__':
    asyncio.run(main())
