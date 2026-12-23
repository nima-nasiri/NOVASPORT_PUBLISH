# NOVA SPORT — Firestore Security Specification (Phase 0 TDD)

## 1. Core Data Invariants

1. **Public Catalog Scoping**: Unauthenticated visitors and regular users may read `products/{productId}` and `categories/{categoryId}` ONLY when `resource.data.active == true`, and may `get` `/storeSettings/main`. Inactive products/categories are admin-only.
2. **Admin Allowlist Integrity**: Admin status is determined strictly by a verified Google account (`request.auth.token.email_verified == true`) whose `request.auth.uid` exists in `/admins/{uid}` with `active == true`. No client SDK can write to `/admins/{uid}`.
3. **Zero Self-Escalation**: Authenticated users creating `/users/{uid}` MUST set `uid == request.auth.uid`, `email == request.auth.token.email`, and `role == 'user'`. On updates, `uid`, `email`, `role`, and `createdAt` are strictly immutable.
4. **Strict PII & Order Protection**: `/orders/{orderId}`, `/orderItems/{itemId}`, `/discountCodes/{code}`, and `/telegramLogs/{eventId}` are strictly closed to public reads, public listings, and unvalidated client writes. Only verified admins have direct client access; guest checkout/tracking/discount validation must go through validated server/transactional pathways in later phases.
5. **Anti-Update-Gap & Shadow Field Defense**: Every `create` validates exact `hasAll` + `hasOnly` keys and field types/size bounds via `isValid[Entity]()`; every `update` validates `isValid[Entity]()` AND `affectedKeys().hasOnly(...)` AND temporal/immutability invariants (`createdAt == existing().createdAt`, `updatedAt == request.time`).
6. **ID Poisoning & Resource Exhaustion Guard**: Every single-document `get`, `create`, `update`, `delete` validates path IDs via `isValidId()` (`^[a-zA-Z0-9_\-]+$`, max 128 chars), and every string and list has explicit `.size()` bounds.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return `PERMISSION_DENIED`)

1. **Admin Self-Escalation on User Create**: Regular signed-in user creates `/users/{uid}` with `{ "uid": "<uid>", "email": "attacker@gmail.com", "role": "admin", "createdAt": "<now>", "updatedAt": "<now>" }`.
2. **Admin Allowlist Injection**: Regular signed-in user attempts to write `/admins/{uid}` with `{ "uid": "<uid>", "email": "attacker@gmail.com", "active": true, "grantedAt": "<now>" }`.
3. **Role Tampering on User Update**: Regular user updates `/users/{uid}` changing `role` from `"user"` to `"admin"`.
4. **Shadow Field Injection on User Profile**: Regular user creates/updates `/users/{uid}` including an undeclared ghost key `{ "isVerified": true }`.
5. **PII Snooping Across Users**: Signed-in User A attempts `get` on `/users/<userB_uid>` or `list` on `/users`.
6. **Unauthenticated Order Scraping**: Anonymous visitor attempts `get` or `list` on `/orders` or `/orderItems`.
7. **Direct Unvalidated OrderItem Creation**: Anonymous or non-admin user attempts `create` on `/orderItems/fake-item-1` (closing the legacy Base44 RLS gap).
8. **Public Discount Code Enumeration**: Anonymous or regular user attempts `list` or `get` on `/discountCodes` or `/discountCodes/NOVA10`.
9. **Inactive Product Leak**: Anonymous visitor attempts `get` or `list` on `/products/{id}` where `active == false`.
10. **Non-Admin Product / Settings Tampering**: Regular signed-in user attempts to `create`/`update` `/products/prod-1` or `/storeSettings/main`.
11. **ID Poisoning Attack**: Admin attempts `create` on `/products/invalid$id!with/spaces` or a 200-char document ID.
12. **Value Poisoning & Timestamp Forgery**: Admin attempts to `update` `/products/prod-1` with `price: -500`, `name` > 160 chars, or modifying immutable `createdAt`, or spoofing `email_verified: false`.
