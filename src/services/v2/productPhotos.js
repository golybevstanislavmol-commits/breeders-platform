'use strict';

// Map a known feed URL to its bundled copy. No external URL or arbitrary local
// path from a merchant's description is ever sent to the browser.
const path=require('node:path');
const dir=path.join(__dirname,'../../../data/v2-catalog');
const feed=new Map(),files=new Map();
for(const row of require('../../../data/test-catalog.json')){
  for(const [i,src] of row.images.entries()){
    const file=row.sku+'-'+i+'.jpg';
    if(!/^\d+-\d+\.jpg$/.test(file)||!require('node:fs').existsSync(path.join(dir,file)))continue;
    files.set(file,path.join(dir,file));
    const href='/app/shop/media/'+file;
    feed.set(src,href);
    if(!i)feed.set(row.image,href);
  }
}
const localPhoto=s=>typeof s==='string'&&/^\/(?:catalog-img|brand|uploads)\/[a-z0-9_./-]+\.(?:webp|png|jpg|jpeg|svg)(?:\?v=\d+)?$/i.test(s)&&!s.includes('..');
function photos(p){
  return [...new Set([p?.image,...(Array.isArray(p?.images)?p.images:[])]
    .map(src=>localPhoto(src)?src:feed.get(src)).filter(Boolean))];
}
function serve(req,res){
  const src=files.get(req.params.file);
  if(!src)return res.sendStatus(404);
  return res.set('X-Content-Type-Options','nosniff').sendFile(src,{cacheControl:false});
}
module.exports={photos,serve};
