// The content security policy of the Pages build (a meta tag, see
// client/localBuild.ts) and of the Express server that serves the built
// client (a header, see server/src/security.ts). One string keeps them equal.
export const APP_CSP = "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self'; base-uri 'self'; form-action 'none'";
