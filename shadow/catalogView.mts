import { createRequire } from 'node:module';
import { stores } from '../src/cities.js';
import { FILTER_KEYS } from '../src/catalog.js';
import * as media from './catalogPhotos.mts';
import type { ShopperRole } from './roles.mts';

type Images = { cover?: string | null; photos?: readonly string[] | null };
export const gallery = (p: Images) => media.photos({ image: p.cover, images: p.photos });
export const cover = (p: Images) => media.cover({ image: p.cover, images: p.photos });

type Stocks = { get?(id: number): Readonly<Record<string, unknown>> | undefined };
type StockState = 'yes' | 'no' | 'unknown';
type Balance = { state: StockState; count?: number | null; counts?: (number | null)[] };

export function balanceFor(stocks: Stocks | null | undefined, p: { id: number; in_stock?: boolean | null },
  warehouseId?: string | null): Balance {
  const balance = stocks?.get?.(p.id);
  function read(store: string) {
    const n = balance && Object.hasOwn(balance, store) ? balance[store] : null;
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  // The catalogue flag is global and cannot confirm availability in a city.
  if (warehouseId != null) {
    const count = stores.includes(warehouseId) ? read(warehouseId) : null;
    return { state: count == null ? 'unknown' : count > 0 ? 'yes' : 'no', count };
  }
  if (!stocks) return { state: p.in_stock === true ? 'yes' : p.in_stock === false ? 'no' : 'unknown' };
  const counts = stores.map(read);
  // Missing data at one warehouse cannot prove a complete stockout.
  const state = counts.some(n => n !== null && n > 0) ? 'yes' : counts.every(n => n === 0) ? 'no' : 'unknown';
  return { state, counts };
}

// Feed fields are text only. Trade notes are never a second source of prices.
const clean = (s: unknown) => String(s ?? '').trim();
const trade = /₽|(?:^|[^\p{L}])(?:цен[аыуе]?|стоимость|прайс|руб(?:\.|лей|ля)?|rub|price|скидк[аи]|остат(?:ок|ки|ков)|склад)(?!\p{L})/iu;
export function productName(p: { name?: unknown }) {
  return clean(p.name).split(/\s+(?:·|—|–|\|)\s+/).filter(part => !trade.test(part)).join(' · ') || 'Без названия';
}

export function features(p: { features?: unknown }): readonly (readonly unknown[])[] {
  if (!Array.isArray(p.features)) return [];
  return p.features.filter(pair => Array.isArray(pair) && clean(pair[0]) && clean(pair[1]) &&
    !trade.test(pair[0] + ' ' + pair[1]));
}

export function description(p: { description?: unknown }) {
  return clean(p.description).split(/\r?\n/).filter(line => !trade.test(line)).join('\n').trim();
}

// POST/redirect/GET keeps the active search and page after a quantity change.
// Only reconstruct a local catalogue path. Never redirect to a submitted URL.
const resultKeys = new Set(['kind','q','qs','fix','wmin','wmax','vml','pmin','pmax','stock','price','photo','sort','page','view']);
const multiKeys = new Set(FILTER_KEYS);
export function catalogReturn(search: unknown, kind: ShopperRole) {
  if (typeof search !== 'string' || search.length > 3450) return null;
  const params = new URLSearchParams(search);
  if (params.get('kind') !== kind) return null;
  for (const [k, v] of params) {
    const custom = /^fx_[a-f0-9]{16}$/.test(k);
    if (custom && !/^[a-f0-9]{16}$/.test(v)) return null;
    const multi = custom || multiKeys.has(k);
    if (!multi && !resultKeys.has(k) || v.length > 120 || params.getAll(k).length > (multi ? 30 : 1)) return null;
  }
  const path = '/catalog?' + params.toString();
  return path.length <= 3500 ? path : null;
}

// Use only the current storefront ID. A staff-only pack has no public page.
export function productUrl(kind: unknown, id: unknown) {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return null;
  return '/catalog?kind=' + (kind === 'owner' ? 'owner' : 'breeder') + '&id=' + id;
}

export function paymentThumb(p: Images, eager: boolean) {
  const id = media.paymentKey(cover(p));
  return { src: id ? '/payment-photo/' + id + '.webp' : null, eager };
}

export function thumbProps(p: Images, originalOnly = false) {
  const original = cover(p);
  const src = originalOnly ? original : media.variant(original)?.thumb || original;
  return { src: src || null };
}

// The renderer imports the storefront. Load it only for server-rendered markup.
const require = createRequire(import.meta.url);
type Renderer = { helpers: { productThumb(props: ReturnType<typeof thumbProps>): { content: string } } };
export function thumb(p: Images, originalOnly = false) {
  const view: Renderer = require('./view.cts');
  return view.helpers.productThumb(thumbProps(p, originalOnly));
}

const units = new Intl.NumberFormat('ru-RU');
const plural = new Intl.PluralRules('ru');
export function quantity(n: number, one: string, few: string, many: string) {
  const form = plural.select(n);
  return units.format(n) + ' ' + ((form === 'one' ? one : form === 'few' ? few : many) || many);
}
// One warehouse balance serves both views. Loose pieces never make a full box.
export function stockQuantity(count: number | null, box?: number) {
  const pieces = { quantity: count === null ? null : units.format(count) + ' шт.', available: count !== null && count > 0 };
  if (count === null || !box || !Number.isSafeInteger(box) || box < 2) return pieces;
  const full = Math.floor(count / box);
  return { ...pieces, box: { quantity: quantity(full, 'шоубокс', 'шоубокса', 'шоубоксов'), available: full > 0 } };
}
export const productCount = (n: number) => quantity(n, 'товар', 'товара', 'товаров');
export const countText = (n: number) => quantity(n, 'упаковка', 'упаковки', 'упаковок');
