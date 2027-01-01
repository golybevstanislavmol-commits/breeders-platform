import { hydrateRoot } from 'react-dom/client';
import { KennelFields } from './KennelNames';

for (const root of document.querySelectorAll<HTMLElement>('[data-kennel-names]')) {
  const input = root.querySelector('input');
  if (input?.name === 'name' || input?.name === 'kennel') {
    hydrateRoot(root, <KennelFields field={input.name} initial={input.defaultValue} />);
  }
}
