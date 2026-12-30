#!/usr/bin/env python3
"""The toolbar follows the view. Search never changes selection or edit history."""
import argparse
import asyncio
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.async_api import async_playwright
from browser_check import ARGS, opened
from setup_check import ROOT, settled


async def footprint(page):
    """Search can cover toolbar controls, but must never add a line."""
    field=page.locator('#find-input')
    height="document.querySelector('#controls').offsetHeight"
    for w in (1460,1280,1024,802,620,390,320):
        await page.set_viewport_size(dict(width=w,height=780))
        await page.evaluate('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))')
        before=await page.evaluate(height)
        if w>=1200:
            # Timeline picks the recording and the span together. Even a long
            # span name must leave room for both the label and its controls.
            await page.evaluate("""()=>{
              TX.select(TX.allInView()[0],{keepWindow:true});
              TX.spans.pick('A very long span name that would normally wrap the toolbar');
            }""")
            assert await page.evaluate(height)==before, w
            assert await page.evaluate("""()=>{
              const el=s=>document.querySelector(s);
              return el('#name-text b').offsetWidth>0 && el('#sel-chip b').offsetWidth>0 &&
                el('#range-chip').offsetWidth>60 &&
                el('#download').getBoundingClientRect().right<=el('#controls').getBoundingClientRect().right+1;
            }"""), w
            await page.evaluate('TX.select(null);TX.spans.pick(null)')
        await page.keyboard.press('/')
        await field.fill('run')
        assert await page.evaluate(height)==before, w
        assert await page.evaluate("""()=>{
          const box=document.querySelector('#find-box').getBoundingClientRect();
          const controls=document.querySelector('#controls').getBoundingClientRect();
          const field=document.querySelector('#find-input').getBoundingClientRect();
          return field.width>=100 && box.left>=controls.left-1 && box.right<=controls.right+1 &&
            [...document.querySelectorAll('#controls button, #controls summary')].every(el=>{
              if (el.closest('#find') || !el.checkVisibility({visibilityProperty:true})) return true;
              const b=el.getBoundingClientRect();
              return b.left>=box.right || b.right<=box.left || b.bottom<=box.top || b.top>=box.bottom;
            });
        }"""), w
        await field.blur()
        assert await field.is_hidden(), w
        assert await page.evaluate(height)==before, w
        assert await page.is_visible('#find-open.active')
        assert not await page.locator('[data-find-covered]').count()
        await page.keyboard.press('Escape')
        assert not await field.input_value() and not await page.locator('#find-open.active').count()


async def touch(browser,report,errors):
    page=await browser.new_page(viewport=dict(width=320,height=660),has_touch=True)
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.set_default_timeout(6000)
    await page.goto(report.as_uri())
    await page.wait_for_function('window.TX?.violins?.G?.pts.length')
    await page.tap('#chart-options summary')
    await page.tap('[data-violin-mode=rain]')
    await page.wait_for_function("TX.violins.G.p.display.mode==='rain'")
    height=await page.locator('#controls').evaluate('el=>el.offsetHeight')
    await page.tap('#find-open')
    await page.fill('#find-input','run')
    await page.tap('#find-next')
    assert await page.inner_text('#find-count')=='2/2'
    assert await page.locator('#controls').evaluate('el=>el.offsetHeight')==height
    await page.tap('#find-close')
    assert await page.is_hidden('#find-input') and not await page.evaluate('TX.find.term')
    await page.close()


