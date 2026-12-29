#!/usr/bin/env python3
"""Exercise the standalone comparison gallery, including real example values."""
import argparse
import json
import runpy
import statistics
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / 'examples' / 'violin-modes.html'


def open_demo(browser, width, errors, mobile=False):
    page = browser.new_page(viewport=dict(width=width, height=820), has_touch=mobile,
                            is_mobile=mobile and browser.browser_type.name != 'firefox',
                            color_scheme='dark' if mobile else 'light')
    page.set_default_timeout(5000)
    page.on('pageerror', lambda e: errors.append(e.stack))
    page.on('request', lambda r: errors.append(r.url) if not r.url.startswith('file:') else None)
    page.goto(DEMO.as_uri())
    page.locator('.vm-plot svg').wait_for()
    return page


def gallery(page):
    tiles = page.locator('[data-pick]')
    plot = page.locator('.vm-plot')
    assert tiles.count() == 12
    shapes = set()
    for tile in tiles.all():
        tile.click()
        assert tile.get_attribute('aria-pressed') == 'true'
        assert page.locator('.vm-mode').inner_text() == tile.inner_text().strip()
        drawing = plot.inner_html()
        assert not any(token in drawing for token in ('NaN', 'Infinity', 'undefined'))
        shapes.add(drawing)
    assert len(shapes) == tiles.count()
    assert plot.locator('g[data-series="0 1"]').count()
    page.click('[data-id="2"] [data-role="0"]')
    assert plot.locator('g[data-series="0 1 2"]').count()
    page.locator('[data-id="3"] input').uncheck()
    assert 'each side' in page.locator('.vm-caption').inner_text()
    page.click('[data-pick=split]')
    assert page.locator('[data-id="2"] [data-role="0"]').get_attribute('aria-pressed') == 'true'
    assert not page.locator('[data-id="3"] input').is_checked()
    page.click('[data-pick=mixed]')
    page.click('[data-id="3"] [data-role="0"]')
    assert page.locator('[data-id="3"] input').is_checked()
    assert plot.locator('g[data-series="0 3"]').count()
    page.click('[data-size=small]')
    assert plot.locator('path').evaluate_all('els=>els.every(p=>p.getBBox().width<=48.1)')
    page.click('[data-pick=dots]')
    sample = page.locator('.vm-example')
    for i, count in enumerate([256, 256, 256, 346, 34, 256]):
        sample.select_option(str(i))
        assert plot.locator('circle').count() == count
        assert f'{count} calls' in page.locator('.vm-stats').inner_text()
    # The last sample matches the offline Setup walkthrough exactly.
    fixture = runpy.run_path(str(ROOT / 'examples/setup/compilers.py'))
    for i, name in enumerate(fixture['PROJECTS']):
        expected = sorted((int(row['endTimeUnixNano']) - int(row['startTimeUnixNano'])) / 1e6
                          for row in fixture['recording'](name) if row['name'] == 'Run rules')
        dots = plot.locator(f'[data-series="{i}"] circle')
        actual = dots.evaluate_all('els=>els.map(e=>parseFloat(e.dataset.tooltip.split(" · ")[1]))')
        assert actual == expected
        assert page.locator(f'[data-id="{i}"] [data-read]').inner_text() == f'{statistics.median(expected):.1f} ms'
    plot.hover()
    assert '%' in page.locator('[data-id="0"] [data-read]').inner_text()
    page.mouse.move(1, 1)
    assert 'ms' in page.locator('[data-id="0"] [data-read]').inner_text()
    for i in range(3):
        page.locator(f'[data-id="{i}"] input').uncheck()
    assert page.locator('[data-id="3"] input').is_disabled()
    assert plot.locator('circle').count() == 64


