import { QueryClient } from '@tanstack/react-query';

// Share in-flight work in this document only. Never persist buyer or order data.
export const query = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false,
      refetchOnReconnect: false, networkMode: 'always'
    },
    mutations: { retry: false, gcTime: 0, networkMode: 'always' }
  }
});
window.addEventListener('pagehide', () => query.clear());
// A browser history entry may predate a change of account or acting role.
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});
