import './kennelNamesClient';
import { hydrateRoot } from 'react-dom/client';
import { index, type Entry } from '../applicationRules.mts';
import { ApplicationPicker } from './ApplicationPicker';

// The response embeds only public directories. Queries and custom breeds
// stay in this tab until the application is submitted in its normal POST.
declare const applicationDirectory: { cities: Entry[] };

const city = document.querySelector<HTMLInputElement>('#application-city');
const root = city?.closest('[data-application-picker]');
if (city && root) {
  hydrateRoot(root, <ApplicationPicker name="city" initial={city.defaultValue} entries={index(applicationDirectory.cities)} />);
}
