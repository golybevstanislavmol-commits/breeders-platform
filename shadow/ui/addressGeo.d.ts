// Shared with the server. Only the public address up to the house is searchable.
declare module '*src/delivery/geo.js' {
  export function toHouse(value: string): string;
}
