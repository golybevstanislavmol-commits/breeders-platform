import { createContext, useContext, type ComponentProps } from 'react';
import { Token } from './Login';

export type Species = 'dog' | 'cat' | 'both';
export type Sex = 'f' | 'm';
type DateValue = string | Date | null;
type Details = { species: Species; breed?: string; about?: string; is_public: boolean; cover?: string; birth_date?: DateValue };
export type Photo = { key: string };
export type AlbumPhoto = Photo & { album: string };

export function groupAlbums(photos: AlbumPhoto[]) {
  const groups = new Map<string, AlbumPhoto[]>();
  for (const photo of photos) {
    const group = groups.get(photo.album);
    if (group) group.push(photo);
    else groups.set(photo.album, [photo]);
  }
  return [...groups];
}
export type Animal = Details & {
  id: number; name: string; sex: Sex; color?: string; reg_no?: string; titles?: string; health?: string;
  sire?: string; dam?: string; retired?: boolean; sort?: number; photos?: number;
};
export type Litter = Details & {
  id: number; expected?: string; status: 'planned' | 'born' | 'closed'; price?: string; available: number; total?: number;
  sire?: string; dam?: string; sire_id?: number; dam_id?: number; sire_pub?: boolean; dam_pub?: boolean;
  sire_name?: string; dam_name?: string; dam_species?: Species; mating_date?: DateValue; gohome_date?: DateValue;
};
type Klass = 'pet' | 'breed' | 'show';
type InquiryStatus = 'new' | 'waitlist' | 'matched' | 'done' | 'rejected';
export type Kid = {
  id: number; sex: Sex; status: 'available' | 'reserved' | 'sold' | 'kept'; name?: string; klass?: Klass;
  price?: number; cover?: string; photos?: string[]; is_public: boolean; color?: string; sort?: number;
  note?: string; buyer?: string; inquiry_id?: number; litter?: string;
};
export type Buyer = { id: number; name: string; phone?: string; status: InquiryStatus };
export type Inquiry = Buyer & {
  city?: string; email?: string; message?: string; interest?: string; note?: string; created_at: DateValue;
  source: string; kids?: Kid[]; req_kid?: string; pos?: number; answers?: { q: string; a: string }[];
  want_color?: string; want_class?: Klass; want_sex?: Sex;
};
type Custom = { label?: string; type?: 'text' | 'choice'; options?: string[]; req?: boolean };
export type FormConfig = { presets?: Record<string, string>; custom?: Custom[] };
export type Question = { label: string; name: string; req: boolean; ph?: string }
  & ({ type: 'text' } | { type: 'choice'; options: string[] });
export type Site = {
  id: number; slug: string; title: string; published: boolean; species: Species; url: string; domain?: string; new_inq?: number;
  color: string; tagline?: string; breeds?: string; city?: string; announcement?: string; about?: string; cover_key?: string;
  email?: string; phone?: string; social_vk?: string; social_tg?: string; social_inst?: string; website?: string;
  whatsapp?: string; max_link?: string; apply_open: boolean; apply_note?: string; form_fields?: FormConfig;
};
export type Notice = { type: string; text: string };
export type Resources = {
  photos: { photoUrl(key: string, thumb?: boolean): string; MAX_FILES: number; MAX_PER_USER: number };
  helpers: {
    age(date: DateValue): string;
    iso(date?: DateValue): string;
    plural(n: number, one: string, few: string, many: string): string;
    sexSign(pet: { sex: Sex }): string;
    pair(litter: Litter): string;
  };
  date(value?: DateValue): string;
  kidName(kid: Kid, index?: number): string;
  rubles(price?: number): string;
  data: {
    KLASS: Record<Klass, string>; KLASS_LONG: Record<Klass, string>; KID_STATUS: Record<Kid['status'], string>;
    INQ_STATUS: Record<InquiryStatus, string>; MAX_CUSTOM: number;
    PRESETS: { label: string; k: string; options?: string[] }[];
    EV: Record<string, { label: string; color: string; repeat?: number }>;
    REPEATS: [number, string][];
    kidStatus(kid: Kid): string;
    formQuestions(config?: FormConfig): Question[];
  };
};

export const speciesLabels = { dog: 'Собаки', cat: 'Кошки', both: 'Собаки и кошки' };
export const litterLabels = { planned: 'Планируется', born: 'Родились', closed: 'Все пристроены' };
export const statusClasses = { available: 'free', reserved: 'res', sold: 'sold', kept: 'kept' };
export const youngLabels = { dog: 'Щенки', cat: 'Котята', both: 'Малыши' };
export const sexLabel = (a: Animal) => (a.species === 'cat' ? { m: 'Кот', f: 'Кошка' } : { m: 'Кобель', f: 'Сука' })[a.sex] || '';

export function paragraphs(text: string) {
  return text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).map((line, i) => <p key={i}>{line}</p>);
}

export function Policy({ origin }: { origin: string }) {
  return <p className="muted small"><a href={origin + '/privacy'} target="_blank" rel="noopener noreferrer">
    <u>Политика обработки персональных данных</u></a></p>;
}

export type Access = { token: string; siteId?: number; preview: boolean };
export const EditorAccess = createContext<Access | null>(null);

export function EditorForm({ children, ...props }: ComponentProps<'form'> & { action: string }) {
  const access = useContext(EditorAccess);
  if (!access) throw new Error('MISSING_KENNEL_CONTEXT');
  if (access.preview && props.action === '/app/site/publish') return <p>Для этого кабинета доступен только предпросмотр.</p>;
  return <form method="post" {...props}>
    <Token value={access.token} />
    {access.siteId != null && <input type="hidden" name="kennelContext" value={access.siteId} />}
    {children}
  </form>;
}

export function photoControls({ photoUrl, MAX_FILES }: Resources['photos']) {
  function photoManager(photos: Photo[], { hint }: { hint?: string } = {}) {
    if (!photos.length) return <p className="muted">Фото пока нет.{hint && ' ' + hint}</p>;
    return <div className="ph-grid">{photos.map((p, i) =>
      <div key={p.key} className={i ? 'ph-item' : 'ph-item first'}>
        <a href={photoUrl(p.key)} target="_blank" rel="noopener"><img src={photoUrl(p.key, true)} alt="" loading="lazy" /></a>
        {i === 0 && <span className="ph-main">Главное</span>}
        <div className="ph-acts">
          <EditorForm action={'/app/site/photos/' + p.key}>
            {i > 0 && <button name="action" value="first" title="Сделать главным">★</button>}
            <button name="action" value="delete" title="Удалить" data-confirm="Удалить фото?">✕</button>
          </EditorForm>
        </div>
      </div>)}</div>;
  }
  function fileInput(label = 'Добавить фото') {
    return <label className="file-in">{label}
      <input type="file" name="photos" accept="image/*" multiple />
      <span className="muted small">До {MAX_FILES} фото за раз, каждое до 15 МБ. Мы сами уменьшим их для быстрой загрузки.</span>
    </label>;
  }
  return { photoManager, fileInput };
}
