#!/usr/bin/env python3
"""Named layouts, clipboard/file export, missing sources and an offline report."""
import asyncio
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from playwright.async_api import async_playwright
from browser_check import ARGS, READY

ROOT = Path(__file__).resolve().parents[1]
CLIPBOARD = """window.__clip='';window.__image=null;
Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.__clip=text;},readText:async()=>window.__clip,
write:async items=>{window.__image=await items[0].getType('image/png');}}});"""


async def preview_save(browser, report, folder):
    """The host permits scripts, but no storage, clipboard or file downloads."""
    context = await browser.new_context()
    page = await context.new_page()
    policy = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:"
    async def serve(route):
        if route.request.url.endswith('/host'):
            return await route.fulfill(content_type='text/html', body='<iframe width="1200" height="800" sandbox="allow-scripts" src="/sample"></iframe>')
        if route.request.url.endswith('/sample'):
            return await route.fulfill(content_type='text/html', body=report.read_bytes(), headers={'Content-Security-Policy':policy})
        # WebKit also routes the in-memory chart images through this hook.
        if route.request.url.startswith(('blob:','data:')):
            return await route.continue_()
        await route.abort()
    await page.route('**/*', serve)
    await page.goto('https://preview.test/host')
    frame = page.frame_locator('iframe')
    await frame.locator('#download:enabled').wait_for()
    assert await frame.locator('#toast').is_hidden()
    await frame.locator('#layouts').click()
    await frame.locator('[data-layout-new]').click()
    await frame.locator('.layout-name').fill('Edited in a preview')
    await frame.locator('.layout-name').press('Enter')
    await frame.locator('#download').click()
    text = frame.locator('#preview-layout')
    await text.wait_for()
    saved = await text.input_value()
    assert json.loads(saved)['name']=='Edited in a preview'
    await frame.locator('#preview-save button').click()
    assert await text.is_hidden()
    await frame.locator('#range-chip').click()
    await frame.locator('#range-picture:enabled').click(modifiers=['Shift'])
    image = frame.locator('#preview-picture img')
    await image.wait_for()
    assert await image.evaluate("async im=>{await im.decode();return im.naturalWidth>100 && im.naturalHeight>100}")
    assert await text.is_hidden()
    await frame.locator('#preview-save button').click()
    await page.close()
    local = await context.new_page()
    await local.goto(report.as_uri())
    await local.wait_for_function(READY)
    icon = await local.locator('head link[rel="icon"]').get_attribute('href')
    assert icon.startswith('data:image/svg+xml')
    await local.evaluate("""text=>{
      const event=new Event('paste',{bubbles:true,cancelable:true});
      Object.defineProperty(event,'clipboardData',{value:{getData:()=>text}});
      document.dispatchEvent(event);
    }""",saved)
    assert await local.locator('#layouts').get_attribute('title')=='Edited in a preview'
    async with local.expect_download() as downloaded:
        await local.click('#download')
    file=folder/'saved.html'
    await (await downloaded.value).save_as(file)
    await context.close()
    page=await browser.new_page()
    await page.goto(file.as_uri())
    await page.wait_for_function(READY)
    assert await page.locator('head link[rel="icon"]').get_attribute('href') == icon
    assert await page.evaluate("""async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return image.naturalWidth === 16 && image.naturalHeight === 16;
    }""", icon)
    assert await page.locator('#layouts').get_attribute('title')=='Edited in a preview'
    await page.context.close()


async def paste_units(page):
    # The same short label and trace ID occur in both datasets.
    hits = await page.evaluate("""()=>{
      const [a,b]=['A','B'].map(g=>TX.data.units.findIndex(u=>u.g===g));
      const ua=TX.data.units[a], ub=TX.data.units[b];
      const saved=[ua.l,ub.l];
      ua.l=ub.l='x0123';
      function paste(t){
        const clipboardData=new DataTransfer();
        clipboardData.setData('text/plain',t);
        document.dispatchEvent(new ClipboardEvent('paste',{clipboardData}));
        return TX.S.sel;
      }
      const result=[paste('  X0123 '),paste('x0123')];
      const hidden=TX.data.units[result[0]].g;
      TX.report.setRole(hidden,'off');
      TX.select(null);
      result.push(paste('x0123'),paste(ub.t));
      TX.report.setRole(hidden,hidden==='A'?'left':'right');
      TX.select(null);
      [ua.l,ub.l]=saved;
      return [result,a,b];
    }""")
    (first,second,filtered,trace),a,b=hits
    assert {first,second}=={a,b} and filtered==trace==second, hits


