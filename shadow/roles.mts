import { isProfilePath } from './profilePages.mts';
// The six shadow principals are independent of source accounts and preview links.
// Only the verified source owner may administer accounts in this mirror.
const roles=Object.freeze({
  admin:'Администратор',lead:'Главный менеджер',manager:'Менеджер',
  breeder:'Заводчик',owner:'Владелец питомца',applicant:'Заявитель'
});
export type Role = keyof typeof roles;
export type ShopperRole = 'breeder' | 'owner';
export type StaffRole = 'admin' | 'lead' | 'manager';
export type ManagerRole = Exclude<StaffRole, 'admin'>;

const names = Object.freeze(Object.keys(roles) as Role[]);
const valid = (role: unknown): role is Role => typeof role==='string'&&Object.hasOwn(roles,role);
const loginName = (role: unknown) => valid(role)&&role!=='admin'?'shadow.'+role:'';
const title = (role: unknown) => valid(role)?roles[role]:'';
const shopper = (role: unknown): role is ShopperRole => role==='breeder'||role==='owner';
// V1 stored all registered customers under one role. Only a single
// purchasing context distinguishes an owner. This never activates an applicant.
const legacyKindSQL="CASE WHEN count(DISTINCT details->>'kind')=1 THEN min(details->>'kind') END";
const legacyBuyerRole = (kind: unknown): ShopperRole => shopper(kind)?kind:'breeder';
// A desk assignment gives the existing buyer a role. It is never evidence
// of phone ownership. Only SMS verification can supply verified_at.
export const accountConfirmedSQL=`(a.verified_at IS NOT NULL OR
  (a.reviewer='desk_account' AND a.status='approved' AND a.subject='u'||a.user_id
   AND a.identity_version='signup/'||a.user_id||'/'||a.epoch
   AND (a.match_subject=a.subject OR a.match_subject ~ '^c[1-9][0-9]*$')))`;
export function isPreparedAccount(a:Record<string,unknown>){
  return a.reviewer==='desk_account'&&a.status==='approved'&&a.verified_at==null&&
    Number.isSafeInteger(a.user_id)&&Number(a.user_id)>0&&Number.isSafeInteger(a.epoch)&&
    a.identity_version==='signup/'+a.user_id+'/'+a.epoch&&a.subject==='u'+a.user_id&&
    (a.match_subject===a.subject||typeof a.match_subject==='string'&&/^c[1-9]\d*$/.test(a.match_subject));
}
const manager = (role: unknown): role is ManagerRole => role==='manager'||role==='lead';
const staff = (role: unknown): role is StaffRole => role==='admin'||manager(role);
// A regular sign-in and the administrator's role preview share the same entry.
const accountStart = (role: unknown) => shopper(role)?'/catalog':'/account';
const home = (role: unknown) => !valid(role)?null:
  manager(role)?'/':role==='applicant'?'/application':accountStart(role);
const shopPaths=new Set(['/cart','/cart/add','/checkout','/purchases']);
const desk='/manager/v2-orders';
const shortcuts=/^\/(?:manager\/orders\/new|admin\/desk\/new|manager\/v2-orders\/create)\/?(?:\?|$)/;
function allowed(role: unknown, path: string, post: boolean, query?: URLSearchParams | null): boolean {
  if(!valid(role))return false;
  if(post&&/^\/v2\/orders\/[0-9a-f-]{36}\/confirm$/.test(path))return staff(role);
  if(post&&/^\/(?:orders\/[1-9]\d{0,9}|v2\/orders\/[0-9a-f-]{36})\/payment$/.test(path))return staff(role);
  if(/^\/v2\/orders\/[0-9a-f-]{36}$/.test(path))return !post&&(shopper(role)||staff(role));
  if(path.startsWith('/admin/staff')||path==='/roles'||path.startsWith('/admin/delivery')||path==='/admin/checkout'||path==='/admin/catalog-filters'||path==='/admin/breeds')return role==='admin';
  if(path==='/history/report'||path.startsWith('/history/report?'))return !post&&(role==='lead'||role==='admin');
  if(path==='/admin/discounts'||!post&&path.startsWith('/admin/discounts/products?'))return role==='admin'||role==='lead';
  if(path==='/account')return !post;
  if(path==='/password')return shopper(role)||role==='applicant';
  if(path==='/access/reviews')return role==='admin';
  if(path==='/club')return role==='applicant';
  if(path==='/favorites')return !post&&shopper(role);
  if(/^\/app\/site(?:[/?]|$)/.test(path))return role==='breeder';
  if(isProfilePath(path))return shopper(role)||path==='/profile'&&manager(role);
  if(['/shop-city','/checkout/addresses/suggest','/checkout/quote'].includes(path))return post&&shopper(role);
  if(!post&&path==='/')return true;
  if(query)return !post&&(staff(role)||shopper(role)&&
    (!query.has('kind')||role===query.get('kind')));
  if(shopPaths.has(path))return shopper(role)&&(post||path!=='/cart/add');
  if(path==='/application')return role==='applicant';
  if(path==='/clients'||path==='/tasks')return staff(role);
  if(path==='/applications')return staff(role);
  if(path==='/team')return !post&&(role==='lead'||role==='admin');
  if(!staff(role))return false;
  if(role==='admin')return true;
  if(/^\/history\/[ad][1-9]\d{0,15}$/.test(path))return true;
  if(!post&&/^\/history\/[uc][1-9]\d{0,9}$/.test(path))return true;
  if(post&&path==='/search')return true;
  if(!post&&(/^\/orders\/[1-9]\d{0,14}$/.test(path)||shortcuts.test(path)))return true;
  if(!path.startsWith(desk+'/'))return !post&&path===desk;
  const [route = ''] = path.slice(desk.length).split('?');
  return post?['/clients','/addresses','/addresses/suggest','/history','/quote','/new','/payment-method','/edit-draft'].includes(route):
    ['/','/new','/products','/product-series'].includes(route)||
    /^\/(?:create\/[1-9]\d{0,9}|[0-9a-f-]{36})$/.test(route);
}
type Review = { shopPricing?: {issued?: unknown} | null; reviewRole?: string };
function visible(record: Review | null | undefined, role: unknown): boolean {
  return !!record&&!record.shopPricing?.issued&&(role==='admin'||role==='lead'&&['lead','manager'].includes(record.reviewRole ?? '')||
    role==='manager'&&record.reviewRole==='manager');
}
export {legacyKindSQL,legacyBuyerRole,names,valid,loginName,title,shopper,manager,staff,accountStart,home,shopPaths,shortcuts,allowed,visible};
