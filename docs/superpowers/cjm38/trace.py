"""Build the delivery index from the frozen audit, current task register and test labels."""
import csv
import re
from pathlib import Path
from collections import defaultdict

folder = Path(__file__).resolve().parent
root = folder.parents[2]

def read(name):
    with (folder / name).open(encoding='utf-8-sig', newline='') as stream:
        return list(csv.reader(stream))[1:]

tasks = read('progress.csv')
audit = read('requirements.csv')
assert len(tasks) == len(set(t[0] for t in tasks)) == 120
assert len(audit) == len(set(r[0] for r in audit)) == 463
names = {r[0]: r[5] for r in audit}
names['LL39-30-08'] = 'Поиск по названию питомника среди клиентов всего отдела'
markers = defaultdict(set)
for path in (root/'test').glob('v2*.test.js'):
    for number in re.findall(r'\bAC-(\d\d-\d\d)\b', path.read_text(encoding='utf8')):
        markers[number].add(str(path.relative_to(root)))
lookup = defaultdict(list)
for task in tasks:
    for key in re.findall(r'LL\d\d-\d\d-\d\d', task[9]):
        lookup[key].append(task)
    for item in task[12].split(' · '):
        assert (folder/item).is_file() or re.fullmatch(r'[0-9a-f]{7,40}', item), (task[0], item)
    for path in task[8].split(', '):
        assert (root/path).is_file(), (task[0], path)
assert names.keys() == lookup.keys(), set(names) ^ set(lookup)
assert {key[5:] for key in names} == markers.keys()
def join(items):
    return ', '.join(dict.fromkeys(items))

with (folder/'trace.csv').open('w', encoding='utf-8-sig', newline='') as output:
    writer = csv.writer(output, lineterminator='\n')
    writer.writerow(['CJM','Ситуация','Задачи','Состояние задач','Метка','Файлы с меткой','Протоколы'])
    for key in sorted(names, key=lambda k:k[5:]):
        links = lookup[key]
        writer.writerow([key, names[key], join(t[0] for t in links), join(t[10] for t in links),
                         'AC-'+key[5:], join(sorted(markers[key[5:]])), join(t[12] for t in links)])
print(f'{len(names)} scenarios, {len(tasks)} tasks. Test labels do not imply acceptance.')
