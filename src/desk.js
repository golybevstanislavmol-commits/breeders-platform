const { createHash, randomUUID } = require('node:crypto');
const { html } = require('./html');
const D = require('./deskData');
const orderFilters = require('./deskOrderFilters');
const warehouse = require('./onec/warehouse');
const addresses = require('./services/clientAddresses');
const editOrder = require('./deskEdit');
const paymentChange = require('./deskPaymentChange');
const routing = require('./onec/orderRouting');
const { form, clientForForm } = require('./deskForm');
const { frame, queue, detail, search } = require('./deskView');
const archiveView = require('./managerArchiveView');
const { isStaff,isLead,teamView,ownerFilter } = require('./department');

const rowIndex = query => Math.max(0,Math.min(24,parseInt(query.row,10)||0));
function context({query,user}) {
  return search({extra:orderFilters.normalize(user,query),view:orderFilters.viewFilters(user,query).view,q:D.text(query.q,160),subject:D.text(query.subject,12),
    team:teamView(user,query),owner:ownerFilter(user,query),
    source:D.text(query.source,10),page:parseInt(query.page,10)},rowIndex(query));
}

const warehouseExchange = o => o.retry_edit ? 'synced' : o.exchange;
const warehouseState = o => warehouse.displayState(o.status,warehouseExchange(o),o.warehouse_state);

// Версия связывает ответ с конкретной карточкой. Права и блокировки проверяем
// заново после чтения 1С, не удерживая транзакцию на время сетевого запроса.
function warehouseVersion(o) {
  if (o.lock_id || warehouseState(o)!=='checking') return '';
  return createHash('sha256').update(JSON.stringify([
    o.id,o.status,o.edit_revision,o.updated_at,o.owner_id,o.subject,o.assignable,o.stopped,
    o.exchange,o.remote_ref,o.remote_version,o.warehouse_state,o.retail_edit,o.onec_auto,
    o.cancel_request_id,o.series_alert?.at,o.retry_edit,o.details?.payment,o.details?.payment_review,
    o.details?.payment==='online' && require('./onec/onlineEdit').reason(o),
  ])).digest('hex');
}

