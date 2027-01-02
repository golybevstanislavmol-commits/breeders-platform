// Common contracts at the boundaries with the legacy JS modules and the
// schemaless columns read from PostgreSQL. Narrow a column before trusting it.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Session as StoredSession, Identity } from './sessions.mts';
import type { SearchRow } from './catalogSearchIndex.mts';
import type { Role } from './roles.mts';

export type Row = Record<string, any>;
export type Fields = Record<string, string>;
export type QueryResult<T> = { rows: T[]; rowCount: number | null };
export type Db = {
  query<T = Row>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
};
export type Connect = <T>(work: (db: Db) => Promise<T>) => Promise<T>;
export type Profiles = { get(key: string): Row | undefined; set(key: string, data: unknown): void };
export type Session = Omit<StoredSession, 'forms'> & {
  forms?: Map<string | symbol, Row>;
  shop?: Row; personal?: Row; favorites?: number[]; purchases?: Row[];
  readOnly?: boolean; notificationEmail?: string; orderWarehouse?: string;
  intended?: Role; discountSaved?: string; filtersSaved?: boolean;
  profile: Row; application?: Row; identity: Identity & Row;
  admin?: Row; customer?: Row;
};
export type Store = {
  profiles: Profiles;
  get(id: string | number): Row | undefined;
  list(...args: unknown[]): Row;
} & Row;
export type Product = SearchRow & {
  breeder?: number | null; owner?: number | null; linked?: boolean;
  variant_group?: number | null; in_stock?: boolean | null; boxSize?: number;
  cover?: string | null; photos?: string[]; manualPrice?: boolean;
} & Row;
export type Snapshot = {
  products: Product[]; readOnly?: boolean; stale?: boolean; priceState?: string | null;
} & Row;
export type Client = {id: number; name: string; phone: string; role?: Role | null} & Row;
export type HistoryEntry = { id: string; order: Row; lines: Row[]; origin: string; date: string } & Row;
export type HistoryIndex = {
  users: Map<number, Client>; cards: Map<number, Client>; visible: HistoryEntry[];
  forUser(id: number): HistoryEntry[]; search(q: string,eligible?: (user: Client)=>boolean): Client[];
} & Row;
export type HistoryService = { current(): HistoryIndex | null } & Row;
export type Request = IncomingMessage & { url: string; method: string };
export type Response = ServerResponse;
export type Send = (status: number, body?: string | Buffer, type?: string, receipt?: string) => void;
export type Redirect = (url: string) => void;
export type Handler = { session: Session; post: boolean; b: Fields; send: Send; redirect: Redirect };
