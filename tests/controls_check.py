"""Exercise column dividers, chart controls and chip alignment in an offline report."""
import asyncio
import tempfile
from pathlib import Path

from playwright.async_api import async_playwright
from browser_check import ARGS
from comparison_check import make_report


async def drag(page, handle, delta):
    box = await handle.bounding_box()
    x, y = box['x']+box['width']/2, box['y']+box['height']/2
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x+delta,y,steps=4)
    await page.mouse.up()


async def main():
    with tempfile.TemporaryDirectory() as tmp:
        url = make_report(Path(tmp))
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(args=ARGS)
            page = await browser.new_page(viewport={'width':1440,'height':900})
            errors = []
            page.on('pageerror',lambda e:errors.append(str(e)))
            await page.goto(url)
            await page.wait_for_function('window.TX?.violins?.G && TX.layout.ready')
            top = await page.locator('#controls').bounding_box()
            scale = await page.locator('#v-scale').bounding_box()
            assert scale['y'] >= top['y']+top['height']+8
            await page.select_option('#v-scale','linear')
            await page.select_option('#v-stat','mean')
            assert await page.evaluate("TX.S.linear && TX.S.stat==='mean'")
            assert not await page.locator('#violins [role=separator]').count()
            await page.evaluate("TX.setFactor('parse',.5)")
            await page.locator('#v-factors button').first.click()
            field = page.get_by_role('textbox',name='Factor')
            await field.fill('invalid');await field.press('Enter')
            assert await field.is_visible()
            await field.fill('0');await field.press('Enter')
            assert await page.evaluate("TX.S.factors.get('parse')===0")
            assert await page.locator('#v-factor-menu').is_hidden()
            for tab,mode,table in [('violins','table','#phase-overview table'),('profile','table','#spans table')]:
                await page.evaluate('([tab,mode])=>TX.go(tab,mode)',[tab,mode])
                head=page.locator(table+' th').first
                last=page.locator(table+' th:not(.table-fill)').last
                assert await last.get_by_role('separator').count()==1
                if tab=='violins':
                    value=page.locator(table+' th:has(+ th[data-resize-with-previous])').last
                    assert await value.get_by_role('separator').count()==0
                    baseline=(await value.bounding_box())['width']
                    speedup_width=(await last.bounding_box())['width']
                    await last.get_by_role('separator').press('ArrowRight')
                    assert abs((await value.bounding_box())['width']-baseline-8)<2
                    assert abs((await last.bounding_box())['width']-speedup_width)<2
                    await last.get_by_role('separator').press('Home')
                assert await page.locator(table).evaluate("""t=>{
                  const p=t.parentElement,s=getComputedStyle(p);
                  return t.offsetWidth>=p.clientWidth-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight)-1;
                }""")
                assert await page.locator(table).evaluate("""t=>{
                  const first=t.tHead.rows[0].cells[0], body=t.tBodies[0].querySelector('tr[data-phase],tr[data-name]').cells[0];
                  const handle=first.querySelector('.column-grip'), grip=handle.getBoundingClientRect();
                  const r=body.getBoundingClientRect();
                  return Math.abs(grip.right-parseFloat(getComputedStyle(handle,'::after').right)-r.right)<.6 && first.offsetHeight===body.offsetHeight &&
                    getComputedStyle(first).backgroundColor===getComputedStyle(document.body).backgroundColor;
                }""")
                handle=head.get_by_role('separator')
                before=(await head.bounding_box())['width']
                await drag(page,handle,40)
                assert abs((await head.bounding_box())['width']-before-40)<2,(tab,before,await head.bounding_box())
                if tab=='violins': await head.locator('button[data-sort]').first.click()
                else: await head.click()
                assert abs((await head.bounding_box())['width']-before-40)<2
                await handle.press('ArrowRight')
                assert abs((await head.bounding_box())['width']-before-48)<2
                await handle.press('Home')
            await page.evaluate("TX.spans.pick('Parse')")
            chip = await page.locator('#name-text').bounding_box()
            clear = await page.locator('#name-clear').bounding_box()
            assert chip['height']==clear['height'] and chip['y']==clear['y']
            await page.evaluate("TX.go('timeline','waterfall')")
            head=page.locator('.tl-headcell')
            before=(await head.bounding_box())['width']
            await drag(page,head.get_by_role('separator'),50)
            assert abs((await head.bounding_box())['width']-before-50)<2
            assert await page.locator('[data-timeline=unit]').is_hidden()
            await page.click('#timeline-order summary');await page.click('[data-timeline=unit]')
            assert await page.evaluate("TX.S.timeline==='unit' && !document.getElementById('timeline-order').open")
            # Repeat the chart at the same zoom. A label change reuses the measured span assignments.
            await page.evaluate("TX.go('timeline','chart')")
            await page.evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
            await page.evaluate("""()=>{
              TX.go('violins');TX.layout.rename('parse','Renamed Parse');
              const original=TX.layout.partOfRow;window.partReads=0;
              TX.layout.partOfRow=(...a)=>{partReads++;return original(...a);};
              TX.go('timeline','chart');
            }""")
            await page.evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
            assert await page.evaluate('partReads')==0
            assert not errors,errors
            await browser.close()


if __name__=='__main__':
    asyncio.run(main())
