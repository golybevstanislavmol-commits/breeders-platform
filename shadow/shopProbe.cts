'use strict';
import type {ShopperRole} from './roles.mts';

import type { Row, Snapshot, Product, Fields, Store } from './serverTypes.cts';
import type {Probe,Form} from './probeFields.cts';
import type {Server} from 'node:http';
const {issuedPassword,loopback}: Probe=require('./probeFields.cts');
// Authenticated journeys through the Shadow HTTP handlers in disposable sessions.
// Only the catalogue, warehouses, stock snapshot and pickup list are shared.
const {randomBytes}: typeof import('node:crypto')=require('node:crypto');
const {profilePages}=require('./profilePages.mts');
const {loginName}: typeof import('./roles.mts')=require('./roles.mts');
const {rub}=require('./view.cts').helpers;
const {countText,balanceFor}=require('./catalogView.mts');
const warehouseLabel=require('../src/warehouseLabel');
const secret=()=>randomBytes(32).toString('base64url');
function ensure(ok: unknown): asserts ok {if(!ok)throw Error('shop_probe')}
const sku='230339';

async function check({desk,status,catalog}: { desk: Row; status: () => Row; catalog: () => Snapshot | null }){
  let step='ready',listener: Awaited<ReturnType<typeof loopback>> | undefined,app: Server | undefined,first: Server | null=null,store: Store | undefined;
  try{
    const state=status(),snapshot=catalog();
    ensure(!state.training&&state.owner&&state.matched&&state.readOnly&&snapshot?.readOnly&&!snapshot.stale);
    step='catalog';
    const packs=new Map<number,number>(require('./catalog.cts').forCheckout(snapshot).map((p: {id:number; cents:number})=>[p.id,p.cents]));
    ensure(snapshot.products.every((p: Row)=>!packs.has(p.id)||p.owner===packs.get(p.id)&&p.breeder===packs.get(p.id)));
    const fractional=snapshot.products.filter((p: Product)=>Number(p.owner)%100!==0).length;
    const chosen=snapshot.products.find((p): p is Product & Record<ShopperRole,number>=>
      String(p.sku)===sku&&!!p.linked&&p.owner!=null&&p.owner>0&&p.breeder!=null&&p.breeder>0);
    ensure(chosen?.pack);
    const pack=chosen;
    const id=String(pack.id);
    type Box = Product & {boxSize:number};
    const group=snapshot.products.find((p): p is Box=>!!p.boxSize&&p.sku==='231251')||
      snapshot.products.find((p): p is Box=>!!p.boxSize);
    step='inventory';
    const availability=desk.availability(snapshot),warehouses=desk.warehouses;
    const warehouse=warehouses[0].id,city=warehouseLabel(warehouse);
    const {count}=balanceFor(availability?.stocks,pack,warehouse);
    ensure(count!==null);
    // Compare the HTML of one in-stock product to this generation's
    // available dates. No extra requests to the stock registers.
    const dated: Map<number,string[]> | undefined=availability?.expiryDates?.(snapshot.products.map((p: Row)=>p.id),warehouse);
    const sample=dated&&[...dated].sort((a,b)=>b[1].length-a[1].length)[0];
    const expiry=dated&&{products:dated.size,dates:sample?.[1].length||0,checked:0,
      ...(sample&&{example:{id:sample[0],sku:snapshot.products.find((p: Row)=>p.id===sample[0])?.sku,city,days:sample[1]}})};

    // Copy just the delivery options read by the checkout, never the
    // corresponding manager records or a live order submission channel.
    const {pickup}=await desk.options();
    step='setup';
    const local: Store=require('./store.cts').openStore(':memory:',secret());
    store=local;
    const identity={role:'admin',id:secret(),epoch:'1'};
    // This principal belongs only to the throwaway loopback server below.
    const adminSecret=secret();
    const access={login:async(name: string,pw: string)=>name===identity.id&&pw===adminSecret?identity:null,
      current:async (a: Row)=>a.id===identity.id&&a.epoch===identity.epoch};
    const accounts=require('./accounts.mts').create({access,profiles:local.profiles,expire(){}});
    // Keep checkout on one worker. Each login starts in a separate HTTP
    // instance. Only the encrypted SQLite store can carry the session across.
    let now=Date.now();
    const start=(): Server=>require('./http.cts').web({store:local,access,clock:()=>now,status:()=>state,catalog:()=>snapshot,
      desk:{warehouses,availability:()=>availability,options:async()=>({pickup})}});
    app=start();
    listener=await loopback(()=>first||app!,40000);
    const {request}=listener;
    async function journey(kind: ShopperRole,mobile: boolean,password: string | null,preview=false){
      first=start();
      let cookie='';
      // Direct loopback only. Never follow a redirect or return a raw response.
      async function visit(name: string,path: string,body?: Form | null,redirect?: string | null,extra?: Fields){
        step=(preview?(password?'preview/':'temporary/'):'')+kind+'/'+(mobile?'mobile':'desktop')+'/'+name;
        const {res,text:html}=await request(path,cookie,body,{...extra,
          'sec-ch-ua-mobile':mobile?'?1':'?0','sec-ch-viewport-width':mobile?'390':'1440'});
        ensure(res.statusCode===(redirect?303:200)&&(!redirect||res.headers.location===redirect));
        if(name==='login'||name==='restore'){
          const header=res.headers['set-cookie']?.[0];
          ensure(header&&header.includes('Max-Age=7776000'));
          const issued=header.split(';')[0]!;
          if(name==='restore')ensure(issued===cookie);
          cookie=issued;
        }
        if(path==='/purchases'||path.startsWith('/purchases?order=')){
          ensure(!html.includes('<style>')&&/<link rel="stylesheet" href="\/purchases\.css\?v=\d+"\/?>/.test(html));
          ensure(res.headers['content-security-policy']?.includes("style-src 'self';"));
        }
        return html;
      }
      const url='/catalog?kind='+kind;
      if(preview){
        await visit('login','/login',{phone:identity.id,password:adminSecret,role:'admin',resume:'/preview'},'/preview');
        const choices=await visit('choices','/preview');
        const token=choices.match(/name="token" value="([\w-]{43})"/)?.[1];
        ensure(token&&new RegExp('<button(?=[^>]*name="role")(?=[^>]*value="'+kind+'")[^>]*>').test(choices));
        await visit('switch','/preview',{token,role:kind,action:'start'},'/catalog');
        const home=await visit('home','/account');
        ensure(home.includes('data-home="'+kind+'"')&&home.includes('class="ll-preview-bar"'));
      }else await visit('login','/login',{phone:loginName(kind),password,role:kind,catalog:kind},url);
      const listing=await visit('search',url+'&q='+sku,null,null,{'x-ll-catalog':'list'});
      const token=listing.match(/name="token" value="([\w-]{43})"/)?.[1];
      const card=listing.split('data-item="'+id+'"')[1]?.split('class="dc-pane"')[0];
      if(sample&&!preview){
        const [target,dates]=sample;
        const page=await visit('expiry',url+'&id='+target);
        const pane=page.split('data-item="'+target+'"')[1]?.split('class="dc-pane"')[0];
        const block=pane?.split('<section class="dc-expiry">')[1]?.split('</section>')[0];
        ensure(!listing.includes('class="dc-expiry"')&&block?.includes('Сроки годности')&&
          block.includes('Даты указаны для справки. Выбрать срок годности при заказе пока нельзя.')&&
          !/<(input|button|select|a)\b/.test(block)&&block.split('<time ').length===dates.length+1&&
          dates.every((day: string)=>block.includes('<time dateTime="'+day+'">до '+day.split('-').reverse().join('.')+'</time>')));
        expiry!.checked++;
      }
      let unit=pack[kind];
      ensure(token&&card?.includes('Арт. '+sku)&&card.includes('action="/cart/add"')&&
        card.includes('<strong>'+rub(unit)+'</strong>')&&card.includes('<dt>'+city+'</dt>')&&
        card.includes(count.toLocaleString('ru-RU')+' шт.</dd>'));
      if(group&&!preview){
        const target=String(group.id),unit=group.boxSize;
        const detail=await visit('showbox',url+'&id='+target);
        ensure(detail.includes('data-unit="'+unit+'"')&&!listing.includes('dc-units'));
        const headers={'x-ll-catalog':'action','x-ll-detail':'1'};
        const fields={token,kind,id:target,box:unit};
        const added=await visit('group','/cart/add',fields,null,headers);
        ensure(added.includes('data-cart-count="'+unit+'"'));
        const twice=await visit('groups','/cart',{...fields,qty:unit,action:'more'},null,headers);
        ensure(twice.includes('data-cart-count="'+unit*2+'"')&&twice.includes('data-cart-total="'+rub(unit*2*Number(group[kind]))+'"'));
        const combined=await visit('single','/cart',{token,kind,id:target,action:'more',qty:unit*2},null,headers);
        ensure(combined.includes('data-cart-count="'+(unit*2+1)+'"'));
        const review=await visit('groups-review','/checkout');
        ensure(review.includes(group.pack+' · Арт. '+group.sku+' · '+(unit*2+1)+' × '+rub(group[kind])));
        const empty=await visit('reset','/cart',{token,kind,id:target,action:'remove',qty:unit*2+1,
          expected:unit*2+1},null,{'x-ll-cart':'update'});
        ensure(empty.includes('data-cart-count="0"'));
      }
      const fields={token,kind,id};
      if(!preview){
        // Confined to this in-memory store, including the draft and repeat.
        const campaign={id:'probe',name:'Проверка цены',start:now-60000,end:now+3600000,
          roles:[kind],channels:['shop'],items:[{id:pack.id,pack:pack.pack,sku}],percent:17};
        local.profiles.set('catalog/discounts/v1',{revision:1,campaigns:[campaign]});
        const detail=await visit('discount',url+'&id='+id);
        const price=Math.round(unit*83/100);
        ensure(detail.includes('<strong>'+rub(price)+'</strong>')&&detail.includes('Скидка 17% · Проверка цены')&&
          detail.includes('<del data-before="'+unit+'">'+rub(unit)+'</del>'));
        unit=price;
      }
      const added=await visit('added','/cart/add',fields,null,{'x-ll-catalog':'action'});
      ensure(added.includes('data-dc-fragment="action"')&&added.includes('data-cart-count="1"')&&
        added.includes('data-actions="'+id+'"')&&added.includes('data-cart-total="'+rub(unit)+'"'));
      function cart(html: string,n: number){
        ensure(html.includes('id="line-'+id+'"')&&html.includes('data-cart-count="'+n+'"')&&
          html.includes('name="qty"')&&html.match(/name="qty"[^>]*value="(\d+)"/)?.[1]===String(n)&&
          html.includes(pack.pack+' · Арт. '+sku)&&html.includes(city+' · '+count+' шт.')&&
          html.includes('<small>'+countText(n)+'</small><strong>'+rub(unit*n)+'</strong>'));
      }
      cart(await visit('cart','/cart'),1);
      const quantity=3;
      if(mobile){
        const saved=await visit('manual','/cart',{...fields,action:'save',qty:quantity,expected:1},null,{'x-ll-cart':'update'});
        cart(saved,quantity);
      }else for(let n=1;n<quantity;n++){
        const html=await visit('update'+n,'/cart',{...fields,action:'more',qty:n,expected:n},null,{'x-ll-cart':'update'});
        ensure(html.includes('class="shop-cart"')&&!html.includes('<header'));
        cart(html,n+1);
      }
      first!.close();first=null;
      now+=31*60000;
      const restored=await visit('restore','/cart');
      cart(restored,quantity);
      ensure(restored.includes('name="token" value="'+token+'"')&&restored.includes('class="ll-preview-bar"')===preview);
      // The probe owns these profiles on its disposable server. No customer
      // contact, external message or live delivery is involved.
      const delivery={city,street:'Тестовая, 1',flat:'41',entrance:'2',floor:'7',intercom:'11К'};
      const version=(html: string)=>html.match(/name="addressVersion" value="([^"]+)"/)?.[1];
      const email=kind+(mobile?'+mobile':'+desktop')+'@example.invalid';
      const profile=await visit('address-book',profilePages.addresses);
      ensure(version(profile)&&profile.includes('Мои адреса')&&!profile.includes('name="email"'));
      await visit('add-address',profilePages.addresses,{token,action:'address-create',addressVersion:version(profile),
        label:'Проверка',...delivery},profilePages.addresses);
      const review=await visit('checkout','/checkout');
      const form=review.match(/<form\b[^>]*\bdata-shop\b[^>]*>[\s\S]*?<\/form>/)?.[0];
      const addressId=form?.match(/data-edit-address="([^"]+)"/)?.[1];
      const selected=form?.match(/<input\b(?=[^>]*\btype="radio")(?=[^>]*\bname="addr")(?=[^>]*\schecked\b)[^>]*>/g);
      ensure(addressId&&version(form)&&form.includes('data-address-book')&&selected?.length===1&&
        selected[0].includes('value="'+addressId+'"')&&form.includes('name="addr" value="new"')&&
        form.includes('id="df-address-editor" hidden')&&form.includes('name="addr_label"')&&form.includes('name="addr_note"')&&
        form.includes('data-address-cancel')&&form.includes('data-address-delete')&&!form.includes('href="'+profilePages.addresses+'"')&&
        Object.entries(delivery).every(([k,v])=>
          form.split('name="'+k+'"')[1]?.split('>')[0]?.includes('value="'+v+'"')));
      const checkoutKey=(html: string)=>html.match(/name="key" value="([^"]+)"/)?.[1];
      const orderKey=checkoutKey(review);
      const summary=pack.pack+' · Арт. '+sku+' · '+quantity+' × '+rub(unit);
      const total='<strong>Итого</strong><strong>'+rub(unit*quantity)+'</strong>';
      ensure(orderKey&&form.includes('>Сохранить черновик</button>')&&!form.includes('>Оформить заказ</button>')&&
        form.includes('Заказ не передаётся в обработку. Оплаты и резерва не будет.')&&
        review.includes(summary)&&review.includes(total.replace('Итого','Товары')));
      const collect=!mobile&&review.includes('value="pickup"');
      const shipping=collect?{method:'pickup',point:'0'}:{method:'delivery',...delivery,
        addr:addressId,addressVersion:version(form),
        ...(mobile&&{addr_edit:'1',addr_label:'Проверка',addr_note:'У ворот',flat:'42'})};
      await visit('confirm','/checkout',{token,kind,key:orderKey,...shipping,email,payment:'qr_cash'},'/purchases');
      const contact=await visit('saved-contact',profilePages.notifications);
      const saved=await visit('saved-address',profilePages.addresses);
      const rows=saved.split('class="panel ll-address"').slice(1);
      ensure(rows.length===1&&rows[0]!.includes('name="id" value="'+addressId+'"')&&
        rows[0]!.includes('кв. / офис '+(mobile?'42':'41'))&&
        contact.includes('value="'+email+'"')&&!version(contact)&&!saved.includes(delivery.intercom));
      const args={token,id:addressId,addressVersion:version(saved)};
      const editing=await visit('edit-address',profilePages.addresses,{...args,action:'address-edit'});
      ensure(editing.includes('value="'+delivery.intercom+'"'));
      await visit('save-address',profilePages.addresses,{...args,action:'address-save',...delivery,flat:'43'},profilePages.addresses);
      const edited=await visit('changed-address',profilePages.addresses);
      ensure(edited.includes('кв. / офис 43'));
      const remove={...args,addressVersion:version(edited)};
      if(mobile){
        ensure((await visit('confirm-deletion',profilePages.addresses,{...remove,action:'address-confirm'})).includes('Удалить адрес?'));
        await visit('delete-address',profilePages.addresses,{...remove,action:'address-delete'},profilePages.addresses);
      }
      const list=await visit('orders','/purchases');
      ensure(list.includes('href="/purchases?order=t1">Черновик заказа № 1</a>')&&list.includes('>Не отправлен</span>'));
      const receipt=await visit('receipt','/purchases?order=t1');
      ensure(receipt.includes('class="order-card"')&&receipt.includes('Черновик заказа № 1</h1>')&&
        receipt.includes('>Не отправлен</span>')&&receipt.includes('Арт. '+sku+' · '+pack.pack)&&
        receipt.includes(quantity+' × '+rub(unit))&&receipt.includes((collect?'Итого':'Итого без доставки')+' · '+rub(unit*quantity))&&
        receipt.includes(collect?'Самовывоз · ':'Курьером · '+city)&&receipt.includes('Повторить заказ'));
      const empty=await visit('empty','/cart');
      ensure(empty.includes('Корзина пуста')&&!empty.includes('id="line-'));
      const repeatKey=receipt.match(/name="key" value="([^"]+)"/)?.[1];
      ensure(repeatKey);
      await visit('repeat','/cart',{token,kind,action:'repeat',id:'1',key:repeatKey},'/cart');
      const transferred=await visit('transferred','/cart');
      cart(transferred,quantity);
      ensure(/class="shop-cart"[^>]*>\s*<p class="shop-notice"[^>]*>Перенесено позиций из заказа № 1 ·\s*1 из 1/.test(transferred));
      if(!mobile){
        const again=await visit('repeat-checkout','/checkout');
        ensure(checkoutKey(again)&&version(again)===remove.addressVersion&&again.includes('data-edit-address="'+addressId+'"'));
        const removed=JSON.parse(await visit('checkout-delete-address','/profile',
          {...remove,action:'address-delete',checkoutKey:checkoutKey(again)},null,{accept:'application/json'}));
        ensure(removed.addressVersion&&removed.addressVersion!==remove.addressVersion);
      }
      ensure(!(await visit('empty-addresses',profilePages.addresses)).includes(delivery.street));
      const update={'x-ll-cart':'update'};
      const adjusted=await visit('adjusted','/cart',{...fields,action:'less',qty:quantity,expected:quantity},null,update);
      cart(adjusted,quantity-1);
      ensure(!adjusted.includes('shop-notice'));
      const removed=await visit('removed','/cart',{...fields,action:'remove',qty:quantity-1,expected:quantity-1},null,update);
      ensure(removed.includes('Корзина пуста')&&removed.includes('data-cart-count="0"')&&!removed.includes('shop-notice'));
      const cleared=await visit('cleared','/cart');
      ensure(cleared.includes('Корзина пуста')&&!cleared.includes('Перенесено позиций'));
      if(!preview)local.profiles.set('catalog/discounts/v1',{revision:2,campaigns:[]});
      await visit('logout','/logout',{token},'/');
      return {sku,city,quantity,...(group&&!preview&&{group:group.boxSize,pieces:group.boxSize*2+1}),method:shipping.method,authenticated:true,resumed:true,renewed:true,search:true,stock:true,added:true,updated:true,
        fractional,discount:!preview,totals:true,checkout:true,addressBook:true,notificationEmail:true,receipt:true,empty:true,repeat:true,noticeCleared:true,logout:true};
    }
    async function both(kind: ShopperRole){
      // First exercise "Войти как" without an issued account. Once issued,
      // preview uses that account's shared profile instead of the temporary one.
      await journey(kind,true,null,true);
      await journey(kind,false,null,true);
      step=kind+'/issue';
      const session={role:'admin',identity,token:secret()};
      const issued=accounts.manage({session,post:true,b:{role:kind,token:session.token,action:'issue',version:'none'},
        send:(code: number,html: string)=>code===200?html:''});
      const password=issuedPassword(issued);
      ensure(password);
      const mobile=await journey(kind,true,password),desktop=await journey(kind,false,password);
      await journey(kind,true,password,true);
      await journey(kind,false,password,true);
      return {mobile,desktop,preview:true,temporary:true};
    }
    return {ok:true,owner:await both('owner'),breeder:await both('breeder'),...(expiry&&{expiry})};
  }catch{
    return {ok:false,failed:step};
  }finally{
    listener?.close();
    (first as Server | null)?.close();
    app?.close();
    store?.close();
  }
}
module.exports={check};