function register({app,pool,admin,wrap,flash,page,inTx,normPhone,checkoutConfig,token,assignment}) {
  const orderLinks=require('./payments/orderLinks');
  const payments=orderLinks.service({db:pool,tx:inTx});
  require('./payments/orderLinkView').publicRoutes(app,payments);
  app.use('/admin/desk',admin);
  // /manager middleware has already verified the manager role and session epoch.
  for (const base of ['/manager/orders','/admin/desk']) {
    app.use(base,(req,res,next)=>{
      res.set({'Referrer-Policy':'same-origin','X-Frame-Options':'DENY','Cache-Control':'no-store'});
      if (req.method==='POST' && (!req.body?.token || req.body.token!==req.session.staffToken)) {
        return res.status(403).json({error:'Обновите страницу и войдите заново.'});
      }
      token(req);
      next();
    });
    function route(fn,json=false) {
      return wrap(async(req,res)=>{
        try { await fn(req,res); }
        catch(e) {
          if (!(e instanceof D.DeskError)) throw e;
          res.status(e.status);
          if (json) return res.json({error:e.message,phoneConflict:e.phoneConflict,productChange:e.productChange,seriesNotice:e.seriesNotice,lockLost:e.lockLost,canResume:e.canResume});
          const path=req.params.id && e.status===409?base+'/'+req.params.id+context(req):base;
          page(req,res,'Проверьте заказ',html`<section class="panel"><h2>${e.message}</h2><a href="${path}">${path===base?'Вернуться к заказам':'Открыть карточку заказа'}</a></section>`);
        }
      });
    }
    const show = (req,res,title,body,opts)=>page(req,res,title,frame(base,title,body,opts),{wide:true});
    if (base==='/manager/orders') {
      const reconciliation = base+'/:id/reconcile';
      app.get(reconciliation,route(async(req,res)=>{
        if (!isLead(req.user)) throw new D.DeskError('Сверка доступна только главному менеджеру.',403);
        const changes=await require('./deskReconcile').preview(pool,req);
        const path=base+'/'+changes.id, query=context(req);
        show(req,res,'Сверка с 1С',require('./deskReconcileView')(changes,token(req),path+'/reconcile'+query),
          {back:path+query,backLabel:'К заказу'});
      }));
      app.post(reconciliation,route(async(req,res)=>{
        if (!isLead(req.user)) throw new D.DeskError('Сверка доступна только главному менеджеру.',403);
        if (typeof req.body.version!=='string' || !req.body.version || req.body.version.includes('\0') ||
            Object.keys(req.body).some(k=>k!=='token' && k!=='version'))
          throw new D.DeskError('Откройте сверку заново.');
        await require('./deskReconcile').accept(pool,inTx,req);
        flash(req,'ok','Заказ на сайте обновлён по данным 1С. Документы в 1С остались без изменений.');
        res.redirect(303,base+'/'+req.params.id+context(req));
      }));
      app.get(archiveView.base,route(async(req,res)=>{
        const data=await D.archiveIndex(pool,req.user,req.query);
        show(req,res,'Архив заказов',archiveView.index(data),{back:base});
      }));
      app.get(archiveView.base+'/:id',route(async(req,res)=>{
        const {id}=req.params;
        const o=await D.archiveDetail(pool,req.user,id,req.query.subject);
        const back=req.query.subject ? '/manager/'+req.query.subject+'#mc-orders'
          : archiveView.href(D.text(req.query.q),parseInt(req.query.page,10),o.readOnly)+'#archive-'+o.id;
        const nav={back,backLabel:req.query.subject?'К клиенту':'Архив заказов'};
        if (o.readOnly) {
          const [events,stock]=await Promise.all([D.history(pool,o.id),D.orderAvailability(pool,o)]);
          return show(req,res,'Заказ № '+o.id,detail(base,o,events,null,'',stock,[],{}),nav);
        }
        const links=await require('./orderProducts').resolve(pool,[],o.items);
        show(req,res,'Заказ 1С № '+o.num,archiveView.detail(o,links),nav);
      }));
    }
    app.get(base,route(async(req,res)=>{
      const buyer=req.query.subject ? await D.client(pool,req.user,req.query.subject) : null;
      // Клиента коллеги или свободного клиента выбирают в поиске
      // всего отдела, даже если начал новый заказ из личной очереди.
      const q=buyer?.teamOrder?{...req.query,team:'1'}:req.query;
      const data=await D.list(pool,req.user,q);
      const showArchive=buyer && !Object.keys(data.extra).some(k=>k!=='owner'||data.extra.owner.length>1);
      let ap=showArchive && data.view==='all' ? Math.max(1,Math.min(100000,parseInt(q.archivePage,10)||1)) : 1;
      const history=()=>D.archive(pool,req.user,buyer,null,ap,data);
      let old=showArchive ? await history() : [];
      if (!old.length && ap>1) { ap=1; old=await history(); }
      data.archiveCount=old[0]?.matches||0;
      if (data.view!=='all' || data.page!==1) old=[];
      if (buyer) data.links=await require('./orderProducts').resolve(pool,
        data.rows.map(o=>o.items[0]).filter(Boolean),old.slice(0,10).flatMap(o=>o.items));
      show(req,res,'Заказы магазина',queue(base,data,buyer,old,ap,req.user),{data,team:data.team});
    }));
    app.get(base+'/new',route(async(req,res)=>{
      const {client,repeat}=req.query.repeat ? await D.repeatOrder(pool,req.user,req.query.repeat,req.query.subject,base)
        : {client:req.query.subject ? await D.client(pool,req.user,req.query.subject) : null};
      // Прогреваем справочник для сохранения, не задерживая открытие формы.
      void routing.directory();
      const [cfg,managers]=await Promise.all([
        checkoutConfig(),require('./onec/managerLinks').orderManagers(pool,req.user)
      ]);
      if (client && !client.stopped) client.addresses=await addresses.list(pool,client.subject);
      const team=teamView(req.user,req.query) || !!client?.teamOrder;
      show(req,res,'Новый заказ',form({base,client,repeat,cfg,
        managers,actorId:req.user.id,token:token(req),key:randomUUID()}),
        {newOrder:true,team,back:team?base+'?team=1':base});
    }));
    app.get(base+'/products',route(async(req,res)=>{
      res.json(await D.products(pool,req.query));
    },true));
    app.get(base+'/product-series',route(async(req,res)=>{
      const order=req.query.order==null?null:await D.order(pool,req.user,req.query.order);
      const result=await require('./deskSeries').search(pool,req.query,undefined,order);
      if(!result)throw new D.DeskError('Проверьте товары, склад и дату.');
      res.json(result);
    },true));
    app.post(base+'/clients',route(async(req,res)=>{
      // Баланс нужен только после выбора конкретного клиента, не для всей выдачи.
      if (req.query.info==='points') return res.json(await D.pointsInfo(pool,req.user,req.body));
      const lookup=req.query.info==='phone' && await D.buyerPhone(pool,req.user,req.body.phone,req.body.search==='1');
      const clients=lookup ? lookup.items : await D.clients(pool,req.user,D.text(req.body.q,160));
      const saved=await addresses.available(pool,clients.filter(c=>!c.stopped&&!c.firstOrder).map(c=>c.subject));
      for (const c of clients) c.hasAddresses=saved.has(c.subject);
      res.json({items:clients.map(clientForForm),conflict:lookup?lookup.conflict:undefined});
    },true));
    app.post(base+'/addresses',route(async(req,res)=>{
      const buyer=await D.client(pool,req.user,req.body.subject);
      res.json({items:buyer.stopped?[]:await addresses.list(pool,buyer.subject)});
    },true));
    app.post(base+'/new',route(async(req,res)=>{
      if (!Object.values(req.body).every(v=>typeof v==='string' && !v.includes('\0'))) throw new D.DeskError('Проверьте поля заказа');
      const id=await inTx(db=>D.create(db,req,normPhone));
      res.json({url:base+'/'+id});
    },true));
    app.get(base+'/filter-counts',route(async(req,res)=>{
      const buyer=req.query.subject ? await D.client(pool,req.user,req.query.subject) : null;
      const q=buyer?.teamOrder?{...req.query,team:'1'}:req.query;
      res.json(await D.list(pool,req.user,q,{preview:true}));
    },true));
    app.get(base+'/locks',route(async(req,res)=>{
      const watch=req.query.alerts==='1';
      const items=watch&&req.query.ids===''?[]:await D.editLocks(pool,req.user,req.query.ids,watch,
        req.query.stages==='1',req.query.number==='1');
      const alerts=watch?await D.seriesAlerts(pool,req.user):undefined;
      res.json({items,alerts});
    },true));
    app.post(base+'/:id/lock',route(async(req,res)=>{
      res.json(await inTx(db=>editOrder.lock(db,req)));
    },true));
    app.post(base+'/:id/unlock',route(async(req,res)=>{
      await inTx(db=>editOrder.unlock(db,req));
      flash(req,'ok','Блокировка снята. Заказ можно редактировать.');
      res.redirect(303,base+'/'+req.params.id+context(req));
    }));
    app.get(base+'/:id/edit',route(async(req,res)=>{
      const back=base+'/'+req.params.id+context(req);
      const [{client,edit},cfg]=await Promise.all([
        editOrder.prepare(pool,req.user,req.params.id,back),checkoutConfig()
      ]);
      if(!edit.linked)void routing.directory();
      if (!client.stopped) client.addresses=await addresses.list(pool,client.subject);
      show(req,res,'Изменить заказ № '+edit.id,form({base,client,edit,cfg,token:token(req)}),
        {editing:true,team:teamView(req.user,req.query),back});
    }));
    app.post(base+'/:id/edit',route(async(req,res)=>{
      if (!Object.values(req.body).every(v=>typeof v==='string' && !v.includes('\0'))) throw new D.DeskError('Проверьте поля заказа');
      const saved=await inTx(db=>editOrder.save(db,req));
      flash(req,'ok',saved==='queued'?'Изменения в очереди. Заказ обновится после сверки резерва и потребности в 1С.':saved?'Изменения заказа сохранены':'В заказе нет изменений');
      res.json({url:base+'/'+req.params.id+context(req)});
    },true));
    app.get(base+'/:id/warehouse',route(async(req,res)=>{
      const {version}=req.query;
      async function current() {
        const order=await D.order(pool,req.user,req.params.id);
        if (!version || version!==warehouseVersion(order))
          throw new D.DeskError('Заказ изменился. Обновите карточку.',409);
        return order;
      }
      const o=await current();
      const state=await warehouse.forDisplay(o.status,warehouseExchange(o),o.remote_ref,o.warehouse_state);
      if (state==='clear') await current();
      res.json({state:state==='clear'||state==='locked'?state:'unknown'});
    },true));
    const deliveryPoint=require('./deskDeliveryPoint');
    const pointPath=base+'/:id/delivery-point';
    app.get(pointPath,route(async(req,res)=>{
      const view=await deliveryPoint.preview(pool,req);
      const path=base+'/'+view.id;
      show(req,res,'Точка доставки',deliveryPoint.form(view,token(req),path+'/delivery-point'+context(req)),
        {back:path+context(req),backLabel:'К заказу'});
    }));
    app.post(pointPath,route(async(req,res)=>{
      await deliveryPoint.accept(pool,inTx,req);
      flash(req,'ok','Заказ поставлен в очередь. Перед отправкой сайт проверит дубли в 1С.');
      res.redirect(303,base+'/'+req.params.id+context(req));
    }));
    app.get(base+'/:id',route(async(req,res)=>{
      const o=await D.order(pool,req.user,req.params.id);
      o.canChoosePoint=deliveryPoint.available(o,req.user);
      const q = isStaff(req.user) && !o.in_my_queue ? {...req.query,team:'1'} : req.query;
      const [events,assign,runs,snapshot,data,checkoutLink,archiveBuyer,paymentEditor]=await Promise.all([
        D.history(pool,o.id),req.user.is_admin && o.assignable ? assignment(pool,o.subject,token(req)) : '',
        o.details?.delivery && !o.details.date && !o.exchange ? D.deliveryRuns(pool, o.total) : [],
        D.orderAvailability(pool,o), D.list(pool,req.user,q,{compact:true}),
        orderLinks.panel(pool,o),
        o.assignable && o.subject.startsWith('c') ? D.client(pool,req.user,o.subject) : null,
        paymentChange.editor(pool,o)
      ]);
      o.kennelNames=archiveBuyer?.kennelNames || require('./services/clientLabels').kennels(o.kennel);
      o.checkoutLink=checkoutLink;
      o.paymentEditor=paymentEditor;
      const version=warehouseVersion(o);
      if (version) o.warehouse_check=base+'/'+o.id+'/warehouse?version='+version;
      else if (!o.lock_id) o.warehouse_state=warehouseState(o);
      if (o.series_alert) o.seriesOptions=await require('./deskSeries').alternatives(pool,o);
      const row = rowIndex(req.query);
      const target = data.rows.find(r=>r.id===o.id) || data.rows[Math.min(row,data.rows.length-1)];
      const back = base+search(data)+(target?'#order-'+target.id:'');
      show(req,res,'Заказ № '+o.id,detail(base,o,events,token(req),assign,snapshot,runs,data,row),{back,team:data.team});
    }));
    app.post(base+'/:id/payment-method',route(async(req,res)=>{
      const message=await inTx(db=>paymentChange.change(db,req));
      flash(req,'ok',message);
      res.redirect(303,base+'/'+req.params.id+context(req));
    }));
    app.post(base+'/:id/payment',route(async(req,res)=>{
      try {
        flash(req,'ok',await payments.execute(req));
      } catch(e) {
        if (e instanceof D.DeskError) throw e;
        const {PaymentError}=require('./payments/orderBill');
        flash(req,'error',e instanceof PaymentError?e.message:'Не удалось завершить операцию. Сверьте статус до повтора.');
      }
      res.redirect(303,base+'/'+req.params.id+context(req));
    }));
    app.post(base+'/:id/status',route(async(req,res)=>{
      if (!Object.values(req.body).every(v=>typeof v==='string' && !v.includes('\0'))) throw new D.DeskError('Проверьте поля заказа');
      const message=await inTx(db=>D.update(db,req));
      flash(req,'ok',message);
      res.redirect(303,base+'/'+req.params.id+context(req));
    }));
  }
}
module.exports={register};