async def search(page):
    await page.set_viewport_size(dict(width=390, height=780))
    field=page.locator('#find-input')
    count=page.locator('#find-count')
    trigger=page.locator('#find-open')
    assert await field.is_hidden()
    assert await page.locator('#undo,#redo,#help,#range-clear,#spans-summary').count()==0
    await page.keyboard.press('Control+/')
    assert await field.is_hidden()
    await page.click('#comparison-presets')
    await page.locator('#dataset-roles input:checked').first.focus()
    await page.keyboard.press('/')
    assert await field.evaluate('el=>el===document.activeElement')
    assert await page.is_hidden('#dataset-menu')
    await field.fill('Emit code')
    assert await count.inner_text()=='1/1'
    await page.wait_for_function('document.querySelector("#v-scroll").scrollLeft>0')
    assert await page.evaluate('TX.find.current.item.cols[TX.find.current.i].id')=='emit'
    await field.fill('run')
    assert await count.inner_text()=='1/2'
    await field.press('ArrowDown')
    assert await count.inner_text()=='2/2'
    await field.press('ArrowUp')
    assert await count.inner_text()=='1/2'
    await field.press('Enter')
    assert await field.is_hidden() and await count.text_content()=='1/2'
    assert 'run' in await trigger.get_attribute('title')
    await page.click('[data-phase-view=table]')
    assert await field.is_hidden()
    assert await field.input_value()=='run'
    assert await page.locator('#phase-overview mark').count()==2
    await trigger.click()
    assert await count.inner_text()=='2'
    await page.click('[data-tab=spans]')
    assert await field.is_hidden()
    await page.click('#find-open')
    await field.fill('Run rules')
    assert await count.inner_text()=='1'
    await field.press('Enter')
    assert await field.is_hidden() and await page.locator('#spans tbody tr[data-name]').count()==1
    await page.click('[data-tree=true]')
    assert await count.text_content()=='3'
    await page.click('[data-tab=profile]')
    await page.wait_for_function('!TX.viewLoader.busy')
    assert await field.is_hidden()
    await page.keyboard.press('/')
    assert await field.input_value()=='Run rules'
    await page.click('#find-prev')
    assert await count.inner_text()=='3/3'
    assert await page.evaluate('TX.find.current.item.rects[TX.find.current.i].node.name')=='Run rules'
    await page.click('[data-tab=timeline]')
    await page.wait_for_function('!TX.viewLoader.busy')
    # Hold the first scan. Enter must still visit its match after folding.
    await page.evaluate("""()=>{
      const {batch}=TX.tasks, resume=TX.yieldTask;
      TX.tasks.batch=steps=>{TX.tasks.batch=batch;return {done:false};};
      TX.yieldTask=()=>new Promise(resolve=>{TX.yieldTask=resume;window.finishSearch=resolve;});
    }""")
    await page.keyboard.press('/')
    assert await count.inner_text()=='…'
    await field.press('Enter')
    assert await field.is_hidden()
    await page.evaluate('finishSearch()')
    await page.wait_for_function('TX.find.current && document.querySelector("#find-count").textContent==="1/256"')
    await page.click('[data-tl=waterfall]')
    await page.click('#timeline [data-level=none]')
    await page.keyboard.press('/')
    await field.press('Shift+Enter')
    assert await field.is_hidden() and await count.text_content()=='256/256'
    await page.locator('#timeline .tl-row.on .nm',has_text='Run rules').wait_for()
    await page.keyboard.press('Escape')
    await page.wait_for_function('!document.querySelector("#timeline .tl-row.on") && !TX.find.current')
    assert await field.input_value()==''
    await page.click('#chart-options summary')
    await page.keyboard.press('/')
    assert not await page.evaluate('document.querySelector("#chart-options").open')
    assert await field.evaluate('el=>el===document.activeElement')
    await page.click('#open-setup')
    await settled(page)
    assert await field.is_hidden()
    await page.keyboard.press('/')
    await field.fill('Compile query ')
    await field.press('/')
    assert await field.input_value()=='Compile query /'
    await field.fill('"Run rules"')
    await field.press('Enter')
    assert await field.is_hidden()
    await trigger.click()
    assert await count.inner_text()=='1/3'
    await page.click('#find-next')
    assert await count.inner_text()=='2/3' and await field.is_visible()
    await field.press('Enter')
    assert await field.is_hidden() and await count.text_content()=='2/3'
    await trigger.click()
    await page.click('#find-close')
    assert await field.is_hidden() and await page.locator('.setup-path-label').count()>3
    await page.click('[data-tab=violins]')
    assert await field.input_value()=='run'
    await page.keyboard.press('Escape')
    assert await field.is_hidden()
    assert await page.evaluate('TX.S.sel===null && TX.S.name===null && !TX.picked.size && !TX.history.next("undo")')


