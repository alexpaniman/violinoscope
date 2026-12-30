#!/usr/bin/env python3
"""Check comparison arithmetic, curves and saved presets through the offline viewer."""
import asyncio
import json
import math
import random
import statistics
from pathlib import Path
import subprocess
import sys
import tempfile

from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
from check_report import ARGS


def make_report(path):
    spec = {'format': 'violinoscope-report', 'version': 2, 'unit': 'Request',
            'layout': 'layout.json', 'options': {'label_attr': 'query.name'}, 'inputs': [],
            'views': [{'id': 'base', 'name': 'Base', 'left': ['M'], 'right': ['P'], 'leftOutlines': ['A']}]}
    preset = {'format': 'violinoscope-layout', 'version': 5, 'unit': 'Request',
              'tree': {'id': 'Request', 'span': 'Request', 'open': True,
                       'children': [{'id': 'parse', 'span': 'Parse'}, {'id': 'new', 'span': 'New'},
                                    {'id': 'part', 'span': 'Part', 'open': True,
                                     'children': [{'id': 'step', 'span': 'Step'}]}]}}
    (path / 'layout.json').write_text(json.dumps(preset))
    for group, runs in [('M', [('q1', 10), ('q1', 30), ('q2', 60), ('old', 80)]),
                        ('P', [('q1', 12), ('q2', 30), ('q2', 50), ('new', 80)]),
                        ('A', [('q1', 15), ('q2', 35), ('q3', 25)]),
                        ('Other', [('q1', 90), ('q2', 80)])]:
        spans = []
        for i, (label, ms) in enumerate(runs, 1):
            root = {'name': 'Request', 'traceId': f'{i:032x}', 'spanId': '1'*16,
                    'startTimeUnixNano': '1000000000', 'endTimeUnixNano': str(1000000000+ms*1000000),
                    'attributes': [{'key': 'query.name', 'value': {'stringValue': label}}]}
            spans.extend([root, {**root, 'name': 'Parse', 'parentSpanId': root['spanId'], 'spanId': '2'*16,
                                 'endTimeUnixNano': str(1000000000+ms*500000)}])
            for j, offset in enumerate((0.55, 0.8)):
                start = 1000000000 + int(ms*1000000*offset)
                part = {**root, 'name': 'Part', 'spanId': str(4+j)*16, 'parentSpanId': root['spanId'],
                        'startTimeUnixNano': str(start), 'endTimeUnixNano': str(start+100000)}
                spans.extend([part, {**part, 'name': 'Step', 'spanId': str(6+j)*16, 'parentSpanId': part['spanId']}])
            if group == 'P':
                spans.append({**root, 'name': 'New', 'parentSpanId': root['spanId'], 'spanId': '3'*16,
                              'endTimeUnixNano': root['startTimeUnixNano']})
        filename = group+'.json'
        (path / filename).write_text(json.dumps({'resourceSpans': [{'scopeSpans': [{'spans': spans}]}]}))
        spec['inputs'].append({'id': group, 'path': filename, 'workload': 'other' if group == 'Other' else 'common'})
    (path / 'report.json').write_text(json.dumps(spec))
    subprocess.run([sys.executable, str(ROOT/'violinoscope.py'), '--report', str(path/'report.json'),
                    '-o', str(path/'comparison.html')], check=True, capture_output=True)
    return (path/'comparison.html').as_uri()


async def set_role(page,name,role):
    await page.locator('#comparison-presets').click()
    field=page.get_by_role('radiogroup',name=name,exact=True).locator(f'input[value="{role}"]')
    await field.check()
    assert await field.is_checked()
    await field.press('Escape')
    assert await page.locator('#comparison-presets').evaluate("el=>el===document.activeElement")


