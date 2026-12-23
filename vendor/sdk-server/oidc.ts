/**
 * Recommendations for "Continue with Herewide" sign-in. Documentation only: this
 * package deliberately implements NO OpenID Connect protocol code. Use a
 * maintained, standards-conformant library (for Node.js, `openid-client`) and
 * configure it as below. Guide: https://herewide.com/developers/sign-in.
 */
export const oidcRecommendations = {
  library: 'Use a maintained OpenID Connect relying-party library such as openid-client. Do not hand-roll token or ID token validation.',
  discovery: 'Configure the issuer URL and let the library read /.well-known/openid-configuration. Do not hard-code endpoints or keys.',
  flow: 'authorization_code',
  responseType: 'code',
  pkce: { required: true, method: 'S256' },
  state: 'Generate a fresh random state per attempt, keep it server-side bound to the browser session that started it, single use, short-lived.',
  nonce: 'Generate a fresh random nonce per attempt and check it in the ID token.',
  redirectUris: 'Register exact redirect URIs (scheme, host, port and path). No wildcards, no open redirects on the callback.',
  scopes: ['openid'],
  scopesNote: 'Request only what you use. Add profile and email only if you need them; there are no refresh tokens unless you ask for offline access.',
  idTokenValidation: ['iss equals the discovered issuer', 'aud contains your client_id', 'nonce equals the one you sent', 'exp is in the future (small clock skew only)', 'iat is recent', 'signature verified against the issuer JWKS'],
  accountKey: 'Key local accounts by (issuer, sub). sub is pairwise: it differs per relying party and is the ONLY stable identifier.',
  neverMatchByEmail: 'Never find, merge or link an account by email address, even a verified one. If the email belongs to an existing local account, ask the person to sign in locally and link from settings.',
  linking: 'Link only from an authenticated local session, after fresh proof (prompt=login, max_age=0, then check auth_time).',
  session: 'Create your own server-side session after the callback, rotate the session id, keep tokens server-side, and give the browser only an opaque HttpOnly, Secure, SameSite=Lax cookie.',
  tokens: 'Use the access token for UserInfo only if needed and discard it. Keep the ID token server-side for id_token_hint at logout.',
  logout: 'End the local session first, then optionally RP-initiated logout with id_token_hint and a registered post_logout_redirect_uri. Support back-channel logout and validate logout tokens with the library.',
  clientAuthentication: 'Keep the client secret server-side only, rotate it with overlap, never ship it to a browser or mobile app.',
} as const;

export type OidcRecommendations = typeof oidcRecommendations;
