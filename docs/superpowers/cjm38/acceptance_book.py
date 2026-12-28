"""Build a blank acceptance log after acceptance.py. Requires XlsxWriter 3.x."""
from collections import Counter
from datetime import datetime
import json
from pathlib import Path
import sys
from textwrap import wrap

import xlsxwriter

from acceptance import BASE, SNAPSHOT, csv_rows, validate

REPO = 'https://github.com/golybevstanislavmol-commits/breeders-platform/blob/integration/ll-v2/'
DOCS = REPO + 'docs/superpowers/cjm38/'
CHOICES = ['Не проверяли', 'Принят', 'Есть замечания', 'Нужны данные']
NAVY, TEAL, INK = '#193452', '#00786F', '#173450'
SKY, ICE = '#DEF1F9', '#F2F7FB'


def build(target):
    if target.exists():
        raise SystemExit('Choose a new filename to preserve prior answers')
    source = json.loads(SNAPSHOT.read_text(encoding='utf-8'))
    proofs = validate(source)
    tasks, cases = csv_rows('progress.csv'), csv_rows('trace.csv')
    frozen = {r[0]: r for r in csv_rows('requirements.csv')}
    by_task = {r[0]: r for r in tasks}
    states = Counter(r[10] for r in tasks)
    if len(by_task) != 120 or len(cases) != 464 or len(frozen) != 463:
        raise SystemExit('Check the registry and refresh trace.py first')
    rows = []
    for case, title, keys, status, label, _, _ in cases:
        linked = [by_task[k] for k in keys.split(', ')]
        if case == 'LL39-30-08':
            area, section, risk = 'CRM', frozen['LL38-30-01'][4], '—'
            journey = 'Менеджер ищет по части названия питомника среди клиентов всего отдела и открывает контактную карточку.'
            expected = by_task['CRM-08'][7]
        else:
            r = frozen[case]
            area, section, risk, journey, expected = (r[i] for i in [1, 4, 3, 10, 11])
        files = sorted(proofs[label])
        if not files or status != ', '.join(dict.fromkeys(r[10] for r in linked)):
            raise SystemExit('Missing evidence or stale trace for '+case)
        path, line = files[0]
        rows.append([case, area, title, expected, CHOICES[0], '', section, risk,
                     journey, keys, status, (label, REPO+path+'#L'+str(line))])
    render(target, source, tasks, states, rows)


