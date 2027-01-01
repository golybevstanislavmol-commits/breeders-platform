'use strict';
type Shape=true|string|{[field:string]:Shape}|Shape[];
type Projection={optional?:boolean;required?:string;select?:Record<string,string>;where?:string};
export type Table=Omit<Projection,'required'>&{columns:string[];indexes:string[][];required:string[]};


// One-time, read-only V1 -> V2 import. public.* on the destination is an
// inert projection: no V1 defaults, triggers, workers or tables for new jobs.
// Field names and fragments below are constants, never obtained from the DB,
// request parameters, settings or environment variables.
const names=(s:string)=>s.trim().split(/\s+/);
const table=(fields:string,keys:string[]=[],{optional=false,required,...options}:Projection={}):Table=>({
  columns:names(fields),indexes:keys.map(names),optional,
  required:names(required??fields),...options
});
const fields=(list:string,children:Record<string,Shape>={}):Record<string,Shape>=>({
  ...Object.fromEntries(names(list).map(k=>[k,true as const])),...children
});
const clean=(x:string)=>`CASE WHEN ${x} ~* '(https?://|/pay[#/?]|/p/|bearer[[:space:]]|((api[_-]?key|token|password|authorization|secret|code)["[:space:]]*[:=]))' THEN '[удалено]' ELSE ${x} END`;
const textFields=(s:string)=>Object.fromEntries(names(s).map(k=>[k,clean(k)]));

