'use client';

import { createContext, useContext } from 'react';

export const ApiUrlContext = createContext('/api');

export function useApiUrl() {
  return useContext(ApiUrlContext);
}