def render(target, source, tasks, states, rows):
    with xlsxwriter.Workbook(target, {'strings_to_formulas':False, 'strings_to_urls':False}) as book:
        book.set_properties({'title':'Лига Лап · Проверка CJM 39', 'author':'Лига Лап',
                             'created':datetime(2026, 12, 28)})
        def style(**opts):
            return book.add_format({'font_name':'Calibri', 'font_size':11, 'font_color':INK,
                                    'valign':'vcenter', **opts})
        title = style(bg_color=NAVY, font_color='white', font_size=17, bold=True, indent=1)
        subtitle = style(bg_color=SKY, text_wrap=True, indent=1)
        head = style(bg_color=TEAL, font_color='white', bold=True, text_wrap=True, indent=1)
        line = style(bg_color=ICE, text_wrap=True, indent=1)
        entry = style(bg_color='#FFF3CE', font_color='#694500', indent=1, text_wrap=True)
        link = style(font_color='#005D96', underline=True, indent=1, bg_color=SKY, text_wrap=True)
        value = style(bold=True, font_color=TEAL, font_size=15, align='center', bg_color='#E6F7EE')
        cells = [style(bg_color=bg, indent=1, text_wrap=True) for bg in ['#FFFFFF', ICE]]
        names = ['Обзор', 'Сценарии', 'Задачи']
        overview, cases_page, task_page = [book.add_worksheet(name) for name in names]
        for page in (overview, cases_page, task_page):
            page.hide_gridlines(2)
            page.set_landscape()
            page.set_paper(8)
            page.fit_to_pages(1, 0)
            page.set_zoom(85)
            page.set_tab_color(TEAL if page == cases_page else NAVY)
        overview.set_column('A:A', 31)
        overview.set_column('B:B', 15)
        overview.set_column('C:C', 4)
        overview.set_column('D:D', 32)
        overview.set_column('E:E', 15)
        overview.merge_range('A1:E1', 'Лига Лап    /    Приёмка CJM 39', title)
        overview.set_row(0, 48)
        overview.merge_range('A2:E2', 'Тестовая версия  ·  464 сценария  ·  120 задач  ·  '
                             + str(source['tests']) + ' локальных проверок. Рабочие операции исключены.', subtitle)
        overview.set_row(1, 33)
        overview.set_row(3, 32)
        overview.merge_range('A4:B4', 'Ручная проверка сценариев', head)
        overview.merge_range('D4:E4', 'Статус разработки задач', head)
        for i, name in enumerate(CHOICES,4):
            overview.set_row(i, 31)
            overview.write(i,0,name,line)
            overview.write_formula(i,1, f'=COUNTIF(\'Сценарии\'!$E$5:$E${len(rows)+4},A{i+1})',
                                   value, len(rows) if i==4 else 0)
        for i, (name, count) in enumerate(states.most_common(),4):
            overview.set_row(i,31)
            overview.write(i,3,name,line)
            overview.write(i,4,count,value)
        overview.set_row(10, 34)
        overview.merge_range('A11:E11', 'Как провести проверку', head)
        for i, msg in enumerate([
            '1. Сохраните свою копию. Во вкладке «Сценарии» выберите раздел или модуль. Сверьте ожидаемый результат с поведением тестовой версии.',
            '2. В жёлтых столбцах выберите итог и запишите расхождение без личных данных. «Не проверяли» означает, что проверка ещё не проводилась.',
            '3. Ссылка AC открывает одно из мест проверки. На вкладке «Задачи» есть ссылки на протоколы. Для интеграций учитывайте ограничения имитации.',
            'Итоги слева обновляются в Excel. Справа сохранён статус по реестру на момент сборки. Отметки в файле не разрешают выпуск и не меняют репозиторий.'
        ],11):
            overview.merge_range(i,0,i,4,msg,line)
            overview.set_row(i,40)
        overview.set_row(16,34)
        for col,url,caption in [(0, 'internal:Сценарии!A4','Открыть сценарии'),
                                (1, 'internal:Задачи!A4','Задачи'),
                                (3, DOCS+'results/qualification.md','Протокол сборки'),
                                (4, 'https://ll-preview-staging.up.railway.app/','Стенд')]:
            overview.write_url(16,col,url,link,caption)
        overview.set_row(18,32)
        overview.merge_range('A19:E19', 'Источник проверок  ·  '+source.get('source','архивная сборка'), subtitle)

        def table(page, name, hint, widths, headers, records, fields=()):
            end = len(widths)-1
            for col, width in enumerate(widths):
                page.set_column(col,col,width)
            page.merge_range(0,0,0,3,name,title)
            page.merge_range(1,0,1,3,hint,subtitle)
            page.write_url(0,4,'internal:Обзор!A1',link,'К обзору')
            page.set_row(0,42)
            page.set_row(1,34)
            page.set_row(2,7)
            page.set_row(3,36)
            page.write_row(3,0,headers,head)
            page.autofilter(3,0,3+len(records),end)
            page.freeze_panes(4,2)
            page.repeat_rows(0,3)
            for i, row in enumerate(records,4):
                height = 3
                for j, text in enumerate(row):
                    if isinstance(text,tuple):
                        text, url = text
                        page.write_url(i,j,url,link,text)
                    else:
                        page.write(i,j,text,entry if j in fields else cells[i%2])
                    lines = wrap(text, max(7,int(widths[j]*0.88)-3))
                    height = max(height,len(lines))
                page.set_row(i,min(395, 18*height+10))

        table(cases_page,'01    /    Сценарии',
              'Отметьте результат и замечания в столбцах E и F. Риск взят из исходной CJM. У дополнения версии 39 он не задан.',
              [18,13,31,57,23,36,32,13,52,22,28,18],
              ['CJM','Модуль','Ситуация','Критерий приёмки','Итог проверки','Замечание','Раздел',
               'Риск','Действия и ожидания','Задачи','Статус задач','Проверка'],rows,(4,5))
        area = 'E5:E'+str(4+len(rows))
        cases_page.data_validation(area,{'validate':'list','source':CHOICES,'ignore_blank':False,
                                          'error_title':'Результат','error_message':'Выберите вариант из списка.'})
        for name, bg in zip(CHOICES[1:],['#D7F4E3','#FFE0DF','#DFE9FF']):
            cases_page.conditional_format(area,{'type':'cell','criteria':'==','value':'"'+name+'"',
                                                'format':book.add_format({"bg_color":bg})})
        work = []
        for task in tasks:
            refs = [p for p in task[12].split(' · ') if p.endswith('.md')]
            if not refs or any(not (BASE/p).is_file() for p in refs):
                raise SystemExit('Missing protocol '+task[0])
            work.append([task[0],task[1],task[4],task[7],task[10],(refs[-1].split('/')[-1],DOCS+refs[-1]),
                         task[3],task[9],task[8]])
        table(task_page,'02    /    Задачи',
              'Статусы из progress.csv. Ссылка ведёт к последнему указанному протоколу. В нём могут быть ограничения по отдельным сценариям.',
              [16,14,36,62,27,32,26,38,45],
              ['Задача','Модуль','Результат','Критерий проверки','Состояние','Протокол','Зависит от','Сценарии','Тесты'],work)


if __name__ == '__main__':
    if len(sys.argv) != 2 or not sys.argv[1].endswith('.xlsx'):
        raise SystemExit('python3 acceptance_book.py new-file.xlsx')
    build(Path(sys.argv[1]))
