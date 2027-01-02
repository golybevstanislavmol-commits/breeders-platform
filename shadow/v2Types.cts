import type { QueryResult } from './serverTypes.cts';
import type { Point } from './checkoutTypes.mts';
import type { Campaign, Pack } from './discountRules.mts';
import type { Lot } from './deskPlan.mts';
import type { ShopperRole, StaffRole } from './roles.mts';
import type { Session } from './sessions.mts';

export type Env=NodeJS.ProcessEnv;
export type Db={
  query<T=Record<string,unknown>>(sql:string,params?:unknown[]):Promise<QueryResult<T>>;
};
export type Connect=<T>(work:(db:Db)=>Promise<T>)=>Promise<T>;
export type Target='bank'|'onec';
export type QueueState='queued'|'held'|'processing'|'review'|'done'|'cancelled';
export type Channel='desk'|'shop';
export type Scope=Pick<Session,'identity'|'role'|'admin'|'employee'>&{
  customer?:(NonNullable<Session['customer']>&{phone?:string})|undefined;
};
export type Viewer={staff:true;id:number;role:StaffRole;employeeId?:number}|{
  staff:false;id:number;role:ShopperRole;phone?:string;decision?:string;matchedContact?:string;
};
type Quote=Parameters<typeof import('./checkoutQuote.mts').place>[0];
export type Buyer=Quote['buyer'];
export type Snapshot=Quote['snapshot'];
export type CheckoutPack=Pack&{
  item:string;unit:string;variant?:string|null;factor:number;cents:number;
};
export type Actor={id:number;role:string;name:string;is_admin:boolean};
type User=Actor&{phone:string;access_epoch:number|string;decision?:string};
export type Access={
  validateEmployee(db:Db,scope:Scope):Promise<User|null>;
  validate(db:Db,identity:Scope['identity']|NonNullable<Scope['admin']>,env:Env):Promise<User|null>;
  validateBuyer(db:Db,id:number|null,role:ShopperRole):Promise<User|null>;
  orderScope(scope:Scope,buyer?:{id:number;phone:string;role:ShopperRole|null;epoch:string|number}):Scope|null;
};
export type SeriesChoice=Pick<Lot,'key'|'packs'>&{id?:string;label?:string};
export type AddressKey='city'|'street'|'flat'|'entrance'|'floor'|'intercom';
export type Address=Partial<Record<AddressKey,string>>;
export type OrderDetails=Address&{
  version:number;kind?:ShopperRole;method:string;payment:string;feeCents:number|null;
  paymentLabel?:string|undefined;onecPaymentForm?:string|undefined;recipientOther?:boolean;
  recipientName?:string;recipientPhone?:string|null;buyerName?:string;buyer_phone?:string;
  buyerSubject?:string;kennel?:string;orderNote?:string;addr_note?:string;addr_label?:string;
  date?:string;deskDate?:string|undefined;interval?:string;addr?:Address;
  point?:string;pickup_location?:Point;requestedDate?:boolean;route?:string;zoneId?:string;
  orderWarehouse?:string|undefined;warehouseRef?:string|null;managerRef?:string;managerName?:string;
  onec_manager_id?:number;managerRevision?:number;deskEmployee?:number;deskEditor?:number;priceRequestedBy?:number;
  onecNotes?:{order:string;delivery?:string};discount?:number;applied?:unknown[];
  sberLink?:string;sberNumberLink?:string;
};

// Price requests can contain unpriced lines. A ledger line always has a
// verified price in kopecks and the package identity used during checkout.
export type CheckoutLine={
  id:number;product_id?:number;sku:string;pack?:string|null;packKey:string;qty:number;
  unit:number|null;price?:number|null;name?:string;brand?:string;
  cash?:number|null;manual?:boolean;manualPrice?:boolean;base_price?:number;
  discount?:number;gift?:number;autoGift?:number;redeemed?:number;unpriced?:boolean;
  seriesChoice?:SeriesChoice[];shortage?:number;supply?:number;stockUnknown?:boolean;
};
export type ProjectedLine=CheckoutLine&{unit:number;pack:string;manual:boolean;base:number};
export type OrderLine=ProjectedLine&{name:string;brand:string;price:number};
export type OrderRecord={
  id:string;details:OrderDetails;items:CheckoutLine[];total:number;buyerSubject:string;
  draft?:boolean;points_used?:number;buyer?:string;phone?:string;version?:number;
  created?:string;previousTotal?:number;reviewRole?:StaffRole;
  shopPricing?:{actor:number;acting?:boolean;live?:boolean;request?:string;issued?:boolean};
};
export type Order={
  id:number;number:string;checkout_key:string;request_hash:string;channel:Channel;
  actor_id:number;actor_role:StaffRole|ShopperRole;acting:boolean;user_id:number|null;
  kind:ShopperRole;items:OrderLine[];details:OrderDetails&{
    kind:ShopperRole;buyerName:string;buyer_phone:string;recipientName:string;recipientPhone:string;
  };
  goods_cents:number|string;fee_cents:number|string|null;total_cents:number|string;
  status:string;created_at:Date;
};
export type ArchiveService={clientAdded?(buyer:Buyer):void};
export type Submission={
  session:Scope;channel:Channel;buyer:Buyer;record:OrderRecord;key:string;
  archiveService?:ArchiveService|undefined;packages:CheckoutPack[];
  activeDiscounts?:()=>Campaign[];pricing?:OrderRecord;
};

export type PaymentProof={
  ref:string;number:string;external:string;version:string;posted:boolean;covered:boolean;
  closed?:boolean;deleted?:boolean;cancelled?:boolean;ambiguous?:boolean;
  total:number;currency:string;checkedAt:Date;
  invoice:{ref:string;version?:string;posted:boolean;annulled?:boolean;deleted?:boolean;total:number};
};
