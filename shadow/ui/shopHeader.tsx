import { useLayoutEffect, useState } from 'react';
import { mountCatalog, useCatalogSearch } from './CatalogSearch';
import { useShopCity } from './ShopCity';

function ShopHeader({ root }: { root: HTMLElement }) {
  const [error, report] = useState('');
  const city = useShopCity(root);
  const { close, suggestions } = useCatalogSearch(root, report);
  useLayoutEffect(() => { root.classList.add('dc-ready'); }, [root]);
  useLayoutEffect(() => {
    if (city) { report(''); close(); }
  }, [city, close]);
  return <>{error || city}{suggestions}</>;
}

// Outside the catalog keep normal GET navigation to product and search URLs.
mountCatalog(document.querySelector<HTMLElement>('.ll-shop-head'), ShopHeader);
