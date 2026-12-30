#!/usr/bin/env python3
"""Exercise tree editing, real dragging, history, portable reports and every view."""
import argparse
import asyncio
import os
import sys
import tempfile

from playwright.async_api import async_playwright

ARGS = ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
STEPS = [
    ('phases', "TX.go('violins')"),
    ('phases-time', "document.querySelector('[data-mode=ms]').click()"),
    ('timeline-chart', "TX.go('timeline', 'chart')"),
    ('timeline-waterfall', "TX.go('timeline', 'waterfall')"),
    ('spans-table', "TX.go('profile', 'table')"),
    ('spans-tree', "document.querySelector('[data-tree=true]').click()"),
    ('spans-flame', "TX.go('profile', 'flame')"),
]
READY = 'window.TX && TX.layout.ready && TX.violins.G && TX.violins.G.pts.length===TX.violins.G.n'
TWO = '~two'
COLS = 'TX.violins.G.p.cols.map((c) => c.id)'


async def opened(browser, url, errors, init=None):
    page = await browser.new_page(viewport={'width': 1440, 'height': 820}, device_scale_factor=1.5)
    page.on('console', lambda m: errors.append(f'console: {m.text}') if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append(f'page: {e}'))
    if init:
        await page.add_init_script(init)
    await page.goto(url)
    await page.wait_for_function(READY, timeout=60000)
    await page.evaluate('TX.checkLayout = true; TX.layout.check()')
    return page


async def centre(page, selector):
    box = await (await page.query_selector(selector)).bounding_box()
    return box['x'] + box['width'] / 2, box['y'] + box['height'] / 2


async def drag_to(page, id, point):
    index = await page.evaluate('(id)=>TX.violins.G.p.cols.findIndex(c=>c.id===id)', id)
    start = await centre(page, f'[data-col="{index}"]')
    await page.mouse.move(*start);await page.mouse.down()
    await page.mouse.move(*point,steps=12);await page.mouse.up()
    await page.wait_for_timeout(100)


async def tree_point(page, id, branch=None):
    return await page.evaluate('''([id,branch])=>{
      const G=TX.violins.G,c=G.p.cols.findIndex(c=>c.id===id),at=TX.violins.nameAt(id),
        box=document.querySelector('#violins').getBoundingClientRect();
      let x=G.xOf(c),y=(G.V.y0+G.V.y1)/2;
      if(branch!==null){
        const parent=G.p.cols.findIndex(c=>c.id===branch || c.root && branch===TX.layout.rootKey());
        x-=G.colW/2;y=G.nodeY(G.depth[parent]);
      }
      return [box.left+at.x+(x-G.xOf(c)-3)*at.z,box.top+at.y+(y-G.TR.y0-G.labelY)*at.z];
    }''', [id, branch])


async def precise_selection(page):
    """Two dots in one CSS pixel near the top edge must remain selectable."""
    x,y,top=await page.evaluate("""()=>{
        const g=TX.violins.G, c=g.p.cols.findIndex(col=>!col.root && !col.independent && !TX.layout.isRest(col.id));
        const {left,top}=document.querySelector('#stage').getBoundingClientRect();
        const x=Math.floor(left+g.xOf(c)), y=Math.floor(top+g.V.y0+9);
        const points=g.pts[c];
        window.restoreDots=()=>{g.pts[c]=points; TX.select(null);};
        const exact=(v)=>Float32Array.of(v+.2,v+.8);
        g.pts[c]={x:exact(x-left),y:exact(y-top),unit:[0,1],indexOf:id=>[0,1].indexOf(id)};
        return [x,y,top+g.V.y0];
    }""")
    for unit,offset in [(1,.8),(0,.2)]:
        await page.mouse.move(x+offset,y+offset)
        assert await page.evaluate('TX.S.hover')==unit
        await page.mouse.click(x+offset,y+offset)
        assert await page.evaluate('TX.S.sel')==unit
    pill=page.locator('#v-whatif')
    bounds=await pill.bounding_box()
    assert bounds['y']+bounds['height']<top
    await page.mouse.move(x,bounds['y']+bounds['height']/2,steps=15)
    await page.mouse.click(x,bounds['y']+bounds['height']/2)
    assert await page.locator('#v-factor-menu').is_visible()
    await page.keyboard.press('Escape')
    await page.evaluate('restoreDots()')