async def folded_phases(page):
    await page.set_viewport_size(dict(width=1320,height=790))
    child=page.locator('#phase-overview [data-phase=push]')
    measured=await child.locator('td.num').all_text_contents()
    assert measured
    await page.click('[data-toggle=rules]')
    assert not await child.count()
    await page.keyboard.press('/')
    field=page.locator('#find-input')
    await field.fill('Push predicates')
    assert await child.locator('td.num').all_text_contents()==measured
    await field.press('Control+z')
    assert not await page.evaluate('TX.layout.open("rules")')
    await field.press('Escape')
    assert not await child.count()
    await page.keyboard.press('Control+z')
    assert await child.locator('td.num').all_text_contents()==measured
    await page.click('[data-phase-view=violins]')
    await page.locator('#v-over [data-add]').first.click()
    await page.locator('#v-add [data-mode=flame]').focus()
    await page.keyboard.press('/')
    assert await page.evaluate('document.activeElement.matches("#v-add [data-filter]")')
    assert await field.is_hidden()
    await page.keyboard.press('Escape')


async def history(page):
    await page.set_viewport_size(dict(width=1320,height=790))
    await page.evaluate("TX.layout.rename('parse','Parse phase')")
    await page.click('#open-setup')
    await settled(page)
    rules=page.locator('.setup-path-label',has_text='Run rules')
    await rules.nth(1).click()
    await page.keyboard.press('m')
    await settled(page)
    assert await rules.count()==1
    await page.click('[data-tab=violins]')
    await page.evaluate("TX.setFactor('parse',.5)")
    selector=page.locator('#chart-options summary')
    await selector.press('/')
    assert await page.evaluate("document.activeElement.id==='find-input'")
    await page.keyboard.press('Escape')
    await selector.press('Control+z')
    assert await page.evaluate("!TX.S.factors.size")
    await selector.press('Control+Shift+z')
    assert await page.evaluate("TX.S.factors.get('parse')")==.5
    await page.click('[data-tab=profile]')
    await page.keyboard.press('Control+z')
    assert await page.evaluate("!TX.S.factors.size && !!Object.keys(TX.alignment.spec).length")
    await page.keyboard.press('Control+z')
    await settled(page)
    assert await page.evaluate("TX.S.tab==='profile' && !Object.keys(TX.alignment.spec).length")
    assert await page.evaluate("TX.layout.label('parse')")== 'Parse phase'
    await page.keyboard.press('Control+z')
    assert await page.evaluate("TX.layout.label('parse')")=='Parse'
    assert await page.evaluate('!TX.history.next("undo")')
    await page.keyboard.press('Control+Shift+z')
    assert await page.evaluate("TX.layout.label('parse')")=='Parse phase'
    await page.keyboard.press('Control+Shift+z')
    await settled(page)
    assert await page.evaluate("TX.S.tab==='profile' && Object.keys(TX.alignment.spec).length>0")
    await page.keyboard.press('Control+Shift+z')
    assert await page.evaluate("TX.S.factors.get('parse')")==.5
    await page.click('#open-setup')
    await settled(page)
    await page.click('#setup-expand')
    await settled(page)
    assert await rules.count()==1
    # Undo across both owners and branch. No stale redo may reappear.
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await settled(page)
    assert await rules.count()==3
    await page.click('[data-tab=spans]')
    await page.evaluate("TX.layout.rename('parse','Second')")
    assert await page.evaluate('!TX.history.next("redo")')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+Shift+z')
    assert await page.evaluate('!TX.history.next("redo")')
    await page.click('#open-setup')
    await settled(page)
    assert await rules.count()==3


async def run(engine):
    with tempfile.TemporaryDirectory() as folder:
        report=Path(folder)/'compiler.html'
        subprocess.run([sys.executable,ROOT/'examples/setup/compilers.py','-o',report],check=True,capture_output=True)
        async with async_playwright() as pw:
            browser=await getattr(pw,engine).launch(args=ARGS if engine=='chromium' else [])
            errors=[]
            page=await opened(browser, report.as_uri(), errors)
            page.set_default_timeout(6000)
            await footprint(page)
            await search(page)
            await folded_phases(page)
            await history(page)
            await touch(browser,report,errors)
            assert not errors,errors
            await browser.close()
    print('Shared search and chronological undo across all views passed')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine',choices=('chromium','webkit','firefox'),default='chromium')
    asyncio.run(run(parser.parse_args().engine))
