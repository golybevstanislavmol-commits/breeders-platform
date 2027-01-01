import type { Feature, Point, deliveryLocal } from './LogisticsMap';

export type Schedule = { name: string; warehouse: string; days: number[] };
export type Zone = Schedule & {
  id: string; active: boolean; priority: number; cutoff: string;
  include: string[]; exclude: string[]; closed: string[]; extra: string[];
  districts?: string[]; omitDistricts?: string[]; polygon: Point[];
  min: number | null; price: number | null; freeFrom: number | null;
};
export type Segment = { id: string; parent: string; name: string; polygon: Point[] };
export type Route = Omit<Zone, 'polygon'> & { polygon: Point[] | null; pending?: boolean };
export type Config = { enabled: boolean; zones: Zone[]; splits?: Segment[] };
export type Saved = { config: Config; revision: string };
type Plan = {
  id: string; name: string; day: number;
  cities: {name: string; rule: string; districtRule?: string; aliasRule?: string}[];
};
export type Service = 'suggestYandex' | 'yandex' | 'dadata';
export type Settings = Saved & {
  status: Record<Service,boolean>; regionalPlan: Plan[];
  ckad: Zone; mkad: Zone; ckadFile: string; mkadFile: string;
};
export type Ring = { preset: Zone; title: string; file: string; label: string; original: string };
export type Areas = {
  cuts?: Segment[]; merge?: Segment;
  restore?: {zoneId: string; id: string};
  remove?: {zoneId: string; ids: string[]; implicit: string[]};
};
export type CoverageOptions = {
  plan: Plan[]; feeLabel: typeof feeLabel; zones(): Route[]; splits(): Segment[];
  editAreas(edit: Areas): boolean; labelReady(): void; open(id: string): void;
  assign(id: string, ids: string[], schedule?: Schedule): boolean;
  schedule(id: string, updates: Pick<Zone,'days'|'active'|'warehouse'|'cutoff'> & {price: string}): void;
};
type View = {destroy():void};
declare global {
  interface Window {
    deliveryLocal: typeof deliveryLocal;
    deliveryMap: {
      geometryError(polygon: Point[]): string | undefined;
      mount(host: HTMLElement, options: { district: Pick<Feature,'box'|'polygons'>; polygon: Point[];
        onChange(points: Point[]): void }): View & {preview(polygons: Feature['polygons']): void};
      mount(host: HTMLElement, options: { warehouse: string; polygon: Point[]; onChange(points: Point[]): void }): View;
      preview(host: HTMLElement, options: { polygon: Point[]; point: Point | null; warehouse: string }): View;
    };
  }
}

export function byId<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById('da-' + id) as T;
}
export const weekdays = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
const amount = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
export const rub = (n: number) => amount.format(n) + ' ₽';
export const feeLabel = (price: number | null) =>
  price == null || price === 0 ? 'Бесплатно' : Number.isFinite(price) ? rub(price) : '';

export class ServerError extends Error { status = 0; }
export const messageOf = (error: unknown) => error instanceof Error ? error.message : 'Проверьте данные.';
export async function post<T>(target: string, body: object, signal: AbortSignal): Promise<T> {
  const response = await fetch('/admin/delivery' + target, {
    method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'manual',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.error) {
    const error = new ServerError(data?.error || (response.status === 403 || !response.status
      ? 'Сеанс завершён. Откройте кабинет в другой вкладке и войдите заново.'
      : 'Не удалось получить ответ сервера. Попробуйте ещё раз.'));
    error.status = response.status;
    throw error;
  }
  return data;
}
