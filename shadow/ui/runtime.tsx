// One fingerprinted dependency bundle for all V2 pages. No user data or
// page controllers here. Screen-specific code is loaded separately.
import * as react from 'react';
import * as jsx from 'react/jsx-runtime';
import * as dom from 'react-dom';
import * as client from 'react-dom/client';
import { QueryClient, useQuery, useInfiniteQuery, useMutation } from '@tanstack/react-query';

// Share in-flight work in this document only. Never persist buyer or order data.
const pageQuery = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false,
      refetchOnReconnect: false, networkMode: 'always'
    },
    mutations: { retry: false, gcTime: 0, networkMode: 'always' }
  }
});
window.addEventListener('pagehide', () => pageQuery.clear());
// A browser history entry may predate a change of account or acting role.
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  if (location.pathname === '/cart') location.replace('/cart');
  else location.reload();
});

const runtime = Object.freeze({
  reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)'),
  react, jsx, dom, client, pageQuery, query: { QueryClient, useQuery, useInfiniteQuery, useMutation }
});
declare global {
  interface Window { LigaRuntime: typeof runtime }
}
window.LigaRuntime = runtime;
