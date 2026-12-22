const {lineKey,stockKey,ref,variant}=require('./identity');

// УТ даёт вариант на строку, а движения — один общий итог на все фасовки.
// Подтверждаем резерв только если он сходится целиком в единицах хранения.
function snapshot(lines,balances,legacy=false) {
  const groups=new Map(), byLine={};
  for(const [i,t] of lines.entries()){
    const key=stockKey(t), b=balances?.[i];
    const group=groups.get(key)||{shipping:0,reserved:0,need:0,valid:true,b};
    if(!b||b.reserved!==group.b?.reserved||b.need!==group.b?.need||b.shipping!==group.b?.shipping||!(t.Количество>0))group.valid=false;
    if(!t.Отменено){
      if(t.ВариантОбеспечения==='Отгрузить')group.shipping+=t.Количество;
      if(t.ВариантОбеспечения==='СоСклада')group.reserved+=t.Количество;
      if(t.ВариантОбеспечения==='КОбеспечению')group.need+=t.Количество;
    }
    groups.set(key,group);
  }
  for(const t of lines){
    const {reserved,shipping,need,valid,b}=groups.get(stockKey(t));
    const mode=t.Отменено?'Отменено':t.ВариантОбеспечения;
    const packs=t.КоличествоУпаковок;
    const rows=byLine[lineKey(t)] ??= [];
    // До появления снимков сохранялся отправленный документ. При расхождении
    // с движениями не переносим из него устаревший вариант на карточку.
    if(!Number.isSafeInteger(packs)||packs<=0||legacy&&mode!=='Отменено'&&
      (!valid||b.shipping!==shipping||reserved!==b.reserved||need!==(b.need??0)))continue;
    let row=rows.find(r=>r.mode===mode);
    if(!row){
      row={mode,packs:0,inReserve:mode==='СоСклада'&&valid&&reserved>0&&reserved===b.reserved};
      rows.push(row);
    }
    row.packs+=packs;
    const id=ref(t.Серия_Key);
    if(id&&!t.Отменено&&!legacy){
      const series=row.series??=[];
      const lot=series.find(l=>l.id===id);
      if(lot)lot.packs+=packs;
      else series.push({id,packs});
    }
  }
  return {byLine,seriesIncluded:!legacy,checkedAt:legacy?null:new Date().toISOString()};
}

function forProduct(data,p){
  if(!ref(p.onec_ref)||!ref(p.onec_pack)||!variant(p.onec_variant))return;
  const key=lineKey({Номенклатура_Key:p.onec_ref,Упаковка_Key:p.onec_pack,Характеристика_Key:p.onec_variant});
  return data?.byLine?.[key];
}

module.exports={snapshot,forProduct};
