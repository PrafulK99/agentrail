'use client';
import { createContext, useContext } from 'react';
import type { CurrentContextResponse } from '@agentrail/contracts';
export const OrganizationContext = createContext<CurrentContextResponse | null>(
  null,
);
export function useOrganization() {
  const context = useContext(OrganizationContext);
  if (!context) throw new Error('Organization context is required');
  return context;
}
