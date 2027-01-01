'use strict';
import type { Row, Store, Snapshot, HistoryService, Request, Send } from './serverTypes.cts';
// Bound to a single server. The router checks the private host, verb,
// forwarding headers and allowlisted paths before delegating here.
function create({status,store,history,catalog,checkout,access,liveAccess,orders,sites,photos,logistics,desk,training,
    suggest,audit,auditView,inspection,reportAccess,clock,equal}: { status: () => Row; store: Store; history: HistoryService; catalog: () => Snapshot | null; checkout: Row; access: Row; liveAccess: Row; orders: Row; sites: Row; photos: Row; logistics: Row; desk: Row; training: boolean; suggest: Row; audit: () => Row | null; auditView: () => Row | null; inspection: (row:Row) => Row | null; reportAccess: string; clock: () => number; equal: (a: string, b: string) => boolean }){
  type Probe={until:number;probe:Promise<unknown>};
  let geoProbe:Probe|undefined,roleProbe:Probe|undefined,orderProbe:Probe|undefined,pickerProbe:Probe|undefined,shopProbe:Probe|undefined;
  let consumed=false;
  const until=/^\d{13}\.[\w-]{43}$/.test(reportAccess||'')?Number(reportAccess.slice(0,13)):0;
  // The private probe contains no order, account, customer or credential fields.
  function readiness(){
    const s=status();
    return {
      mirror:!training, source:s.source, readOnly:!!s.readOnly,
      ...(s.independent&&{independent:true,importedAt:s.importedAt,accountLogin:!!liveAccess}),
      ...(s.transfer&&{transfer:s.transfer}),
      ...(orders&&{exchange:orders.health(),registrationSms:!!orders.sms?.enabled}),
      ...(sites&&{sites:sites.health()}),
      owner:s.owner===true, populated:s.count>0,
      complete:!!s.syncedAt&&s.matched===true, syncedAt:s.syncedAt,
      onec:s.onec, associated:s.linked>0, confirmed:!!s.utAt, failures:s.failed>0
    };
  }

  return async function internal(req: Request,path: string,send: Send){
    if(path==='/cjm-evidence'){
      // Short-lived service-scoped verifier capability. Not an account or session.
      const remaining=until-clock();
      if(training||consumed||remaining<=0||remaining>3600000||
         !equal(req.headers.authorization||'','Bearer '+reportAccess))return send(403);
      const r=audit(),s=status();
      if(!s.readOnly||!s.owner||!s.matched||!r?.research||r.stamp!==s.syncedAt)return send(503);
      const packet=require('./replay/research.cts').evidence(r.research);
      const {discrepancy}=require('./replay/discrepancy.cts');
      for(const [i,d] of packet.disputes.entries()){
        const row=store.get(d.id);
        if(!row||row.failed||row.pending||row.revision!==d.revision)return send(503);
        const fresh=discrepancy(row,store.history(row.id),inspection(row)||d.detail);
        if(!fresh)return send(503);
        packet.disputes[i]=fresh;
      }
      consumed=true;
      return send(200,JSON.stringify(packet),'application/json');
    }
    if(path==='/catalog-summary'){
      const snapshot=catalog();
      if(!snapshot)return send(503);
      // Only a bounded sample of already public, strictly allow-listed CDN
      // images. The regular readiness response never includes product data.
      const checks=require('./catalog.cts');
      const check=req.headers['x-catalog-check'];
      if(logistics&&check==='logistics'){
        const result=await logistics.probe(desk);
        return send(200,JSON.stringify(result),'application/json');
      }
      if(photos&&check==='photos'&&snapshot.readOnly&&!snapshot.stale){
        const skus=req.headers['x-catalog-skus'] as string|undefined;
        if(skus!==undefined&&!/^\d{1,16}(?:,\d{1,16}){0,2}$/.test(skus))return send(400);
        return send(200,JSON.stringify(await photos.probe(snapshot,skus?.split(','))),'application/json');
      }
      if(history&&desk&&checkout&&check==='unified-history'){
        const state=status();
        if(!state.readOnly||!state.matched||!state.owner||snapshot.stale||!snapshot.readOnly)return send(503);
        try{return send(200,JSON.stringify(await require('./historyProbe.cts').check({history,store,snapshot,desk})),'application/json')}
        catch{return send(503)}
      }
      if(desk&&checkout&&check==='shop-journey'){
        const state=status();
        if(!state.readOnly||!state.matched||!state.owner||snapshot.stale||!snapshot.readOnly||!desk.health?.().fresh)return send(503);
        if(!shopProbe||shopProbe.until<=clock())shopProbe={until:clock()+60000,
          probe:require('./shopProbe.cts').check({desk,status,catalog})};
        try{return send(200,JSON.stringify(await shopProbe.probe),'application/json')}
        catch{return send(503)}
      }
      if(desk&&checkout&&check==='manager-picker'){
        const state=status();
        if(!state.readOnly||!state.matched||!state.owner||snapshot.stale||!snapshot.readOnly||!access.owner)return send(503);
        if(!pickerProbe||pickerProbe.until<=clock())pickerProbe={until:clock()+60000,
          probe:require('./managerProbe.cts').check({desk,status,catalog,access})};
        try{return send(200,JSON.stringify(await pickerProbe.probe),'application/json')}
        catch{return send(503)}
      }
      if(desk&&checkout&&check==='order-flow'){
        const state=status();
        if(!state.readOnly||!state.matched||!state.owner||snapshot.stale||!snapshot.readOnly)return send(503);
        if(!orderProbe||orderProbe.until<=clock())orderProbe={until:clock()+60000,
          probe:require('./deskCheck.cts').check({desk,store,snapshot,checkout})};
        try{return send(200,JSON.stringify(await orderProbe.probe),'application/json')}
        catch{return send(503)}
      }
      if(desk&&checkout&&check==='desktop'){
        const state=status();
        if(!state.readOnly||!state.matched||!state.owner||snapshot.stale||!snapshot.readOnly)return send(503);
        return send(200,JSON.stringify(require('./roleChecks.cts').desktop({desk,snapshot})),'application/json');
      }
      if(desk&&checkout&&check==='roles'){
        const state=status();
        if(!state.readOnly||!state.matched||!state.owner||snapshot.stale||!snapshot.readOnly)return send(503);
        if(!roleProbe||roleProbe.until<=clock())roleProbe={until:clock()+60000,
          probe:require('./roleChecks.cts').check({desk,store,status:state,snapshot,checkout,index:history?.current()})};
        try{return send(200,JSON.stringify(await roleProbe.probe),'application/json')}
        catch{return send(503)}
      }
      if(desk&&checkout&&check==='inventory')return send(200,JSON.stringify(desk.health()),'application/json');
      if(desk&&checkout&&(check==='desk'||check==='geosuggest')){
        if(snapshot.stale||!snapshot.readOnly)return send(503);
        const release=require('./desk.cts');
        try{
          if(check==='geosuggest'&&(!geoProbe||geoProbe.until<=clock()))
            geoProbe={until:clock()+60000,probe:release.geoCheck(suggest)};
          const result=await (check==='desk'?release.diagnostics(desk,snapshot):geoProbe!.probe);
          return send(200,JSON.stringify(result),'application/json');
        }catch{return send(503)}
      }
      if(checkout&&check==='manager-order'){
        if(snapshot.stale||!snapshot.readOnly)return send(503);
        try{return send(200,JSON.stringify(await checkout.verify(snapshot)),'application/json')}
        catch{return send(503)}
      }
      if(req.headers['x-catalog-skus']!==undefined){
        if(snapshot.stale||!snapshot.readOnly)return send(503);
        const counts=checks.skuCounts(snapshot,req.headers['x-catalog-skus']);
        if(!counts)return send(400);
        return send(200,JSON.stringify(counts),'application/json');
      }
      if(req.headers.accept==='text/uri-list')return send(200,checks.mediaSample(snapshot).join('\r\n'),'text/uri-list');
      return send(200,JSON.stringify(checks.summary(snapshot)),'application/json');
    }
    if(path==='/cjm-summary'){
      const r=auditView(),s=status();
      if(!s.readOnly||!s.matched||!r||r.stamp!==s.syncedAt)return send(503);
      return send(200,JSON.stringify(require('./replay/index.cts').summary(r)),'application/json');
    }
    if(path==='/ready'&&req.headers['x-registration-check']==='smsc'&&orders?.sms?.checkAccess){
      const authenticated=await orders.sms.checkAccess();
      return send(200,JSON.stringify({enabled:orders.sms.enabled,authenticated}),'application/json');
    }
    return send(200,JSON.stringify(readiness()),'application/json');
  };
}
const api={create};
export type Module=typeof api;
module.exports=api;
