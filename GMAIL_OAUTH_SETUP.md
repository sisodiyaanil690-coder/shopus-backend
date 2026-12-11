# ShopUs Gmail report setup

## Google Cloud setup
1. Create/select a Google Cloud project.
2. Enable **Gmail API**.
3. Configure OAuth consent screen and add the app users as test users while in Testing.
4. Create OAuth Client ID → Web application.
5. Add this Authorized redirect URI exactly: `http://localhost:8000/api/ai/gmail/callback` (use your deployed API URL in production).
6. Put the client ID and secret in the backend `.env`; never put the client secret in React.

## Backend `.env` additions
```env
GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-client-secret
GOOGLE_REDIRECT_URI=http://localhost:8000/api/ai/gmail/callback
ADMIN_FRONTEND_URL=http://localhost:3001
```

The Google authorization asks for `gmail.send`, `openid`, and `email` scopes. Only an authenticated administrator can connect, inspect, disconnect, or send reports through Gmail. Configure `ADMIN_FRONTEND_URL` to the Admin Panel origin in production. Refresh tokens remain in the existing `GoogleGmailTokens` records and are not returned by the API; production deployments should encrypt these tokens at rest and use HTTPS.

## Report behavior
- The Admin Panel's Email Reports page can send live order or product CSV reports to a selected recipient.
- `POST /api/ai/gmail/send-report` is restricted to administrators; order and product reports include all records needed for administration.
- Optional `to`, `subject`, and `message` fields are validated. If `to` is omitted, the report is sent to the connected administrator account.
- Customer-facing AI chat retains downloads of the customer's own order exports but no longer exposes Gmail connection or sending controls.

OAuth test users must grant access themselves. Gmail API quota/Google verification policies apply.
