// Keep the React contract separate from this server adapter. Both forms use the
// same helpers as order validation, without bundling private checkout settings.
import { createRequire } from 'node:module';
import { ADDR_FIELDS, METHODS, deliveryPrice as delivery } from '../src/checkoutFields.js';
import pickup from '../src/pickup.js';
import desk from '../src/deskPayments.js';
import payments from '../src/paymentMethods.js';
import runs from '../src/delivery/runs.js';
import cities from '../src/cities.js';
import html from '../src/html.js';
import label from '../src/warehouseLabel.js';
import type { CheckoutRules } from './checkoutTypes.mts';

const require = createRequire(import.meta.url);

// The JS helpers expose loose arrays. The tuples are the same objects used
// for validation, including the configured maximum length of each field.
export const {
  fields, methods, deliveryPrice, locations, describe, editPaymentConfig, paymentOption, paymentNote,
  onReceipt, isCustomPayment, moscowDay, validDay, stores, rub, warehouseLabel, dayOptions
}: CheckoutRules = {
  fields: ADDR_FIELDS as CheckoutRules['fields'],
  methods: Object.entries(METHODS) as CheckoutRules['methods'],
  deliveryPrice: delivery,
  locations: pickup.locations,
  describe: pickup.describe,
  editPaymentConfig: desk.editPaymentConfig,
  paymentOption: payments.paymentOption,
  paymentNote: payments.paymentNote,
  onReceipt: payments.onReceipt,
  isCustomPayment: payments.isCustomPayment,
  moscowDay: runs.moscowDay,
  validDay: runs.validDay,
  stores: cities.stores,
  rub: html.rub,
  warehouseLabel: label,
  dayOptions(config) {
    const checkout: Pick<CheckoutRules, 'dayOptions'> = require('../src/checkout');
    return checkout.dayOptions(config);
  }
};
