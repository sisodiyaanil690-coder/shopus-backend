# Authentication deployment notes

## Session behavior

The backend issues a four-day JWT in the `shopus_session` HttpOnly cookie. The cookie
uses the same expiration timestamp as the JWT, is scoped to `/api`, and is `Secure`
when `NODE_ENV=production`. The browser never receives the JWT in a response body.
Login and session refresh return the authenticated user and a synchronizer CSRF token;
frontends keep that CSRF token in memory and send it as `X-CSRF-Token` for unsafe
requests. State-changing cookie-authenticated requests also require a trusted
`Origin` or `Referer`.

All frontend API clients must use credentialed requests. The shop and admin panels
clear old JavaScript-readable `token` and `role` cookies during migration and no
longer accept or send bearer tokens. Users must sign in again after deployment to
establish a new server-side session.

## Production environment

Set these values in the backend deployment environment; never put the JWT secret in
frontend build variables:

- `NODE_ENV=production`
- `JWT_SECRETKEY`: at least 32 cryptographically random bytes
- `CORS_ORIGINS`: comma-separated, exact HTTPS origins for every deployed frontend
- `AUTH_COOKIE_SAME_SITE`: `lax` when the frontend and API are same-site; `none` for
  genuinely cross-site deployments (which requires HTTPS); `strict` only if its
  navigation behavior is acceptable
- `AUTH_COOKIE_DOMAIN`: optional shared parent hostname only when both frontends need
  a domain-scoped cookie; leave unset for host-only cookies
- `TRUST_PROXY_HOPS`: set only when the hosting topology has a known, fixed number of
  trusted reverse-proxy hops; otherwise leave unset
- `JWT_ISSUER` and `JWT_AUDIENCE`: optional deployment-specific claim values

Production startup rejects a missing/weak JWT secret, missing explicit HTTPS CORS
origins, or an unspecified SameSite policy. The Express app rejects disallowed
request origins and only enables credentialed CORS for the configured allowlist.
The deployment must terminate HTTPS before serving the app; the application cannot
verify that external load balancers or DNS are configured correctly.

## JWT key rotation

1. Generate a new secret outside the repository and store it in the deployment
   secret manager.
2. Deploy the new `JWT_SECRETKEY` and temporarily set the old secret as
   `JWT_SECRETKEY_PREVIOUS`. New logins use the new key; existing server-backed
   sessions signed with the old key continue to validate.
3. Keep the previous key only for the maximum four-day session lifetime. Then remove
   `JWT_SECRETKEY_PREVIOUS` and deploy again.
4. If the old key may be compromised, do not preserve old sessions: omit the previous
   key and revoke existing rows in `AuthSessions` before redeploying so users must
   sign in again.

## Rate limits and unavailable flows

Login allows 10 failed attempts per IP per 15 minutes, signup allows 8 requests per
IP per hour, and password change allows 8 failed attempts per IP per 15 minutes.
There is no password-recovery endpoint in the current backend to rate-limit.

## Real MongoDB integration tests

The auth integration test only connects when both test variables are supplied. It
requires an explicitly named database beginning with `shopus_auth_test_`, and drops
only that database. Never point it at a development or production database.

Example in PowerShell:

```powershell
$env:MONGODB_TEST_URI = "mongodb://127.0.0.1:27017/shopus_auth_test_local"
$env:MONGODB_TEST_DB_NAME = "shopus_auth_test_local"
npm test
```

Without those values, the MongoDB integration test is reported as skipped; mocked
tests do not substitute for the real-database run.
