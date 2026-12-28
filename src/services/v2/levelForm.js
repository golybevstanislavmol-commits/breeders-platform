'use strict';

const level=require('./level');
const {cents}=require('../../money');
const labels={turnover:'Оборот',orders:'Заказы',families:'Семьи',colleagues:'Коллеги',litters:'Помёты',reviews:'Отзывы'};
const info={breed:'Порода',proof:'Подтверждение документа',name:'Название',city:'Город',site:'Сайт'};
const field=(name,i)=>(name==='name'?'kennelName':name)+i;

function check(ok,message='Проверьте значения полей.',status=422){
  if(!ok) throw Object.assign(new Error(message),{levelStatus:status});
}
function text(value=''){
  check(typeof value==='string');
  return value.trim();
}
function number(value,decimal=false){
  const s=text(value);
  check((decimal?/^\d{1,10}([.,]\d{1,2})?$/:/^\d{1,10}$/).test(s));
  return decimal?cents(s.replace(',','.')):Number(s);
}
function midnight(day){
  check(/^\d{4}-\d\d-\d\d$/.test(day));
  const utc=new Date(day+'T00:00:00Z');
  check(Number.isFinite(+utc)&&utc.toISOString().slice(0,10)===day);
  return new Date(day+'T00:00:00+03:00');
}
function groups(value){
  return text(value).split(/\r?\n/).filter(Boolean).map(line=>{
    const group={};
    for(const raw of line.split('|')){
      const [name,n,extra]=raw.trim().split(/\s+/);
      const key=level.criteria.find(k=>labels[k]===name);
      check(key&&!extra&&!(key in group),'Проверьте названия и значения альтернатив.');
      group[key]=number(n,key==='turnover');
    }
    return group;
  });
}
function parse(b){
  const kind=b.kind,owner=kind==='owner';
  const count=number(b.count);
  check(count>0&&count<=30);
  const p={kind,metric:owner?b.metric:'turnover',months:number(b.months),
    welcome:owner?number(b.welcome):0,welcomeDays:owner?number(b.welcomeDays):0,
    colleagueWelcome:owner?0:number(b.colleagueWelcome??'500'),
    firstBps:owner?0:number(b.first,true),reviewText:owner?number(b.reviewText):150,
    reviewVideo:owner?number(b.reviewVideo):200,tiers:[]};
  for(let i=0;i<count;i++){
    const all={};
    for(const k of owner?['turnover','orders']:level.criteria){
      if(owner||b[k+i]) all[k]=number(b[k+i],k==='turnover');
    }
    p.tiers.push({name:text(b['name'+i]),rateBps:number(b['rate'+i],true),limitBps:number(b['limit'+i],true),
      referralBps:owner?0:number(b['familyRate'+i]??b['referral'+i],true),kits:owner?'':text(b['kits'+i]),
      offers:text(b['offers'+i]).split(',').map(x=>x.trim()).filter(Boolean),all,
      required:owner?[]:level.fields.filter(k=>b[field(k,i)]==='1'),any:owner?[]:groups(b['choices'+i])});
    if(!owner){
      const tier=p.tiers[i];
      for(const group of ['family','colleague']){
        tier[group]={first:number(b[group+'First'+i]??'500'),from:number(b[group+'From'+i]??'2'),
          months:number(b[group+'Months'+i]??(group==='family'?'12':'3')),
          rateBps:number(b[group+'Rate'+i]??b['referral'+i],true)};
      }
    }
  }
  if(b.action==='add'){
    const t=p.tiers.at(-1);
    p.tiers.push({...t,name:'Уровень '+(count+1),all:{...t.all,orders:(t.all.orders||0)+1,turnover:(t.all.turnover||0)+100000}});
  }
  if(b.action==='remove')p.tiers.pop();
  return level.validate(p);
}
function simulate(p,b){
  const now=new Date();
  const lines=text(b.history).split(/\r?\n/).filter(Boolean);
  check(lines.length<=200);
  const history=lines.map((line,i)=>{
    const parts=line.trim().split(/\s+/);
    check(parts.length<=2);
    const goods=number(parts.pop(),true);
    const at=parts.length?midnight(parts[0]):now;
    check(at<=now);
    return {goods,at,paid:goods,ref:String(i+1),buyerVerified:true,fullyPaid:true,fullyShipped:true};
  });
  const metrics={};
  for(const k of level.criteria.slice(2))metrics[k]=number(b['demo'+k]||'0');
  const data={history,now,goods:number(b.amount,true),balance:number(b.available),requested:number(b.requested),
    metrics,kennels:[level.fields.filter(k=>b['demo'+k]==='1')]};
  return [p.months,0].filter((m,i,all)=>all.indexOf(m)===i).map(months=>({
    months,quotes:p.kind==='owner'?level.compare({...p,months},data):{combined:level.calculate({...p,months},data)}
  }));
}

module.exports={labels,info,field,check,number,midnight,parse,simulate};
