import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useCatalogSearch } from './CatalogSearch';
import { useShopCity } from './ShopCity';

function ShopHeader({ root }: { root: HTMLElement }) {
  const [error, report] = useState('');
  const city = useShopCity(root);
  const close = useCatalogSearch(root, report);
  useLayoutEffect(() => { root.classList.add('dc-ready'); }, [root]);
  useLayoutEffect(() => {
    if (city) { report(''); close(); }
  }, [city, close]);
  return <>{error || city}</>;
}

// Outside the catalog keep normal GET navigation to product and search URLs.
const root = document.querySelector<HTMLElement>('.ll-shop-head');
if (root) {
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  status.className = 'shop-city-status wrap';
  (root.querySelector('.ll-head') ?? root).after(status);
  flushSync(() => createRoot(status).render(<ShopHeader root={root} />));
}
