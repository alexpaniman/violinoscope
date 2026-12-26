#!/usr/bin/env python3
"""Generate interleaved perf script samples for converter and viewer benchmarks."""
import argparse
from pathlib import Path


def write_samples(out, threads, samples):
    for sample in range(samples):
        for tid in range(threads):
            i = tid * samples + sample
            branch = ('Frontend', 'ParseDeclarationOrFunctionDefinition') if sample % 3 else ('Backend', 'OptFunction')
            frames = ['compiler', *branch]
            frames.extend(f'work {j}::op_{(i*87+j)%1501}+0x4' for j in range(21))
            timestamp = f'{10 + sample//10}.{sample%10}{tid%100000:05}'
            out.write(f'clang 1/{tid+1} {timestamp}: {1000001 + i%3} cpu-clock:u:\n')
            for name in reversed(frames):
                out.write(f'   20a {name} (/clang)\n')
            out.write('\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('out', type=Path, help='A new .perf or .perf.txt file')
    parser.add_argument('--threads', type=int, default=32000)
    parser.add_argument('--samples', type=int, default=14, help='Samples per thread')
    args = parser.parse_args()
    if not args.out.name.endswith(('.perf', '.perf.txt')):
        parser.error('Use a .perf or .perf.txt output file')
    if min(args.threads, args.samples) < 1:
        parser.error('Both counts must be positive')
    with args.out.open('x', encoding='utf-8') as stream:
        write_samples(stream, args.threads, args.samples)
