#!/usr/bin/env python3
"""Exercise the standalone comparison gallery, including real example values."""
import argparse
import runpy
import statistics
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


def run(engine):
    errors = []
    with sync_playwright() as pw:
        browser = getattr(pw, engine).launch()
        gallery(open_demo(browser, 1160, errors))
        touch(open_demo(browser, 320, errors, mobile=True))
        browser.close()
    assert not errors, errors
    print('All violin comparisons, pooled samples, compiler fixture and 320 px controls passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', choices=('chromium', 'webkit', 'firefox'), default='chromium')
    run(parser.parse_args().engine)
