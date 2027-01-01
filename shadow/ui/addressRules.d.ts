// The server and the browser use the same Russian address grammar.
declare module '*public/checkoutAddress.js' {
  export function display(city: string, street: string): {
    place: string; context: string; line: string; houseOnly: boolean;
  };
}
declare module '*public/deskAddress.js' {
  export type DeliveryAddress = {
    city: string; street: string; flat: string; entrance: string; floor: string; intercom: string;
  };
  export type Suggestion = { city: string; street?: string; hasHouse?: boolean };
  export function parse(text: string): DeliveryAddress | null;
  export function selectedAddress(text: string, selection: Suggestion):
    DeliveryAddress | { prefix: string; tail: string } | null;
}
