#!/usr/bin/env python3
"""Chrome and perf input retain their distinct timing semantics in an offline page."""
import asyncio
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from playwright.async_api import async_playwright
from browser_check import ARGS, READY
from perf_script import write_samples

ROOT = Path(__file__).resolve().parents[1]


async def main():
    errors = []
    with tempfile.TemporaryDirectory(prefix='violinoscope-profiler-') as folder:
        folder = Path(folder)
        for i in range(2):
            (folder/f'unit-{i}.json').write_text(json.dumps({'beginningOfTime':1700000000000000+i*10000,'traceEvents':[
                {'ph':'X','name':'ExecuteCompiler','ts':0,'dur':1000,'pid':1,'tid':1},
                {'ph':'X','name':'Frontend','ts':0,'dur':800,'pid':1,'tid':1},
                {'ph':'X','name':'Total Frontend','ts':0,'dur':800,'pid':1,'tid':2,'args':{'count':1}},
            ]}))
        (folder/'cpu.perf.txt').write_text('''compiler 10/10 1.000000: 1000000 cpu-clock:u:
    aa leaf (/compiler)
    bb main (/compiler)

compiler 10/10 2.000000: 2000000 cpu-clock:u:
    cc other (/compiler)
    bb main (/compiler)
''')
        with (folder/'many.perf.txt').open('w') as stream:
            write_samples(stream,threads=1401,samples=1)
        for name,pattern in [('chrome','unit-*.json'),('perf','cpu.perf.txt'),('many','many.perf.txt')]:
            subprocess.run([sys.executable,str(ROOT/'violinoscope.py'),f'{name}={folder/pattern}',
                            '--timeline','unit','-o',str(folder/f'{name}.html')],check=True,capture_output=True)
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=ARGS)
            context = await browser.new_context(offline=True,viewport={'width':1440,'height':820})
            async def opened(name, workers=True):
                page = await context.new_page()
                page.on('pageerror',lambda e:errors.append(str(e)))
                if not workers:
                    await page.add_init_script('window.Worker=undefined')
                elif name=='many':
                    await page.add_init_script("""window.starts=window.reads=0;
                      window.Worker=class extends Worker {
                        constructor(url) {
                          starts++;
                          if (BLOCKED) throw Error('Worker disabled');
                          super(url);
                        }
                        postMessage(...args) {reads++;super.postMessage(...args);}
                      }""".replace('BLOCKED',json.dumps(workers=='blocked')))
                await page.goto((folder/f'{name}.html').as_uri())
                await page.wait_for_function(READY)
                return page
            # Base64 permits whitespace. Exercise the oversized-part path,
            # transfer and exact re-export with a small, known call tree.
            marker='data-chunk="0" data-gzip>'
            source=(folder/'perf.html').read_text()
            payload=source.split(marker,1)[1].split('</script>',1)[0]
            (folder/'large.html').write_text(source.replace(marker,marker+' '*(4*1024*1024),1))
            for workers in (True,False):
                page=await opened('large',workers)
                assert await page.evaluate('TX.recordedChunk(0).trees[0].rows instanceof Int32Array')==workers
                assert await page.evaluate("TX.profile.focusTree('main').callees.dur")==3
                archived=await page.evaluate('async()=>(await TX.download.build()).text()')
                assert archived.split(marker,1)[1].split('</script>',1)[0].strip()==payload.strip()
                await page.close()
            # One decoder handles a stream of small parts. An unavailable
            # worker falls back once. Both preserve fractional clocks.
            for workers in (True,'blocked'):
                page=await opened('many',workers)
                state=await page.evaluate("""()=>{
                  const [a,b]=TX.recordedChunk(0).trees.map(t=>t.rows);
                  return [TX.chunkCount,starts,reads,a.constructor.name,a[3],b[3],
                    ArrayBuffer.isView(a) && a.buffer===b.buffer && b.byteOffset===a.byteLength,
                    TX.chunksLoaded(),TX.recordedChunk(7).trees.length];
                }""")
                typed=workers is True
                assert state==[8,1,8 if typed else 0,'Float64Array' if typed else 'Array',
                               1000.001,1000.002,typed,8,1],state
                await page.close()
            page = await opened('chrome')
            assert await page.evaluate('TX.data.units.length')==2
            assert await page.evaluate('TX.data.units.map(u=>u.l)')==['unit-0','unit-1']
            assert await page.evaluate("TX.profile.focusTree('Frontend').callees.dur")==1.6
            assert await page.evaluate('TX.S.timeline')=='unit'
            assert await page.evaluate('TX.nav.model().dMax')==2
            await page.evaluate("TX.go('timeline');TX.nav.arrange('wall')")
            assert await page.evaluate('TX.nav.model().dMax')==11
            await page.click('#timeline-order summary')
            await page.click('[data-slab-color=slab]')
            async with page.expect_download() as pending:
                await page.click('#download')
            await (await pending.value).save_as(folder/'saved.html')
            restored = await opened('saved')
            assert await restored.evaluate('TX.S.timeline')=='wall'
            assert await restored.evaluate('TX.S.slabColors.timeline')=='slab'
            await restored.close()
            await page.close()
            page = await opened('perf')
            assert await page.evaluate('TX.meta.sampled_cpu')
            assert await page.evaluate('TX.data.units[0].ms')==3
            assert await page.locator('[data-tab="timeline"]').inner_text()=='Samples'
            await page.click('[data-tab="timeline"]')
            assert await page.evaluate('TX.S.tab')=='timeline'
            assert await page.locator('#tl-modes').get_attribute('aria-label')=='Samples'
            assert await page.locator('#timeline-order summary').get_attribute('aria-label')=='Samples options'
            await page.keyboard.press('?')
            assert await page.inner_text('#keys details[open] summary')=='Flame graph and Samples'
            assert 'Timeline' not in await page.locator('#keys').inner_text()
            await page.keyboard.press('Escape')
            await page.click('#timeline-order summary')
            assert await page.locator('#time-arrangement').is_hidden()
            assert await page.locator('[data-slab-color=through]').is_visible()
            await page.keyboard.press('Escape')
            assert await page.evaluate('TX.S.flame')=='time'
            assert await page.evaluate('TX.nav.model().dMax-TX.nav.model().dMin')==3
            assert await page.evaluate('TX.nav.model().gaps.length')==0
            await page.click('[data-tab="setup"]')
            await page.locator('.setup-path-label').first.wait_for()
            assert await page.locator('.setup-heading').count() >= 1
            assert 'Timeline' not in await page.locator('#setup').inner_text()
            await page.evaluate("TX.go('timeline','waterfall')")
            await page.wait_for_function('document.querySelectorAll(".tl-row").length>0')
            assert await page.locator('.tl-critical-toggle').is_hidden()
            await page.evaluate("TX.go('profile','flame')")
            assert await page.evaluate('TX.flame.profileModel().total')==3
            await page.evaluate("TX.go('profile','table')")
            assert 'Segments' in await page.locator('#spans').inner_text()
            # Numeric cells stay inside their columns, including a selected unit and a narrow viewport.
            for width in (1440, 850, 600, 360, 320):
                await page.set_viewport_size({'width':width,'height':820})
                await page.evaluate("TX.select(0);TX.render();document.querySelector('#spans').scrollLeft=0")
                await page.wait_for_timeout(80)
                assert await page.evaluate('''()=>[...document.querySelectorAll('.spans-table td.num')].every(cell=>{
                  const box=cell.getBoundingClientRect(), range=document.createRange();range.selectNodeContents(cell);
                  const text=range.getBoundingClientRect();return text.left>=box.left+3&&text.right<=box.right-3;
                })'''), width
                assert await page.evaluate('''()=>[...document.querySelectorAll('.spans-table td.time')].every(cell=>{
                  const value=cell.querySelector('.v').getBoundingClientRect(),bar=cell.querySelector('.meter').getBoundingClientRect();
                  return innerWidth<540 ? !bar.width : bar.left-value.right>=7;
                })'''), width
                assert await page.evaluate('''()=>{
                  const el=document.querySelector('#spans'), row=el.querySelector('tr[data-name]');
                  const rect=sel=>row.querySelector(sel).getBoundingClientRect();
                  if (rect('.time').right>innerWidth) return false;
                  el.scrollLeft=el.scrollWidth;
                  return rect('.name').left>=0 && rect('.name').right<innerWidth-100;
                }'''),width
            assert not errors,errors
            await browser.close()
    print('Offline Chrome/perf: units, CPU periods, sample order, profiles and waterfall passed')


if __name__=='__main__': asyncio.run(main())
