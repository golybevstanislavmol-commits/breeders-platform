'use strict';
// One authenticated HTTP walkthrough in the running mirror. Only the role
// record, password and session are disposable. Never touch the live profiles.
const http=require('node:http');
const {once}=require('node:events');
const {randomBytes}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {loginName}=require('./roles');
const {base}=require('./v2Checkout');
const {stores}=require('../src/cities');
const secret=()=>randomBytes(32).toString('base64url');
const ensure=ok=>{if(!ok)throw Error('probe')};

function issue(profiles,owner,access){
  const session={role:'admin',identity:{role:'admin',id:owner.id,epoch:owner.epoch},token:secret()};
  const api=require('./accounts').create({profiles,access,expire(){}});
  const b={token:session.token,role:'manager',action:'issue',version:'none'};
  const html=api.manage({session,b,post:true,send:(code,body)=>code===200?body:''});
  const password=html.match(/<label>Пароль<input value="([\w-]{43})"/)?.[1];
  ensure(password);
  return password;
}

async function check({desk,status,catalog,access}){
  let step='ready',listener,app;
  const profiles=new Map(),timings={};
  try{
    const state=status(),snapshot=catalog();
    ensure(!state.training&&state.owner&&state.matched&&state.readOnly&&snapshot?.readOnly&&!snapshot.stale);
    step='owner';
    const owner=await access.owner();
    ensure(owner?.id&&owner.epoch!=null);
    // No admin sign-in, saved orders, application data, or production
    // credentials in the temporary server. Access revocation still applies.
    const auth={login:async()=>null,current:identity=>access.current(identity)};
    const password=issue(profiles,owner,auth);
    app=require('./http').web({store:{profiles},desk,status,catalog,access:auth});
    const key=secret();
    listener=http.createServer((req,res)=>{
      if(req.headers['x-probe']!==key){res.writeHead(403);return res.end()}
      app.emit('request',req,res);
    });
    listener.listen(0,'127.0.0.1');
    await once(listener,'listening');
    const port=listener.address().port,origin='http://127.0.0.1:'+port;
    const signal=AbortSignal.timeout(20000);
    let cookie='';
    // Direct loopback HTTP only. No redirects, DNS lookups or outbound proxy.
    async function visit(name,path,body,layout){
      step=name;
      const start=performance.now();
      const headers={origin,cookie,'x-probe':key};
      if(layout)headers['x-ll-desktop']=layout;
      if(body)headers['content-type']='application/x-www-form-urlencoded';
      const req=http.request({hostname:'127.0.0.1',port,agent:false,method:body?'POST':'GET',path,headers,signal});
      const response=once(req,'response');
      req.end(body?new URLSearchParams(body).toString():undefined);
      const [res]=await response;
      const chunks=[];
      for await(const chunk of res)chunks.push(chunk);
      const text=Buffer.concat(chunks).toString();
      const data=res.headers['content-type']?.startsWith('application/json')?JSON.parse(text):text;
      timings[name]=Math.round(performance.now()-start);
      ensure(res.statusCode===(body?303:200));
      if(name==='login'){
        cookie=res.headers['set-cookie']?.[0]?.split(';')[0];
        ensure(cookie&&res.headers.location===base);
      }
      return data;
    }
    await visit('login','/login',{phone:loginName('manager'),role:'manager',password,catalog:'manager'});
    const html=await visit('form',base);
    const token=html.match(/name="token" value="([\w-]{43})"/)?.[1];
    const selector=html.match(/<select name="orderWarehouse"[^>]*>([\s\S]*?)<\/select>/)?.[1];
    const [first,second]=stores.filter(id=>selector?.includes('value="'+id+'"'));
    ensure(token&&second&&html.includes('id="df-picker-open"')&&html.includes('id="df-product"')&&
      html.includes('id="df-filters"')&&html.includes('</span>Менеджер</a>'));

    const products=(name,params)=>visit(name,base+'/products?'+new URLSearchParams({
      browse:'1',sort:'popular',q:'',...params
    }));
    const page=await products('firstPage',{seriesStore:first,seriesDate:''});
    const rows=page.items.length,previews=page.preview?.items;
    ensure(rows>0&&rows===Math.min(page.total,25)&&page.preview?.store===first&&previews?.length===rows&&
      page.items.every(p=>previews.some(i=>i.id===p.id&&i.sku===p.sku&&Array.isArray(i.series))));
    const changed=await visit('switchStore',base+'/product-series?'+new URLSearchParams({
      ids:page.items.map(p=>p.id).join(','),store:second,date:''
    }));
    ensure(!changed.stale&&changed.items.length===rows&&page.items.some(p=>p.store_stock?.[second]!=null)&&
      page.items.every(p=>changed.items.some(i=>i.id===p.id&&i.sku===p.sku&&
        i.store_stock?.[second]===p.store_stock?.[second]&&Array.isArray(i.series))));
    const found=await products('sku',{q:'34100028',sort:'relevance',seriesStore:second,seriesDate:''});
    ensure(found.items.length===1&&found.items[0].sku==='34100028'&&found.preview?.store===second&&
      found.preview.items[0]?.id===found.items[0].id);
    const groups=await products('filters',{facets:'1',available:second});
    ensure(groups.total>0&&groups.total<=page.total&&groups.groups.some(g=>g.key==='brand'&&g.values.length));
    // A document request must not render a second list or start any product
    // image downloads. Exercise each supported layout as a separate visit.
    const shell=await visit('catalogShell','/catalog');
    ensure(shell.includes('/desktopCatalogClient.js')&&!/<img\b|catalog-grid|dc-grid|catalog-search|dc-search/.test(shell));
    const wide=await visit('catalogWide','/catalog',null,'list');
    ensure(wide.includes('class="dc-grid"')&&wide.includes('class="dc-search"')&&!wide.includes('catalog-grid'));
    const mobile=await visit('catalogMobile','/catalog',null,'mobile');
    ensure(mobile.includes('class="catalog-grid"')&&mobile.includes('class="catalog-search"')&&!mobile.includes('dc-grid'));
    await visit('logout','/logout',{token});
    return {ok:true,authenticated:true,form:true,firstPage:true,switchStore:true,sku:true,filters:true,
      separateLayouts:true,total:page.total,rows,previews:previews.length,timings};
  }catch{
    // Never return response bodies or exceptions from the source or browser.
    return {ok:false,failed:step};
  }finally{
    profiles.clear();
    listener?.close();
    listener?.closeAllConnections();
    app?.close();
  }
}
module.exports={check};
