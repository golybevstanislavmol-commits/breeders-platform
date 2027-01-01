'use strict';

// Only used by server rendering. Both forms use the same fields and helpers
// as the order validators. Private settings never enter a browser bundle.
const {ADDR_FIELDS,METHODS,deliveryPrice}=require('../src/checkoutFields');
const {locations,describe}=require('../src/pickup');
const {editPaymentConfig}=require('../src/deskPayments');
const {paymentOption,paymentNote,onReceipt,isCustomPayment}=require('../src/paymentMethods');
const {moscowDay,validDay}=require('../src/delivery/runs');
const {stores}=require('../src/cities');
const {rub}=require('../src/html');
const warehouseLabel=require('../src/warehouseLabel');

module.exports={
  fields:ADDR_FIELDS,methods:Object.entries(METHODS),deliveryPrice,
  locations,describe,editPaymentConfig,paymentOption,paymentNote,onReceipt,isCustomPayment,
  moscowDay,validDay,stores,rub,warehouseLabel,
  dayOptions:cfg=>require('../src/checkout').dayOptions(cfg)
};
