// The server and the browser agree on which response may replace a screen.
export type CatalogMode = 'list' | 'more' | 'suggest' | 'filters';
export type CatalogFragment = CatalogMode | 'action';
export type Counts = { cart: number; total: string; favorites: number };
export type CatalogPage<T> = {
  content: T; mode?: CatalogFragment; warehouse?: string | undefined; counts?: Counts | undefined;
};

// Public filter fields shared between server projection and responsive markup.
type WeightEdge = { label: string; index: number; value: number | '' };
export type Weight = { stops: number[]; min: string; max: string; from: WeightEdge; to: WeightEdge };
export type Choice = { value: string; label: string; checked: boolean; disabled: boolean; icon?: string };
export type Group = {
  key: string; label: string; highlight: boolean; shown: boolean; type: string; list: boolean;
  level?: number; picked: string; pickedIcon?: string; slider?: Weight; brand: boolean;
  term: string; finder: boolean; empty: boolean; page?: number; pages: number; hidden: string[];
  head: Choice[]; tail: Choice[];
};
export type Extra = {
  enabled: boolean; min: number | ''; max: number | '';
  fields: { key: string; label: string; value: string; options: [string,string][] }[];
};
export type CatalogPanel = {
  reset: string; total: number; caption: string; department: string;
  hidden: [string,string][]; sections: Group[]; labels: string[]; extras?: Extra;
};
