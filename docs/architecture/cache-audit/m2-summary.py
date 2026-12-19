"""Read paired evidence directories, run frozen C aggregation, and report comparisons."""
import csv
import json
import math
import statistics
import subprocess
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
frozen = {r['id']: r for r in csv.DictReader((here / 'c-results.csv').open())}


def rows(path):
    # No UI changes. Omit the browser section rather than importing historical numbers.
    script = (here / 'c-summary.py').read_text().replace("lines('browser')", "[]")
    data = subprocess.check_output([sys.executable, '-c', script], cwd=path, text=True)
    (path / 'results.csv').write_text(data)
    for row in csv.DictReader(data.splitlines()):
        key = row['id']
        cap = frozen[key]
        if key.endswith('First') or key.endswith('-False') and key.startswith('write-'):
            continue
        tests = {}
        if key[0].isdigit():
            name = key.split('-')[-1]
            if name.startswith('pool'):
                if name != 'pool1':
                    tests['acq95'] = 'acq95Cap'
            elif name.startswith('mix') or name in ('hot', 'unique', 'uniform', 'cycle', 'zipf'):
                if name == 'hot':
                    tests['rate'] = 'floorRate'
            else:
                tests['rss'] = 'rssCap'
        elif key.startswith(('write-', 'proc-')):
            tests['rate'] = 'floorRate'
            if key.startswith('proc-'):
                tests['rss'] = 'rssCap'
        elif key.startswith('sdk-'):
            tests['body'] = 'bodyCap'
        elif not key.startswith(('fault-', 'net-')):
            continue
        tests['p95'] = 'cap95'
        for metric, threshold in tests.items():
            value, limit = float(row[metric]), float(cap[threshold])
            if threshold == 'floorRate' and not limit:
                continue
            failed = value < limit if threshold == 'floorRate' else value > limit
            yield key, metric, limit, value, failed


def focused(path):
    groups = {}
    for file in ('computed', 'm2'):
        for line in (path / (file + '.jsonl')).read_text().splitlines():
            x = json.loads(line)
            name = file if file == 'computed' else f"{x['mode']}-{x['delay']}-{len(x['ids'])}"
            t = sorted(x['times'])
            groups.setdefault(name, []).append((
                len(t), x['calls'] / len(t), t[math.ceil(.5 * len(t))-1],
                t[math.ceil(.95 * len(t))-1], 1000 * len(t) / x.get('elapsed', sum(t)),
                x.get('mem', {}).get('rss'),
            ))
    assert len(groups) == 25
    for name, group in groups.items():
        assert len(group) == 3
        yield [path.name, name, *[round(statistics.median(col), 3) if col[0] is not None else ''
                                  for col in zip(*group)]]


out = csv.writer(sys.stdout, lineterminator='\n')
out.writerow(['series', 'provider-delay-branches', 'n', 'calls', 'p50', 'p95', 'rate', 'rss'])
for arg in sys.argv[1:]:
    path = Path(arg)
    with (path / 'gates.csv').open('w') as stream:
        writer = csv.writer(stream, lineterminator='\n')
        writer.writerow(['id', 'metric', 'limit', 'value', 'breach'])
        writer.writerows(rows(path))
    out.writerows(focused(path))

if len(sys.argv) == 5:
    paths = [Path(arg) for arg in sys.argv[1:]]
    comparisons = [list(rows(path)) for path in paths]
    with (paths[0].parent / 'm2-gates.csv').open('w') as stream:
        writer = csv.writer(stream, lineterminator='\n')
        writer.writerow(['id', 'metric', 'limit', *[p.name for p in paths], 'breaches'])
        for group in zip(*comparisons, strict=True):
            assert all(row[:3] == group[0][:3] for row in group)
            writer.writerow([*group[0][:3], *[row[3] for row in group],
                             ''.join('X' if row[4] else '-' for row in group)])
    with (paths[0].parent / 'm2-controls.csv').open('w') as stream:
        fields = 'id n p50 p95 rate calls tx pages reject acq95 rss validations gets sets'.split()
        writer = csv.writer(stream, lineterminator='\n')
        writer.writerow(['series', *fields])
        for path in paths:
            for row in csv.DictReader((path / 'results.csv').open()):
                if (row['id'].startswith('1000-') and row['id'].split('-')[-1] in
                        ('local', 'point', 'pair', 'rel', 'unique', 'mix20', 'mix5', 'mix2')
                        or row['id'] == 'edit-off-composition'):
                    writer.writerow([path.name, *[row[k] for k in fields]])