// Select the specified scalar leaves at the source, including inside arrays.
// Preserve order, nulls, zeroes and false. Never pass through an entire JSON
// value (an unknown key or a nested object in a scalar slot may hold secrets).
function json(column:string,shape:Shape){
  let serial=0;
  function visit(x:string,s:Shape):string{
    if(s===true)return `CASE jsonb_typeof(${x})
      WHEN 'string' THEN to_jsonb(${clean(`(${x} #>> '{}')`)})
      WHEN 'object' THEN NULL WHEN 'array' THEN NULL ELSE ${x} END`;
    const a='j'+(++serial);
    if(Array.isArray(s))return `(SELECT coalesce(jsonb_agg(${visit(a+'.v',s[0]!)} ORDER BY ${a}.pos),'[]'::jsonb)
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${x})='array' THEN ${x} ELSE '[]'::jsonb END)
      WITH ORDINALITY AS ${a}(v,pos))`;
    const children=typeof s==='string'?[]:Object.entries(s).filter(([,v])=>v!==true);
    const leaf=visit(a+'.v',true);
    const value=children.length?`CASE ${a}.k ${children.map(([k,v])=>
      `WHEN '${k}' THEN ${visit(a+'.v',v)}`).join(' ')} ELSE ${leaf} END`:leaf;
    const where=typeof s==='string'?`${a}.k ~ '${s}'`:
      `${a}.k IN (${Object.keys(s).map(k=>`'${k}'`).join(',')})`;
    return `(SELECT coalesce(jsonb_object_agg(${a}.k,${value}),'{}'::jsonb)
      FROM jsonb_each(CASE WHEN jsonb_typeof(${x})='object' THEN ${x} ELSE '{}'::jsonb END) AS ${a}(k,v)
      WHERE ${where})`;
  }
  return `CASE WHEN ${column} IS NOT NULL THEN ${visit(column,shape)} END`;
}

const series=fields('id packs label expiry available');
const items=[fields(`product_id id sku name brand pack qty price base_price offerPrice offerTotal offerGift
  offerGiftQty ref variantRef packRef packKey unit gross discount gift autoGift cash redeemed earned shortage
  stockLabel lineId`,{seriesChoice:[series]})];
const point=fields('id point city address hours note warehouse label');
const details=fields(`method name phone payment contact for_other address addr_note addr_label date slot point
  paymentLabel payment_review onecPaymentForm orderWarehouse delivery_price version buyer_phone kind feeCents
  recipientName recipientPhone recipientOther recipientScope interval desiredDate pointGeneration city street flat
  entrance floor intercom warehouse route zoneId kennelId comment orderNote wish needsApproval contactRequired paymentForm
  collectMoney revision gross discount earned redeliveryCents allowBeforePayment`,{
  applied:[true],buyer:fields('name phone'),addr:fields('city street flat entrance floor intercom note label'),
  pickup_location:point,delivery:fields('zoneId warehouse route price matched'),division:fields('id name'),
  onecNotes:fields('order delivery'),offer:fields('id title version mode start end subtotal saving freeQty gift giftQty')
});
const utDocument=fields('ref number version remote warehouse posted closed',{
  invoice:fields('ref number version posted annulled'),
  shipment:fields('stage uncertain paymentConflict reason',{
    orders:[fields('ref number posted deleted status version')],warning:fields('kind order invoice collect')
  })
});
const archiveData=fields('redacted name kennel warehouse address note delivery extra',{
  service:[true],
  lines:[fields('ref variantRef packRef name sku qty pack price amount vatTotal manual auto cancelled')]
});
const checkout=fields('courier courier_price free_from courier_note pickup days paymentOptionsVersion',{
  slots:[true],pickup_points:[true],pickup_locations:[{...point,enabled:true,legacy:true}],
  payments:[true],customPayments:[fields('key label hint')],
  onecPaymentForms:'^(qr_cash|online|custom_[rp]_[a-f0-9]{16})$'
});
const zones:Shape={enabled:true,
  zones:[fields('id name warehouse active priority cutoff price min freeFrom',{
    days:[true],include:[true],exclude:[true],polygon:[[true]],closed:[true],extra:[true],districts:[true],omitDistricts:[true]
  })],
  splits:[fields('id parent name',{polygon:[[true]]})]
};
const filters=[fields('key enabled view order limit hideEmpty',{manual:[true]})];
const setting=(shape:Shape)=>`(${json("nullif(btrim(value),'')::jsonb",shape)})::text`;
// Matches catalogPhotos.image. The legacy product URL, XML feed URL and
// private media never enter V2. Preserve the order of the public product set.
const photo="^https://(trade|cdn)[.]kotmatros[.]ru/wa-data/public/shop/products/([0-9]+/)+images/([0-9]+/)+[0-9]+[.](253|400|970)[.](jpe?g|png|webp)$";
const picture=(x:string)=>`length(${x})<=512 AND ${x} ~* '${photo}'`;

const tables={
  users:table(`id phone password_hash name city role is_admin kennel email desk_guest desk_contact_id
    staff_login staff_epoch source access_epoch home_closed_at`,['id','phone','staff_login','desk_contact_id'],{
    required:'id phone password_hash name city role is_admin kennel desk_guest desk_contact_id staff_login staff_epoch source access_epoch',
    select:{password_hash:`CASE WHEN password_hash ~ '^[$]2[aby][$](0[4-9]|[12][0-9]|3[01])[$][./a-zA-Z0-9]{53}$'
      THEN password_hash ELSE '!' END`,...textFields('name city kennel source email')}
  }),
  iam_memberships:table('user_id kind status revision',['user_id kind'],{optional:true}),
  iam_active:table('user_id kind epoch',['user_id'],{optional:true}),
  iam_retired_phones:table('phone',['phone'],{optional:true}),
  iam_identity_cases:table('phone old_phone decision',['phone','old_phone'],{where:'decision IS NULL',optional:true}),
  verified_phones:table('phone uid main',['uid','phone']),
  ut_managers:table('uid manager_ref revision',['uid']),
  analytics_actions:table('id subject manager result',['subject id']),
  kennel_sites:table('id user_id title',['user_id id'],{select:textFields('title')}),
  user_addresses:table('user_id city street flat entrance floor',['user_id'],{
    select:textFields('city street flat entrance floor')
  }),

  products:table(`id sku brand name pack barcode pet category description features image images variant_group in_stock
    price active sort external_id search_doc onec_ref onec_variant onec_pack onec_units onec_issue
    stock store_stock stock_snapshot_at`,['id','sku','onec_ref onec_variant','active sort id'],{
    required:`id sku brand name pack barcode pet category description features image images variant_group in_stock
      price active sort onec_ref onec_variant onec_pack onec_units onec_issue stock store_stock stock_snapshot_at`,
    select:{
      ...textFields('description onec_issue'),
      image:`CASE WHEN ${picture('image')} THEN image END`,
      images:`(SELECT coalesce(jsonb_agg(i.src ORDER BY i.pos),'[]'::jsonb)
        FROM jsonb_array_elements_text(images) WITH ORDINALITY i(src,pos) WHERE ${picture('i.src')})`,
      external_id:"CASE WHEN external_id ~ '^[0-9]{1,32}$' THEN external_id END",
      features:json('features',[[true]]),store_stock:json('store_stock',fields('Варшавка Краснодар СПБ'))
    }
  }),
  onec_series:table('id label expiry',['id','expiry']),
  onec_series_stock:table('item variant warehouse tracked available lots checked_at',['item variant warehouse'],{
    select:{lots:json('lots','^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$')}
  }),
  settings:table('key value updated_at',['key'],{
    where:"key IN ('checkout','delivery_zones','shop_filters','search_synonyms')",
    select:{value:`CASE key WHEN 'checkout' THEN ${setting(checkout)} WHEN 'delivery_zones' THEN ${setting(zones)}
      WHEN 'shop_filters' THEN ${setting(filters)} WHEN 'search_synonyms' THEN ${clean('value')} END`}
  }),

  orders:table(`id user_id items address comment total points_used status manager_note created_at updated_at
    details created_by cancel_request_id edit_revision onec_auto onec_review warehouse_status delivery_status
    onec_manager_id onec_manager_ref series_alert payment_choice`,['id','user_id id'],{
    required:'id user_id items total status created_at updated_at details created_by',
    select:{items:json('items',items),details:json('details',details),
      payment_choice:"CASE WHEN payment_choice IS NOT NULL THEN 'true'::jsonb END",
      series_alert:json('series_alert',fields('actor at message edit productId sku name qty store date units available item variant warehouse',
        {choice:[series],lots:[series]})),...textFields('address comment manager_note onec_review')}
  }),
  order_events:table('id order_id actor created from_status status note changes actor_name source',['order_id id'],{
    required:'id order_id created status',
    select:{changes:json('changes',[fields('label from to personal',{item:fields('sku fromQty toQty')})]),
      ...textFields('note actor_name source')}
  }),
  // Preserve the historical exchange outcome, but not the job that made it.
  // In particular no due, actor, map, attempt, checkpoint or request payload.
  ut_orders:table('order_id state observed_version job',['order_id'],{required:'order_id state job',select:{job:json('job',utDocument)}}),
  ut_payment_snapshots:table('ref state total paid due reason closed stale source_version checked_at next_check',['ref']),
  ut_payment_sync:table('singleton last_scan'),
  // These are only reconciliation facts. No code, URL, retry schedule,
  // payment form, callback, recipient or shareable public page identifier.
  order_payment_checks:table('order_id bank_id bank_number edit_revision amount_kopecks state',['order_id']),
  order_payment_pages:table('order_id ut_ref ut_paid ut_total ut_ambiguous settled_revision',['order_id']),
  order_payment_links:table(`order_id bank_number edit_revision amount_kopecks actor created_at expires_at
    closed_at managed invalidated_at failed_at refused paid_at ut_ref bank_id bank_state refunded_kopecks
    credit_kopecks total_kopecks bank_checked_at method_changed`,['order_id created_at bank_number','ut_ref'],{
    required:'order_id bank_number created_at ut_ref'
  }),
  points:table('id user_id amount reason ref_type ref_id comment created_by created_at',['ref_id id'],{
    where:"ref_type='order'",select:textFields('comment'),optional:true
  }),

  archive_contacts:table('id phone display_name city kennel disposition suspect',['id','phone'],{
    select:textFields('display_name city kennel')
  }),
  archive_groups:table('id phones roles reviewed_at',['id'],{select:{roles:json('roles','^[+]7[0-9]{10}$')}}),
  archive_orders:table('id ref num ordered posted status total currency phones group_id data imported_at',
    ['id','ref','num','ordered id','group_id'],{select:{data:json('data',archiveData)}}),
  archive_contact_addresses:table('source_order_id contact_id source_hash city street flat entrance floor',
    ['source_order_id','contact_id'],{select:textFields('city street flat entrance floor')}),
  // historySource needs only the presence of deletion records, never digests.
  archive_exclusions:table('removed_at'),

  // Optional read-only audit facts. No notification/SMS outboxes, sessions,
  // approvals, credentials, return requests, payment tickets or API keys.
  litters:table('order_id puppies',[],{optional:true}),
  product_offers:table('rule enabled',[],{optional:true,select:{rule:json('rule',fields('mode'))}}),
  ord_events:table('id order_id actor revision event created_at snapshot',['order_id id'],{optional:true,
    select:{snapshot:json('snapshot',{items:[fields('qty unit price gross')],
      details:fields('version kind recipientOther buyer_phone recipientPhone')})}}),
  v2_events:table('id order_id kind created_at',['order_id id'],{optional:true}),
  pay_attempts:table('id order_id revision merchant_number amount status until_at renewed created_at',
    ['order_id id'],{optional:true}),
  ret_claims:table('id order_id kind status approved_at closed_at',['id'],{optional:true}),
  ret_units:table('id order_id claim_id manual external accepted_at issue corrected_at cash voided kept',
    ['order_id','claim_id'],{optional:true,select:{manual:json('manual',fields('actor receiver place at')),
      external:json('external',fields('event place at'))}}),
  ret_events:table('id claim_id action info',['claim_id id'],{optional:true,select:{
    info:json('info',{unit:true,ids:[true],proof:fields('event')})}}),
  ret_payouts:table('unit_id origin operation amount paid_at',['unit_id'],{optional:true})
};
const api={tables};
export type Module=typeof api;
module.exports=api;
