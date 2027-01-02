// Снимок формы может быть незавершённым. Это не тело запроса на запись заказа.
// Для восстановления берём изображения, наличие и цены только из базы.
const { ADDR_FIELDS } = require('./checkout');
const limits = {
  ...Object.fromEntries(ADDR_FIELDS.map(([key,,length])=>[key,length])),
  orderWarehouse:32,division:36,name:120,kennel_names:150,phone:30,contact:20,method:10,point:10,addr_label:40,addr_note:300,date:10,slot:40,
  who:10,r_name:120,r_phone:30,payment:25,comment:1000,query:300,recalculate:1,
  onec_comment:2000,onec_delivery:2000,
};
const text = (value,max) => typeof value==='string' && value.length<=max && !/[\0\ud800-\udfff]/u.test(value);
function parse(b) {
  if (!text(b.draft,60000) || !text(b.revision,43) || !/^[\w-]{43}$/.test(b.revision) ||
      !text(b.seq,9) || !/^[1-9]\d{0,8}$/.test(b.seq)) return;
  let data;
  try { data=JSON.parse(b.draft); } catch { return; }
  if (!data?.fields || typeof data.fields!=='object' || Array.isArray(data.fields) ||
      !Array.isArray(data.lines) || data.lines.length>100) return;
  const fields={}, lines=[], ids=new Set();
  for (const [k,v] of Object.entries(data.fields)) {
    if (!Object.hasOwn(limits,k) || !text(v,limits[k])) return;
    fields[k]=v;
  }
  for (const l of data.lines) {
    if (!l || !Number.isFinite(l.qty) || !Number.isFinite(l.price) ||
        (l.previousPrice!=null && !Number.isFinite(l.previousPrice))) return;
    const {id,qty,price,previousPrice,customPrice}=l;
    if (customPrice!==undefined && !text(customPrice,15)) return;
    if (id==null) {
      if (!text(l.name,500)) return;
      lines.push({name:l.name,qty,price});
    } else {
      if (!Number.isInteger(id) || id<1 || id>2147483647 || ids.has(id) || !text(l.sku,300)) return;
      ids.add(id);
      const choice=l.seriesChoice;
      if (choice!=null && !require('./deskSeries').validChoice(choice)) return;
      lines.push({id,sku:l.sku,qty,price,previousPrice,customPrice,
        seriesChoice:choice?.map(({key,packs})=>({key,packs}))??choice});
    }
  }
  return {fields,lines};
}

// Уже держим FOR UPDATE заказа. Запись не продлевает блокировку. Для одной
// вкладки больший seq всегда побеждает, даже при обратном порядке запросов.
async function write(db,id,actor,b,payload) {
  const {rows:[result]}=await db.query(`INSERT INTO order_edit_drafts AS d
    (order_id,editor_id,version,revision,writer,seq,payload)
    SELECT order_id,editor_id,$4,$5,lock_id,$6,$7 FROM order_edit_locks
    WHERE order_id=$1 AND editor_id=$2 AND lease=$3 AND expires_at>clock_timestamp()
    ON CONFLICT (order_id,editor_id) DO UPDATE SET
      writer=excluded.writer,seq=excluded.seq,payload=excluded.payload,saved_at=clock_timestamp()
    WHERE d.version=excluded.version AND d.revision=excluded.revision
      AND (d.writer<>excluded.writer OR d.seq<excluded.seq)
    RETURNING saved_at`,[id,actor,b.lease,b.version,b.revision,b.seq,payload]);
  return result;
}

async function clear(db,id,actor) {
  await db.query('DELETE FROM order_edit_drafts WHERE order_id=$1 AND editor_id=$2',[id,actor]);
}

async function read(db,o,actor,b) {
  const {rows:[d]}=await db.query(`SELECT * FROM order_edit_drafts WHERE order_id=$1 AND editor_id=$2`,[o.id,actor]);
  if (!d) return;
  const meta={savedAt:d.saved_at,writer:d.writer};
  const stale=d.version!==b.version || d.revision!==b.revision;
  if (stale && o.stopped) return {...meta,stale};
  const {fields,lines}=d.payload;
  const {rows}=await db.query(`SELECT id,brand,name,sku,pack,image,stock,store_stock,price,active
    FROM products WHERE id=ANY($1::int[])`,[lines.map(l=>l.id).filter(Boolean)]);
  const products=new Map(rows.map(p=>[p.id,p]));
  const original=new Map(o.items.map(i=>[i.product_id,i]));
  const restored=lines.map(({id,sku,price,qty,name,previousPrice,customPrice,seriesChoice})=>{
    const old=original.get(id);
    const current=products.get(id);
    const same=current?.active && current.price>0 && (current.sku||'')===sku;
    const prior=old && (old.sku||'')===sku;
    if (!prior && !same) return {p:null,name:name||sku||'Товар № '+id,price,qty};
    const p=same ? {...current} : {id,sku,name:old.name,unavailable:true};
    if (prior) p.price=old.price;
    return {p,qty,customPrice,seriesChoice,previousPrice:previousPrice??(p.price!==price ? price : undefined)};
  });
  return {...meta,fields,lines:restored,stale};
}

module.exports={parse,read,write,clear};
