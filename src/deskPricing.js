'use strict';
const deskPrice=require('../public/deskPrice');

// Call only after verifying the catalogue price or the agreed order line.
// Keep the original amount for audit and exclude a changed rate from offers.
function priced(item,line){
  if(!Object.hasOwn(line,'customPrice'))return item;
  const price=deskPrice(line.customPrice);
  if(price===null)return null;
  const base=item.base_price??item.price;
  if(price===base)delete item.base_price;
  else item.base_price=base;
  item.price=price;
  return item;
}

module.exports={priced};