async def main():
    from pathlib import Path
    ap=argparse.ArgumentParser(description='Tree edits, drag, history and view regression checks')
    ap.add_argument('out');ap.add_argument('--shots');args=ap.parse_args()
    errors=[]
    if args.shots: Path(args.shots).mkdir(parents=True,exist_ok=True)
    async with async_playwright() as p:
        browser=await p.chromium.launch(args=ARGS)
        page=await opened(browser,(Path(args.out).resolve()/'index.html').as_uri(),errors)
        await page.evaluate(Path(__file__).with_name('points_browser.js').read_text())
        await page.emulate_media(color_scheme='dark')
        await page.evaluate('TX.layout.fresh()')
        assert await page.locator('[data-add]').count()==2
        await page.locator('[data-add]').first.click()
        await page.fill('#v-add [data-filter]', 'no-such-span')
        await page.press('#v-add [data-filter]', 'Escape')
        assert await page.locator('#v-add').is_hidden()
        await page.locator('[data-add]').first.click()
        await page.click('#v-add [data-mode=spans]')
        await page.locator('#v-add [data-id]').nth(0).check()
        await page.locator('#v-add [data-id]').nth(1).check()
        await page.click('#v-add [data-do="add"]')
        await page.wait_for_timeout(100)
        await precise_selection(page)
        # Broad column bodies reorder siblings without changing their measurements.
        before=await page.evaluate('JSON.stringify(TX.layout.state())')
        children=await page.evaluate('TX.layout.configuredChildren(TX.layout.rootKey())')
        times=await page.evaluate('(ids)=>ids.map(id=>Array.from(TX.layout.msOf(id)))',children)
        # A canceled pointer or Escape must release the carried violin
        # without applying the pending drop on the next pointerup.
        for cancel in ('pointercancel','Escape'):
            index=await page.evaluate('(id)=>TX.violins.G.p.cols.findIndex(c=>c.id===id)',children[0])
            await page.mouse.move(*await centre(page,f'[data-col="{index}"]'))
            await page.mouse.down()
            await page.mouse.move(*await tree_point(page,children[1]),steps=6)
            assert await page.locator('#violins.lifting').count()==1
            if cancel=='Escape':
                await page.keyboard.press('Escape')
            else:
                await page.dispatch_event('#stage','pointercancel',{'pointerId':1})
            assert not await page.locator('#violins.lifting').count()
            await page.mouse.up()
            assert await page.evaluate('JSON.stringify(TX.layout.state())')==before
        await drag_to(page,children[0],await tree_point(page,children[1]))
        assert await page.evaluate('TX.layout.configuredChildren(TX.layout.rootKey())')==children[::-1]
        assert await page.evaluate('(ids)=>ids.map(id=>Array.from(TX.layout.msOf(id)))',children)==times
        await page.keyboard.press('Control+z');assert await page.evaluate('JSON.stringify(TX.layout.state())')==before
        # Shift-pick in reverse order. Drag either picked name to move both phases in one edit.
        root=await page.evaluate('TX.layout.rootKey()')
        extra=await page.evaluate('''root=>{
          const T=TX.layout, seen=new Set(T.configuredChildren(root).map(id=>T.sourceKey(id)));
          const name=TX.rawSpans(0).names.find(n=>n!==root && !seen.has(n));
          return T.add(['~pick:'+encodeURIComponent(name)],root)[0];
        }''',root)
        async def pick(id):
            index=await page.evaluate('id=>TX.violins.G.p.cols.findIndex(c=>c.id===id)',id)
            await page.locator(f'[data-col="{index}"]').click(modifiers=['Shift'])
        await pick(children[1]);await pick(children[0])
        assert await page.evaluate('TX.picked.size')==2
        await drag_to(page,children[1],await tree_point(page,extra))
        ordered='TX.layout.configuredChildren(TX.layout.rootKey())'
        assert await page.evaluate(ordered)==[extra,*children]
        assert await page.evaluate('TX.picked.size')==2
        await page.click('[data-do=earlier]')
        assert await page.evaluate(ordered)==[*children,extra]
        await page.keyboard.press('Control+z')
        assert await page.evaluate(ordered)==[extra,*children]
        await page.keyboard.press('Control+z')
        assert await page.evaluate(ordered)==[*children,extra]
        await page.keyboard.press('Escape')
        await page.keyboard.press('Control+z')
        assert await page.evaluate('JSON.stringify(TX.layout.state())')==before
        # A picked parent carries its picked child once, even when the drag starts on the child.
        wrapper=await page.evaluate('id=>TX.layout.merge([id],"Wrapper")',children[0])
        await pick(wrapper);await pick(children[0])
        target_index=await page.evaluate('id=>TX.violins.G.p.cols.findIndex(c=>c.id===id)',children[1])
        await drag_to(page,children[0],await centre(page,f'[data-col="{target_index}"]'))
        assert await page.evaluate('id=>TX.layout.configuredChildren(id)',children[1])==[wrapper]
        assert await page.evaluate('id=>TX.layout.configuredChildren(id)',wrapper)==[children[0]]
        await page.keyboard.press('Escape')
        await page.keyboard.press('Control+z')
        await page.keyboard.press('Control+z')
        assert await page.evaluate('JSON.stringify(TX.layout.state())')==before
        # A gap between slanted labels is a real insertion target; the drag can
        # begin on a violin body, and its line must be visible before dropping.
        target=await page.evaluate("""id=>{
          const G=TX.violins.G,c=G.p.cols.findIndex(c=>c.id===id),at=TX.violins.nameAt(id),box=document.querySelector('#violins').getBoundingClientRect(),dy=18;
          return [box.left+at.x+(G.colW/2-3-dy/Math.tan(Math.PI/6))*at.z,box.top+at.y+dy*at.z];
        }""",children[1])
        await page.mouse.move(*(await tree_point(page,children[0])));await page.mouse.down()
        await page.mouse.move(*target,steps=12);await page.wait_for_timeout(40)
        assert 'Move after' in await page.locator('.lift-ghost').inner_text()
        line=await page.evaluate("""id=>{
          const G=TX.violins.G,c=G.p.cols.findIndex(c=>c.id===id),canvas=document.querySelector('#v-hover'),scale=canvas.width/G.W;
          const x=Math.round((G.xOf(c)+G.colW/2)*scale),y=Math.round((G.V.y0+40)*scale);
          return Math.max(...Array.from(canvas.getContext('2d').getImageData(x-2,y,5,1).data).filter((_,i)=>i%4===3));
        }""",children[1])
        assert line>180,line
        if args.shots: await page.screenshot(path=str(Path(args.shots)/'reorder-gap.png'))
        await page.mouse.up()
        assert await page.evaluate('TX.layout.configuredChildren(TX.layout.rootKey())')==children[::-1]
        await page.keyboard.press('Control+z');assert await page.evaluate('JSON.stringify(TX.layout.state())')==before
        # Walk one shared gap from left to right. Three parent depths stay in order.
        await page.evaluate("""id=>{const T=TX.layout,inner=T.merge([id],"Inner");T.merge([inner],"Outer");}""",children[1])
        end=await tree_point(page,children[1])
        width=await page.evaluate("TX.violins.G.colW")
        await page.mouse.move(*(await tree_point(page,children[0])));await page.mouse.down()
        levels=[]
        for fraction in (.1,.2,.3,.4,.5,.6,.7,.8,.9):
            await page.mouse.move(end[0]+width*(.5+.43*(2*fraction-1))+3,end[1])
            name=(await page.locator('.lift-ghost span').inner_text()).split(' · ')[-1]
            if not levels or name!=levels[-1]: levels.append(name)
        unit=await page.evaluate('TX.UNIT')
        assert levels==['Inner','Outer',unit],levels
        await page.mouse.up()
        await page.evaluate('(state)=>TX.layout.load(JSON.parse(state))',before)
        # The same gesture under a hidden parent must remain a visual reorder.
        hidden=await page.evaluate('(ids)=>{const T=TX.layout,g=T.merge(ids,"Hidden wrapper");T.hide(g);return g;}',children)
        await drag_to(page,children[0],target)
        assert await page.evaluate('(id)=>TX.layout.configuredChildren(id)',hidden)==children[::-1]
        assert await page.evaluate('(id)=>TX.layout.modelParent(id)',children[0])==hidden
        await page.evaluate('TX.layout.undo();TX.layout.undo();TX.layout.undo()')
        assert await page.evaluate('JSON.stringify(TX.layout.state())')==before
        # Names remain grouping targets; undo restores precisely the old tree.
        a=await centre(page,'[data-col="1"]');b=await centre(page,'[data-col="2"]')
        await page.mouse.move(*a);await page.mouse.down();await page.mouse.move(*b,steps=12);await page.mouse.up()
        await page.wait_for_timeout(100)
        assert await page.evaluate('TX.layout.state().main.children.some(n=>n.group!==undefined)')
        after=await page.evaluate('JSON.stringify(TX.layout.state())')
        await page.keyboard.press('Control+z');assert await page.evaluate('JSON.stringify(TX.layout.state())')==before
        await page.keyboard.press('Control+Shift+z');assert await page.evaluate('JSON.stringify(TX.layout.state())')==after
        group=await page.evaluate('TX.layout.state().main.children[0].id')
        # Hide the closed group with the eye, then restore it through the parent's picker.
        await page.evaluate('(id)=>TX.layout.collapse(id)',group)
        closed_order=await page.evaluate('id=>TX.layout.configuredChildren(id)',group)
        closed_cols=await page.evaluate(COLS)
        await page.mouse.move(*(await tree_point(page,group)))
        await page.click('#v-actions [data-hide-node]')
        assert await page.evaluate(COLS)==[closed_cols[0]]
        await page.locator('[data-add]').first.click()
        await page.locator('#v-add [data-mode=hidden]').click()
        await page.locator('#v-add [data-id]').evaluate_all('(items,id)=>items.find(item=>item.dataset.id===id).click()',group)
        await page.click('#v-add [data-do="add"]')
        assert not await page.evaluate('id=>TX.layout.open(id)',group)
        assert await page.evaluate('id=>TX.layout.configuredChildren(id)',group)==closed_order
        assert await page.evaluate(COLS)==closed_cols
        await page.evaluate('(id)=>TX.layout.expand(id)',group)
        # Opening/closing draws the new points once, with fully opaque SVG layers.
        draws=await page.evaluate('''async(id)=>{
          const proto=WebGLRenderingContext.prototype,original=proto.drawArrays,counts=[];
          const canvas=CanvasRenderingContext2D.prototype,clear=canvas.clearRect;
          // Software renderers use a Canvas dot layer. A clear starts one redraw.
          canvas.clearRect=function(...args){if(this.canvas.id==='v-dots')count++;return clear.apply(this,args);};
          let count=0;proto.drawArrays=function(...args){if(this.canvas.id==='v-dots')count++;return original.apply(this,args);};
          try {
            for(const action of ['collapse','expand','collapse','expand']) {
              count=0;TX.layout[action](id);
              for(let i=0;i<4;i++) {
                await new Promise(requestAnimationFrame);
                for(const selector of ['#v-under','#v-over'])
                  if(getComputedStyle(document.querySelector(selector)).opacity!=='1')throw Error('Fading tree layer');
              }
              counts.push(count);
            }
          } finally {proto.drawArrays=original;canvas.clearRect=clear;}
          return counts;
        }''',group)
        assert draws==[1,1,1,1],draws
        # Compact action box: centered eye-off above a plain delete cross.
        await page.mouse.move(*(await tree_point(page,group)))
        hide=await page.locator('#v-actions [data-hide-node]').bounding_box()
        delete=await page.locator('#v-hide').bounding_box()
        actions=await page.locator('#v-actions').bounding_box()
        assert hide['y']+hide['height']==delete['y']
        assert hide['x']==delete['x'] and hide['width']==delete['width']
        assert abs((hide['y']-actions['y'])-(actions['y']+actions['height']-delete['y']-delete['height']))<1
        if args.shots:
            Path(args.shots).mkdir(parents=True,exist_ok=True)
            await page.screenshot(path=str(Path(args.shots)/'tree-controls.png'))
        await page.evaluate('(id)=>TX.openCard(id,{left:100,top:100,right:100,bottom:100})',group)
        assert await page.locator('[data-reveal-part]').count()==2
        heading=await page.locator('.made .section-title').bounding_box()
        label=await page.locator('#card-pop .totals .k').bounding_box()
        assert abs(heading['x']-label['x'])<2
        assert await page.locator('[data-act="move"]').count()==0
        caret=await page.locator('.made-toggle > svg').bounding_box()
        card=await page.locator('#card-pop').bounding_box()
        assert abs((caret['x']-card['x']-1)-(heading['x']-caret['x']-caret['width']))<2
        await page.evaluate('TX.panel.closeCard()')
        # A branch gap chooses both insertion position and level, in both directions.
        members=await page.evaluate('(id)=>TX.layout.configuredChildren(id)',group)
        root=await page.evaluate('TX.layout.rootKey()')
        await drag_to(page,members[0],await tree_point(page,group,root))
        assert await page.evaluate('TX.layout.configuredChildren(TX.layout.rootKey())')==[members[0],group]
        await drag_to(page,members[0],await tree_point(page,members[1],group))
        assert await page.evaluate('(id)=>TX.layout.configuredChildren(id)',group)==members
        assert await page.evaluate('TX.layout.configuredChildren(TX.layout.rootKey())')==[group]
        # The projection + keeps the established copy gesture.
        await drag_to(page,group,await centre(page,'[data-add="~two"]'))
        assert await page.evaluate('(id)=>TX.layout.treeOf(id)===1',group)
        group=await page.evaluate('TX.layout.state().projections.at(-1).id')
        # Hiding an intermediate group preserves numbers and exposes an unhide connection.
        before_ms=await page.evaluate('(id)=>Array.from(TX.layout.msOf(id))',group)
        await page.evaluate('(id)=>TX.layout.hide(id)',group)
        assert await page.evaluate('(id)=>Array.from(TX.layout.msOf(id))',group)==before_ms
        await page.locator('[data-unhide]').first.click()
        assert not await page.locator('#v-add').is_visible()
        assert await page.evaluate('(id)=>TX.layout.shown(id)',group)
        # Multiple hidden ancestors offer only the relevant hidden list, with search.
        outer=await page.evaluate('(id)=>{const T=TX.layout,g=T.merge([id],"Outer group");T.hide(id);T.hide(g);return g;}',group)
        await page.locator('[data-unhide]').first.click()
        assert await page.locator('#v-add [data-mode]').count()==0
        assert await page.locator('#v-add [data-id]').count()==2
        await page.fill('#v-add [data-filter]','Outer group')
        assert await page.locator('#v-add [data-id]').count()==1
        await page.locator('#v-add [data-id]').check();await page.click('#v-add [data-do="add"]')
        assert await page.evaluate('(id)=>TX.layout.shown(id)',outer)
        assert not await page.evaluate('(id)=>TX.layout.shown(id)',group)
        await page.locator('[data-unhide]').first.click()
        assert await page.evaluate('(id)=>TX.layout.shown(id)',group)
        # A separate source exposes Rest through Hidden, with no editable recipe or exclusions.
        source=await page.evaluate('''(group)=>{const T=TX.layout,n=T.configuredChildren(group)[0];T.expand(n);return n;}''',group)
        await page.evaluate('(id)=>TX.picker.openAdd(id,{left:100,top:300,right:100,bottom:300},"hidden")',source)
        assert await page.locator('#v-add [data-mode]').count()==3
        assert await page.locator('#v-add [data-id^="~rest:"]').count()==1
        await page.locator('#v-add [data-id^="~rest:"]').check();await page.click('#v-add [data-do="add"]')
        await page.evaluate('TX.layout.check()')
        # The downloaded report retains hidden state and projection subtrees, offline.
        state=await page.evaluate('JSON.stringify(TX.layout.state())')
        with tempfile.TemporaryDirectory() as tmp:
            # Exercise the portable fallback as well as native base64 encoding
            # used in the other export tests.
            await page.evaluate('Uint8Array.prototype.toBase64=undefined')
            async with page.expect_download() as event: await page.click('#download')
            download=await event.value;file=Path(tmp)/'report.html';await download.save_as(file)
            restored=await opened(browser,file.as_uri(),errors)
            assert await restored.evaluate('JSON.stringify(TX.layout.state())')==state
            await restored.close()
        # Every major view renders, including automatic parts before any user expansion.
        for name,code in STEPS:
            await page.evaluate(code);await page.wait_for_timeout(100)
            if args.shots:
                Path(args.shots).mkdir(parents=True,exist_ok=True);await page.screenshot(path=str(Path(args.shots)/(name+'.png')))
        await page.evaluate("TX.go('timeline','waterfall');TX.select(null);TX.nav.fitAll()")
        await page.click('#timeline [data-level="all"]')
        height=await page.locator('.tl-rows').evaluate('(el)=>el.scrollHeight')
        await page.evaluate('TX.select(TX.nav.model().units.at(-1))');await page.wait_for_timeout(200)
        assert await page.locator('.tl-rows').evaluate('(el)=>el.scrollHeight')==height
        assert await page.locator('#timeline').evaluate('(el)=>el.scrollTop')>0
        await page.evaluate('TX.nav.set(...TX.nav.win().map((x,i)=>x+(i?-1:1)*.01))')
        assert await page.locator('.tl-rows').evaluate('(el)=>el.scrollHeight')==height
        await page.evaluate("TX.select(null);TX.go('profile','table')")
        await page.click('#find-open')
        await page.fill('#find-input','no-such-span');assert await page.locator('.spans-table tbody tr[data-name]').count()==0
        await page.press('#find-input','Escape');assert await page.locator('.spans-table tbody tr[data-name]').count()>0
        await page.evaluate("TX.go('violins');TX.layout.fresh()")
        await page.click('#layouts');await page.click('[data-layout-clear]')
        assert await page.evaluate('TX.layout.state().main.children.length')==0
        group = await page.evaluate("""() => {
            const layout = TX.layout, root = layout.rootKey();
            return layout.addGroup(layout.candidates(root).slice(0, 2).map(row => row.id), root, 'Compilation phases');
        }""")
        col = await page.evaluate('id => TX.violins.G.p.cols.findIndex(col => col.id === id)', group)
        await page.locator(f'[data-col="{col}"]').click()
        await page.locator('#card-pop').wait_for()
        heading = await page.locator('.made .section-title').bounding_box()
        detail = page.locator('#card-pop')
        assert await detail.locator('.recorded-name, [data-act="paths"], [data-act="callers"]').count() == 0
        first = detail.locator('.member').first
        share_header = await detail.locator('.member-share').bounding_box()
        share = await first.locator('.pct').bounding_box()
        assert abs((share['x'] + share['width']) - (share_header['x'] + share_header['width'])) < 1
        add = await detail.locator('[data-made-add]').bounding_box()
        remove = await first.locator('[data-member-remove]').bounding_box()
        assert (add['x'], add['width']) == (remove['x'], remove['width'])
        assert (await first.locator('.input-label').bounding_box())['x'] == heading['x']
        title = detail.locator('.title-edit')
        await title.click()
        await detail.get_by_role('textbox', name='Name').press('Enter')
        assert await title.is_visible()
        await title.click()
        field = detail.get_by_role('textbox', name='Name')
        await field.fill('Discard this change')
        await field.press('Escape')
        assert await title.inner_text() == 'Compilation phases'
        toggle = detail.locator('[data-made]')
        await toggle.focus()
        await toggle.press('Enter')
        assert await first.is_hidden() and await toggle.evaluate('el => el === document.activeElement')
        await toggle.press('Enter')
        visibility = first.locator('[data-member-visibility]')
        await visibility.focus()
        await visibility.press('Enter')
        assert (await visibility.get_attribute('aria-label')).startswith('Show ')
        assert await visibility.evaluate('el => el === document.activeElement')
        await visibility.press('Enter')
        assert (await visibility.get_attribute('aria-label')).startswith('Hide ')
        # The open card must follow the plot when the toolbar wraps or the window rotates.
        for viewport in [{'width': 375, 'height': 640}, {'width': 600, 'height': 320}]:
            await page.set_viewport_size(viewport)
            await page.wait_for_function("""() => {
                const card = document.querySelector('#card-pop'), b = card.getBoundingClientRect();
                return b.left >= 11 && b.right <= innerWidth - 11 && b.top >= 0 && b.bottom <= innerHeight - 11
                    && card.scrollWidth === card.clientWidth;
            }""")
            await first.locator('[data-member-remove]').scroll_into_view_if_needed()
            assert await first.locator('[data-member-remove]').is_visible()
        assert not errors,errors
        await browser.close()
    print('Tree menus, drag grouping, undo/redo, movement, hiding, Rest, Made of, offline export and all views passed')

if __name__=='__main__':
    asyncio.run(main())
