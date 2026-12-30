#!/usr/bin/env python3
"""Verify comparison displays on working reports, including touch and export."""
import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def live_report(browser, errors, folder):
    report = Path(folder) / 'compilers.html'
    subprocess.run([sys.executable, ROOT / 'examples/setup/compilers.py', '-o', report],
                   check=True, capture_output=True)
    page = browser.new_page(viewport=dict(width=1290, height=800))
    page.on('request', lambda r: errors.append(r.url) if not r.url.startswith('file:') else None)
    page.set_default_timeout(12000)
    page.on('pageerror', lambda e: errors.append(e.stack))
    page.goto(report.as_uri())
    page.wait_for_function('window.TX?.violins?.G?.pts.length')
    trigger = page.locator('#chart-options summary')
    menu = page.locator('#violin-display')
    modes = menu.locator('button').evaluate_all('buttons=>buttons.map(b=>b.dataset.violinMode)')
    selected = menu.locator('[aria-pressed=true]')
    assert trigger.get_attribute('aria-label') == 'Violin display'
    assert modes == ['split','pooled','ranges','parallel','rain']
    assert selected.get_attribute('data-violin-mode') == 'split'
    assert menu.is_hidden()
    assert page.locator('#active-datasets .active-dataset > span:first-of-type').all_text_contents() == [
        'Main', 'Next', 'Lab', 'Fork']
    page.click('#range-chip')
    page.wait_for_selector('.range-plot .band-label')
    label = page.locator('.range-plot .band-label').last
    swatch = label.locator('rect[rx]')
    swatch.hover()
    assert page.locator('#tip').is_visible() and label.text_content() in page.locator('#tip').inner_text()
    colors = page.locator('#range-colors')
    if colors.is_visible():
        colors.check()
        label.hover()
        assert page.locator('#tip').is_visible() and label.text_content() in page.locator('#tip').inner_text()
        colors.uncheck()
    left, right = page.locator('.range-plot').evaluate_all("""plots=>plots.map(p=>
      Object.fromEntries([...p.querySelectorAll('.band-label')].map(e=>[e.textContent,e.dataset.k])))""")
    assert 'Verify plan' not in left and 'Verify plan' in right
    assert left['Emit code'] == right['Emit code']
    page.keyboard.press('Escape')
    before = page.evaluate('JSON.stringify([TX.S.side,TX.layout.state()])')
    def select(mode):
        trigger.click()
        assert page.is_hidden('#time-arrangement') and page.is_hidden('#slab-colors')
        menu.locator(f'[data-violin-mode={mode}]').click()
        assert menu.is_hidden() and selected.get_attribute('data-violin-mode') == mode
        page.wait_for_function("""m=>{
          const g=TX.violins.G;
          return (g.p.display.mode)===m && g.pts.length===g.n;
        }""", arg=mode)
    for mode in modes:
        select(mode)
        assert page.evaluate("""()=>{
          const g=TX.violins.G, p=g.p;
          const values=TX.valueFn(p.cols,p.mode,true);
          if (/NaN|Infinity/.test(document.querySelector('#v-under').innerHTML)) return false;
          return g.pts.every((points,c)=>{
            const observed=p.view.units.filter(u=>Number.isFinite(values(u,c)));
            if (points.x.length!==observed.length) return false;
            return observed.every(u=>{
              const i=points.indexOf(u), y=g.yOfU(p.scale.fwd(values(u,c)));
              return i>=0 && Math.abs(y-points.y[i])<.001 && Math.abs(points.x[i]-g.xOf(c))<=g.half+.01;
            });
          });
        }"""), mode
        assert before == page.evaluate('JSON.stringify([TX.S.side,TX.layout.state()])')
        assert bool(page.locator('.phase-dividers').count())==(mode not in ('split','pooled'))
        assert page.evaluate('TX.violins.G.p.model.cols[0].series.map(h=>h.count)') == ([256] if mode=='pooled' else [128,128])
    select('pooled')
    assert page.evaluate("""()=>{
      const h=TX.violins.G.p.model.cols[0].series[0];
      return h.count===256 && h.median===TX.median(TX.allInView().map(i=>TX.data.units[i].ms));
    }""")
    # Two Extras keep separate colors and points, including with a pooled density.
    page.evaluate("TX.report.setRole('Next','right');TX.report.setRole('Lab','extra');TX.report.setRole('Fork','extra')")
    page.wait_for_function("TX.violins.G.p.model.cols[0].series[0].count===128 && TX.violins.G.pts.length")
    for mode in modes:
        select(mode)
        assert page.locator('.phase-dividers').count()==1
        assert page.evaluate("""()=>{
          const g=TX.violins.G, {p}=g, {series,mode}=p.display;
          const xs=g.pts[0], units=TX.data.units;
          const keys=series.map(s=>s.key);
          const expected=mode==='pooled'?['muted']:['left','right'];
          if (keys.join()!==[...expected,'dataset:Lab','dataset:Fork'].join() ||
              xs.unit.length!==256 || TX.profileScope().units.length!==128) return false;
          return p.model.cols[0].series.every((h,i)=>{
            const {mid,radius,sign}=series[i];
            return h.samples.every(u=>{
              const x=(xs.x[xs.indexOf(u)]-g.xOf(0))/g.half-mid;
              return Math.abs(x)<=radius+.001 && (!sign || x*sign>=-.001);
            });
          });
        }"""),mode
    # Inspecting an Extra changes the selected profile but leaves both
    # cohorts and the speedup exactly as they were.
    pair=page.evaluate("JSON.stringify(TX.comparison.phase(TX.layout.rootKey()))")
    page.evaluate("TX.select(TX.data.units.findIndex(u=>u.g==='Lab'))")
    assert page.evaluate("TX.profileScope().units.every(i=>TX.data.units[i].g==='Lab') && TX.profileScope().units.length===64")
    assert page.evaluate("JSON.stringify(TX.comparison.phase(TX.layout.rootKey()))")==pair
    page.click('[data-tab=spans]')
    page.wait_for_function('!TX.viewLoader.busy')
    assert page.locator('#spans tbody tr[data-name]').count()>0
    assert page.locator('#active-datasets .compare-excluded').count()==3
    page.evaluate('TX.select(null)')
    page.wait_for_function('!TX.viewLoader.busy')
    assert page.evaluate('TX.profileScope().units.length===128')
    page.click('[data-tab=violins]')
    select('ranges')
    assert page.evaluate("""()=>TX.violins.G.p.model.cols[0].series.every(h=>{
      const sorted=Array.from(h.v).sort((a,b)=>a-b);
      return [.1,.25,.75,.9].every((q,i)=>h.interval[i]===TX.R.quantile(sorted,q));
    })""")
    page.evaluate("TX.report.setRole('Main','off');TX.report.setRole('Next','off')")
    for mode in modes:
        select(mode)
        assert page.evaluate("TX.violins.G.pts[0].unit.length") == 128
    page.click('[data-tab=spans]')
    page.wait_for_function('!TX.viewLoader.busy')
    assert 'Left or Right' in page.locator('#spans').inner_text()
    page.click('[data-tab=violins]')
    page.evaluate("TX.report.setRole('Main','left');TX.report.setRole('Next','right')")
    select('parallel')
    for w,h in [(568,320),(320,660)]:
        page.set_viewport_size(dict(width=w, height=h))
        trigger.press('ArrowDown')
        assert selected.evaluate('el=>el===document.activeElement')
        assert page.locator('.order-menu').evaluate("""el=>{
          const b=el.getBoundingClientRect();
          return b.left>=0 && b.right<=innerWidth && b.bottom<=innerHeight && el.scrollWidth<=el.clientWidth+1;
        }""")
        page.keyboard.press('Escape')
        assert menu.is_hidden() and trigger.evaluate('el=>el===document.activeElement')
    page.click('[data-phase-view=table]')
    assert trigger.is_hidden()
    page.click('[data-phase-view=violins]')
    page.click('[data-tab=spans]')
    assert trigger.is_hidden()
    page.click('[data-tab=violins]')
    assert selected.get_attribute('data-violin-mode') == 'parallel'
    # Exporting includes the choice, but never a second set of controls.
    for i,mode in enumerate(('parallel','split')):
        copy=Path(folder)/f'copy-{i}.html'
        copy.write_text(page.evaluate('async () => (await TX.download.build()).text()'))
        page.goto(copy.as_uri())
        page.wait_for_function('window.TX?.violins?.G?.pts.length')
        assert menu.locator('button').count()==len(modes)
        assert selected.get_attribute('data-violin-mode')==mode
        assert page.evaluate("TX.violins.G.p.display.mode")==mode
        select('split')
    page.close()

    touch = browser.new_page(viewport=dict(width=320, height=700), has_touch=True,
                             is_mobile=browser.browser_type.name!='firefox', color_scheme='dark')
    touch.on('pageerror', lambda e: errors.append(e.stack))
    touch.goto(report.as_uri())
    touch.wait_for_function('window.TX?.violins?.G?.pts.length')
    for mode in modes[1:] + modes[:1]:
        touch.tap('#chart-options summary')
        touch.tap(f'[data-violin-mode={mode}]')
        touch.wait_for_function('m=>TX.violins.G.p.display.mode===m', arg=mode)
        assert touch.evaluate('document.documentElement.scrollWidth <= innerWidth')
    touch.close()


