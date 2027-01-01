import './kennelNamesClient';
import { hydrateRoot } from 'react-dom/client';
import { index, type Entry, type Pet } from '../applicationRules.mts';
import { ApplicationPicker } from './ApplicationPicker';

// The response embeds only public directories. Queries and custom breeds
// stay in this tab until the application is submitted in its normal POST.
declare const applicationDirectory: { cities: Entry[]; pets: Record<Pet, Entry[]> };

for (const root of document.querySelectorAll<HTMLElement>('.cab-application [data-application-picker]')) {
  const input = root.querySelector('input');
  if (!input?.form || (input.name !== 'city' && input.name !== 'breeds')) continue;
  const { cities, pets } = applicationDirectory;
  const entries = input.name === 'city' ? index(cities) : [...index(pets.cat, 'cat'), ...index(pets.dog, 'dog')];
  hydrateRoot(root, <ApplicationPicker name={input.name} initial={input.defaultValue} entries={entries} />);
}
