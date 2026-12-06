/**
 * Same-environment replacement for the app's cross-environment config module.
 * Copy this file to shims/<same file name as the original>.ts, export EXACTLY
 * the same names as the original module, and register it in FILE_REDIRECTS in
 * vite.webresource.config.ts.
 *
 * Inside a web resource the "target" environment is the one hosting the page,
 * so any organization URL becomes the current origin.
 */
export const TARGET_ORGANIZATION_URL = window.location.origin;
