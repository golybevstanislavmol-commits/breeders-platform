import { createHash } from 'node:crypto';
import { patterns } from '../src/onec/commentStats.js';
import { archiveRows, type Db, type Index, type Store } from './addressImport.mts';
import { marker, population, changeFor, save, type Change, type DirectoryHistory } from './kennelImport.mts';
import { reviewTitles, titleKey, limit, mentionsTitle, omitContact } from './kennelName.mts';

const completed = 'customer-import/kennels/comment-review/v1';
type Input = Record<string, string>;
type Summary = { orders: number; customers: number; matched: number; ineligible: number; cards: number; filled: number };
type Report = Summary & { updated: number; added: number; verified: number; newlyFilled: number; profiles: number; contacts: number; covered: number };
type Candidate = { uid: number; prior: string; title: string; manual: boolean; example: string; reason: string; ids: Set<number> };
export class Changed extends Error {}

// Show the label and its value only. Do not put order notes, phone numbers,
// addresses or customer identifiers into the admin form or the persisted report.
const field = /(?:питомник[ауи]?|kennels?|cattery)(?!\p{L})/iu;
const stop = /(?:[\r\n\t\d<>@]|\S*@|\b(?:https?|www)\b|(?<!\p{L})(?:ул\.|д\.|г\.|кв\.|дом|офис|тел\.?|телефон|моб|адрес|домофон|код|г\.р\.|получатель|клиент|владелец|фио|оплата|доставка|почта|город|покупатель|контакт|заказчик|водитель|курьер|менеджер)(?!\p{L}))/iu;
function excerpt(note: string, name: string) {
  const tag = field.exec(note);
  if (!tag) return '';
  const value = note.slice(tag.index, tag.index + 112).split(stop, 1)[0]!.replace(/\s+/gu, ' ').trim();
  const words = new Set(name.toLowerCase().split(/[^\p{L}]+/u).filter(w => w.length > 2));
  return omitContact(value).replace(/\p{L}+/gu, w => words.has(w.toLowerCase()) ? '…' : w)
    .replace(/[,+ (.-]+$/u, '').replace(patterns.patronymic, '…');
}
const keys = (text = '') => text.split(';').map(titleKey).filter(Boolean);
const includes = (name: string, key: string) => !!key && titleKey(name).includes(key);

async function prepare(db: Db, store: Store, index: Index) {
  const baseline = store.profiles.get(marker) as { kennelInNote: number } | undefined;
  if (!baseline?.kennelInNote) throw new Changed();
  const { archive, buyers, candidates } = population(index);
  const owners = new Map<string, Set<number>>();
  function claim(uid: number, key: string) {
    if (!key) return;
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key)!.add(uid);
  }
  for (const buyer of index.cards.values()) for (const key of keys(buyer.kennel)) claim(buyer.id, key);
  for (const [uid, buyer] of buyers) for (const key of keys(buyer.kennel)) claim(uid, key);
  const sites = await db.query<{ id: number; title: string }>(
    "SELECT user_id AS id,title FROM public.kennel_sites WHERE coalesce(trim(title),'')<>''", []);
  for (const site of sites.rows) for (const key of keys(site.title)) claim(site.id, key);

  const mentions = new Map<number, { uid: number; note: string }>();
  for await (const { uid, id, note } of archiveRows(db, archive)) {
    if (!note || !patterns.kennel.test(note)) continue;
    if (mentions.has(id)) throw new Changed();
    mentions.set(id, { uid, note });
  }
  if (mentions.size !== baseline.kennelInNote) throw new Changed();
  const orders = [...mentions].sort(([a], [b]) => a - b);
  // Corroboration is strictly within one customer, never by the spelling
  // alone. A name seen only with a possible contact suffix stays manual.
  const confirmed = new Map<number, Map<string, string>>();
  const parsed = new Map<number, string[]>();
  for (const [id, { uid, note }] of orders) {
    const titles = reviewTitles(note);
    parsed.set(id, titles);
    if (!confirmed.has(uid)) confirmed.set(uid, new Map());
    for (const title of titles) confirmed.get(uid)!.set(titleKey(title), title);
  }
  const groups = new Map<string, Candidate>();
  const summary: Summary = { orders: orders.length, customers: new Set(orders.map(([,o]) => o.uid)).size,
    cards: buyers.size, filled: buyers.size - candidates.size, matched: 0, ineligible: 0 };
  const covered = new Set<number>();
  const digest = createHash('sha256');
  for (const [id, { uid, note }] of orders) {
    const buyer = buyers.get(uid);
    digest.update(JSON.stringify([id, uid, note, buyer?.phone, buyer && 'epoch' in buyer ? buyer.epoch : null, buyer?.kennel]));
    if (!buyer) { summary.ineligible++; continue; }
    const prior = buyer.kennel || '';
    const own = keys(prior);
    const example = excerpt(note, buyer.name || '');
    const found = parsed.get(id)!;
    const corroborated = !found.length && confirmed.get(uid)?.get(titleKey(example));
    if (corroborated) found.push(corroborated);
    const known = own.some(k => found.some(t => titleKey(t) === k) || mentionsTitle(note, k));
    if (known) covered.add(id);
    const profile = uid > 0 ? store.profiles.get('personal/live/' + uid + '/breeder') as {data?: { name?: string }} : null;
    const other = /не себе|другому лицу|(?:получател[ьюя]|менеджер|водитель|курьер|адрес|доставк\p{L}*)[^\r\n]{0,60}(?:питомник|kennel|cattery)/iu.test(note);
    const options = found.filter(t => !own.includes(titleKey(t)));
    if (!options.length && !known) options.push('');
    for (const title of options) {
      const key = titleKey(title);
      const manual = !title;
      const reason = other ? 'Возможно, указан получатель или место доставки' :
        profile?.data?.name?.trim() ? 'Название задано в личном кабинете' :
        manual && (!example || !/\p{L}{2}/u.test(example.replace(field, ''))) ? 'Нет явного названия' :
        !manual && includes(buyer.name || '', key) ? 'Совпадает с именем клиента' :
        !manual && prior && prior.length + 2 + title.length > limit ? 'Превышена длина поля' : '';
      const identity = JSON.stringify([uid, reason, manual ? example : key]);
      if (!groups.has(identity)) groups.set(identity, { uid, prior, title, manual, example, reason, ids: new Set() });
      groups.get(identity)!.ids.add(id);
      if (!reason) claim(uid, key);
    }
  }
  summary.matched = covered.size;
  const items = [...groups.values()];
  const rows = items.map((item, i) => {
    const { title, manual, prior, example, ids } = item;
    const conflict = (owners.get(titleKey(title))?.size ?? 0) > 1;
    const reason = item.reason || (conflict ? 'Встречается у разных клиентов' : '');
    return { key: 'k' + i, title: title || 'Нужно уточнить название', prior, manual, example, count: ids.size, enabled: !reason, reason };
  });
  const revision = digest.update(JSON.stringify(rows)).digest('hex');
  return { revision, rows, summary, items, owners, covered, buyers };
}