async def main():
    errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=ARGS)
        with tempfile.TemporaryDirectory() as folder:
            copied = Path(folder) / 'report.html'
            sample = Path(folder)/'runs.jsonl'
            subprocess.run([sys.executable, str(ROOT/'tests/synth.py'), str(sample), '--traces', '24'], check=True)
            subprocess.run([sys.executable, str(ROOT/'violinoscope.py'), 'A='+str(sample), 'B='+str(sample),
                            '-o', str(copied)], check=True, capture_output=True)
            await preview_save(browser,copied,Path(folder))
            context = await browser.new_context(offline=True, color_scheme='dark', viewport={'width': 1440, 'height': 900})
            await context.add_init_script(CLIPBOARD)
            page = await context.new_page()
            page.on('pageerror', lambda e: errors.append(str(e)))
            await page.goto(copied.as_uri())
            await page.wait_for_function(READY)
            assert await page.evaluate("TX.S.side.A==='left' && TX.S.side.B==='right' && TX.allInView().length===TX.NU")
            await paste_units(page)
            await page.click('#layouts')
            await page.click('[data-layout-new]')
            await page.fill('.layout-name', 'My layout')
            await page.press('.layout-name', 'Enter')
            assert await page.locator('#layouts').get_attribute('title') == 'My layout'
            # Projection definitions and edits autosave into the selected named layout.
            state = await page.evaluate("""() => {
              const T=TX.layout,id=T.add([T.candidates(T.rootKey())[0].id],T.rootKey())[0];T.copyOver(id);T.rename(id,'My phase');return JSON.stringify(T.state());
            }""")
            await page.click('[data-layout-load="0"]')
            assert await page.evaluate('JSON.stringify(TX.layout.state())') != state
            assert not await page.evaluate('TX.layout.undo() || TX.layout.redo()')
            await page.click('[data-layout-load="1"]')
            assert await page.evaluate('JSON.stringify(TX.layout.state())') == state
            await page.click('#layouts')
            await page.click('[data-mode=ms]')
            await page.locator('#v-stat').select_option('total')
            await page.locator('#v-scale').select_option('linear')
            # A damaged entry must not erase the other named layouts on load.
            await page.evaluate("""() => {
              const key='violinoscope.layouts.'+TX.UNIT, saved=JSON.parse(localStorage.getItem(key));
              saved.library.push({id:'broken',unit:TX.UNIT,layout:{v:7}});
              localStorage.setItem(key,JSON.stringify(saved));
            }""")
            await page.reload();await page.wait_for_function(READY)
            assert await page.evaluate('JSON.stringify(TX.layout.state())') == state
            assert await page.locator('#layouts').get_attribute('title') == 'My layout'
            view = await page.evaluate('TX.readView()')
            assert (view['mode'], view['stat'], view['linear']) == ('ms','total',True), view
            await page.evaluate("""() => {
              const key='violinoscope.tree.'+TX.UNIT, draft=JSON.parse(localStorage.getItem(key));
              draft.layout.main.children=null;
              localStorage.setItem(key,JSON.stringify(draft));
            }""")
            await page.reload()
            await page.wait_for_function(READY)
            assert await page.evaluate('JSON.stringify(TX.layout.state())') == state
            assert await page.evaluate('TX.readView()') == view
            await page.click('#layouts')
            await page.locator('[data-layout-load="1"]').press('F2')
            await page.fill('.layout-name','Renamed');await page.press('.layout-name','Enter')
            await page.locator('[data-layout-load="1"]').press('Alt+ArrowUp')
            assert await page.locator('[data-layout-load="0"]').inner_text() == 'Renamed'
            await page.click('[data-layout-export]')
            await page.wait_for_function("window.__clip.startsWith('{')")
            text = await page.evaluate('__clip')
            doc = json.loads(text)
            assert doc['format'] == 'violinoscope-layout' and doc['version'] == 5
            assert doc['tree']['span']==doc['unit'] and 'paths' not in doc
            assert await page.locator('[data-layout-export]').inner_text()=='✓'
            assert '\\u0001' not in text and 'next' not in doc
            await page.click('[data-layout-import]')
            assert await page.locator('.layout-row').count() == 3
            # File fallback remains accessible without requiring clipboard permissions.
            async with page.expect_download() as pending:
                await page.click('[data-layout-export]',modifiers=['Shift'])
            download = await pending.value
            file = Path(folder)/'layout.json';await download.save_as(file)
            assert json.loads(file.read_text())['format']=='violinoscope-layout'
            unit=doc['unit'];doc['name']='Missing names'
            doc['tree'].setdefault('children',[]).append({'id':'unrecorded','group':'Unrecorded pair','children':[{'id':'unrecorded.a','span':'Unrecorded A'},{'id':'unrecorded.b','span':'Unrecorded B'}]})
            await page.evaluate('doc=>TX.layouts.importFile(new File([JSON.stringify(doc)],"missing.json"))',doc)
            assert 'Unrecorded spans · Unrecorded A, Unrecorded B' in await page.locator('.layout-note').inner_text()
            exported=await page.evaluate('TX.layoutFiles.encode(TX.layouts.current())')
            assert any(n.get('group')=='Unrecorded pair' for n in exported['tree']['children'])
            await page.click('[data-layout-load="1"]')
            assert not await page.evaluate("TX.layout.candidates(TX.layout.rootKey(),'Unrecorded').length")
            # Invalid input leaves both the working layout and saved library unchanged.
            before=await page.evaluate('JSON.stringify(TX.layout.state())')
            bad={'unit':unit,'name':'Broken','layout':{'v':4,'groups':[['g99','Cycle',[unit+'\x01A']]],'parents':[['g99',unit+'\x01A\x01B']],'shown':['g99']}}
            await page.evaluate('doc=>TX.layouts.importFile(new File([JSON.stringify(doc)],"bad.json"))',bad)
            assert await page.evaluate('JSON.stringify(TX.layout.state())') == before
            assert 'cycle' in await page.locator('#toast').inner_text()
            # New-name editing stays within the scrollable list, even in a short window.
            await page.set_viewport_size({'width':1000,'height':480})
            for i in range(12):
                await page.click('[data-layout-new]')
                menu=await page.locator('#layout-menu').bounding_box()
                field=await page.locator('.layout-name').bounding_box()
                assert field['x']>menu['x'] and field['y']>menu['y']
                assert field['x']+field['width']<menu['x']+menu['width']
                assert field['y']+field['height']<menu['y']+menu['height']<=480
                await page.fill('.layout-name',f'Layout {i}')
                await page.press('.layout-name','Enter')
            assert await page.locator('.layout-list').evaluate('(el)=>el.scrollHeight>el.clientHeight')
            await page.set_viewport_size({'width':1440,'height':900})
            # Ask for a PNG while the projected distributions are still
            # pending. Capture the finished curves and the HTML factor labels.
            await page.click('#layouts')
            assert await page.evaluate("""async() => {
              TX.layout.fresh();const id=TX.layout.add([TX.layout.candidates(TX.layout.rootKey())[0].id])[0];
              window.__drawn=[];const original=CanvasRenderingContext2D.prototype.fillText;
              CanvasRenderingContext2D.prototype.fillText=function(text,...args){__drawn.push(String(text));return original.call(this,text,...args);};
              const {batch}=TX.tasks,resume=TX.yieldTask,finish=TX.violins.finishDots;
              let release,copy,captured;
              TX.violins.finishDots=()=>{captured=!!TX.violins.G.p.simulated;finish();};
              try {
                TX.tasks.batch=()=>({done:false});
                TX.yieldTask=()=>new Promise(resolve=>{release=resolve;});
                TX.setFactor(id,.5);
                copy=TX.download.picture();
                if (!release || !TX.viewLoader.busy || captured!==undefined) return false;
              } finally {
                TX.tasks.batch=batch;TX.yieldTask=resume;release?.();
              }
              await copy;
              TX.violins.finishDots=finish;
              return captured;
            }""")
            factor=await page.locator('#v-factors [data-pill]').first.inner_text()
            assert await page.evaluate('__image.type') == 'image/png'
            assert await page.locator('#picture').inner_text()=='✓'
            assert await page.evaluate('__image.size') > 1000
            assert factor in await page.evaluate('__drawn')
            colors=await page.evaluate("()=>{const s=getComputedStyle(document.documentElement);return [s.getPropertyValue('--tip-bg').trim(),s.getPropertyValue('--tip-fg').trim()]}")
            assert colors==['#2b3039','#f1f3f6']
            await page.click('#layouts')
            current=page.locator('[data-layout-row].on')
            original=await current.locator('[data-layout-load]').inner_text()
            original_tree=await page.evaluate('TX.layout.state()')
            await current.locator('[data-layout-lock]').click()
            assert await current.locator('[data-layout-lock]').get_attribute('aria-pressed')=='true'
            await page.evaluate('TX.layout.fresh()')
            assert await current.locator('[data-layout-load]').inner_text()==original+' copy'
            await page.get_by_role('button',name=original,exact=True).click()
            assert await page.evaluate('TX.layout.state()')==original_tree
            await page.reload()
            await page.wait_for_function('window.TX?.layout.ready && TX.violins.G')
            await page.click('#layouts')
            assert await current.locator('[data-layout-lock]').get_attribute('aria-pressed')=='true'
            assert await current.locator('[data-layout-load]').inner_text()==original
            await current.locator('[data-layout-lock]').click()
            assert await current.locator('[data-layout-lock]').get_attribute('aria-pressed')=='false'
            await context.close()
        await browser.close()
    assert not errors,errors
    print('Named layouts, projection persistence, rename/reorder, clipboard/file transfer, missing paths, PNG factors and offline HTML passed')


asyncio.run(main())
