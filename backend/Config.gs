/**
 * Config.gs — build constants.
 *
 * Nothing secret belongs in this file. It is committed to a public repository.
 * Secrets (the auth signing key, any future API keys) live in
 * Script Properties and are created at runtime.
 *
 *   Apps Script editor -> Project Settings -> Script Properties
 */

/** Bumped whenever the API contract changes. The frontend logs a mismatch. */
var API_VERSION = '0.8.0';

/** Upload limits for invoices and supporting documents. */
var UPLOAD = {
  maxBytes: 10 * 1024 * 1024,   // 10 MB per file
  allowedMime: [
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp'
  ]
};

/** Caps that keep one request inside the Apps Script execution limit. */
var LIMITS = {
  maxLinesPerVendor:   200,   // items under one vendor in a single batch
  maxSectionsPerBatch:  25,   // vendors or customers in a single batch
  maxRowsPerWrite:    1000,   // rows written in one setValues call
  maxExportRows:     20000    // rows allowed in a single export
};
