# ShopUs AI backend update

## Changes in this build
- Fixed the `show all products` / `all products` flow so it returns a paginated product list instead of asking for a filter.
- Product listing is role-scoped on the server:
  - Admin: all products.
  - Seller: only products whose `sellerId` matches the authenticated seller ID (string or MongoDB ObjectId).
  - Customer/guest: only products with positive stock and public availability.
- Connected admin inventory questions to a platform-wide inventory aggregation.
- Kept seller inventory scoped to the authenticated seller ID.
- Existing chat response shape, routes, and UI-facing product search fields are preserved.

## Install / run
1. Back up your existing backend folder.
2. Replace the backend files with this archive's `eco/` folder contents.
3. Keep your own `.env` file locally; it is intentionally NOT included in this archive.
4. Run `npm install` and then `npm start`.

## Important notes
- The existing `business_analytics` branch for admin still returns its original not-connected message. It needs a platform-wide order analytics implementation based on the exact order schema and payment/order status rules.
- Gmail sending and CSV/XLSX export are not included in this backend-only first pass; those should be added after confirming the frontend's existing action contract and configured Gmail provider.
- `npm test` could not run in this environment because dependencies are not installed here (`dotenv` and `mongodb` were unavailable). JavaScript syntax checks passed for the modified controller.
