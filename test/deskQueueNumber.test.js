const test = require('node:test');
const assert = require('node:assert/strict');
const {queue} = require('../src/deskView');

function render(team, rows) {
  const data = {
    view:'open', filters:{open:'Открытые'}, counts:{open:rows.length},
    team, managers:[], page:1, pages:1, viewerId:7,
    rows:rows.map(row=>({
      created_at:new Date('2026-12-23T09:34:00Z'), created_by:7, owner_id:7,
      status:'new', total:100, points_used:0, items:[{qty:1}],
      remote_invoice:{number:'00УТ-023999', posted:true}, ...row
    }))
  };
  return String(queue('/manager/orders',data,null,[],1));
}

const text = html => html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();

for (const team of [false,true]) {
  test(`${team?'Весь отдел':'Мои заказы'} — рядом с номером сайта указан номер заказа 1С`, () => {
    const result = text(render(team,[
      {id:30, remote_number:'00УТ-019540'},
      {id:31, remote_number:'00УТ-019541', created_by:null}
    ]));
    assert.match(result,/№ 30 (?:· )?1С № 00УТ-019540 Менеджер (?:· )?23\.12\.26, 12:34/);
    assert.match(result,/№ 31 (?:· )?1С № 00УТ-019541 Сайт (?:· )?23\.12\.26, 12:34/);
    assert.doesNotMatch(result,/00УТ-023999/);
  });
}

test('Без номера заказа 1С сохраняется канал, номер счёта его не заменяет', () => {
  const result = text(render(false,[{id:30, remote_number:null},{id:31, remote_number:''}]));
  assert.match(result,/№ 30 · Менеджер 23\.12\.26, 12:34/);
  assert.match(result,/№ 31 · Менеджер 23\.12\.26, 12:34/);
  assert.doesNotMatch(result,/1С №|00УТ-023999/);
});

test('Номер заказа 1С экранируется при выводе в очередь', () => {
  const html = render(true,[{id:30, remote_number:'<номер>&"1"'}]);
  assert.doesNotMatch(html,/<номер>/);
  assert.match(text(html),/1С № &lt;номер&gt;&amp;&quot;1&quot;/);
});
