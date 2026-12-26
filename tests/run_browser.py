#!/usr/bin/env python3
"""Run offline Chromium checks, or specify suites such as setup and picker."""
import argparse
from pathlib import Path
import subprocess
import sys
import tempfile


TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parent
CHECKS = {p.name[:-len('_check.py')]: p for p in sorted(TESTS.glob('*_check.py'))
          if p.name != 'performance_check.py'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('suites', nargs='*', help=', '.join(CHECKS))
    args = parser.parse_args()
    suites = args.suites or list(CHECKS)
    unknown = set(suites) - CHECKS.keys()
    if unknown:
        parser.error('Unknown suites ' + ', '.join(sorted(unknown)))
    failed = []
    with tempfile.TemporaryDirectory() as folder:
        source, report = Path(folder) / 'spans.jsonl', Path(folder) / 'report'
        if {'browser', 'parts'}.intersection(suites):
            subprocess.run([sys.executable, TESTS / 'synth.py', source, '--traces', '200'], check=True)
            subprocess.run([sys.executable, ROOT / 'violinoscope.py', source,
                            '--unit', 'Handle request', '-o', report], check=True)
        for name in suites:
            print(f'\nRunning {name}', flush=True)
            cmd = [sys.executable, CHECKS[name]]
            if name in ('browser', 'parts'):
                cmd.append(report)
            if subprocess.run(cmd, cwd=ROOT).returncode:
                failed.append(name)
    if failed:
        sys.exit('Failed ' + ', '.join(failed))
    print(f'Passed {len(suites)} browser suites')


if __name__ == '__main__':
    main()
