#!/usr/bin/env python3
"""Replay local report interactions with trusted mouse, wheel and keyboard input.

In Chromium, the latency proxy starts at the event timestamp. Other engines
start at capture because injected events may use a different clock. The second
animation frame includes handlers and a paint opportunity. Edits record the next
paint opportunity after deferred dots are visible. This does not measure display
scanout, OS input latency or completion of animations. Use a fresh browser for
each run to avoid mixing local presets or JIT state between measurements.
The optional display cycle times a native selector's change event from
Playwright. Choosing an item from the operating system menu is excluded.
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
window.probe = {tasks:[], renderer:'unknown', steps:[], startupFrames:[]};
probe.start=event=>event.timeStamp;
// A navigation or a decoder promise can block frames without generating
// a long-task entry. Record gaps independently until the first full paint.
{
  let previous=performance.now();
  function sample() {
    const now=performance.now();
    probe.startupFrames.push(now-previous);
    previous=now;
    probe.frame=requestAnimationFrame(sample);
  }
  probe.frame=requestAnimationFrame(sample);
}
probe.hasLongTasks=PerformanceObserver.supportedEntryTypes.includes('longtask');
if (probe.hasLongTasks) new PerformanceObserver(list=>{
  for (const task of list.getEntries()) {
    const step=probe.steps.findLast(mark=>mark.at<=task.startTime);
    probe.tasks.push({step:step?.label || 'startup',ms:Math.round(task.duration)});
  }
}).observe({type:'longtask',buffered:true});
// Long tasks can be reported after the next action. Record step boundaries
// on the browser clock, including scripted work between real gestures.
probe.mark=label=>probe.steps.push({label,at:performance.now()});
// For continuous gestures, send the next wheel input without waiting for
// two animation frames. Measure both input latency and the spacing between
// frames with changed coordinates. Chromium can coalesce incoming events.
probe.stream=label=>{
  probe.mark(label);
  const box=document.querySelector('#v-over').viewBox.baseVal;
  const span=w=>w[1]-w[0];
  const read={
    zoomPhases:()=>box.width, panPhases:()=>box.x, scrollWide:()=>box.x, scrollGroup:()=>box.x,
    zoomTimeline:()=>span(TX.nav.win()), zoomSelected:()=>span(TX.nav.win()), panTimeline:()=>TX.nav.win()[0],
    zoomComparison:()=>span(TX.flame.heavyWindow()), panComparison:()=>TX.flame.heavyWindow()[0],
    scrollPicker:()=>document.querySelector('#v-add .add-list').scrollTop,
    zoomPicker:()=>document.querySelector('#v-add .picker-plot').offsetWidth,
    scrollSetupPaths:()=>document.querySelector('#setup-paths').scrollTop,
    scrollWaterfall:()=>document.querySelector('#timeline').scrollTop,
    scrollSpans:()=>document.querySelector('#spans').scrollTop
  }[label];
  const latency=[],gaps=[];
  let latest=read(),frame,previous,events=0;
  function sample() {
    const position=read(),now=performance.now();
    if (position!==latest) {
      if (previous!==undefined) gaps.push(now-previous);
      previous=now;
      latest=position;
    }
    frame=requestAnimationFrame(sample);
  }
  function onWheel(e) {
    const at=probe.start(e);
    events++;
    requestAnimationFrame(()=>requestAnimationFrame(()=>latency.push(performance.now()-at)));
  }
  window.addEventListener('wheel',onWheel,{capture:true,passive:true});
  frame=requestAnimationFrame(sample);
  probe.finish=async()=>{
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    window.removeEventListener('wheel',onWheel,true);
    cancelAnimationFrame(frame);
    return {latency,gaps,events,changes:gaps.length+Number(previous!==undefined)};
  };
};
const context=HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext=function(mode,...args) {
  const result=context.call(this,mode,...args);
  if (this.id==='v-dots' && result) probe.renderer=mode;
  return result;
};
probe.arm=([type,settleOn,label])=>{
  probe.mark(label);
  probe.done=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Timed out waiting for '+type+' and its render')),30000);
    function start(event) {
      if (!event.isTrusted && !(type==='change' && event.target.id==='violin-mode')) return;
      window.removeEventListener(type,start,true);
      const at=probe.start(event);
      if (settleOn==='find') {
        const search=document.querySelector('#find');
        let previous=at,gap=0,frames=0,first;
        function measure() {
          const now=performance.now();
          gap=Math.max(gap,now-previous);
          previous=now;
          if (++frames===2) first=now-at;
          if (frames>=2 && search.getAttribute('aria-busy')==='false') {
            clearTimeout(timer);
            resolve({first,full:now-at,gap});
          } else requestAnimationFrame(measure);
        }
        requestAnimationFrame(measure);
        return;
      }
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        const first=performance.now()-at;
        if (!settleOn) { clearTimeout(timer); resolve({first}); return; }
        function settle() {
          const g=TX.violins.G;
          if ((settleOn==='view' || settleOn==='dots') && TX.viewLoader?.busy && !document.querySelector('#view-loading button').hidden) {
            reject(Error(document.querySelector('#view-loading').innerText));return;
          }
          const picker=TX.picker || TX.edit;
          const waiting=settleOn==='picker' ? picker.preparing :
            settleOn==='duration' ? TX.range.preparing :
            settleOn==='view' ? TX.viewLoader?.busy :
            settleOn==='setup' ? TX.setup.dirty || TX.setup.preparing :
            TX.layouts.suggesting || picker.adding || TX.viewLoader?.busy || !g || g.pts.length!==g.n || document.querySelector('#v-dots').hidden;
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
    if not all(math.isfinite(value) and value >= 0 for value in values):
        raise ValueError('The browser reported invalid elapsed times')
    ordered = sorted(values)
    return dict(n=len(ordered), p50=round(statistics.median(ordered), 1),
                p95=round(ordered[math.ceil(.95*len(ordered))-1], 1), max=round(ordered[-1], 1))


async def memory(session):
    if session is None:
        return None
    await session.send('HeapProfiler.collectGarbage')
    result = await session.send('Runtime.getHeapUsage')
    return {k: round(result[k] / 2**20, 1)
            for k in ('usedSize', 'backingStorageSize', 'embedderHeapUsedSize')}


async def exercise(page, args, after_edit=None):
    measurements = defaultdict(list)
    streams = []
    chosen = []
    settle = {'suggestLayout': 'dots', 'openPicker': 'picker', 'searchPicker': 'picker',
              'browsePicker': 'picker', 'broadSearch': 'picker', 'openPickerGraph': 'picker',
              'openGroupPicker': 'picker', 'searchGroup': 'picker', 'addGroup': 'dots', 'undoGroup': 'dots',
              'addViolin': 'dots', 'undoViolin': 'dots', 'showAllSetupPaths': 'setup',
              'filterDuration': 'dots', 'clearDuration': 'dots', 'setWhatIf': 'dots', 'undoWhatIf': 'dots',
              'openSetup': 'setup', 'renameSetup': 'setup',
              'applyFilter': 'setup', 'openProfile': 'view', 'colorThrough': 'view', 'openComparison': 'view',
              'openTimeline': 'view', 'openSpans': 'view', 'openPhaseTable': 'view', 'openDuration': 'duration'}

    async def perform(label, event, action, *params):
        await page.evaluate('args=>probe.arm(args)', [event, settle.get(label), label])
        await action(*params)
        elapsed = await page.evaluate('probe.done')
        measurements[label].append(round(elapsed['first'], 2))
        if 'full' in elapsed:
            measurements[label+'Full'].append(round(elapsed['full'], 2))
        if 'gap' in elapsed:
            measurements[label+'MaxFrameGap'].append(round(elapsed['gap'], 2))

    async def click(label, selector):
        await perform(label, 'click', page.locator(selector).first.click)

    async def find(view):
        if not args.find:
            return
        label = 'find' + view
        settle[label] = 'find'
        await page.keyboard.press('/')
        field = page.locator('#find-input')
        await field.wait_for()
        await perform(label, 'input', field.fill, args.find)
        count = page.locator('#find-count')
        assert await count.is_visible() and (await count.text_content()).strip() not in ('', '…')
        await field.press('Escape')
        await page.wait_for_function('!TX.viewLoader.busy && !TX.setup.preparing')

    async def wheel(label, dx, dy, zoom=False):
        # Chromium scales injected wheel deltas back to CSS pixels. Keep
        # the same gesture distance when comparing different densities.
        dx *= args.density
        dy *= args.density
        if zoom:
            await page.keyboard.down('Control')
        try:
            if args.continuous:
                await page.evaluate('label=>probe.stream(label)', label)
                for _ in range(args.steps):
                    await page.mouse.wheel(dx, dy)
                burst = await page.evaluate('probe.finish()')
                assert burst['events'] == len(burst['latency']) and burst['changes'], (label, burst)
                measurements[label].extend(round(v, 2) for v in burst.pop('latency'))
                gaps = burst.pop('gaps')
                if gaps:
                    measurements[label+'FrameGap'].extend(round(v, 2) for v in gaps)
                streams.append(dict(action=label, **burst))
            else:
                for _ in range(args.steps):
                    await perform(label, 'wheel', page.mouse.wheel, dx, dy)
        finally:
            if zoom:
                await page.keyboard.up('Control')

    if args.suggest:
        await page.click('#layouts')
        button = page.locator('[data-layout-suggest]')
        assert await button.is_visible() and await button.inner_text() == 'Suggest layout'
        await click('suggestLayout', '[data-layout-suggest]')
        assert await page.locator('#v-start').is_hidden()
        if await page.is_visible('#layout-menu'):
            await page.click('#layouts')

    if args.display_cycles:
        menu = page.locator('#violin-mode')
        assert await menu.is_visible(), 'Display cycles need a comparison report'
        modes = await menu.locator('option').evaluate_all('opts=>opts.map(o=>o.value)')
        assert await menu.input_value() == modes[0] == 'mixed'
        settle['switchDisplay'] = 'dots'
        for _ in range(args.display_cycles):
            for mode in modes[1:] + modes[:1]:
                await menu.focus()
                await perform('switchDisplay', 'change', menu.select_option, mode)
                assert await page.evaluate("TX.violins.G.p.display?.mode || 'mixed'") == mode

    # A sampled process can be one very large thread. Measure a single
    # selection there, and still require switching units on multi-unit reports.
    single = await page.evaluate('TX.NU===1')
    points = await page.evaluate(DOTS, 1 if single else args.steps)
    assert len(points) >= (1 if single else 2), 'Use a populated layout with selectable dots'
    selected = set()
    for x, y in points:
        await perform('hoverDot', 'pointermove', page.mouse.move, x, y)
        hovered = await page.evaluate('TX.S.hover')
        await perform('selectDot', 'click', page.mouse.click, x, y)
        unit = await page.evaluate('TX.S.sel')
        assert unit is not None and unit==hovered, f'Expected dot {hovered} at {(x,y)}, selected {unit}'
        selected.add(unit)
    assert len(selected) >= (1 if single else 2), selected
    await page.evaluate("probe.mark('clearSelection')")
    await page.keyboard.press('Escape')
    await page.wait_for_function('TX.S.sel===null')
    await page.mouse.move(640, 320)
    await wheel('zoomPhases', 0, -8, True)
    assert await page.evaluate('TX.violins.zoomed')
    transform = "document.querySelector('#v-over').viewBox.baseVal.x"
    before = await page.evaluate(transform)
    await wheel('panPhases', 11, 0)
    assert await page.evaluate(transform) != before, 'The phase view did not pan'
    await page.evaluate("probe.mark('fitPhases')")
    await page.keyboard.press('f')
    await page.wait_for_function('!TX.violins.zoomed')

    async def scroll_columns(label):
        size = await page.evaluate("""()=>{
          const g=TX.violins.G, rail=document.querySelector('#v-scroll');
          return {columns:g.n,points:g.pts.reduce((sum,c)=>sum+c.x.length,0),
            travel:rail.scrollWidth-rail.clientWidth};
        }""")
        if size['travel'] > 0:
            await page.mouse.move(735, 360)
            step = math.ceil(size['travel']/args.steps)
            await wheel(label, step, 0)
            size['end'] = await page.evaluate(transform)
            assert size['end'] >= size['travel']-1, (step, size)
            await wheel(label, -step, 0)
            assert await page.evaluate(transform) <= 1
        return size

    async def open_tree(label):
        await click(label, '#v-over [data-add]')
        if await page.locator('#v-add [data-mode=flame][aria-pressed=true]').count():
            await click('openPickerTree', '#v-add [data-mode=spans]')

    # Add a real selectable path to the unit, then return to the exact preset.
    initial = await page.evaluate('JSON.stringify(TX.layout.state())')
    for edit in range(args.edits):
        await open_tree('openPicker')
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
        if after_edit:
            await after_edit(edit+1)

    group = None
    if args.group:
        # A filtered tree can contain thousands of locations for a few
        # selector names. All shown includes matches outside the DOM.
        await open_tree('openGroupPicker')
        await perform('searchGroup', 'input', page.locator('#v-add [data-filter]').fill, args.group)
        await click('chooseAll', '#v-add [data-all]')
        count = int((await page.inner_text('#v-add .add-count')).split()[0])
        assert count >= 2, 'Choose a group query with multiple selectable paths'
        await click('addGroup', '#v-add [data-do=one]')
        selectors = await page.evaluate("""before=>{
          const known=new Set(JSON.parse(before).main.children.map(n=>n.id));
          const roots=TX.layout.state().main.children.filter(n=>!known.has(n.id));
          if (roots.length!==1 || !roots[0].group || TX.picker.open)
            throw Error('Expected one new phase group. '+JSON.stringify({
              roots:roots.map(r=>r.group), picker:TX.picker.open,
              target:document.querySelector('#v-over [data-add]')?.dataset.add,
              message:document.querySelector('#v-add .add-error')?.innerText}));
          const size=n=>1+n.children.reduce((sum,c)=>sum+size(c),0);
          return size(roots[0])-1;
        }""", initial)
        assert 0 < selectors <= count
        group = dict(await scroll_columns('scrollGroup'), paths=count, selectors=selectors)
        await perform('undoGroup', 'keydown', page.keyboard.press, 'Control+z')
        assert await page.evaluate('JSON.stringify(TX.layout.state())') == initial

    if args.stress:
        # A first keystroke can match most of the recording. Keep that
        # search active when switching from the tree to the flame graph.
        await open_tree('browsePicker')
        await perform('broadSearch', 'input', page.locator('#v-add [data-filter]').fill, 'a')
        picker = page.locator('#v-add .add-list')
        await picker.hover()
        start = await picker.evaluate('el=>el.scrollTop')
        await wheel('scrollPicker', 0, 112)
        await page.wait_for_function('!TX.picker.preparing')
        assert await picker.evaluate('el=>el.scrollTop') > start, 'The stress workload needs enough matching paths'
        assert 0 < await picker.locator('.tree-row').count() < 100
        await click('openPickerGraph', '#v-add [data-mode=flame]')
        plot = picker.locator('.picker-plot')
        await plot.hover()
        width = await plot.evaluate('el=>el.offsetWidth')
        await wheel('zoomPicker', 0, -24, True)
        assert await plot.evaluate('el=>el.offsetWidth') > width
        await page.keyboard.press('Escape')
        assert await page.evaluate('!TX.picker.open && JSON.stringify(TX.layout.state())') == initial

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
        assert await page.evaluate('TX.scenarioOn() && !!TX.violins.G.p.simulated')
        await perform('undoWhatIf', 'keydown', page.keyboard.press, 'Control+z')
        assert await page.evaluate('!TX.scenarioOn() && !TX.violins.G.p.simulated')
    if args.extended or args.duration_cycles:
        await click('openDuration', '#range-chip')
        assert await page.locator('#range-svg .band-label').count() > 0
        if args.duration_cycles:
            assert await page.locator('#range-mode').is_visible(), 'Use a report with two filled sides'
            settle['combineDuration'] = settle['splitDuration'] = 'duration'
            for _ in range(args.duration_cycles):
                for label, mode, count in [('combineDuration', 'together', 1), ('splitDuration', 'split', 2)]:
                    await click(label, f'#range-mode [data-plots={mode}]')
                    assert await page.locator('#range-svg .range-plot').count() == count
                    assert await page.locator('#range-svg .band-label').count() > 0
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

    if args.find:
        await find('Phases')
        await click('openPhaseTable', '[data-phase-view=table]')
        await find('PhaseTable')
        await page.click('[data-phase-view=violins]')
        await page.wait_for_function('!TX.viewLoader.busy')
    await click('openTimeline', '[data-tab=timeline]')
    await find('Timeline')
    await page.evaluate("probe.mark('fitTimeline')")
    await page.keyboard.press('f')
    await page.wait_for_timeout(350)
    await page.mouse.move(740, 412)
    original = await page.evaluate('TX.nav.win()')
    await wheel('zoomTimeline', 0, -30, True)
    zoomed = await page.evaluate('TX.nav.win()')
    assert zoomed[1]-zoomed[0] < original[1]-original[0]
    await wheel('panTimeline', 18, 0)
    assert await page.evaluate('TX.nav.win()') != zoomed
    if single:
        # Exercise a tiny call inside the selected thread as well. This
        # must not allocate a flow endpoint for every recorded occurrence.
        point = await page.evaluate("""()=>{
          const c=document.querySelector('#flame-canvas').getBoundingClientRect();
          const d=Math.min(5,TX.mainDepthOf(0));
          return [c.left+c.width/2,c.top+TX.contentTop()+TX.flamePaint.axisHeight+6+(d+.5)*TX.flamePaint.rowHeight];
        }""")
        await perform('selectTimeline', 'pointerup', page.mouse.click, *point)
        assert await page.evaluate('TX.S.sel===0 && TX.S.name!==null')
        await wheel('zoomSelected', 0, -30, True)
        await click('clearTimelineName', '#name-clear')
        await click('clearTimelineUnit', 'button[data-clear][aria-label="Clear the selection"]')
        assert await page.evaluate('TX.S.sel===null && TX.S.name===null')
    await click('openWaterfall', '[data-tl=waterfall]')
    await find('Waterfall')
    if args.extended:
        # A branch fold and a change to the whole depth limit use
        # different row indexes. Exercise both before a scroll burst.
        fold = await page.evaluate("""()=>{
          const top=document.querySelector('.tl-head').getBoundingClientRect().bottom;
          const buttons=Array.from(document.querySelectorAll('.tl-row [data-fold]')).filter(button=>{
            const r=button.getBoundingClientRect();
            return r.top>=top && r.bottom<=innerHeight;
          });
          return (buttons.find(b=>!b.closest('.root')) || buttons[0])?.dataset.fold;
        }""")
        if fold is not None:
            button = f'.tl-row [data-fold="{fold}"]'
            await click('foldBranch', button)
            assert await page.locator(button).get_attribute('aria-expanded') == 'false'
            await click('unfoldBranch', button)
            assert await page.locator(button).get_attribute('aria-expanded') == 'true'
            await click('foldLevel', '.tl-folds [data-level=less]')
            await click('unfoldAll', '.tl-folds [data-level=all]')
            assert await page.locator(button).get_attribute('aria-expanded') == 'true'
    await page.mouse.move(880, 400)
    before = await page.evaluate("document.querySelector('#timeline').scrollTop")
    await wheel('scrollWaterfall', 0, 390)
    assert await page.evaluate("document.querySelector('#timeline').scrollTop") > before
    assert 0 < await page.locator('.tl-row').count() < 100

    await click('openProfile', '[data-tab=profile]')
    await find('Profile')
    if args.stress:
        await page.locator('#timeline-order summary').click()
        await click('colorThrough', '[data-slab-color=through]')
        assert await page.evaluate("TX.S.slabColors.profile==='through' && !!TX.flame.profileModel().sync.strip")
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
    if args.find:
        await find('Spans')
        await page.click('[data-tree=true]')
        await page.wait_for_function('!TX.viewLoader.busy')
        await find('SpansTree')

    await click('openSetup', '#open-setup')
    assert await page.evaluate("TX.S.view==='setup'")
    await find('Setup')
    if args.extended or args.stress:
        await click('showAllSetupPaths', '#setup-expand')
    label = '.setup-path-row:not(.root,.picked) .setup-path-label'
    if await page.locator(label).count():
        await click('selectSetupPath', label)
    if args.extended or args.stress:
        assert await page.is_visible('#setup-edit'), 'Use a recording with editable paths'
    if args.extended:
        await page.click('#setup-edit')
        await page.fill('#setup-name', 'Benchmark phase')
        await click('renameSetup', '#setup-rename')
        assert await page.evaluate("!TX.setup.dirty && TX.layout.hasName('Benchmark phase')")
    wide = None
    if args.stress:
        # Browse an actual virtualized list before applying a filter.
        paths = page.locator('#setup-paths')
        await paths.hover()
        await paths.evaluate('el=>el.scrollTop=0')
        await wheel('scrollSetupPaths', 0, 144)
        assert await paths.evaluate('el=>el.scrollTop>0')
        assert 0 < await page.locator('.setup-path-row').count() < 100
        await page.locator('.setup-heading').first.click()
        if await page.is_hidden('#setup-recording'):
            await page.locator('.setup-heading').first.click()
        assert await page.is_visible('#setup-only:not(:checked)'), 'Use two or more unfiltered recordings'
        await click('applyFilter', '#setup-only')
        assert await page.evaluate('!TX.setup.dirty && Object.values(TX.alignment.spec).some(s=>s.only)')

        # Generate the same wide layout as performance_check.py. Only the
        # scrolls are timed here. All wheel input goes through the browser.
        await page.evaluate("probe.mark('buildWide')")
        await page.evaluate("""()=>{
          TX.go('violins');
          const T=TX.layout;
          T.fresh();
          const names=T.candidates(TX.ROOT2).slice(0,75).map(r=>r.id);
          if (names.length!==75) throw Error('The stress workload requires 75 span names');
          T.addGroup(names,TX.ROOT2,'Many names');
        }""")
        await page.wait_for_function('TX.violins.G.n>=75 && TX.violins.G.pts.length===TX.violins.G.n')
        await page.keyboard.press('f')
        await page.wait_for_timeout(350)
        wide = await scroll_columns('scrollWide')
        assert wide['travel'] > 0
    return dict(measurements), chosen, wide, streams, group


async def run(pw, args, index):
    flags = {'default': [], 'canvas': ['--disable-webgl'], 'swiftshader': ARGS}
    browser = await getattr(pw, args.engine).launch(args=flags[args.renderer])
    try:
        # WebKit's offline emulation blocks file: navigation itself. Keep
        # the file origin and fail the run on any web request.
        page = await browser.new_page(viewport={'width': 1500, 'height': 900},
                                      device_scale_factor=args.density, offline=args.engine != 'webkit')
        page.set_default_timeout(12000)
        errors = []
        if args.engine == 'webkit':
            page.on('request', lambda r: errors.append('Unexpected web request') if r.url.startswith(('http:', 'https:')) else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        # Playwright WebKit can give injected mouse events timestamps far
        # outside performance.now(). Use one clock for every action in a run.
        await page.add_init_script(OBSERVE if args.engine == 'chromium' else OBSERVE + 'probe.start=()=>performance.now();')
        session = await page.context.new_cdp_session(page) if args.engine == 'chromium' else None
        begin = time.perf_counter()
        await page.goto(args.report.resolve().as_uri(), timeout=180000)
        await page.wait_for_function(f"""()=>{{
          const error = document.querySelector('#load-error:not([hidden])');
          if (error) throw Error(error.innerText);
          return {READY};
        }}""", timeout=180000)
        await page.evaluate('()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
        elapsed = round(1000*(time.perf_counter()-begin), 1)
        frames = await page.evaluate('()=>{cancelAnimationFrame(probe.frame);return probe.startupFrames}')
        info = await page.evaluate("""()=>{
          let spans=0;
          for (let k=0;k<TX.chunkCount;k++)
            for (const tree of TX.recordedChunk(k).trees) spans+=tree.rows.length/5;
          return {renderer:probe.renderer,units:TX.NU,spans,
            columns:TX.violins.G.n, index:TX.layout.stats(), roles:TX.S.side};
        }""")
        await page.wait_for_timeout(300)
        startup = await page.evaluate('probe.hasLongTasks ? probe.tasks.splice(0).map(t=>t.ms) : null')
        initial = await memory(session)
        print(f'Run {index} opened in {elapsed} ms, {info["index"]["paths"]} paths', file=sys.stderr, flush=True)
        await page.evaluate('probe.tasks.length=0')
        edit_samples = []

        async def sample_memory(completed):
            if completed not in (1, args.edits) and completed % args.memory_every:
                return
            # Wait out pending UI timers before collecting. Mark the pause
            # separately so it is never charged to the previous Undo.
            await page.evaluate("probe.mark('diagnosticGC')")
            await page.wait_for_timeout(300)
            stats = await memory(session)
            counters = await session.send('Memory.getDOMCounters')
            edit_samples.append(dict(stats, edit=completed, nodes=counters['nodes']))

        results, chosen, wide, streams, group = await exercise(page, args, sample_memory if args.memory_every else None)
        await page.wait_for_timeout(150)
        assert not errors, errors
        tasks = await page.evaluate('probe.hasLongTasks ? probe.tasks : null')
        return dict(browser=browser.version, report=info, openMs=elapsed,
                    startupFrameGapsMs=stats(frames),
                    startupTasksMs=startup, interactionTasksMs=[t['ms'] for t in tasks] if tasks is not None else None,
                    longTasks=tasks, streams=streams, editMiB=edit_samples,
                    initialMiB=initial, finalMiB=await memory(session), actionsMs=results, paths=chosen, wide=wide, group=group)
    finally:
        await browser.close()


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path)
    parser.add_argument('--runs', type=int, default=3)
    parser.add_argument('--steps', type=int, default=12)
    parser.add_argument('--edits', type=int, default=3)
    parser.add_argument('--display-cycles', type=int, default=0,
                        help='Cycle through every violin display N times before selection')
    parser.add_argument('--duration-cycles', type=int, default=0,
                        help='Combine and separate the two duration charts N times before filtering')
    parser.add_argument('--memory-every', metavar='N', type=int, default=0,
                        help='Chromium diagnostic. Collect garbage and sample memory after the first, last and every Nth undo')
    parser.add_argument('--repeat-path', action='store_true', help='Re-add the same path to measure warm edits')
    parser.add_argument('--suggest', action='store_true', help='Click Suggest layout on a fresh or unmatched recording')
    parser.add_argument('--extended', action='store_true', help='Exercise what-if, duration and a path rename through measurement updates')
    parser.add_argument('--stress', action='store_true', help='Browse broad picker matches, zoom their graph, color the profile, scroll Setup, apply a path filter and scroll 75 grouped paths')
    parser.add_argument('--continuous', action='store_true', help='Send consecutive wheel inputs without waiting for paint')
    parser.add_argument('--density', type=float, default=1, help='Device pixels per CSS pixel')
    parser.add_argument('--query', action='append', help='Search in the root picker, repeat to cycle or pass empty to omit')
    parser.add_argument('--find', type=str.strip, help='Time this toolbar search in all charts and tables, including Setup')
    parser.add_argument('--group', metavar='QUERY', help='Select all root picker matches, group them and undo')
    parser.add_argument('--engine', choices=('chromium', 'firefox', 'webkit'), default='chromium',
                        help='Playwright browser. Heap measurements and renderer flags require Chromium.')
    parser.add_argument('--renderer', choices=('default', 'canvas', 'swiftshader'), default='default')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if not args.query:
        args.query = ['Parse']
    if args.repeat_path and len(args.query)>1:
        parser.error('Choose one query to repeat a path')
    if args.runs < 1 or args.steps < 2 or args.edits < 1:
        parser.error('Use at least one run, two steps and one edit')
    if min(args.display_cycles, args.duration_cycles) < 0:
        parser.error('Cycle counts must be nonnegative')
    if args.memory_every < 0 or (args.memory_every and args.engine != 'chromium'):
        parser.error('Use --memory-every with a positive interval and Chromium')
    if not math.isfinite(args.density) or args.density <= 0:
        parser.error('Choose a positive display density')
    if args.engine != 'chromium' and args.renderer != 'default':
        parser.error('Only Chromium supports --renderer overrides')
    async with async_playwright() as pw:
        runs = [await run(pw, args, j+1) for j in range(args.runs)]
    samples = defaultdict(list)
    for result in runs:
        samples['open'].append(result['openMs'])
        for label, series in result['actionsMs'].items():
            samples[label].extend(series)
    report = dict(engine=args.engine, renderer=args.renderer, density=args.density, stress=args.stress, suggest=args.suggest,
                  startClock='event' if args.engine == 'chromium' else 'capture',
                  continuous=args.continuous, memoryEvery=args.memory_every,
                  steps=args.steps, edits=args.edits, query=args.query, group=args.group, find=args.find,
                  repeatPath=args.repeat_path, extended=args.extended, displayCycles=args.display_cycles,
                  durationCycles=args.duration_cycles,
                  summaryMs={key: stats(values) for key, values in samples.items()}, runs=runs)
    if args.output:
        args.output.parent.mkdir(exist_ok=True, parents=True)
        args.output.write_text(json.dumps(report, indent=2)+'\n')
    print(json.dumps(report['summaryMs'], indent=2))


if __name__ == '__main__':
    asyncio.run(main())
