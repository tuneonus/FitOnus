import { BRAND } from './brand';
/** Official legal and support pages, from the shared brand configuration (brand/brand.json). */
export const LEGAL_URLS = {
  privacy: BRAND.urls.privacy,
  terms: BRAND.urls.terms,
  support: BRAND.urls.support,
  deleteAccount: BRAND.urls.deleteAccount,
  appWebsite: BRAND.urls.website,
} as const;

