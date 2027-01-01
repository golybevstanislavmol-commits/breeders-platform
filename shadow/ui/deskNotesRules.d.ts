// Shared order note rules are exported by the original CommonJS module.
declare module '*public/deskNotes.js' {
  export type Lines = Record<string, string | false | undefined>;
  export type TemplateData = {
    pickup: boolean; dynamic: boolean; points: number; other: boolean;
    name: string | undefined; phone: string | undefined; recipient: string; recipientPhone: string;
    city: string; street: string; flat: string; entrance: string; floor: string; intercom: string;
    place: string | undefined; hours: string | undefined;
    date: string | undefined; slot: string | undefined; number: string | undefined;
    payment: string | undefined; onReceipt: boolean; review: boolean;
  };
  export function templates(data: TemplateData): { order: Lines; delivery: Lines };
  export function print(lines: Lines): string;
  export function merge(previous: Lines, next: Lines, value: string, manual: Set<string>): string;
}
