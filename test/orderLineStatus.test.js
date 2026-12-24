const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {snapshot,forProduct}=require('../src/onec/lineStatus');
const {forItem}=require('../src/orderLineView');
const product={onec_ref:id(),onec_pack:id(),onec_variant:id(),sku:'A'};
const line={Номенклатура_Key:product.onec_ref,Упаковка_Key:product.onec_pack,Характеристика_Key:product.onec_variant,
  КоличествоУпаковок:1,Количество:6,ВариантОбеспечения:'СоСклада'};
const view=(statuses,qty=1,sku='A',exchange='synced')=>String(forItem({exchange},{qty,sku},{...product,statuses}));

test('Частичное обеспечение и разные упаковки делят общий резерв, характеристика учитывается отдельно',()=>{
 const other=id(),variant=id();
 const lines=[line,{...line,Упаковка_Key:other,Количество:4},{...line,Характеристика_Key:variant},
   {...line,ВариантОбеспечения:'КОбеспечению',Количество:12,КоличествоУпаковок:2}];
 const b={reserved:10,need:12,shipping:0};
 const data=snapshot(lines,[b,b,{reserved:0},b]);
 const rows=forProduct(data,product);
 assert.match(view(rows,3),/Со склада · 1 уп. в резерве.*К обеспечению · 2 уп./s);
 assert.equal(forProduct(data,{...product,onec_pack:other}).length,1);
 assert.equal(forProduct(data,{...product,onec_variant:variant})[0].inReserve,false);
 assert.equal(forProduct(data,{...product,onec_pack:id()}),undefined);
 assert.equal(forProduct(data,{...product,onec_variant:null}),undefined);
 assert.doesNotMatch(view(rows,3,'B'),/в резерве/);
 assert.doesNotMatch(view(rows,1),/в резерве/);
 assert.doesNotMatch(view(forProduct(snapshot(lines,[b,b,b,{reserved:1}]),product),3),/в резерве/);
 assert.equal(view(rows,3,'A',null),'');
});

test('Частичная отмена той же фасовки сохраняет серии к отгрузке и не завышает количество',()=>{
 const cancelled={...line,Отменено:true};
 const active={...line,Отменено:false,ВариантОбеспечения:'Отгрузить',Серия_Key:id()};
 const rows=forProduct(snapshot([cancelled,active],[]),product);
 rows.find(r=>r.mode==='Отгрузить').series[0].label='Серия А';
 assert.match(view(rows),/Отгрузить · 1 уп\.[^]*Серия А · 1 уп\./);
 assert.doesNotMatch(view(rows),/Отменено/);
 assert.match(view(rows,2),/не подтверждён/);
 assert.match(view(forProduct(snapshot([cancelled],[]),product)),/Отменено · 1 уп\./);
});

test('Без подтверждения нет ложного резерва или отгрузки',()=>{
 const balance={reserved:0,shipping:6};
 assert.deepEqual(forProduct(snapshot([line],[balance],true),product),[]);
 assert.match(view(undefined,1,'A','queued'),/Ожидаем подтверждения/);
 assert.match(view(undefined,1,'A','error'),/не подтверждён/);
 const unknown=forProduct(snapshot([{...line,ВариантОбеспечения:'<script>'}],[balance]),product);
 assert.match(view(unknown),/Уточнить в 1С/);
 assert.doesNotMatch(view(unknown),/script|в резерве/);
 const archive=require('../src/onec/archive').project({Товары:[line,{...line,Отменено:true},{...line,ВариантОбеспечения:'Отгрузить'}]});
 const page=String(require('../src/managerArchiveView').detail({...archive,items:archive.data.lines},new Map()));
 assert.match(page,/Со склада · 1 уп.*Отменено.*Отгрузить · 1 уп./s);
 assert.doesNotMatch(page,/в резерве|Отгружено/);
});
