// A manual price can have a comma or a point. An unfinished entry is never
// a free item. The desk and its server validator use the same parser.
export function deskPrice(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{1,12}(?:[.,]\d{1,2})?$/.test(value)) return null;
  return Number(value.replace(',', '.'));
}

export const quantityLimit = 999;
export function validQty(value: number) {
  return Number.isInteger(value) && value > 0 && value <= quantityLimit;
}

export type PieceOption = {
  unit: number; amount: string; before: string | null; calculation: string;
  label: string; remainder: string; addLabel: string; lessDisabled: boolean; moreDisabled: boolean;
};

// Only the server creates these two display options. The selected step
// changes the next action, never the number of pieces already in the cart.
export function pieceOptions(box: number, qty: number | undefined, cents: number | null,
  amount: string, before: number | undefined, rub: (cents: number) => string): [PieceOption, PieceOption] | undefined {
  if (!validQty(box) || box < 2) return;
  const count = qty ?? 0;
  function option(unit: number): PieceOption {
    const pieces = count || unit;
    const remainder = count % unit;
    return {
      unit, amount: cents ? rub(cents * pieces) : amount,
      before: before ? rub(before * pieces) : null,
      calculation: pieces + ' шт.' + (cents ? ' × ' + amount : ''),
      label: unit === 1 ? count + ' шт.' : Math.floor(count / unit) + ' × ' + unit,
      remainder: remainder ? '+ ' + remainder + ' шт.' : '',
      addLabel: 'В корзину · ' + unit + ' шт.' + (cents ? ' за ' + rub(cents * unit) : ''),
      lessDisabled: count < unit, moreDisabled: !validQty(count + unit)
    };
  }
  return [option(1), option(box)];
}
