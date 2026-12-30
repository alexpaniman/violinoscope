#!/usr/bin/env python3
"""Check scoped call paths, allocation previews and saved layout suggestions in the browser."""
import asyncio
import json
import math
import random
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.async_api import async_playwright
from browser_check import ARGS, opened
from flame_check import fixture, ROOT
from synth import Trace


def comparison(folder):
    fixture(folder)
    source = folder / 'spans.jsonl'
    right_branch=set()
    parent_of_deep01={}
    with (folder / 'right.jsonl').open('w') as out:
        for line in source.read_text().splitlines():
            span = json.loads(line)
            for key in ('startTimeUnixNano', 'endTimeUnixNano'):
                span[key] = str(2 * int(span[key]))
            if span['name']=='Deep 01':
                parent_of_deep01[span['spanId']]=span['parentSpanId']
            elif span['name']=='Deep 02':
                span['parentSpanId']=parent_of_deep01[span['parentSpanId']]
            if span['name']=='Right' or (span['name']=='Shared' and span['parentSpanId'] in right_branch):
                right_branch.add(span['spanId'])
            if span['name']=='Beta' and span['parentSpanId'] in right_branch:
                span['endTimeUnixNano']=str(int(span['startTimeUnixNano'])+1_000_000)
            print(json.dumps(span), file=out)
            if span['name'] == 'Request':
                zero = dict(span, name='Observed zero', parentSpanId=span['spanId'],
                            spanId='1111000011110000', endTimeUnixNano=span['startTimeUnixNano'])
                print(json.dumps(zero), file=out)
            if span['name']=='Right':
                start=int(span['startTimeUnixNano'])
                for suffix,name,a,b in [(1,'Overlapping',1,4),(2,'Overlapping',3,6),(3,'Overrun',118,125)]:
                    extra=dict(span,name=name,parentSpanId=span['spanId'],spanId=f'{suffix:016x}',
                               startTimeUnixNano=str(start+a*1_000_000),endTimeUnixNano=str(start+b*1_000_000))
                    print(json.dumps(extra),file=out)
    target = folder / 'picker.html'
    subprocess.run([sys.executable, str(ROOT/'violinoscope.py'), f'A={source}', f'B={folder/"right.jsonl"}',
                    '--group-by', 'dataset', '--unit', 'Request', '--left', 'A', '--right', 'B',
                    '-o', str(target)], check=True, capture_output=True)
    return target.as_uri()


