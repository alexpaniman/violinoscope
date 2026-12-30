"""Exercise column dividers, chart controls and chip alignment in an offline report."""
import asyncio
import struct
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


async def check_png(page,button):
    # Test the canvas actually handed to the PNG encoder. A single-line
    # key used to run off the edge on small displays.
    await page.evaluate("""()=>{
      const prototype=CanvasRenderingContext2D.prototype, draw=prototype.fillText;
      const encode=HTMLCanvasElement.prototype.toBlob, lines=new WeakMap();
      prototype.fillText=function(text,x,y,...rest){
        if (!lines.has(this.canvas)) lines.set(this.canvas,[]);
        lines.get(this.canvas).push({text,x,y,end:x+this.measureText(text).width});
        return draw.call(this,text,x,y,...rest);
      };
      HTMLCanvasElement.prototype.toBlob=function(...args){
        window.pngText=lines.get(this);
        prototype.fillText=draw;
        HTMLCanvasElement.prototype.toBlob=encode;
        return encode.apply(this,args);
      };
    }""")
    async with page.expect_download() as downloaded:
        await page.click(button,modifiers=['Shift'])
    data=(await (await downloaded.value).path()).read_bytes()
    assert data.startswith(b'\x89PNG\r\n\x1a\n')
    width,height=struct.unpack('>II',data[16:24])
    key=await page.evaluate('pngText')
    assert key and width<=320*3 and height>0
    labels={item['text'] for item in key}
    if button=='#range-picture':
        histogram=set(await page.locator('#range-svg .range-series text:first-of-type').all_text_contents())
        assert not histogram.intersection(labels)
        labels.update(histogram)
    assert {'M','P','A'} <= labels,labels
    if button=='#picture':
        assert len({item['y'] for item in key})>=2,key
    assert all(0<=item['x']<item['end']<=width/3 and 0<item['y']<height/3 for item in key),key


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
            # Cycling through more what-if columns than the cache holds
            # must not evict the measured distributions at a fixed scale.
            assert await page.evaluate("""()=>{
              const {S}=TX, factors=S.factors;
              const prepare=()=>TX.prepare('share',false);
              const initial=prepare().model.cols;
              try {
                for (let i=0;i<Math.ceil(200/initial.length);i++) {
                  S.factors=new Map([['parse',.1+i/1000]]);
                  TX.project();
                  const p=prepare();
                  if (!p.simulated || !p.model.cols.every((c,k)=>c===initial[k])) return false;
                }
                return true;
              } finally {S.factors=factors;TX.project();}
            }""")
            await page.evaluate("TX.setFactor('parse',.5)")
            await page.locator('#v-factors button').first.click()
            field = page.get_by_role('textbox',name='Factor')
            # Hold two projected distributions. The user can keep typing
            # and the last request wins even if the older one finishes last.
            await page.evaluate("""()=>{
              const {batch}=TX.tasks, resume=TX.yieldTask, waiting=[];
              TX.tasks.batch=()=>({done:false});
              TX.yieldTask=()=>new Promise(resolve=>waiting.push(resolve));
              window.finishFactors=async()=>{
                TX.tasks.batch=batch; TX.yieldTask=resume;
                const current=TX.viewLoader.pending, count=waiting.length;
                while (waiting.length) {waiting.pop()();await resume();}
                await current;
                return count;
              };
            }""")
            for value in ('.37','.62'):
                await page.evaluate("value=>TX.setFactor('parse',Number(value))",value)
                assert await field.evaluate('el=>el===document.activeElement && !el.closest("[inert]")')
                assert float(await field.input_value())==float(value)
                assert await page.evaluate('TX.viewLoader.busy && !TX.proj()')
            assert await page.evaluate('finishFactors()')==2
            assert await page.evaluate('!TX.viewLoader.busy && TX.violins.G.p===TX.prepare(TX.S.mode,TX.S.linear)')
            assert await page.evaluate('TX.proj()===TX.layout.project(TX.S.factors)')
            assert await field.evaluate('el=>el===document.activeElement')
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
                    speedup=page.locator(table+' th[data-resize-with-previous]').last
                    speedup_width=(await speedup.bounding_box())['width']
                    await speedup.get_by_role('separator').press('ArrowRight')
                    assert abs((await value.bounding_box())['width']-baseline-8)<2
                    assert abs((await speedup.bounding_box())['width']-speedup_width)<2
                    await speedup.get_by_role('separator').press('Home')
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
            await page.click('#chart-options summary');await page.click('[data-timeline=unit]')
            assert await page.evaluate("TX.S.timeline==='unit' && !document.getElementById('chart-options').open")
            # With all four profile modes visible, the label and options
            # must wrap together. Neither the menu nor Fit covers a handle.
            for width,height in [(320,568),(390,680),(568,320),(640,480)]:
                await page.set_viewport_size({'width':width,'height':height})
                for tab,mode in [('timeline','chart'),('profile','flame')]:
                    await page.evaluate('([tab,mode])=>TX.go(tab,mode)',[tab,mode])
                    await page.click('#chart-options summary')
                    assert await page.evaluate("""()=>{
                      const box=s=>document.querySelector(s).getBoundingClientRect();
                      const modes=box('.chart-modes .seg:not([hidden])'), control=box('#chart-options summary');
                      const menu=box('.order-menu'), fit=box('#ov-fit');
                      return Math.abs(modes.top+modes.height/2-control.top-control.height/2)<1 &&
                        menu.left>=0 && menu.right<=innerWidth && menu.bottom<=innerHeight &&
                        fit.left>box('#overview-canvas').right && fit.right<=innerWidth;
                    }"""), (width,tab)
                    await page.keyboard.press('Escape')
            await page.set_viewport_size({'width':1440,'height':900})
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
            # A fresh report needs a way into the editor without hunting
            # for a tiny icon. Exercise the same choices at phone width.
            await page.evaluate("""()=>{
              TX.spans.pick(null);TX.go('violins','violins');TX.layout.fresh();
              TX.data.units[0].l='a-very-long-recorded-file-name-'.repeat(12);
            }""")
            await page.set_viewport_size({'width':320,'height':568})
            await page.wait_for_function("TX.violins.G.W===320")
            assert await page.is_hidden('#v-start')
            assert not await page.locator('#violins[data-guide]').count()
            starts=page.locator('#v-over').get_by_role('button')
            assert await starts.count()==2
            await starts.first.focus()
            await page.keyboard.press('?')
            assert await page.evaluate("document.activeElement.id==='keys-close'")
            assert await page.inner_text('#keys details[open] summary')=='Phases'
            await page.evaluate("""()=>{
              window.savedRuns=TX.RUNS;
              TX.RUNS=Array.from({length:51},(_,i)=>({...savedRuns[0],label:'Run '+i+' '+('x'.repeat(90))}));
            }""")
            await page.click('#keys-report summary')
            await page.wait_for_selector('#keys-runs li')
            assert await page.locator('#keys-runs li').count()==25
            assert await page.locator('#keys-body').evaluate('el=>el.scrollWidth===el.clientWidth')
            await page.click('#keys-next')
            await page.click('#keys-next')
            assert await page.locator('#keys-runs li').count()==1
            assert 'Run 50' in await page.inner_text('#keys-runs')
            assert await page.is_disabled('#keys-next')
            await page.click('#keys-prev')
            assert 'Run 25' in await page.inner_text('#keys-runs')
            await page.evaluate("TX.RUNS=savedRuns")
            await page.keyboard.press('?')
            assert await page.is_hidden('#keys')
            assert await starts.first.evaluate("el=>el===document.activeElement")
            for button in await starts.all():
                assert await button.evaluate("""b=>{
                  const box=b.getBoundingClientRect();
                  return box.top>document.querySelector('#controls').getBoundingClientRect().bottom &&
                    box.left>=0 && box.right<=innerWidth && box.bottom<=innerHeight &&
                    b.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
                }""")
            await page.keyboard.press('Enter')
            assert await page.locator('#v-add [data-filter]').is_visible()
            await page.click('#v-add [data-do=close]')
            assert await starts.first.evaluate("el=>el===document.activeElement")
            await starts.last.press('Space')
            assert await page.is_visible('#v-add [data-filter]')
            await page.keyboard.press('Escape')
            assert await starts.last.evaluate("el=>el===document.activeElement")
            await page.evaluate('TX.setRange([0,0.00001])')
            assert await page.inner_text('#v-start-heading')=='No spans in view'
            await page.click('#v-start-main')
            assert await page.is_hidden('#v-start') and await page.is_visible('#v-over')
            assert await page.evaluate('TX.S.range===null')
            await page.click('#range-chip')
            assert await page.locator('#rangecard').evaluate("""card=>{
              const a=card.getBoundingClientRect();
              return card.scrollWidth===card.clientWidth && a.bottom<=innerHeight &&
                [...card.querySelectorAll('.card-head input,.card-head button')].every(el=>{
                  if (!el.getClientRects().length) return true;
                  const b=el.getBoundingClientRect();
                  return b.left>=a.left && b.right<=a.right;
                });
            }""")
            await page.keyboard.press('Escape')
            await page.click('#comparison-presets')
            assert not await page.locator('#dataset-key').count()
            options=page.locator('#dataset-roles [role=radiogroup]').first.get_by_role('radio')
            assert await options.count()==4
            assert await options.evaluate_all('els=>els.every(e=>e.ariaLabel && e.ariaLabel===e.parentElement.title)')
            assert await page.locator('#dataset-menu').evaluate('el=>el.scrollWidth===el.clientWidth')
            await page.keyboard.press('Escape')
            await page.click('#layouts')
            await page.click('[data-layout-suggest]')
            await page.wait_for_function('TX.NC>0 && document.querySelector("#v-start").hidden')
            if await page.is_visible('#layout-menu'):
                await page.click('#layouts')
            await page.evaluate('TX.select(0)')
            await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
            assert await page.evaluate("""()=>{
              const el=document.querySelector('#v-scale'), ctrl=document.querySelector('#controls');
              return el.getBoundingClientRect().top>=ctrl.getBoundingClientRect().bottom &&
                (TX.violins.G.TL.y1<=innerHeight || !document.querySelector('#v-scroll-y').hidden);
            }""")
            await page.evaluate("""()=>{
              for (const n of TX.layout.state().main.children.slice(0,3)) TX.edit.pick(n.id);
            }""")
            assert await page.locator('#v-merge').evaluate("""bar=>{
              const input=bar.querySelector('input');
              return input.offsetWidth>=84 && bar.scrollWidth===bar.clientWidth;
            }""")
            await page.click('#v-merge [data-do=cancel]')
            await page.evaluate("TX.meta.title='Long recording title across the screen '.repeat(5)")
            await check_png(page,'#picture')
            await page.click('#range-chip')
            await check_png(page,'#range-picture')
            await page.keyboard.press('Escape')
            await page.set_viewport_size({'width':844,'height':390})
            await page.wait_for_function("TX.violins.G.W===844")
            await page.evaluate("TX.picker.openAdd(TX.layout.rootKey(),{left:100,top:195,bottom:195})")
            assert await page.locator('#v-add .add-list').evaluate('el=>el.clientHeight>140')
            await page.keyboard.press('Escape')
            await page.set_viewport_size({'width':1500,'height':900})
            await page.wait_for_function("TX.violins.G.W===1500")
            assert await page.evaluate("""async()=>{
              const y=TX.violins.G.V.y0,frame=()=>new Promise(requestAnimationFrame);
              for(const i of [null,0]) {
                TX.select(i);await frame();await frame();
                if (y!==TX.violins.G.V.y0) return false;
              }
              return true;
            }""")
            assert not errors,errors
            await browser.close()


if __name__=='__main__':
    asyncio.run(main())