async def check(browser, path):
    page = await browser.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    await page.goto(make_report(path))
    await page.wait_for_function('window.TX?.violins?.G')
    original = await page.evaluate('EXPLORER_SUMMARY')
    select = page.locator('#comparison-presets')
    assert await page.locator('#dataset-preset-name').inner_text() == 'Base'
    assert await page.locator('#dataset-roles [role=radiogroup]').count() == 4
    assert await page.locator('#active-datasets .active-dataset').count()==3
    assert 'Other' not in await page.locator('#active-datasets').inner_text()
    await page.locator('#comparison-presets').press('Enter')
    assert await page.get_by_label('Other',exact=True).is_visible()
    assert await page.locator('[data-preset-load="0"]').is_visible()
    group=page.get_by_role('radiogroup',name='Other',exact=True)
    choices=group.get_by_role('radio')
    assert await choices.count()==4
    assert await group.locator('.dataset-choice svg').count()==4
    assert await choices.evaluate_all('els => els.every(e => e.ariaLabel === e.closest("label").title)')
    off=group.get_by_role('radio',name='Off')
    assert await off.is_checked()
    await off.press('ArrowLeft')
    field=group.get_by_role('radio',name='Extra')
    assert await field.is_checked()
    assert await page.locator('#dataset-preset-name').inner_text()=='Custom'
    assert await field.evaluate('el=>el===document.activeElement')
    await page.locator('[data-preset-load="0"]').click()
    assert await off.is_checked()
    await page.locator('#comparison-presets').press('Escape')
    assert await page.get_by_label('Other',exact=True).is_hidden()
    assert await page.locator('#report-views,#report-info').count() == 0
    await page.get_by_role('button', name='Time', exact=True).click()
    await page.evaluate("TX.setFactor('parse',0.5)")
    await page.wait_for_function("TX.violins.G.p.simulated && TX.violins.G.p.view.extras.size === 1")
    curves = await page.locator('#v-under path').evaluate_all("""paths => paths.filter(p=>['A','What-if · A'].includes(p.textContent))
      .map(p=>[p.textContent,p.getAttribute('stroke'),p.hasAttribute('stroke-dasharray')])""")
    assert curves and any(name == 'A' and not dashed for name, _, dashed in curves)
    assert any(name == 'What-if · A' and dashed for name, _, dashed in curves)
    assert len({color for _, color, _ in curves}) == 1
    await page.locator('#whatif-clear').click()
    assert await page.locator('#views button').evaluate_all('(tabs)=>tabs.map(t=>t.firstChild.textContent)') == [
        'Phases','Flame graph','Timeline','Spans','Setup']
    await page.click('[data-tab=spans]')
    assert await page.locator('#spans').is_visible() and await page.locator('#table-modes').is_visible()
    await page.click('[data-tab=profile]')
    assert await page.locator('#prof-modes').is_visible()
    await page.click('[data-prof=compare]')
    assert await page.locator('#dataset-preset-name').inner_text()=='Base'
    await select.click()
    await page.locator('[data-preset-load="0"]').click()
    await page.locator('[data-preset-close]').click()
    assert await page.locator('#overview-canvas').is_visible()
    assert await page.get_by_role('img',name='Comparison flame graph').is_visible()
    values=await page.evaluate("""()=>{
      const h=TX.flame.profileModel(), v=h.sync.rects[0].node.value;
      return [v.left,v.right,v.delta,v.speed,v.count,h.total];
    }""")
    assert len(values) == 6 and all(abs(a-b)<1e-9 for a,b in zip(values,[40,26,-14,40/26,2,33])), values
    await page.keyboard.press('w')
    await page.wait_for_function('TX.flame.heavyWindow()[1]-TX.flame.heavyWindow()[0]<0.9')
    await page.evaluate("TX.select(TX.data.units.findIndex(u=>u.g==='M' && u.l==='q1'))")
    assert await page.evaluate('TX.flame.profileModel().sync.rects[0].node.value.count') == 1
    await page.click('[data-tab=violins]')
    await page.click('[data-phase-view=table]')
    assert not await page.locator('#v-scale').is_visible()
    assert await page.locator('th [data-sort=left] svg title').text_content()=='Reference for speedup'
    assert await page.locator('th.phase-group [data-sort]').evaluate_all("""buttons=>
      buttons.length===3 && buttons.every(b=>b.querySelector('svg path')?.getAttribute('fill')===TX.T[b.dataset.sort])""")
    assert await page.locator('.phase-table td.phase-name').first.evaluate("el=>getComputedStyle(el).boxShadow!=='none'")
    await page.click('[data-stat=mean]')
    assert await page.locator('[data-phase="Request"] td.num').all_inner_texts() == ['20 ms','12 ms','1.67×','N/A']
    await page.evaluate('TX.select(null)')
    overview=page.locator('#phase-overview')
    root=overview.locator('[data-phase="Request"]')
    assert await root.locator('td.num').all_inner_texts() == ['45 ms','43 ms','1.54×','25 ms' ]
    assert await root.locator('.range-mark').count()==3
    assert await overview.locator('[data-phase="new"] td.num').all_inner_texts()==['N/A','0 ms','N/A','N/A']
    assert await overview.locator('[data-phase="part"] [aria-label*="have gaps"]').count()==3
    await page.click('[data-stat=total]')
    assert await root.locator('td.num').all_inner_texts() == ['180 ms','172 ms','1.54×','75 ms' ]
    await page.click('[data-mode=share]')
    assert await root.locator('td.num').all_inner_texts() == ['100%','100%','1.54×','100%' ]
    value=await overview.locator('[data-phase="part"] td.num').first.inner_text()
    assert value == await page.evaluate('TX.fmtPct(4*0.2/180)'),value
    await page.click('[data-mode=parent]')
    assert await root.locator('td.num').first.inner_text()=='N/A'
    assert await overview.locator('[data-phase="step"] td.num').first.inner_text()=='100%'
    assert await overview.locator('[data-phase="parse"] td.num').first.inner_text()=='50%'
    await page.click('[data-phase-view=violins]')
    await page.evaluate("TX.layout.hide('part'); TX.setFactor('step',0.5)")
    vals=await page.evaluate("""()=>{
      const cols=TX.columnsFor(), c=cols.findIndex(col=>col.id==='step');
      const ms=TX.data.units[0].ms;
      return [TX.valueFn(cols,'parent',true)(0,c),0.2/ms,
              TX.valueFn(cols,'parent',false)(0,c),0.1/(ms-0.1)];
    }""")
    assert abs(vals[0]-vals[1])<1e-9 and abs(vals[2]-vals[3])<1e-9,vals
    await page.evaluate("TX.layout.unskip('part'); TX.setFactor('step',0)")
    assert await page.evaluate("""()=>{const cols=TX.columnsFor(); return Number.isNaN(
      TX.valueFn(cols,'parent',false)(0,cols.findIndex(col=>col.id==='step')));}""")
    await page.evaluate("TX.setFactor('step',1)")
    await page.click('[data-mode=share]')
    assert await page.locator('#v-scale').is_visible()
    labels=await page.locator('#v-over g').filter(has=page.locator('title')).all_text_contents()
    assert any('observations · total100%' in label for label in labels),labels
    await page.select_option('#v-stat','mean')
    assert 'observations · mean100%' in await page.locator('#v-over').text_content()
    await page.click('[data-mode=ms]')
    await page.select_option('#v-stat','median')
    await page.click('[data-phase-view=table]')
    assert await root.locator('td.num').all_inner_texts()==['45 ms','40 ms','1.54×','25 ms' ]
    original_order=await overview.locator('tbody tr').evaluate_all('rs=>rs.map(r=>r.dataset.phase)')
    btn=overview.locator('[data-sort="right"]')
    for direction in ['descending','ascending','none']:
        await btn.click()
        assert await btn.locator('..').get_attribute('aria-sort') == direction
        ids=await overview.locator('tbody tr').evaluate_all('rs=>rs.map(r=>r.dataset.phase)')
        assert ids.index('part') < ids.index('step')
        if direction=='descending': assert ids.index('parse') < ids.index('part') < ids.index('new')
        if direction=='ascending': assert ids.index('new') < ids.index('part') < ids.index('parse')
        if direction=='none': assert ids==original_order
    assert await overview.locator('th.phase-ratio').count()==1
    assert not await overview.locator('[data-sort="ratio:dataset:A"]').count()
    await overview.locator('[data-sort="dataset:A"]').click()
    await overview.locator('[data-level="none"]').click()
    assert not await overview.locator('[data-phase="step"]').count()
    await page.keyboard.press('/')
    field=page.get_by_role('searchbox',name='Find a phase')
    await field.fill('stEp')
    assert await overview.locator('[data-phase="step"] mark').inner_text()=='Step'
    assert await overview.locator('[data-phase="part"]').is_visible()
    assert await page.evaluate("!TX.layout.open('part')")
    await field.press('Escape')
    assert not await overview.locator('[data-phase="step"]').count()
    await overview.locator('[data-level="more"]').click()
    assert await overview.locator('[data-phase="step"]').is_visible()
    await overview.locator('[data-toggle="part"]').click()
    assert not await overview.locator('[data-phase="step"]').count()
    await overview.locator('[data-toggle="part"]').click()
    assert await overview.locator('[data-phase="step"]').is_visible()
    await set_role(page,'A','left')
    pooled=await page.evaluate("TX.comparison.phase(TX.layout.rootKey()).left")
    assert abs(pooled-((10+30+15)/3+(60+35)/2)/2)<1e-9
    await set_role(page,'P','off')
    assert await overview.locator('thead th[scope=col]').count()==2
    await page.click('[data-tab=profile]')
    assert await page.locator('[data-prof=compare]').is_disabled()
    await set_role(page,'A','extra')
    await set_role(page,'M','off')
    await page.click('[data-tab=violins]')
    assert await overview.locator('thead th[scope=col]').count()==2
    assert not await overview.locator('th.phase-ratio').count()
    await set_role(page,'M','left')
    await page.click('[data-tab=profile]')
    await set_role(page,'Other','right')
    await page.click('[data-prof=compare]')
    v=await page.evaluate('TX.flame.profileModel().sync.rects[0].node.value')
    assert v['independent'] and v['count']==0 and abs(v['speed']-(160/3)/85)<1e-9, v
    assert await page.locator('#dataset-roles .compare-excluded[data-g=A]').count()==1
    assert await page.evaluate("TX.T.left!==TX.T.right && TX.T[TX.sideKey('A')]!==TX.T.left")
    await page.evaluate("TX.select(TX.data.units.findIndex(u=>u.g==='M' && u.l==='q1'))")
    assert await page.evaluate('TX.flame.profileModel().sync.rects.length')==0
    await page.evaluate('TX.select(null)')
    assert not await page.locator('#flame select').count()
    await select.click()
    await page.locator('[data-preset-load="0"]').click()
    await page.locator('[data-preset-close]').click()
    await page.locator('[data-prof=compare]').click()
    await select.click()
    async def name(button,value):
        await page.locator(button).click()
        await page.get_by_label('Preset name',exact=True).fill(value)
        await page.get_by_label('Preset name',exact=True).press('Enter')
    await name('[data-preset-new]','Graph')
    await name('[data-preset-copy]','Copy')
    await name('[data-preset-rename="2"]','My copy')
    await page.locator('[data-preset-load="2"]').press('Alt+ArrowUp')
    assert await page.locator('[data-preset-load="1"]').inner_text()=='My copy'
    grip=await page.locator('[data-preset-drag="1"]').bounding_box()
    last=await page.locator('[data-preset-row="2"]').bounding_box()
    await page.mouse.move(grip['x']+7,grip['y']+8)
    await page.mouse.down()
    await page.mouse.move(last['x']+12,last['y']+last['height']-2,steps=5)
    assert await page.locator('[data-drop=after]').count()==1
    await page.mouse.up()
    assert await page.locator('[data-preset-load="2"]').inner_text()=='My copy'
    await page.locator('[data-preset-close]').click()
    await set_role(page,'P','extra')
    await set_role(page,'A','right')
    await select.click()
    await page.locator('[data-preset-update]').click()
    await page.locator('[data-preset-load="1"]').click()
    assert await page.get_by_label('P',exact=True).locator('input[value=right]').is_checked()
    assert await page.locator('#flame').is_visible()
    await page.reload()
    await page.wait_for_function('window.TX?.violins?.G')
    assert await page.locator('#dataset-preset-name').inner_text()=='Graph'
    await select.click()
    await page.locator('[data-preset-load="2"]').click()
    assert await page.get_by_label('A',exact=True).locator('input[value=right]').is_checked()
    await page.locator('[data-preset-delete="2"]').click()
    assert await page.locator('[data-preset-row]').count()==2
    await page.locator('[data-preset-close]').click()
    await page.click('#range-chip')
    await page.wait_for_function('!TX.range.preparing')
    plots=page.locator('#range-svg .range-plot')
    assert await plots.count()==2
    assert await page.locator('#range-mode [data-plots=split]').get_attribute('aria-pressed')=='true'
    assert await plots.evaluate_all("""plots=>{
      const labels=p=>[...p.querySelectorAll('.band-label')].map(e=>e.textContent);
      const [a,b]=plots.map(labels);
      const colors=Array.from(plots[0].querySelectorAll('path.band'),p=>p.dataset.hue);
      const runs=colors.filter((v,i)=>!i || colors[i-1]!==v);
      return a.length && b.length && (runs.length===new Set(runs).size ||
          !document.querySelector('#range-colors').parentElement.hidden) &&
        plots[0].querySelector('.range-bars').dataset.side==='left' &&
        plots[1].querySelector('.range-bars').dataset.side==='right';
    }""")
    await plots.last.locator('.band-label').first.hover()
    assert await page.locator('#range-svg .band.on').count()==2
    assert await page.locator('#tip').is_visible()
    colors=page.locator('#range-colors')
    assert not await colors.is_checked()
    grouped=await colors.is_visible()
    if grouped:
        await colors.check()
        assert await page.locator('#tip').is_hidden()
    await plots.first.locator('.band-label').last.hover()
    assert await page.locator('#range-svg .band.on').count()==2
    await page.click('#range-mode [data-plots=together]')
    await page.wait_for_function('!TX.range.preparing')
    assert await plots.count()==1 and await plots.locator('.range-bars').count()==2
    assert await colors.is_checked()==grouped
    await page.click('#range-mode [data-plots=split]')
    await page.wait_for_function('!TX.range.preparing')
    # Both charts use a single range. Dragging over the second chart moves
    # the existing grips and commits the selection only on pointerup.
    chart=await plots.last.locator('path.band').first.bounding_box()
    await page.evaluate("window.band=document.querySelector('#range-svg .band')")
    await page.mouse.move(chart['x']+10,chart['y']+4)
    await page.mouse.down()
    await page.mouse.move(chart['x']+chart['width']*.75,chart['y']+6,steps=4)
    assert await page.evaluate("band.isConnected && !TX.S.range && document.querySelector('#range-svg .range-mask').width.baseVal.value>0")
    await page.mouse.up()
    assert await page.evaluate('TX.S.range?.length===2')
    selected=await page.evaluate('TX.S.range')
    if grouped:
        await colors.press('Space')
    assert not await colors.is_checked() and await page.evaluate('TX.S.range')==selected
    await page.click('#range-all')
    box=await page.locator('#range-resize').bounding_box()
    svg=page.locator('#range-svg')
    old_w,old_h=await svg.evaluate('el=>[el.clientWidth,el.clientHeight]')
    await page.mouse.move(box['x']+5,box['y']+5)
    await page.mouse.down()
    await page.mouse.move(box['x']-120,box['y']+55,steps=5)
    await page.mouse.up()
    await page.wait_for_function('w=>document.getElementById("range-svg").clientWidth>w+60',arg=old_w)
    async with page.expect_download() as pending:
        await page.click('#range-picture',modifiers=['Shift'])
    png=path/'time.png'
    await (await pending.value).save_as(png)
    assert png.read_bytes()[:8]==b'\x89PNG\r\n\x1a\n'
    await page.locator('#range-resize').dblclick()
    await page.wait_for_function('([w,h])=>{const s=document.getElementById("range-svg");return s.clientWidth===w && s.clientHeight===h}',arg=[old_w,old_h])
    blob=await page.evaluate("async () => (await TX.download.build()).text()")
    assert await page.evaluate('EXPLORER_SUMMARY') == original
    (path/'copy.html').write_text(blob)
    await page.goto((path/'copy.html').as_uri())
    await page.wait_for_function('window.TX?.violins?.G')
    saved = await page.evaluate('EXPLORER_SUMMARY')
    settings = {'datasetPresets', 'pathMatching', 'timeline', 'slabColors', 'violinMode'}
    edits = {key: saved['meta'][key] for key in settings}
    assert edits['violinMode']=='split'
    assert saved == {**original, 'meta': {**original['meta'], **edits}}
    assert await page.get_by_label('P',exact=True).locator('input[value=extra]').is_checked()
    await select.click()
    assert await page.locator('[data-preset-load="1"]').inner_text()=='Graph'
    await name('[data-preset-rename="1"]', 'Renamed')
    assert await page.locator('[data-preset-load="1"]').inner_text()=='Renamed'
    # Editing imported presets must leave the downloaded report's source data intact.
    assert await page.evaluate('EXPLORER_SUMMARY') == saved
    # Empty preset libraries and all-disabled datasets still have one usable entry point.
    while await page.locator('[data-preset-delete]').count():
        await page.locator('[data-preset-delete]').last.click()
    for off in await page.get_by_role('radio',name='Off',exact=True).all():
        await off.check()
    assert await page.locator('#dataset-preset-name').is_hidden()
    assert await page.locator('#active-datasets').inner_text()=='No active datasets'
    await page.set_viewport_size({'width':360,'height':520})
    menu=page.locator('#dataset-menu')
    await page.wait_for_function("""()=>{const r=document.querySelector('#dataset-menu').getBoundingClientRect();
      return r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight;}""")
    await select.press('Escape')
    await select.press('Enter')
    first=menu.get_by_role('radiogroup',name='M',exact=True)
    assert await first.get_by_role('radio',name='Off').evaluate('el=>el===document.activeElement')
    await first.get_by_role('radio',name='Left',exact=True).check()
    await page.locator('[data-preset-new]').click()
    await page.get_by_label('Preset name',exact=True).fill('Only M')
    await page.get_by_label('Preset name',exact=True).press('Enter')
    assert await page.locator('#dataset-preset-name').inner_text()=='Only M'
    await page.locator('#dataset-menu [data-preset-load]').first.press('Escape')
    assert await menu.is_hidden() and await select.evaluate('el=>el===document.activeElement')
    await select.press('Enter')
    assert await page.locator('[data-preset-load="0"]').evaluate('el=>el===document.activeElement')
    await page.locator('[data-tab=violins]').click()
    await page.locator('#layouts').click()
    assert await page.locator('#layout-menu').is_visible() and await menu.is_hidden()
    assert not errors, errors
    await page.close()


