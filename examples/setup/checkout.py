#!/usr/bin/env python3
"""Build an offline example of a wrapper, a rename and a genuine new step."""
import argparse
import json
from pathlib import Path
import random
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent


def recording(after):
    # Replay the same orders on both sides. Only Fraud check adds time.
    for order in range(1, 49):
        rng = random.Random(order)
        cart = rng.randint(5, 12)
        prices = rng.randint(14, 33)
        payment = rng.randint(28, 72)
        receipt = rng.randint(8, 15)
        fraud = rng.randint(10, 25) if after else 0
        start = 1_700_000_000_000 + 1000 * order

        def span(ident, name, offset, duration, parent=1):
            return dict(traceId=f'{order:032x}', spanId=f'{ident:016x}', name=name,
                        parentSpanId=f'{parent:016x}' if parent else '',
                        startTimeUnixNano=str((start + offset) * 1_000_000),
                        endTimeUnixNano=str((start + offset + duration) * 1_000_000))

        unit = span(1, 'Checkout', 0, cart + prices + fraud + payment + receipt, parent=None)
        unit['attributes'] = [dict(key='order', value=dict(stringValue=f'Order {order:02d}'))]
        yield unit
        yield span(2, 'Read cart', 0, cart)
        if after:
            yield span(3, 'Catalog client', cart, prices)
        yield span(4, 'Load prices', cart, prices, parent=3 if after else 1)
        if after:
            yield span(5, 'Fraud check', cart + prices, fraud)
        yield span(6, 'Card payment' if after else 'Pay by card', cart + prices + fraud, payment)
        yield span(7, 'Send receipt', cart + prices + fraud + payment, receipt)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('-o', '--output', default='out-checkout.html')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        inputs = []
        for dataset in ('baseline', 'candidate'):
            path = Path(tmp) / (dataset + '.jsonl')
            path.write_text(''.join(json.dumps(s) + '\n' for s in recording(dataset == 'candidate')))
            inputs.append(f'{dataset}={path}')
        subprocess.run([sys.executable, HERE.parents[1] / 'violinoscope.py', *inputs,
                        '--unit', 'Checkout', '--label-attr', 'order', '--timeline', 'unit',
                        '--left', 'baseline', '--name', 'baseline=Before',
                        '--right', 'candidate', '--name', 'candidate=After',
                        '--layout', HERE / 'checkout.layout.json',
                        '-o', args.output], check=True)


if __name__ == '__main__':
    main()
