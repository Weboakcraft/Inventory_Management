/**
 * config.js — the only file that changes between deployments.
 *
 * Paste the Apps Script Web App URL below after deploying backend/.
 * It must end in /exec.
 *
 * Nothing secret goes in this file. It is served to every browser that opens
 * the site. The URL alone grants no access: the backend checks a signed
 * session token on every request.
 */

export const CONFIG = {
  /** Apps Script Web App URL, ending in /exec. */
  API_URL: 'https://script.google.com/macros/s/AKfycby23-S-OtisQWA5j_C5Ts76hfuRIJEADFEaGz7kPajUSjTYJQCL5PA6WIYPbkVExgny/exec',

  /** Shown before the backend replies with the real company name. */
  APP_NAME: 'Inventory Management',
  COMPANY_NAME: 'Oakcraft Furniture',

  /** API contract this build expects. A mismatch is logged, not hidden. */
  API_VERSION: '0.2.0',

  /** How long a request may run before it is abandoned. */
  REQUEST_TIMEOUT_MS: 45000,

  /** Retries for failures that are worth retrying, with backoff. */
  RETRY: { attempts: 3, baseDelayMs: 700 },

  /** localStorage keys. */
  STORAGE: {
    token: 'oc_ims_token',
    theme: 'oc_ims_theme',
    sidebar: 'oc_ims_sidebar',
    drafts: 'oc_ims_drafts'
  }
};

/** True when the backend URL has not been filled in yet. */
export function isConfigured() {
  return typeof CONFIG.API_URL === 'string' && CONFIG.API_URL.indexOf('https://') === 0;
}
