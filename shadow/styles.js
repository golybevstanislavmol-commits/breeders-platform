'use strict';
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');

// Keep the cascade in one place. History needs the shell, shop and account
// layout at first paint, but not the catalogue, filters or manager screens.
const sheets=['style','shop','cabinets','shell','theme','actingView','history',
  'layout','shopHeader','catalog','catalogFilters','shopCity','filterAdmin','staffList','staffTasks','discountAdmin','staffAdmin'].map(name=>
  [name,readFileSync(__dirname+'/'+name+'.css','utf8').replaceAll('\r\n','\n')]);
const bundle=names=>sheets.filter(([name])=>!names||names.includes(name)).map(([,css])=>css).join('\n');
const css=bundle();
// A late font swap can wrap a title or a price and move every following
// button between pointerdown and pointerup. Prefer the cached face here.
const purchases=bundle(['style','shop','shell','theme','actingView','layout','shopHeader','shopCity','staffList'])
  .replaceAll('font-display:swap','font-display:optional');
const purchasesHash=createHash('sha256').update(purchases).digest('base64');
module.exports={css,purchases,purchasesHash};
