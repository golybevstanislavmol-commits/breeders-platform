'use strict';

// Public originals from the legacy XML feed. Restrict CSP to the same two
// product directories. Never fetch these URLs on the server or call V1's
// /catalog-img endpoint, which can populate its WebP cache on demand.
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
module.exports={photos,cover,imgSrc};
