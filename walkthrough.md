# Security Summary

A full pre-launch security, reliability, and QA audit (Phase 2) was completed for **NOVA SPORT** against the live codebase while preserving all business rules (existing Telegram bot, confirmed manual bank payment before dispatch, no COD, Post/Tipax paid by customer, 24h shipping handover after confirmed payment) and Firebase Database ID `ai-studio-novasportstore-225c8eaf-d315-4482-a89c-406c252ccefb`.

## Phase 2 Critical & High Issues Fixed
1. **Atomic Discount Code Usage Increment & Limit Enforcement** (`src/services/orderTransactions.js`, `server/orderWorkflow.ts`):
   - Client SDK `approveOrderRequestTx` previously updated `variants`, `products`, `orders`, and `orderTrackers` without reading or incrementing `discountCodes/{code}.usageCount`, allowing single-use or limited discount codes to be reused indefinitely when approved from the admin panel.
   - Added `discountCodes/{code}` read, `usageLimit` check, atomic `usageCount + 1` / `lastOrderId` update, and matching rules payload validator (`kind: 'discount'`) in `approveOrderRequestTx`.
   - Enforced `usageLimit` check in server-side `executeApproveOrderRequest` (`409 discount_limit_reached`) before writing.
2. **Fail-Closed Media Reference Check on Deletion** (`server.ts`):
   - `POST /api/media/delete` previously deleted any valid `publicId` from R2 or Cloudinary without checking whether products, categories, or `storeSettings/main` still referenced it.
   - Added fail-closed reference verification scanning decoded `products`, `categories`, and `storeSettings/main` documents before deletion; returns `{ ok: true, skipped: true, reason: 'still_referenced' }` when still in use, and `503` if Firestore verification cannot complete.
3. **Zero-Price Product Order Guard** (`server.ts`):
   - `handleGuestOrderRequest` previously clamped `basePrice` with `Math.max(0, ...)` without rejecting `unitPrice <= 0`. Added `409 invalid_product_price` rejection so misconfigured zero-price products cannot be ordered.
4. **Checkout Validation Parity (Phone & Address)** (`src/lib/currency.js`, `src/components/CartDrawer.jsx`, `src/components/OrderDrawer.jsx`):
   - Added shared `validateCheckoutPhone` (≥10 digits after Persian/Arabic digit normalization) and `validateCheckoutAddress` (≥5 characters) matching server rules, with inline Persian feedback and submit guards.
5. **Shipping Cost Operational Consistency** (`src/components/InvoiceDocument.jsx`):
   - Replaced misleading `'پس از تأیید / رایگان'` fallback when `shippingCost === 0` with `'بر عهده مشتری (پس از تأیید)'` to match Post/Tipax customer-paid shipping rules.
6. **CSS Injection Hardening on Chart Style Helper** (`src/components/ui/chart.jsx`):
   - Sanitized dynamic `id`, CSS variable keys, and color values inside `ChartStyle` (`dangerouslySetInnerHTML`) using strict allowlist regexes.
7. **Telegram Group/Supergroup Admin Callback Fix** (`server/telegram.ts`, `server.ts`):
   - `tgCall` previously dropped `data.result`, causing `tgGetChatMember` to always see `undefined` and return `isAdmin: false` for group/supergroup admins clicking inline callback buttons. Preserved `result` in `tgCall` and added optional chaining on `cbFrom` in `server.ts`.
8. **Unused Vulnerable Dependency Cleanup** (`package.json`):
   - Removed unused `react-quill` (`quill@1.3.7`, 0 imports in the codebase).

## Safeguards Confirmed
- **Orders & Inventory**: Atomic transactions, `currentDocument` / `runTransaction` concurrency safety, unpaid-order shipping block, double-approval guard, idempotency on `orders/{orderId}`, reservation expiration handling.
- **Products & Sizes**: `SizeFinder.jsx`, `sizeEngine.js`, `ProductDetail.jsx`, and `cartSync.js` never override `stock === 0` or inactive variants.
- **Pricing & Postal Code**: Integer Toman parsing without hidden Toman/Rial conversion; exact 10-digit Iran postal code enforcement client- and server-side.
- **Auth & Firestore Rules**: `firestore.rules` default-deny (`allow read, write: if false`), no wildcard admin writes, `/admins/{uid}` immutable from clients, `/orderTrackers` non-listable, strict manual bank-credit verification gate on `paid`.
- **Telegram**: Webhook secret checked with `timingSafeCompareStrings`, `telegramUpdates` deduplication, admin callback redirect to authenticated one-time panel links (`dbMutated: false`), zero secrets leaked to frontend.
- **Product Deletion & Admin Policy**: `server/productDelete.ts` soft-deletes products referenced in `orderItems` and preserves shared media; `server/adminsPolicy.ts` blocks self-deactivation and last active admin deactivation.

## Remaining Limitations / Owner Actions
- **Starter Tier IAM Limitation**: Server cannot look up Firebase Auth users by email or mutate `/admins/{uid}` via Admin SDK; adding/removing admins requires Firebase Console on Starter Tier.
- **Firebase Emulator Unavailable**: Java/Firestore Emulator is unavailable in this container; rules were validated via `npx eslint firestore.rules`, static invariants, and unit-level payload mirror checks.
- **Dependency Audit Notes**: Unused `react-quill` (`quill@1.3.7`) has been removed from `package.json`. Remaining audit notes (`zod@3.25.76` with 0 direct imports and `react-router@6.30.6` client-only SPA routing) can be upgraded separately after launch.
- **Live Hosting Publish**: Use the AI Studio **Publish** action to roll out the updated application bundle; `firestore.rules` did not require modifications in Phase 2 (already deployed in Phase 1).

---

## PoC Verification

### 1. Automated Tests & Static Checks — PASS
- `npx tsx --test tests/paymentProof.test.ts tests/prelaunchAudit.test.ts`: **22/22 passed** (14 Phase 1 payment proof tests + 8 Phase 2 pre-launch audit tests, including `tgGetChatMember` regression test).
  - Verified `approveOrderRequestTx` decrements variant/product stock atomically AND increments `discountCodes/{code}.usageCount` & sets `lastOrderId`.
  - Verified double-approval and exhausted `usageLimit` discount code approvals abort cleanly without touching inventory.
  - Verified `validateApproveWritesAgainstRules` rejects disallowed fields on `discountCodes`.
  - Verified `sizeEngine.js` never recommends `stock === 0` or inactive variants.
  - Verified `cartSync.js` blocks `maxStock === 0`, clamps quantities, and reconciles price/stock.
  - Verified `currency.js` Toman parsing, 10-digit postal code, phone ≥10 digits, address ≥5 chars.
  - Verified `server/productDelete.ts` soft-deletes referenced products and preserves shared media.
  - Verified `server/adminsPolicy.ts` blocks self-deactivation and last active admin deactivation.
  - Verified `tgGetChatMember` returns accurate `isAdmin` for `administrator`, `creator`, `member`, and propagates Telegram errors.
  - Verified static invariants in `firestore.rules` and `server.ts`.
- `npx tsc --noEmit --strictNullChecks ... server.ts server/orderWorkflow.ts server/telegram.ts`: exited 0.
- `npm run typecheck`: exited 0.
- `npx eslint firestore.rules`: exited 0.
- Vite production build (`compile_applet`) and ESLint (`lint_applet`): passed cleanly.