async def check_graph(page,menu):
    async def open_menu():
        await page.evaluate("TX.picker.openAdd('Request',{left:100,top:200,bottom:200})")
    async def search(text):
        await menu.locator('[data-filter]').fill(text)
    async def choose(view):
        await menu.locator(f'[data-mode={view}]').click()
    async def layout():
        return await page.evaluate("""()=>{
          function branch(n){return [n.span || n.group,n.children.map(branch)];}
          return TX.layout.state().main.children.map(branch);
        }""")
    def slab(name):
        return menu.locator('[data-slab]').filter(has_text=re.compile('^'+re.escape(name)+'$'))

    await page.evaluate("""()=>{TX.layout.fresh();TX.layout.add(['~pick:Alpha'],'Request')}""")
    await open_menu()
    bulk=menu.locator('[data-all]')
    position=await bulk.bounding_box()
    await search('missing-span')
    assert await bulk.is_disabled() and await bulk.bounding_box()==position
    await choose('flame')
    assert await bulk.is_disabled() and await bulk.bounding_box()==position
    await search('Deep 47')
    assert 0 < await menu.locator('[data-slab]').count() < 40
    assert await slab('Deep 47').evaluate("""el=>{
      const r=el.getBoundingClientRect(),list=el.closest('.add-list');
      return r.top>=list.querySelector('.add-columns').getBoundingClientRect().bottom &&
        r.bottom<=list.getBoundingClientRect().bottom;
    }""")
    await slab('Deep 47').focus()
    for _ in range(25):
        await page.keyboard.press('ArrowUp')
    assert await page.evaluate("document.activeElement.textContent")=='Deep 22'
    assert await menu.locator('[data-slab][tabindex="0"]').count()==1
    await search('Deep ')
    await bulk.check()
    assert await menu.locator('.add-count').inner_text()=='48 selected'
    await bulk.uncheck()
    await search('')
    assert await bulk.is_enabled() and await bulk.bounding_box()==position
    # Each Left contains 10 ms of the already configured Alpha out of 40 ms.
    left=slab('Left')
    assert '25%' in await left.get_attribute('title')
    for a in await slab('Alpha').all():
        assert '100%' in await a.get_attribute('title')
        assert await a.evaluate("el=>el.offsetHeight===TX.flamePaint.rowHeight-1")
    # Render through the profile painter, even when the profile tab uses solid fills.
    assert await menu.locator('canvas').evaluate("""c=>{
      const ctx=c.getContext('2d'), {data}=ctx.getImageData(0,0,c.width,c.height);
      const fills=new Set(new Uint32Array(data.buffer));
      return Object.values(TX.T.phasePalette).some(color=>{
        const tmp=document.createElement('canvas').getContext('2d');
        tmp.fillStyle=color;tmp.fillRect(0,0,1,1);
        return fills.has(new Uint32Array(tmp.getImageData(0,0,1,1).data.buffer)[0]);
      });
    }""")
    # Packed overlapping siblings fill their parent's width. Every horizontal
    # position must have the same phase color at both depths.
    paint=await page.evaluate("""()=>{
      const forest=()=>({*timedSteps(visit){visit(0,0,10);visit(1,2,6);visit(1,1,6);},
        weight:r=>r===0?10:6,byName:(a,b)=>a-b,independent:r=>r===1});
      function* coverageSteps(){return new Map([[2,[4,6,0]],[3,[4,0,6]],[0,[2,0,0]]]);}
      const {bars,strip,levels}=TX.tasks.finish(TX.pickerFlameSteps({forest,coverageSteps},0));
      if (!bars[1].async || bars[1]!==levels[1][0] || bars[2].async) return false;
      return bars.map(({x0,x1})=>{
        const out=[];
        TX.flameGeometry.visitStrip(strip,x0,x1,(a,b,part)=>out.push([a,b,part]));
        return out;
      });
    }""")
    assert paint[1:] == [[[0,.5,2]],[[.5,1,3]]],paint
    assert paint[0] == paint[1]+paint[2],paint
    assert await slab('Alpha').first.get_attribute('aria-disabled')=='true'
    async def check_join():
        a,b=sorted([await left.bounding_box(),await slab('Right').bounding_box()],key=lambda rect:rect['x'])
        assert abs(a['x']+a['width']-b['x'])<.1
        assert await left.evaluate("""(el,join)=>{
          const c=el.parentElement.querySelector('canvas'), ctx=c.getContext('2d');
          const r=c.getBoundingClientRect(), l=el.getBoundingClientRect();
          const x=Math.round((join-r.left)*c.width/r.width), y=Math.round((l.top+1-r.top)*c.height/r.height);
          const pixels=new Uint32Array(ctx.getImageData(x-3,y,6,1).data.buffer);
          return pixels[2]!==pixels[0] || pixels[3]!==pixels[5];
        }""",b['x'])
    await check_join()
    width=(await left.bounding_box())['width']
    await menu.get_by_role('button',name='Zoom in',exact=True).click()
    await check_join()
    assert abs((await left.bounding_box())['width']-2*width)<3
    await menu.get_by_role('button',name='Zoom out',exact=True).click()
    # Pinch/Control+wheel anchors the point under the cursor. A drag pans
    # without staging the slab at either end of the drag.
    measure="el=>[el.clientWidth,el.scrollLeft,el.querySelector('.picker-plot').offsetWidth]"
    scroller=menu.locator('.add-list')
    before=await scroller.evaluate(measure)
    await left.dispatch_event('wheel',{'ctrlKey':True,'deltaY':-160,'clientX':(await left.bounding_box())['x']+16})
    width_now,offset,plot=await scroller.evaluate(measure)
    assert plot>before[2]*2 and offset>0
    bounds=await scroller.bounding_box()
    x,y=bounds['x']+width_now*.6,bounds['y']+54
    await page.mouse.move(x,y);await page.mouse.down()
    await page.mouse.move(x-50,y,steps=8);await page.mouse.up()
    assert (await scroller.evaluate(measure))[1]>offset+25
    assert not await menu.locator('[data-slab][aria-pressed=true]').count()
    await menu.get_by_role('button',name='Fit graph').click()
    assert (await scroller.evaluate(measure))[1]==0
    # Touch zoom uses two pointers on the plot. Releasing both must leave
    # every staged selection intact.
    cdp=await page.context.new_cdp_session(page)
    await cdp.send('Emulation.setTouchEmulationEnabled',{'enabled':True,'maxTouchPoints':2})
    frame=await left.bounding_box()
    cx,cy=frame['x']+frame['width']/2, frame['y']+frame['height']/2
    for event,distance in [('touchStart',12),('touchMove',28),('touchEnd',0)]:
        points=[{'id':i,'x':cx+sign*distance,'y':cy} for i,sign in enumerate([-1,1])] if distance else []
        await cdp.send('Input.dispatchTouchEvent',{'type':event,'touchPoints':points})
    assert (await scroller.evaluate(measure))[2]>before[2]*1.8
    assert not await menu.locator('[data-slab][aria-pressed=true]').count()
    await cdp.send('Emulation.setTouchEmulationEnabled',{'enabled':False})
    await cdp.detach()
    await menu.get_by_role('button',name='Fit graph').click()
    # Choose the grandchild first, then its caller in another representation.
    beta=slab('Beta').last
    await beta.click()
    assert await beta.get_attribute('aria-pressed')=='true'
    await choose('spans')
    await menu.locator('[data-id="~pick:Left"]').check()
    await choose('flame')
    assert await left.get_attribute('aria-pressed')=='true'
    assert await beta.get_attribute('aria-pressed')=='true'
    assert await layout()==[['Alpha',[]]]
    await menu.locator('[data-do=add]').click()
    assert await layout()==[['Alpha',[]],['Left',[['Beta',[]]]]]
    await page.evaluate('TX.layout.undo()')
    assert await layout()==[['Alpha',[]]]
    # Two equal names become distinct when they have different selected callers.
    await open_menu()
    for name in ['Left','Right','Shared']:
        for button in await slab(name).all(): await button.click()
    await menu.locator('[data-do=one]').click()
    grouped=await layout()
    assert sorted(grouped[-1][1])==[['Left',[['Shared',[]]]],['Right',[['Shared',[]]]]],grouped
    await page.evaluate('TX.layout.undo()')
    await open_menu()
    await search('Shared')
    await bulk.check()
    assert await menu.locator('.add-count').inner_text()=='2 selected'
    await search('Beta')
    await bulk.check()
    await bulk.uncheck()
    await menu.locator('[data-do=add]').click()
    assert await layout()==[['Alpha',[]],['Shared',[]]]
    await open_menu()
    await search('Right')
    await slab('Right').press('Enter')
    await page.keyboard.press('Escape')
    assert await layout()==[['Alpha',[]],['Shared',[]]]
    # A recorded zero is selectable in Tree. Switching sides keeps the pending route.
    await open_menu()
    await menu.locator('[data-picker-side=right]').click()
    await search('Observed zero')
    assert not await menu.locator('[data-slab]').count()
    await choose('spans')
    await menu.locator('[data-id="~pick:Observed%20zero"]').check()
    await menu.locator('[data-picker-side=left]').click()
    await search('Left')
    await menu.locator('[data-id="~pick:Left"]').check()
    await menu.locator('[data-do=add]').click()
    assert await layout()==[['Alpha',[]],['Shared',[]],['Left',[]],['Observed zero',[]]]

    # A configured nested member does not become an implicit pick in a group.
    group=await page.evaluate("""()=>{
      const t=TX.layout;t.fresh();
      const [left,right]=t.add(['~pick:Left','~pick:Right'],'Request');
      const group=t.merge([left,right],'Branches');
      const [shared]=t.add(['~pick:Shared'],left);
      t.add(['~pick:Alpha'],shared);return group;
    }""")
    await page.evaluate("id=>TX.picker.openAdd(id,{left:100,top:200,bottom:200})",group)
    await search('Alpha')
    await menu.locator('[data-id="~pick:Alpha"]').last.check()
    await menu.locator('[data-do=add]').click()
    assert await menu.is_hidden(), await page.locator('#toast').inner_text()
    assert await page.evaluate('id=>TX.layout.configuredChildren(id).map(n=>TX.layout.spanName(n))',group)==['Left','Right','Alpha']
    await page.evaluate("id=>TX.picker.openAdd(id,{left:100,top:200,bottom:200})",group)
    before=await layout()
    await search('Shared')
    assert not await menu.locator('[data-id="~pick:Shared"]').count()
    assert await bulk.is_disabled()
    await choose('flame')
    assert await slab('Shared').count()==2
    for button in await slab('Shared').all():
        assert await button.get_attribute('aria-disabled')=='true'
        assert 'overlapping group scopes' in await button.get_attribute('title')
    assert await bulk.is_disabled() and await layout()==before
    await page.keyboard.press('Escape')
    # Picking one caller and both of its namesakes' leaves is valid in a
    # flat tree. Grouping makes the two Alpha selectors compete for time.
    await page.evaluate('TX.layout.fresh()')
    await open_menu()
    await choose('spans')
    await search('Shared')
    await menu.locator('[data-id="~pick:Shared"]').first.check()
    await search('Alpha')
    await bulk.check()
    assert await menu.locator('.add-count').inner_text()=='3 selected'
    await search('Deep')
    await menu.locator('[data-do=one]').click()
    warning=menu.locator('.add-error')
    assert '“Alpha”' in await warning.inner_text()
    assert await layout()==[]
    await warning.get_by_role('button',name='Find paths').click()
    assert await menu.locator('[data-filter]').input_value()=='Alpha'
    assert await menu.locator('[data-id="~pick:Alpha"]:checked').count()==2
    await menu.locator('[data-id="~pick:Alpha"]').first.uncheck()
    assert await warning.is_hidden()
    await menu.get_by_role('button',name='Clear selection').click()
    assert await menu.locator('[data-do=add]').is_disabled()
    await search('Shared')
    assert not await menu.locator('[data-id="~pick:Shared"]:checked').count()
    await page.keyboard.press('Escape')