function select(plan: Awaited<ReturnType<typeof prepare>>, form: Input) {
  if (form.action !== 'apply' || form.revision !== plan.revision ||
      Object.keys(form).some(k => !['revision', 'action', 'token'].includes(k) && !/^k\d+$/.test(k))) throw new Changed();
  const changes = new Map<number, Change>();
  const report: Report = { ...plan.summary, added: 0, updated: 0, newlyFilled: 0, profiles: 0, contacts: 0, verified: 0, covered: 0 };
  for (const [key, raw] of Object.entries(form)) {
    if (!key.startsWith('k') || !raw.trim()) continue;
    const i = Number(key.slice(1)), item = plan.items[i], row = plan.rows[i];
    if (!item || !row?.enabled || row.key !== key) throw new Changed();
    const buyer = plan.buyers.get(item.uid)!;
    const title = item.manual ? raw.trim() : item.title;
    if (item.manual ? !item.example.includes(title) || !reviewTitles('Питомник «' + title + '»').includes(title) : raw !== '1')
      throw new Changed();
    const norm = titleKey(title);
    const prior = changes.get(item.uid)?.kennel || item.prior;
    if (!norm || includes(buyer.name || '', norm) || keys(prior).includes(norm) ||
        [...(plan.owners.get(norm) ?? [])].some(id => id !== item.uid)) throw new Changed();
    const kennel = prior ? prior + '; ' + title : title;
    if (kennel.length > limit) throw new Changed();
    plan.owners.set(norm, new Set([item.uid]));
    changes.set(item.uid, { ...changeFor(buyer, kennel), prior: item.prior });
    for (const id of item.ids) plan.covered.add(id);
    report.added++;
  }
  report.covered = plan.covered.size;
  return { report, changes: [...changes.values()] };
}

// A single transaction covers the compare-and-append, RETURNING verification
// and the import marker. A retry, including after restart, is read-only.
export async function review(store: Store, history: DirectoryHistory, current: () => boolean, form?: Input) {
  const result = await store.withProfile(async db => {
    if (!current()) throw new Changed();
    const done = store.profiles.get(completed) as Report | undefined;
    if (done) return { report: done, rows: [], revision: '' };
    const index = history.current();
    if (!index) throw new Changed();
    const plan = await prepare(db, store, index);
    if (!current() || history.current() !== index) throw new Changed();
    if (!form) return { report: plan.summary, rows: plan.rows, revision: plan.revision };
    const { changes, report } = select(plan, form);
    if (!changes.length) throw new Changed();
    const saved = await save(db, changes);
    if (changes.length !== saved.length || !current() || history.current() !== index) throw new Changed();
    report.updated = changes.length;
    report.verified = saved.length;
    report.newlyFilled = saved.filter(c => !c.prior).length;
    report.filled += report.newlyFilled;
    report.contacts = saved.filter(c => c.target === 'contact').length;
    report.profiles = saved.length - report.contacts;
    return { report, rows: [], revision: '', saved };
  }, value => {
    if (value.saved) store.profiles.set(completed, value.report);
  });
  if (result.saved) history.kennelsChanged?.(result.saved);
  return { report: result.report, rows: result.rows, revision: result.revision };
}
