// Both the form and the server use the same parser for manual prices.
declare module '*public/deskPrice.js' {
  export default function deskPrice(value: unknown): number | null;
}