async def first_actions(browser,folder,errors):
    """A flat recording needs suggestions even below the usual significance threshold."""
    inputs=[]
    for i,side in enumerate('AB'):
        source=folder/f'flat-{side}.jsonl'
        sample=Trace(random.Random(55+i),i)
        root=sample.span('Flat','',0,5000000)
        for n in range(5000):
            sample.span(f'{side} task {n:04d}',root,1000*n,1000*(n+1))
        source.write_text(''.join(json.dumps(s)+'\n' for s in sample.spans))
        inputs.append(f'{side}={source}')
    report=folder/'flat.html'
    subprocess.run([sys.executable,ROOT/'violinoscope.py',*inputs,'--group-by','dataset',
                    '--left','A','--right','B','-o',report],check=True,capture_output=True)
    page=await opened(browser,report.as_uri(),errors)
    await page.evaluate("""()=>{
      window.holdSuggestion=()=>{
        const {batch}=TX.tasks, schedule=TX.yieldTask;
        TX.tasks.batch=steps=>steps.next();
        TX.yieldTask=()=>new Promise(resolve=>window.releaseSuggestion=resolve);
        try {document.querySelector('[data-layout-suggest]').click();}
        finally {TX.tasks.batch=batch; TX.yieldTask=schedule;}
      };
    }""")
    initial=await page.evaluate('TX.layouts.current()')
    # Scroll to uncached timings and hold them after the new labels mount.
    # Checking a path while its times load must preserve focus and selection.
    assert await page.is_hidden('#v-start')
    await page.locator('#v-over [data-add]').first.click()
    assert await page.locator('#v-add [data-mode]').first.get_attribute('data-mode')=='flame'
    assert await page.locator('#v-add [data-mode=flame]').get_attribute('aria-pressed')=='true'
    await page.click('#v-add [data-mode=spans]')
    await page.wait_for_function('TX.picker.open && !TX.picker.preparing')
    # Native scrolling must survive the replacement of the visible rows.
    # On WebKit a temporarily empty list used to jump back to the top.
    scroller=page.locator('#v-add .add-list')
    await scroller.hover()
    await page.mouse.wheel(0,112)
    await page.wait_for_function("document.querySelector('#v-add .add-list').scrollTop>0 && !TX.picker.preparing")
    await page.evaluate('()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
    assert await scroller.evaluate('el=>el.scrollTop>0')
    assert await page.evaluate("""()=>{
      const list=document.querySelector('#v-add .add-list'), {batch}=TX.tasks, schedule=TX.yieldTask;
      window.pauseScroll=top=>{
        TX.tasks.batch=steps=>steps.next();
        TX.yieldTask=()=>new Promise(resolve=>window.releaseScroll=resolve);
        try {list.scrollTop=top; list.onscroll();}
        finally {TX.tasks.batch=batch; TX.yieldTask=schedule;}
      };
      pauseScroll(9000);
      window.pendingBox=list.querySelectorAll('.tree-row [data-id]')[7];
      pendingBox.focus({preventScroll:true});pendingBox.click();
      return TX.picker.preparing && !list.inert && pendingBox.checked &&
        list.querySelector('.add-rows[aria-busy=true]') && list.innerText.includes('…');
    }""")
    await page.evaluate('releaseScroll()')
    await page.wait_for_function('!TX.picker.preparing')
    assert await page.evaluate("""()=>pendingBox===document.activeElement && pendingBox.checked &&
      !document.querySelector('#v-add .add-list').innerText.includes('…')""")
    assert await page.evaluate("""()=>{
      const list=document.querySelector('#v-add .add-list');
      const pair=el=>el.closest('.tree-row').querySelector('.picker-pair').textContent;
      const visible=pair(pendingBox);
      list.scrollTop+=56;
      list.onscroll();
      // Another scroll in the same gesture retains completed values and
      // focus. No trial for a new name should start until the list settles.
      const author=TX.layout.author, preview=author.previewSteps, schedule=TX.yieldTask;
      let trials=0, deferred=false;
      author.previewSteps=function*(...args){trials++;return yield* preview(...args);};
      TX.yieldTask=delay=>new Promise(resolve=>{deferred=delay>0;window.settleList=resolve;});
      try {
        list.scrollTop+=56;
        list.onscroll();
        return deferred && !trials && TX.picker.preparing && list.innerText.includes('…') &&
          !pendingBox.isConnected && document.activeElement.dataset.id===pendingBox.dataset.id &&
          document.activeElement.checked && pair(document.activeElement)===visible;
      } finally {author.previewSteps=preview; TX.yieldTask=schedule;}
    }""")
    await page.evaluate('settleList()')
    await page.wait_for_function('!TX.picker.preparing')
    assert '…' not in await scroller.inner_text()
    await page.evaluate('pauseScroll(14000)')
    await page.fill('#v-add [data-filter]','A task 0002')
    await page.wait_for_function('!TX.picker.preparing')
    await page.evaluate('releaseScroll()')
    assert await page.locator('#v-add .tree-row .nm').all_text_contents()==['A task 0002']
    assert await scroller.evaluate('el=>el.scrollHeight===el.clientHeight')
    assert '…' not in await page.inner_text('#v-add .picker-pair')
    await page.keyboard.press('Escape')
    for action in ('cancel','escape','dataset','edit'):
        await page.click('#layouts')
        await page.evaluate('holdSuggestion()')
        assert await page.inner_text('[data-layout-suggest]')=='Cancel suggestion'
        if action=='cancel':
            await page.click('[data-layout-suggest]')
        elif action=='escape':
            await page.click('#layouts')
            await page.keyboard.press('Escape')
        elif action=='dataset':
            await page.evaluate("TX.S.side.B='extra';TX.render()")
        else:
            await page.evaluate("TX.layout.add(['~pick:A%20task%200000'],TX.ROOT)")
        await page.evaluate('releaseSuggestion()')
        await page.wait_for_function('!TX.layouts.suggesting')
        if action=='edit':
            assert await page.evaluate('TX.layout.state().main.children.map(n=>n.span)')==['A task 0000']
            await page.evaluate('TX.layout.undo()')
        if action=='dataset':
            await page.evaluate("TX.S.side.B='right';TX.render()")
        assert await page.evaluate('TX.layouts.current()')==initial
        if await page.is_visible('#layout-menu'):
            await page.click('#layouts')
    await page.click('#layouts')
    await page.focus('[data-layout-suggest]')
    await page.evaluate('holdSuggestion()')
    assert await page.locator('[data-layout-suggest]:focus').inner_text()=='Cancel suggestion'
    await page.keyboard.press('Enter')
    await page.evaluate('releaseSuggestion()')
    assert await page.locator('[data-layout-suggest]:focus').inner_text()=='Suggest layout'
    assert await page.locator('[data-layout-load]').count()==1
    await page.click('[data-layout-suggest]')
    await page.wait_for_function('!TX.layouts.suggesting')
    names=await page.evaluate('TX.layout.state().main.children.map(n=>n.span)')
    assert names==[f'{side} task {n:04d}' for side in 'AB' for n in range(3)],names
    assert await page.is_hidden('#v-start')
    await page.close()

    sample=Trace(random.Random(58),1)
    root=sample.span('Separate','',0,1000000)
    sample.span('Flush',root,900000,1500000,{'span.flow':'async'})
    source=folder/'separate.jsonl'
    source.write_text(''.join(json.dumps(s)+'\n' for s in sample.spans))
    report=folder/'separate.html'
    subprocess.run([sys.executable,ROOT/'violinoscope.py',source,'-o',report],check=True,capture_output=True)
    page=await opened(browser,report.as_uri(),errors)
    assert await page.inner_text('#v-start-main')=='Choose projections'
    await page.click('#v-start-main')
    await page.click('#v-add [data-mode=spans]')
    row=page.locator('#v-add .tree-row').filter(has=page.get_by_text('Flush',exact=True))
    await row.locator('input').check()
    await page.click('#v-add [data-do=add]')
    assert await page.evaluate('TX.layout.state().projections[0].span')=='Flush'
    assert await page.evaluate('TX.layout.msOf(TX.layout.state().projections[0].id)[0]')==.6
    assert await page.is_hidden('#v-start')
    await page.close()


async def picker_observations(page):
    """Recorded time survives edits. Allocated time and the compared units can change."""
    snapshots = await page.evaluate("""()=>{
      const T=TX.layout,S=TX.S;
      T.fresh();
      const [left]=T.add(['~pick:Left'],'Request'), list=[];
      function record() {
        const a=T.author, f=a.forest('Request'), row=f.children().map(f.row).find(r=>r.name==='Left');
        const pair=[a.recorded('Request',row,'ms','total'),a.current('Request',left,'ms','total')];
        list.push(pair.map(times=>times.map(ms=>Number.isFinite(ms) ? ms : null)));
      }
      record();
      T.add(['~pick:Shared'],'Request');record();
      T.undo();record();
      S.range=[0,125];record();
      S.range=null;S.side.A='right';S.side.B='left';record();
      S.side.A='left';S.side.B='right';
      S.sel=TX.data.units.findIndex(u=>u.g==='A');record();
      S.sel=null;record();
      return list;
    }""")
    full = [[320, 640], [320, 640]]
    assert snapshots[:5] == [full, [[320, 640], [80, 160]], full, [[320, None], [320, None]],
                              [[640, 320], [640, 320]]], snapshots
    assert snapshots[5:] == [[[40, None], [40, None]], full], snapshots


async def pending_lookup(page):
    """Keep search live while recording totals load. Never reopen a closed picker."""
    await page.evaluate("""()=>{
      window.holdLookup=action=>{
        if (!action) TX.layout.fresh();
        const {batch}=TX.tasks, schedule=TX.yieldTask;
        TX.tasks.batch=steps=>steps.next();
        TX.yieldTask=()=>new Promise(resolve=>window.releaseLookup=resolve);
        const rect=document.querySelector('[data-add]').getBoundingClientRect();
        try {if (action) action(); else TX.picker.openAdd(TX.ROOT,rect);}
        finally {TX.tasks.batch=batch; TX.yieldTask=schedule;}
      };
      window.holdSearch=text=>holdLookup(()=>{
        const input=document.querySelector('#v-add [data-filter]');
        input.value=text;
        input.dispatchEvent(new Event('input',{bubbles:true}));
      });
    }""")
    menu=page.locator('#v-add')
    search=menu.locator('[data-filter]')
    # Cancel the initial graph while both views are still cold.
    await page.evaluate("""()=>{
      holdLookup();
      const releaseGraph=releaseLookup;
      holdLookup(()=>document.querySelector('#v-add [data-mode=spans]').click());
      releaseGraph();
    }""")
    assert await page.evaluate('TX.picker.preparing')
    await search.fill('Shared')
    await search.press('Escape')
    await page.evaluate('releaseLookup()')
    assert await menu.is_hidden()
    await page.evaluate('holdLookup()')
    await search.fill('Left')
    await search.fill('Deep 47')
    assert await page.evaluate('TX.picker.preparing')
    await page.evaluate('releaseLookup()')
    await page.wait_for_function('!TX.picker.preparing')
    assert await menu.get_by_text('Deep 47',exact=True).is_visible()
    assert await search.evaluate('el=>el===document.activeElement')
    # This time the timing tables have loaded. A newer query can finish
    # immediately without waiting for the earlier result to be released.
    await page.evaluate("holdSearch('Left')")
    assert await page.evaluate('TX.picker.preparing')
    assert await menu.locator('.add-list').evaluate('el=>el.inert')
    assert await menu.locator('.add-foot').evaluate('el=>el.inert')
    await search.fill('Shared')
    await page.wait_for_function('!TX.picker.preparing')
    assert await menu.locator('[data-id="~pick:Shared"]').count()==2
    await page.evaluate('releaseLookup()')
    assert await menu.locator('[data-id="~pick:Shared"]').count()==2
    assert not await menu.locator('.add-list').evaluate('el=>el.inert')
    # A pending tree must never overwrite a later graph or hidden list.
    await page.evaluate("holdSearch('Right')")
    await menu.locator('[data-mode=flame]').click()
    await page.wait_for_function('!TX.picker.preparing')
    await page.evaluate('releaseLookup()')
    assert await menu.locator('.picker-plot').is_visible()
    assert not await menu.locator('.tree-row').count()
    await menu.locator('[data-mode=spans]').click()
    await menu.locator('[data-picker-side=right]').click()
    await page.evaluate("holdLookup(()=>document.querySelector('#v-add [data-mode=flame]').click())")
    assert await page.evaluate('TX.picker.preparing')
    await menu.locator('[data-mode=hidden]').click()
    await page.evaluate('releaseLookup()')
    assert not await menu.locator('.picker-plot').count()
    await menu.locator('[data-mode=spans]').click()
    old_list=await menu.locator('.add-list').element_handle()
    await search.press('Escape')
    await old_list.evaluate("el=>el.dispatchEvent(new Event('scroll'))")
    # A paused plan owns its scratch arrays. A competing name may be
    # previewed before the first one finishes calculating its transfers.
    first,second,expected=await page.evaluate("""()=>{
      const T=TX.layout;
      T.fresh();
      const a=T.author, pending=a.previewSteps('Request','Left');
      if (pending.next().done) throw Error('Expected to pause with a live trial plan');
      const second=a.preview('Request','Right');
      const first=TX.tasks.finish(pending);
      T.fresh();
      return [first.sides,second.sides,T.author.preview('Request','Left').sides];
    }""")
    assert first==expected and first!=second,(first,second,expected)


async def pending_add(page):
    """A canceled or stale picker edit must never win over the current layout."""
    await page.evaluate("""()=>{
      TX.layout.fresh();
      TX.layout.resetHistory();
      window.holdAdd=()=>{
        const {batch}=TX.tasks, schedule=TX.yieldTask;
        TX.tasks.batch=steps=>steps.next();
        TX.yieldTask=()=>new Promise(resolve=>window.releaseAdd=resolve);
        try {document.querySelector('#v-add [data-do=add]').click();}
        finally {TX.tasks.batch=batch; TX.yieldTask=schedule;}
      };
    }""")
    await page.locator('[data-add]').first.click()
    menu=page.locator('#v-add')
    left=menu.locator('[data-id="~pick:Left"]')
    await left.check()
    empty=await page.evaluate('TX.layout.state()')
    for action in ['Cancel','Escape','Control+z']:
        await page.evaluate('holdAdd()')
        cancel=menu.get_by_role('button',name='Cancel')
        assert await cancel.is_visible()
        assert await page.evaluate('TX.layout.state()')==empty
        if action=='Cancel':
            await cancel.click()
        else:
            await page.keyboard.press(action)
        await page.evaluate('releaseAdd()')
        await page.wait_for_function('!TX.picker.adding')
        assert await left.is_checked()
        assert await page.evaluate('!TX.layout.canUndo && TX.layout.check()')
        assert await page.evaluate('TX.layout.state()')==empty
    # Closing the picker releases its set of checked paths. A suspended
    # edit must not consume that empty set or publish a partial group.
    await page.evaluate('holdAdd()')
    await page.click('[data-tab=spans]')
    assert await menu.is_hidden()
    await page.evaluate('releaseAdd()')
    await page.wait_for_function('!TX.picker.adding')
    assert await page.evaluate('TX.layout.state()')==empty
    await page.click('[data-tab=violins]')
    await page.locator('[data-add]').first.click()
    await left.check()
    await page.evaluate("()=>{holdAdd(); TX.layout.add(['~pick:Right']);}")
    other=await page.evaluate('TX.layout.state()')
    await page.evaluate('releaseAdd()')
    await page.wait_for_function('!TX.picker.adding')
    assert await page.evaluate('TX.layout.state()')==other
    assert await left.is_checked()
    await page.evaluate('()=>{holdAdd();releaseAdd();}')
    await page.wait_for_function('!TX.picker.adding')
    assert await menu.is_hidden()
    assert await page.evaluate('TX.layout.check() && TX.layout.state().main.children.length===2')
    await page.evaluate('TX.layout.undo()')
    assert await page.evaluate('TX.layout.state()')==other
    await page.evaluate('TX.layout.undo()')
    assert await page.evaluate('TX.layout.state()')==empty


async def main():
    with tempfile.TemporaryDirectory(prefix='violinoscope-picker-') as tmp:
        url = comparison(Path(tmp))
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=ARGS)
            errors = []
            await first_actions(browser,Path(tmp),errors)
            page = await opened(browser, url, errors)
            await pending_lookup(page)
            await pending_add(page)
            await picker_observations(page)
            # Missing on A and a real zero on B must stay distinct in the
            # phase card as well as the picker, table and violin distribution.
            totals=await page.evaluate("""()=>{
              const L=TX.layout;
              L.fresh();
              const [id]=L.add(['~pick:Observed%20zero']);
              TX.openCard(id,{left:80});
              const values=[...document.querySelectorAll('#card-pop .totals tbody tr')].map(e=>[...e.cells].map(c=>c.innerText));
              TX.panel.closeCard();
              return values;
            }""")
            assert totals==[['N/A','–','–','–'],['0 ms','0%','8','0 µs']],totals
            left = await page.evaluate("()=>{TX.layout.fresh();return TX.layout.add(['~pick:Left'])[0]}")
            await page.locator('[data-add]').first.click()
            menu = page.locator('#v-add')
            names=menu.locator('.tree-row .nm')
            left_side=menu.locator('[data-picker-side=left]')
            right_side=menu.locator('[data-picker-side=right]')
            for side,label in [('Left','A'),('Right','B')]:
                button=menu.get_by_role('button',name=f'{side} · {label}',exact=True)
                assert await button.inner_text()==label
                assert await button.locator('svg').is_visible()
            assert await left_side.get_attribute('aria-pressed')=='true'
            before=await page.evaluate('[TX.layout.state(),{...TX.S.side}]')
            assert (await names.all_text_contents())[:2]==['Right','Left']
            assert await menu.locator('.nm', has_text='Shared').count() == 0
            added=menu.locator('.tree-row').filter(has=page.get_by_text('Left',exact=True))
            assert await added.locator('.picker-added').inner_text()=='Added'
            assert await added.locator('input').is_checked() and await added.locator('input').is_disabled()
            # Passing an existing phase must not start a removal calculation.
            # A settled hover still shows the paths and clears on departure.
            assert await added.evaluate("""el=>{
              const author=TX.layout.author, original=author.previewSteps;
              window.removals=0;
              author.previewSteps=function*(...args) {
                if (args[2]) removals++;
                return yield* original(...args);
              };
              el.dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));
              el.closest('#v-add').dispatchEvent(new PointerEvent('pointerleave'));
              return !removals;
            }""")
            await added.hover()
            await page.wait_for_function('window.removals && document.querySelector("#v-add .path-match")')
            assert await page.evaluate('removals')==1
            await menu.locator('[data-filter]').hover()
            assert await menu.locator('.path-match').count()==0
            await menu.get_by_role('button', name='Expand Right', exact=True).click()
            await menu.get_by_role('button', name='Expand Shared', exact=True).click()
            assert (await names.all_text_contents())[:4]==['Right','Shared','Beta','Alpha']
            await right_side.click()
            assert (await names.all_text_contents())[:4]==['Right','Shared','Alpha','Beta']
            assert await page.evaluate('[TX.layout.state(),{...TX.S.side}]')==before
            await left_side.click()
            await menu.locator('[data-filter]').fill('Deep 47')
            assert await menu.get_by_text('Deep 47',exact=True).evaluate("""el=>{
              const row=el.getBoundingClientRect(), list=el.closest('.add-list');
              return row.top>=list.querySelector('.add-columns').getBoundingClientRect().bottom &&
                     row.bottom<=list.getBoundingClientRect().bottom+1;
            }""")
            await menu.locator('[data-filter]').fill('Deep 02')
            collapse=menu.get_by_role('button',name='Collapse Deep 01',exact=True)
            assert await collapse.count()==1
            await collapse.click()
            assert not await menu.get_by_text('Deep 02',exact=True).count()
            assert await menu.locator('[data-all]').is_disabled()
            await menu.get_by_role('button',name='Expand Deep 01',exact=True).click()
            assert await menu.get_by_text('Deep 02',exact=True).count()==1
            await right_side.click()
            assert await menu.get_by_role('button',name='Collapse Deep 01',exact=True).count()==0
            assert await menu.get_by_text('Deep 02',exact=True).count()==1
            await left_side.click()
            await menu.locator('[data-filter]').fill('Shared')
            shared = menu.locator('.tree-row').filter(has=page.locator('[data-id="~pick:Shared"]'))
            assert await shared.count() == 2
            await page.evaluate("()=>{TX.S.mode='ms';TX.render()}")
            assert await menu.locator('select').count() == 0
            assert await shared.first.locator('.pct').all_text_contents()==['50 ms','80 ms']
            assert await shared.last.locator('.pct').all_text_contents()==['30 ms','80 ms']
            await right_side.click()
            assert await menu.locator('[data-filter]').input_value()=='Shared'
            assert await shared.first.locator('.pct').all_text_contents()==['100 ms','160 ms']
            assert await shared.last.locator('.pct').all_text_contents()==['60 ms','160 ms']
            await left_side.click()
            for mode,stat,expected in [('share','median',['50%','80%']),('ms','total',['400 ms','640 ms'])]:
                await page.evaluate("([mode,stat])=>{Object.assign(TX.S,{mode,stat});TX.render()}",[mode,stat])
                actual=await shared.first.locator('.pct').all_text_contents()
                assert actual==expected,(mode,stat,actual)
            await page.evaluate("()=>{Object.assign(TX.S,{mode:'ms',stat:'median'});TX.render()}")
            await shared.first.hover()
            assert await menu.locator('.path-match').count() == 2
            assert await menu.locator('.add-preview,details').count()==0
            assert '→' in await page.locator('.transfer-direction').all_text_contents()
            donors = await page.evaluate("""()=>TX.layout.author.preview('Request','Shared').transfers""")
            expected_donors={'Request':[50,100],left:[30,60]}
            assert {m['owner'] for m in donors}==set(expected_donors)
            for m in donors:
                assert len(m['ms']) == 2 and all(math.isclose(a,b) for a,b in zip(m['ms'],expected_donors[m['owner']])),m
            await menu.locator('[data-all]').check()
            assert await shared.first.locator('input').is_checked()
            await menu.locator('[data-all]').uncheck()
            await shared.first.locator('input').check()
            await right_side.click()
            assert await shared.first.locator('input').is_checked()
            assert not await shared.last.locator('input').is_checked()
            await menu.locator('[data-do=add]').click()
            assert await page.evaluate("""id=>[...TX.layout.msOf(id)][0]""", left) == 10
            await page.locator('[data-add]').first.click()
            root_left=menu.locator('.tree-row').filter(has=page.get_by_text('Left',exact=True))
            assert await root_left.locator('.pct').all_text_contents()==['40 ms','10 ms']
            assert await left_side.get_attribute('aria-pressed')=='true'
            await menu.locator('[data-filter]').fill('Observed zero')
            zero_row=menu.locator('.tree-row').filter(has=page.get_by_text('Observed zero',exact=True))
            assert await zero_row.count()==0
            await right_side.click()
            assert await zero_row.locator('.pct').all_text_contents()==['0 ms','0 ms']
            await page.evaluate("()=>{TX.S.side.A='extra';TX.render()}")
            assert await right_side.is_hidden()
            assert await zero_row.locator('.pct').all_text_contents()==['0 ms','0 ms']
            await page.evaluate("()=>{TX.S.side.A='left';TX.S.side.B='extra';TX.render()}")
            assert await left_side.is_hidden() and await zero_row.count()==0
            await page.evaluate("()=>{TX.S.side.B='right';TX.render()}")
            await page.evaluate("""id=>TX.picker.openAdd(id,{left:100,top:300,right:100,bottom:300})""",left)
            scoped=menu.locator('.tree-row').filter(has=page.get_by_text('Shared',exact=True))
            assert await scoped.locator('.picker-added').inner_text()=='In layout'
            assert await scoped.locator('.pct').all_text_contents()==['30 ms','0 ms']
            assert 'Time stays in Shared' in await scoped.locator('.pct').last.get_attribute('title')
            await page.evaluate("()=>{TX.S.mode='parent';TX.render()}")
            shares=await scoped.locator('.pct').all_text_contents()
            assert shares==['75%','0%'],shares
            await page.evaluate("()=>{TX.S.mode='ms';TX.picker.closeAdd();TX.render()}")
            nested=await page.evaluate("""id=>{
              const [local]=TX.layout.add(['~pick:Shared'],id),author=TX.layout.author;
              const f=author.forest(local),kids=f.children().map(f.row),beta=kids.find(row=>row.name==='Beta');
              return [kids.map(row=>row.name),author.recorded(local,beta,'ms','median'),author.current(id,local,'ms','median')];
            }""",left)
            assert nested==[['Beta','Alpha'],[16,32],[0,0]],nested
            await page.evaluate("id=>TX.layout.remove(TX.layout.configuredChildren(id))",left)
            shadow = await page.evaluate("(id)=>TX.layout.author.preview(id,'Shared')", left)
            assert [s['ms'] for s in shadow['sides']] == [0, 0], shadow
            assert len(shadow['retained']) == 1 and len(shadow['retained'][0]['ms']) == 2, shadow
            assert all(math.isclose(a,b) for a,b in zip(shadow['retained'][0]['ms'],[30,60])), shadow
            await page.evaluate("""()=>{const id=TX.layout.configuredChildren('Request').find(id=>TX.layout.spanName(id)==='Shared');
              const p=TX.layout.author.preview('Request',id,true);window.returned=p.transfers;TX.layout.remove([id]);}""")
            assert await page.evaluate("window.returned") == donors
            assert await page.evaluate("id=>TX.layout.msOf(id)[0]",left) == 40
            zero = await page.evaluate("TX.layout.author.preview('Request','Observed zero').sides")
            assert zero[0] is None and zero[1]['ms'] == 0, zero
            await page.evaluate("(id)=>{TX.layout.hide(id);TX.picker.openAdd('Request',{left:100,top:300,right:100,bottom:300},'hidden')}",left)
            assert await left_side.is_hidden()
            await menu.locator(f'[data-id="{left}"]').check()
            await menu.locator('[data-do=add]').click()
            before = await page.evaluate("TX.layout.state()")
            expected = await page.evaluate("TX.layout.author.suggest()")
            assert expected['main']['children'] and expected == await page.evaluate("TX.layout.author.suggest()")
            await page.click('#layouts')
            await page.click('[data-layout-suggest]')
            await page.wait_for_function('!TX.layouts.suggesting')
            assert expected == await page.evaluate("TX.layout.state()")
            await page.locator('[data-layout-load]').first.click()
            assert before == await page.evaluate("TX.layout.state()")
            assert await page.evaluate("TX.layout.check()")
            await page.evaluate("()=>{for(const id of Object.keys(TX.S.side))TX.S.side[id]='extra';TX.render()}")
            await page.locator('[data-add]').first.click()
            assert await left_side.is_hidden() and await menu.locator('.picker-pair:visible').count()==0
            assert 'Left' in await names.all_text_contents()
            await page.evaluate('TX.picker.closeAdd()')
            assert await page.evaluate("TX.layout.author.suggest().main.children.length>0")
            assert await page.evaluate("TX.layout.author.preview('Request','Shared').sides") == [None,None]
            await page.evaluate("""()=>{TX.S.side.A='left';TX.S.side.B='right';TX.layout.fresh();
              const [left]=TX.layout.add(['~pick:Left'],'Request');
              window.scope=TX.layout.merge([left],'Left branch');}""")
            scope=await page.evaluate("""()=>{const f=TX.layout.author.forest(scope),names=[];
              function visit(r){names.push(f.label(r));f.children(r).forEach(visit);}f.children().forEach(visit);
              return [f.children().map(f.label),names];}""")
            assert scope[0]==['Left'] and 'Shared' in scope[1] and 'Right' not in scope[1],scope
            observed=await page.evaluate("""()=>{
              const [projection]=TX.layout.add(['~pick:Right'],TX.ROOT2);
              const author=TX.layout.author,f=author.forest(projection),children=f.children().map(f.row);
              return ['Overlapping','Overrun'].map(name=>
                author.recorded(projection,children.find(r=>r.name===name),'ms','median'));
            }""")
            assert all(math.isnan(left_ms) for left_ms,_ in observed),observed
            assert [right_ms for _,right_ms in observed]==[5,2],observed
            await page.evaluate("""()=>{TX.layout.fresh();
              TX.layout.add(Array.from({length:32},(_,i)=>'~pick:Deep '+String(i).padStart(2,'0')),'Request');
              TX.render();}""")
            await page.set_viewport_size({'width':800,'height':700})
            rail=page.locator('#v-scroll')
            await rail.wait_for(state='visible')
            await page.locator('#hitpad').dispatch_event('wheel',{'deltaY':180,'shiftKey':True,'bubbles':True})
            await page.wait_for_function("document.querySelector('#v-scroll').scrollLeft>0")
            await rail.evaluate('el=>el.scrollLeft=el.scrollWidth')
            await page.wait_for_function("""()=>{const g=TX.violins.G,b=document.querySelector('#v-over').viewBox.baseVal;
              return g.xOf(g.n-1)>=b.x && g.xOf(g.n-1)<b.x+b.width;}""")
            # A native scroll can arrive after resize but before ResizeObserver.
            # Clamping to the previous width loses the last columns.
            assert await rail.evaluate("""rail=>{
              const stage=document.querySelector('#violins');
              stage.style.width='510px';
              try {
                rail.scrollLeft=rail.scrollWidth;
                rail.dispatchEvent(new Event('scroll'));
                const g=TX.violins.G, b=document.querySelector('#v-over').viewBox.baseVal;
                return g.W===510 && g.xOf(g.n-1)>=b.x && g.xOf(g.n-1)<b.x+b.width;
              } finally {stage.style.width='';TX.render();}
            }""")
            await page.evaluate("""() => { TX.layout.fresh(); TX.picker.openAdd('Request',{left:100,top:200,bottom:200}); }""")
            before=await page.evaluate('JSON.stringify(TX.layout.state())')
            await menu.get_by_role('button',name='Expand Left',exact=True).click()
            await menu.locator('[data-id="~pick:Shared"]').check()
            await menu.locator('[data-id="~pick:Left"]').check()
            await menu.locator('[data-do=add]').click()
            assert await menu.is_hidden()
            left=await page.evaluate('TX.layout.configuredChildren("Request")[0]')
            assert await page.evaluate('id=>TX.layout.configuredChildren(id).length>0',left)
            await page.evaluate('id=>TX.openCard(id,{left:50})',left)
            await page.locator('.card-palette summary').click()
            await page.locator('[data-phase-hue=rose]').click()
            assert await page.evaluate('id=>TX.layout.familyOf(id)',left)=='rose'
            geometry=await page.evaluate("""id => {
              const rect=document.querySelector('[data-phase-band="'+id+'"]').getBBox();
              const ctx=document.querySelector('#v-hover').getContext('2d'), original=ctx.roundRect, calls=[];
              ctx.roundRect=function(...args) { calls.push(args);return original.apply(this,args); };
              const width=TX.violins.G.colW-4, same=args=>[rect.x,rect.y,width,rect.height].every((v,k)=>Math.abs(args[k]-v)<.11);
              const card=TX.S.card,hover=TX.S.hoverCol;
              try {
                TX.S.hoverCol=null;TX.violins.drawHover();
                if (rect.width<=width+1 || !calls.some(same)) return false;
                calls.length=0;TX.S.card=null;TX.S.hoverCol=TX.violins.G.p.cols.findIndex(c=>c.id===id);
                TX.violins.drawHover();return calls.some(same) && calls.every(a=>a[2]<=width+.11);
              } finally {ctx.roundRect=original;TX.S.card=card;TX.S.hoverCol=hover;TX.violins.drawHover();}
            }""",left)
            assert geometry
            await page.locator('.card-palette summary').click()
            await page.locator('[data-phase-hue=none]').press('Escape')
            assert await page.locator('#card-pop').is_visible() and not await page.locator('.card-palette[open]').count()
            await page.evaluate('TX.panel.closeCard();TX.layout.undo();TX.layout.undo()')
            assert await page.evaluate('JSON.stringify(TX.layout.state())')==before
            await page.evaluate("TX.picker.openAdd('Request',{left:100,top:200,bottom:200})")
            await menu.locator('[data-filter]').fill('Deep 02')
            await menu.locator('[data-id="~pick:Deep%2002"]').first.check()
            await menu.locator('[data-do=add]').click()
            paths=await page.evaluate("""() => {
              const paths=[];
              function walk(n,path) { const here=[...path,n.span]; if (n.span==='Deep 02') paths.push(here); n.children.forEach(c=>walk(c,here)); }
              walk(TX.layout.state().main,[]);return paths;
            }""")
            assert paths==[['Request','Deep 02']],paths
            await page.evaluate('TX.layout.undo()')
            await check_graph(page,menu)
            assert not errors, errors
            await browser.close()
    print('Scoped picker: sibling order, recorded and allocated time, added markers, bulk selection, and suggestions passed')


if __name__ == '__main__':
    asyncio.run(main())
