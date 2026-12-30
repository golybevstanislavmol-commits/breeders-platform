'use strict';

// Only these two public product directories are eligible for V2 resizing
// and browser fallback. Never forward a browser-supplied URL to a server.
const {createHash}=require('node:crypto');
const roots=['trade','cdn'].map(host=>'https://'+host+'.kotmatros.ru/wa-data/public/shop/products/');
const imgSrc=roots.join(' ');
const file=/^((?:\d+\/)+images\/(?:\d+\/)+\d+)\.(253|400|970)\.(?:jpe?g|png|webp)$/i;

function image(src){
  if(typeof src!=='string'||src.length>512)return null;
  const root=roots.find(base=>src.startsWith(base));
  if(!root)return null;
  const match=file.exec(src.slice(root.length));
  return match?{src,key:match[1],size:Number(match[2])}:null;
}

// Keep the feed order, replacing a duplicate thumbnail with its larger
// original without manufacturing a URL for a size absent in the feed.
function photos(row){
  const byId=new Map();
  const add=src=>{
    const item=image(src);
    if(item&&item.size>(byId.get(item.key)?.size||0))byId.set(item.key,item);
  };
  add(row?.image);
  if(Array.isArray(row?.images))row.images.forEach(add);
  return Array.from(byId.values(),item=>item.src);
}
function cover(row){
  return image(row?.image)?.src||photos(row)[0]||null;
}
const widths=[160,360,500,800,970];
function key(src){
  return image(src)&&createHash('sha256').update(src).digest('hex').slice(0,32);
}
function variant(src,detail=false){
  const id=key(src);
  if(!id)return null;
  const url=w=>'/catalog-photo/'+id+'/'+w+'.webp';
  const sizes=detail?[360,500,800,970]:[160,360,500];
  return {src:url(detail?970:500),thumb:url(160),original:src,
    srcset:sizes.map(w=>url(w)+' '+w+'w').join(', ')};
}
module.exports={photos,cover,imgSrc,key,variant,widths};
