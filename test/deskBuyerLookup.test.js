const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const source = readFileSync(require.resolve('../public/deskBuyerLookup'), 'utf8');
const buyer = { subject:'u17', name:'Тестовая Мария', phone:'+79000000017' };
const match = { conflict:true, items:[buyer] };
const fresh = { conflict:false, items:[] };

class Element extends EventTarget {
  constructor(tag, value='') {
    super();
    this.tagName=tag.toUpperCase();
    this.value=value;
    this.children=[];
    this.isConnected=true;
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children=nodes; }
  set textContent(text) { this.replaceChildren(text); }
  get textContent() { return this.children.map(n=>n.textContent ?? n).join(''); }
  buttons() {
    if (this.hidden) return [];
    if (this.tagName==='BUTTON') return [this];
    return this.children.flatMap(n=>n instanceof Element ? n.buttons() : []);
  }
}

// Управляем задержкой ввода и порядком ответов отдельно. Старый запрос
// может завершиться даже после отмены сигнала в браузере.
function fixture() {
  const window={}, timers=new Map(), calls=[], selected=[];
  const document={createElement:tag=>new Element(tag)};
  runInNewContext(source,{
    window, document, URLSearchParams, AbortController,
    setTimeout(fn,delay){ timers.set(fn,delay); return fn; }, clearTimeout(fn){ timers.delete(fn); }
  });
  const panel=new Element('div');
  const inputs={phone:new Element('input'),subject:new Element('input','new'),token:new Element('input','token')};
  const lookup=window.deskBuyerLookup({
    form:new Element('form'), field:name=>inputs[name], el:id=>id==='buyer-lookup'?panel:null,
    request:(url,options)=>new Promise(resolve=>calls.push({url,options,resolve})),
    clientInfo:c=>[Object.assign(new Element('b'),{textContent:c.name})],
    selectClient(c){ selected.push(c); inputs.subject.value=c.subject; lookup.reset(); }, totals(){}
  });
  function type(value) {
    inputs.phone.value=value;
    inputs.phone.dispatchEvent(new Event('input'));
  }
  function tick() {
    for (const [fn,delay] of [...timers]) if (delay<1000 && timers.delete(fn)) fn();
  }
  async function reply(index,data) {
    calls[index].resolve(data);
    await new Promise(resolve=>setImmediate(resolve));
  }
  return {lookup,calls,selected,panel,inputs,type,tick,reply};
}

test('Короткий номер не ищем, полный проверяем один раз и ждём явного выбора клиента',async()=>{
  const {lookup,calls,selected,panel,type,tick,reply}=fixture();
  type('+7 900');
  tick();
  assert.equal(calls.length,0);
  type('+79000000018');
  type(buyer.phone);
  assert.equal(calls.length,0);
  tick();
  assert.equal(calls.length,1);
  const {url,options}=calls[0];
  assert.equal(url,'/clients?info=phone');
  assert.equal(options.method,'POST');
  assert.equal(options.body.get('token'),'token');
  assert.equal(options.body.get('phone'),buyer.phone);
  await reply(0,match);
  assert.equal(lookup.blocked(),true);
  assert.deepEqual(selected,[]);
  assert.ok(panel.textContent.includes(buyer.name));
  const buttons=panel.buttons();
  assert.equal(buttons.length,1);
  assert.equal(buttons[0].type,'button');
  buttons[0].dispatchEvent(new Event('click'));
  assert.deepEqual(selected.map(c=>c.subject),[buyer.subject]);
  assert.equal(lookup.blocked(),false);
});

test('Поздний ответ предыдущего номера не подменяет результат нового',async()=>{
  const {lookup,calls,panel,type,tick,reply}=fixture();
  type(buyer.phone);
  tick();
  type('+79000000019');
  tick();
  assert.equal(calls.length,2);
  await reply(1,fresh);
  await reply(0,match);
  assert.equal(lookup.blocked(),false);
  assert.equal(panel.buttons().length,0);
  assert.ok(!panel.textContent.includes(buyer.name));
});

test('Недоступная карточка блокирует дубликат, свободный номер разрешает создание',async()=>{
  const {lookup,inputs,panel,reply,selected,type,tick}=fixture();
  inputs.phone.value=buyer.phone;
  lookup.check();
  await reply(0,{conflict:true,items:[]});
  assert.equal(lookup.blocked(),true);
  assert.equal(panel.hidden,false);
  assert.ok(panel.textContent.trim());
  assert.equal(panel.buttons().length,0);
  type('+79000000019');
  tick();
  await reply(1,fresh);
  assert.equal(lookup.blocked(),false);
  assert.deepEqual(selected,[]);
});

test('После смены покупателя предыдущая проверка больше не влияет на форму',async()=>{
  const {lookup,inputs,calls,panel,reply,type,tick}=fixture();
  type(buyer.phone);
  tick();
  inputs.subject.value='u22';
  lookup.reset();
  await reply(0,match);
  type('+79000000020');
  tick();
  assert.equal(calls.length,1);
  assert.equal(lookup.blocked(),false);
  assert.equal(panel.buttons().length,0);
});

test('Номер из мессенджера и изменение перед выбором старой карточки',async()=>{
  const {lookup,inputs,panel,reply,selected,type,tick}=fixture();
  type('\u200e8 (900) 000‑00‑17\u200f');
  tick();
  await reply(0,match);
  assert.equal(lookup.blocked(),true);
  const [choice]=panel.buttons();
  inputs.phone.value='+79000000019';
  choice.dispatchEvent(new Event('click'));
  assert.deepEqual(selected,[]);
  assert.equal(lookup.blocked(),false);
});
