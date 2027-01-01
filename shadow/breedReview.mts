import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { breeds, key, type Pet } from './applicationRules.mts';
import type { Handler, Profiles } from './serverTypes.cts';

const require = createRequire(import.meta.url);
const directory: import('./applicationBreeds.cts').Module = require('./applicationBreeds.cts');
// Compare with aliases as well, so e.g. "Maine Coon" cannot become a second entry.
const known = new Set([...directory.cat.flat(), ...directory.dog.flat()].map(key));
const storageKey = 'directory/breeds/v1';
export const path = '/admin/breeds';

type Entry = { id: string; name: string } & (
  { status: 'pending'; pet: Pet | null } | { status: 'approved'; pet: Pet } | { status: 'rejected' }
);
type Review = Handler & { profiles: Profiles; publish(): void };
const petType = (value: unknown): value is Pet => value === 'dog' || value === 'cat';
const eligible = (name: string) => breeds(name) === name && !/[.,]/u.test(name) && !known.has(key(name));

function read(profiles: Profiles) {
  const rows: Entry[] = profiles.get(storageKey)?.rows ?? [];
  return rows.filter(row => eligible(row.name));
}

// Only a new name is proposed. Customer records and moderation decisions
// are independent; saving again never reopens a rejected suggestion.
export function propose(profiles: Profiles, value: unknown, pet?: unknown, previous?: unknown) {
  const names = breeds(value);
  if (!names) return;
  const additions = names.split(', ').filter(eligible);
  if (!additions.length) return;
  const rows = read(profiles);
  const seen = new Set([...rows.map(row => key(row.name)), ...breeds(previous).split(', ').map(key)]);
  const fresh = additions.filter(name => !seen.has(key(name)));
  if (!fresh.length) return;
  for (const name of fresh) rows.push({ id: randomUUID(), name, status: 'pending', pet: petType(pet) ? pet : null });
  profiles.set(storageKey, { rows });
}

export function pending(profiles: Profiles) {
  return read(profiles).filter(row => row.status === 'pending');
}

// This is the only projection of the moderation queue allowed into the
// cacheable scripts. Never serialize the queue itself or any profile data.
export function published(profiles?: Profiles) {
  const pets = { cat: [...directory.cat], dog: [...directory.dog] };
  if (profiles) for (const row of read(profiles)) {
    if (row.status === 'approved' && petType(row.pet)) pets[row.pet].push([row.name]);
  }
  return pets;
}

export function handle({ session, profiles, post, b, publish, send, redirect }: Review) {
  if (session.role !== 'admin' || session.identity.role !== 'admin' || session.admin || session.identity.temporary)
    return send(403);
  const token = session.token;
  if (!post) {
    const { frame, reactScreen } = require('./view.cts').helpers;
    return send(200, frame('Новые породы', reactScreen('breedReview', { token, path, entries: pending(profiles) }),
      token, false, 'admin', undefined, 'account'));
  }
  if (b.token !== token) return send(403);
  if (!b.id || Object.keys(b).some(k => !['token', 'id', 'action', 'pet'].includes(k)) ||
      b.action !== 'approve' && b.action !== 'reject') return send(422);
  const rows = read(profiles);
  const index = rows.findIndex(row => row.id === b.id && row.status === 'pending');
  if (index === -1) return send(409, 'Предложение уже рассмотрено. Обновите список.', 'text/plain');
  const { id, name } = rows[index]!;
  if (b.action === 'approve') {
    if (!petType(b.pet)) return send(422);
    rows[index] = { id, name, status: 'approved', pet: b.pet };
  } else rows[index] = { id, name, status: 'rejected' };
  profiles.set(storageKey, { rows });
  if (b.action === 'approve') publish();
  return redirect(path);
}
