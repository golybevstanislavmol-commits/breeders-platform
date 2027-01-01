import { hydrateRoot } from 'react-dom/client';
import { index, type Entry, type Pet } from '../applicationRules.mts';
import { KennelFields } from './KennelNames';

declare const applicationDirectory: { pets: Record<Pet, Entry[]> };

for (const root of document.querySelectorAll<HTMLElement>('[data-kennel-names]')) {
  const field = root.dataset.kennelNames;
  if (field !== 'name' && field !== 'kennel' && field !== 'owner') continue;
  const initial = [...root.querySelectorAll('.ll-kennel')].map(row => ({
    name: row.querySelector<HTMLInputElement>('.ll-name-row input')?.defaultValue ?? '',
    breeds: row.querySelector<HTMLInputElement>('.cab-picker input')!.defaultValue
  }));
  const { pets } = applicationDirectory;
  const entries = [...index(pets.cat, 'cat'), ...index(pets.dog, 'dog')];
  hydrateRoot(root, <KennelFields field={field} initial={initial} entries={entries} />);
}
