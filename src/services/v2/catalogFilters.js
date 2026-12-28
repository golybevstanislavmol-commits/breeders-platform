'use strict';
const C=require('../../catalog');

// Only structured public fields are filterable. Never derive filters from
// free text, wholesale notes or warehouse quantities in an import.
const sensitive=/[₽@]|остат|доступн|наличи|руб|опт|скид|акци|цен[аеыу]|https?:|RUB|\d{5}/iu;
const feature=(label,...aliases)=>({
 label,
 of:(_,p)=>[...new Set((p.features||[])
    .filter(([k,v])=>[label,...aliases].includes(k)&&typeof v==='string'&&!sensitive.test(v))
    .flatMap(([,v])=>v.split(/[,;]/).map(s=>s.trim()).filter(Boolean)))]
});
const traits={
 breedSize:feature('Размер породы'),
 purpose:feature('Назначение'),
 need:feature('Особые потребности','Особенности питания'),
 availability:{label:'Наличие',of:(_,p)=>[p.stockLabel],fixed:['Много','В наличии','Мало','Под заказ','Уточняем']},
};
const promo={label:'Акции',of:(_,p)=>p.offers?.length?['1']:[],name:()=> 'По акции'};

function parse(query,approved){
 const f=C.parseFilters(query);
 f.filterDefs={...C.FILTERS,...traits,...(approved&&{promo})};
 for(const key of Object.keys(f.filterDefs)){
   if(!Object.hasOwn(C.FILTERS,key))f[key]=[query[key]].flat().filter(x=>typeof x==='string'&&x).slice(0,30);
 }
 return f;
}
module.exports={parse,sensitive};