def touch(page):
    row = page.locator('[data-id="1"]')
    if page.evaluate('matchMedia("(pointer:coarse)").matches'):
        row.locator('.vm-role').select_option('0')
    else:
        row.locator('[data-role="0"]').tap()
    assert page.locator('.vm-plot [data-series="0 1"]').count()
    page.locator('.vm-example').select_option('3')
    for mode in ('mixed', 'layers', 'ranges', 'delta'):
        page.locator('[data-pick=' + mode + ']').tap()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert page.locator('.vm-panel').evaluate('el=>el.scrollWidth <= el.clientWidth + 1')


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
    assert len(modes) == 12 and selected.get_attribute('data-violin-mode') == 'mixed'
    assert menu.is_hidden()
    assert page.locator('#active-datasets .active-dataset > span:first-of-type').all_text_contents() == [
        'Main', 'Next', 'Lab', 'Fork']
    page.click('#range-chip')
    page.wait_for_selector('.range-plot .band-label')
    label = page.locator('.range-plot .band-label').last
    swatch = label.locator('rect[rx]')
    swatch.hover()
    assert page.locator('#tip').is_visible() and label.text_content() in page.locator('#tip').inner_text()
    page.get_by_role('checkbox', name='Group colors').uncheck()
    label.hover()
    assert page.locator('#tip').is_visible() and label.text_content() in page.locator('#tip').inner_text()
    page.get_by_role('checkbox', name='Group colors').check()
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
          return (g.p.display?.mode || 'mixed')===m && g.pts.length===g.n;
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
    # One narrow cluster can fit entirely between two uniform grid points.
    # Each dataset must contribute, and each point must stay in its band.
    assert page.evaluate("""()=>{
      const {p}=TX.violins.G;
      const spec={...p,cols:[p.cols[0]],scale:{fwd:x=>x}};
      const value=i=>(TX.data.units[i].g==='Main' ? 10000 : 1)+(i%7)/100;
      const steps=TX.violinDisplay.prepareSteps(spec,'stacked',value);
      let step;
      do {step=steps.next();} while (!step.done);
      const {series,combined:{grid,bands,peak}}=step.value.cols[0];
      return bands.every(({inner,outer},i)=>{
        const h=series[i];
        if (!outer.some((v,j)=>v>inner[j])) return false;
        return h.u.every((u,j)=>{
          const b=grid.findIndex(v=>v>=u), a=b-1, t=(u-grid[a])/(grid[b]-grid[a]);
          const at=v=>v[a]*(1-t)+v[b]*t;
          const x=Math.abs(h.offset(j))*peak;
          return x>=at(inner)-1e-8 && x<=at(outer)+1e-8;
        });
      });
    }""")
    select('pooled')
    assert page.evaluate("""()=>{
      const h=TX.violins.G.p.display.cols[0].filled[0];
      return h.count===256 && h.median===TX.median(TX.allInView().map(i=>TX.data.units[i].ms));
    }""")
    # Reference outlines never enter the pool. Dots remain separately selectable.
    page.evaluate("TX.report.setRole('Lab','leftOutlines');TX.report.setRole('Fork','marker')")
    page.wait_for_function("TX.violins.G.p.display.cols[0].filled[0].count===128 && TX.violins.G.pts.length")
    assert page.evaluate("""()=>{
      const g=TX.violins.G;
      return g.p.outlines[0].id==='Lab' && g.pts[0].unit.length===192;
    }""")
    select('ranges')
    assert page.evaluate("""()=>TX.violins.G.p.display.cols[0].filled.every(h=>{
      const sorted=Array.from(h.v).sort((a,b)=>a-b);
      return [.1,.25,.75,.9].every((q,i)=>h.interval[i]===TX.R.quantile(sorted,q));
    })""")
    page.evaluate("TX.report.setRole('Main','off');TX.report.setRole('Next','off')")
    for mode in modes:
        select(mode)
        assert page.evaluate("TX.violins.G.pts[0].unit.length") == 64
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
    for i,mode in enumerate(('parallel','mixed')):
        copy=Path(folder)/f'copy-{i}.html'
        copy.write_text(page.evaluate('async () => (await TX.download.build()).text()'))
        page.goto(copy.as_uri())
        page.wait_for_function('window.TX?.violins?.G?.pts.length')
        assert menu.locator('button').count()==len(modes)
        assert selected.get_attribute('data-violin-mode')==mode
        assert page.evaluate("TX.violins.G.p.display?.mode || 'mixed'")==mode
        select('mixed')
    page.close()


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
        gallery(open_demo(browser, 1160, errors))
        touch(open_demo(browser, 320, errors, mobile=True))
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