def total_durations(browser, errors, folder):
    """Total-only traces should show a distribution even with no child paths."""
    spec = dict(format='violinoscope-report', version=2, unit='Task', layout='elapsed.json', inputs=[],
                views=[dict(id='set', name='Set', left=['A'], right=['B'], leftOutlines=['C'])])
    layout = dict(format='violinoscope-layout', version=5, name='Elapsed', unit='Task',
                  view=dict(mode='ms'), tree=dict(id='Task', span='Task'))
    (folder/'elapsed.json').write_text(json.dumps(layout))
    for scale, key in enumerate('ABC', 1):
        source = folder / (key+'.jsonl')
        spec['inputs'].append(dict(id=key, path=source.name, name='Set · '+key))
        with source.open('w') as stream:
            for i in range(1, 21):
                start = 10**15 + i*10**9
                span = dict(name='Task', traceId=f'{i:032x}', spanId=f'{i:016x}',
                            startTimeUnixNano=str(start), endTimeUnixNano=str(start+i*scale*10**6))
                print(json.dumps(span), file=stream)
    manifest, report = folder/'inputs.json', folder/'durations.html'
    manifest.write_text(json.dumps(spec))
    subprocess.run([sys.executable, ROOT/'violinoscope.py', '--report', manifest, '-o', report],
                   check=True, capture_output=True)
    page = browser.new_page(viewport=dict(width=1170, height=800))
    page.on('pageerror', lambda e: errors.append(e.stack))
    page.set_default_timeout(10000)
    page.goto(report.as_uri())
    page.wait_for_function('window.TX?.violins?.G?.pts?.[0]?.x.length')
    assert page.is_hidden('#v-start')
    assert not page.locator('#violins table').count()
    assert page.locator('#v-over [data-col="0"]').is_visible()
    assert page.evaluate('TX.violins.G.TL.y1 > TX.violins.G.TL.y0')
    assert page.locator('#active-datasets .active-dataset > span:first-of-type').all_text_contents() == list('ABC')
    page.click('[data-phase-view=table]')
    cells = page.locator('#phase-overview tbody td.phase-group')
    cells.first.wait_for()
    assert [s.strip() for s in cells.all_text_contents()] == ['10.5 ms', '21 ms', '31.5 ms']
    page.click('[data-phase-view=violins]')
    page.click('#range-chip')
    assert page.locator('.range-plot').count() == 2 and not page.locator('.band-label').count()
    assert page.locator('#range-colors').is_hidden()
    assert 'Set · C' in page.locator('#range-svg').text_content()
    page.click('[data-plots=together]')
    assert page.locator('.range-plot').count() == 1
    page.click('#range-chip')
    page.evaluate('TX.setRange([1,4])')
    page.wait_for_function('TX.violins.G.p.view.left.length===4')
    assert page.locator('#active-datasets .n').all_text_contents() == ['4', '2', '1']
    page.set_viewport_size(dict(width=375, height=720))
    page.wait_for_function('TX.violins.G.W===375')
    assert page.is_hidden('#v-start')
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    assert page.locator('#v-over [data-col="0"]').is_visible()
    page.click('#range-chip')
    assert 'NaN' not in page.locator('#range-svg').inner_html()
    spec['mixedViolinsOnly']=True
    manifest.write_text(json.dumps(spec))
    locked=folder/'mixed.html'
    subprocess.run([sys.executable, ROOT/'violinoscope.py', '--report', manifest, '-o', locked],
                   check=True, capture_output=True)
    page.goto(locked.as_uri())
    page.wait_for_function('window.TX?.violins?.G?.pts.length')
    assert page.is_hidden('#chart-options') and not page.locator('[data-violin-mode]').count()
    page.click('[data-tab=timeline]')
    assert page.is_visible('#chart-options')
    page.close()
    plain = folder/'one.html'
    subprocess.run([sys.executable, ROOT/'violinoscope.py', source, '-o', plain],
                   check=True, capture_output=True)
    page = browser.new_page()
    page.on('pageerror', lambda e: errors.append(e.stack))
    page.goto(plain.as_uri())
    page.wait_for_function('window.TX?.layout?.ready')
    assert page.evaluate("TX.S.mode==='ms'") and page.is_hidden('#v-start')
    assert page.is_hidden('#chart-options')
    page.close()


def run(engine):
    errors = []
    with sync_playwright() as pw:
        browser = getattr(pw, engine).launch()
        with tempfile.TemporaryDirectory() as folder:
            live_report(browser, errors, folder)
            total_durations(browser, errors, Path(folder))
        browser.close()
    assert not errors, errors
    print('All violin comparisons, pooled samples, compiler fixture and 320 px controls passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', choices=('chromium', 'webkit', 'firefox'), default='chromium')
    run(parser.parse_args().engine)