async def numeric_oracle(browser, folder):
    # Compare visible values and speeds with calculations made from the source timings.
    rng = random.Random(58587)
    samples = [{}, {}]
    for side, dataset in enumerate(['L','R']):
        spans = []
        for q in range(side*3,45+side*3):
            values = samples[side][q] = []
            for repeat in range(rng.randrange(1,5)):
                trace = f'{len(spans)+1:032x}'
                root = {'traceId':trace, 'spanId':'1'*16, 'name':'Unit',
                        'startTimeUnixNano':'0', 'endTimeUnixNano':'100000000',
                        'attributes':[{'key':'query', 'value':{'stringValue':str(q)}}]}
                spans.append(root)
                if rng.randrange(4):
                    ms = rng.randrange(35)
                    values.append(ms)
                    spans.append({**root,'spanId':'2'*16,'parentSpanId':root['spanId'],
                                  'name':'Phase','endTimeUnixNano':str(ms*1000000)})
        (folder/f'{dataset}.json').write_text(json.dumps(spans))
    layout={'format':'violinoscope-layout','version':5,'unit':'Unit',
            'tree':{'id':'Unit','span':'Unit','open':True,'children':[{'id':'part','span':'Phase'}]}}
    (folder/'layout.json').write_text(json.dumps(layout))
    manifest={'format':'violinoscope-report','version':2,'unit':'Unit','layout':'layout.json',
              'options':{'label_attr':'query'},
              'inputs':[{'id':k,'path':k+'.json'} for k in ['L','R']],
              'views':[{'name':'Forward','id':'lr','left':['L'],'right':['R']},
                       {'name':'Reverse','id':'rl','left':['R'],'right':['L']}]}
    (folder/'report.json').write_text(json.dumps(manifest))
    target=folder/'numbers.html'
    subprocess.run([sys.executable,str(ROOT/'violinoscope.py'),'--report',str(folder/'report.json'),
                    '-o',str(target)],check=True,capture_output=True)
    page=await browser.new_page()
    await page.goto(target.as_uri())
    await page.wait_for_function('window.TX?.layout?.ready && TX.violins.G')
    shared=[q for q in samples[0].keys() & samples[1].keys() if samples[0][q] and samples[1][q]]
    for preset,left,right in [('lr',*samples),('rl',*reversed(samples))]:
        await page.evaluate('id=>TX.report.select(id)',preset)
        await page.click('[data-tab=profile]')
        await page.click('[data-prof=compare]')
        v=await page.evaluate("""()=>TX.flame.profileModel().sync.rects.find(r=>r.node.name==='Phase').node.value""")
        means=[statistics.mean(statistics.mean(side[q]) for q in shared) for side in [left,right]]
        assert v['count']==len(shared)
        assert all(math.isclose(v[k],n) for k,n in zip(['left','right','speed'],[*means,means[0]/means[1]])), v
        await page.click('[data-tab=violins]')
        await page.click('[data-phase-view=table]')
        await page.click('[data-mode=ms]')
        row=page.locator('#phase-overview [data-phase=part]')
        for stat,overall,per_query in [('mean',statistics.mean,statistics.mean),
                                       ('median',statistics.median,statistics.median),
                                       ('total',sum,statistics.mean)]:
            await page.click(f'[data-stat={stat}]')
            values=await row.locator('td.num').all_text_contents()
            expected=[overall([n for group in side.values() for n in group]) for side in [left,right]]
            # The UI displays three significant digits. Speed uses paired query statistics.
            for shown,ms in zip(values,expected):
                number,unit=shown.split()
                assert math.isclose(float(number)*(1000 if unit=='s' else 1),ms,rel_tol=.005),(stat,shown,ms)
            combine=statistics.median if stat=='median' else statistics.mean
            a,b=[combine([per_query(side[q]) for q in shared]) for side in [left,right]]
            assert math.isclose(float(values[2].removesuffix('×')),a/b,rel_tol=.005),values
    await page.close()


async def main():
    with tempfile.TemporaryDirectory() as directory:
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=ARGS)
            await check(browser,Path(directory))
            await numeric_oracle(browser,Path(directory))
            await browser.close()
    print('Comparison graph, phase table, Extras, preset library and offline export passed')


if __name__ == '__main__':
    asyncio.run(main())
