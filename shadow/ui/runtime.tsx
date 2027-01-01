// One fingerprinted dependency bundle for all V2 pages. No user data or
// page controllers here. Screen-specific code is loaded separately.
import * as react from 'react';
import * as jsx from 'react/jsx-runtime';
import * as dom from 'react-dom';
import * as client from 'react-dom/client';
import { QueryClient, useQuery, useInfiniteQuery, useMutation } from '@tanstack/react-query';

Object.assign(window, {
  LigaRuntime: Object.freeze({ react, jsx, dom, client, query: { QueryClient, useQuery, useInfiniteQuery, useMutation } })
});
