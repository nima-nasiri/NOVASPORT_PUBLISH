# مستندات راه‌اندازی Firebase — فروشگاه NOVA SPORT

این مستند ساختار زیرساخت مستقل Firebase ایجادشده در فاز دوم مهاجرت را ثبت می‌کند.

## ۱. مشخصات پروژه Firebase

- **شناسه پروژه (`projectId`):** `vibrant-abbey-41w5c`
- **شناسه دیتابیس Firestore (`firestoreDatabaseId`):** `ai-studio-novasportstore-225c8eaf-d315-4482-a89c-406c252ccefb`
- **موقعیت جغرافیایی دیتابیس (`firestore_region`):** `me-central1` (دوحه — اولویت اول مالک)
- **دامنه احراز هویت (`authDomain`):** `vibrant-abbey-41w5c.firebaseapp.com`
- **پلن:** سهمیه رایگان Google AI Studio / Firebase Starter (بدون اتصال کارت بانکی و بدون ارتقا به Blaze)
- **فایل پیکربندی رسمی:** `firebase-applet-config.json` (تولیدشده توسط سیستم AI Studio)
- **ذخیره‌سازی تصاویر:** Firebase Storage فعال **نشده** است؛ رابط مستقل `src/services/mediaStorage.js` برای اتصال به Cloudinary (پلن رایگان) در مراحل بعد آماده شده است.

## ۲. ساختار کلکشن‌های Cloud Firestore

مطابق `firebase-blueprint.json`:

- `products/{productId}` — محصولات فروشگاه (خواندن عمومی فقط برای `active == true`، نوشتن فقط مدیر)
- `categories/{categoryId}` — دسته‌بندی‌ها (خواندن عمومی فقط برای `active == true`، نوشتن فقط مدیر)
- `orders/{orderId}` — سفارش‌ها و اطلاعات شخصی مشتریان (دسترسی مستقیم کاملاً محدود به مدیر)
- `orderItems/{itemId}` — اقلام سفارش با شرط وجود اتمی سفارش والد (`existsAfter`) (کاملاً محدود به مدیر)
- `discountCodes/{code}` — کدهای تخفیف (بدون دسترسی عمومی به فهرست یا سند)
- `storeSettings/main` — تنظیمات فروشگاه (فقط `get` عمومی روی سند `main`، نوشتن فقط مدیر)
- `users/{uid}` — پروفایل کاربران (هر کاربر فقط سند خود را می‌بیند؛ نقش `role` غیرقابل‌تغییر توسط کاربر عادی است)
- `admins/{uid}` — فهرست مجاز مدیران (نوشتن از سمت کلاینت به‌طور کامل مسدود است: `allow create, update, delete: if false`)
- `telegramLogs/{eventId}` — سوابق ارسال تلگرام (کاملاً محدود به مدیر)
- `test/connection` — مسیر بررسی اتصال اولیه (`getDocFromServer`)

## ۳. نحوه اعطای دسترسی امن مدیر به مالک فروشگاه

هیچ کاربری صرفاً با ورود از طریق Google مدیر نمی‌شود. برای اعطای دسترسی به حساب مالک:

1. مالک یک‌بار از طریق Google Sign-In وارد می‌شود تا `uid` حساب او در Firebase Authentication ایجاد شود.
2. از طریق **Firebase Console → Firestore Database** (با انتخاب دیتابیس `ai-studio-novasportstore-225c8eaf-d315-4482-a89c-406c252ccefb`)، در کلکشن `admins` سندی با شناسه برابر `uid` مالک و فیلدهای زیر ایجاد می‌شود:
   - `uid`: شناسه کاربر (String)
   - `email`: ایمیل تأییدشده گوگل مالک (String)
   - `active`: `true` (Boolean)
   - `grantedAt`: زمان فعلی (Timestamp)
3. تا پیش از ایجاد این سند، پنل مدیریت برای همه کاربران بسته است.

## ۴. محدودیت‌های Starter Tier و راهکار معماری مراحل بعد

- در پروژه‌های Starter میزبانی‌شده توسط Google AI Studio، اجرای **Firebase Admin SDK** سمت سرور برای خواندن/نوشتن Firestore (نیازمند IAM) ممکن نیست.
- بنابراین:
  - عملیات خواندن کاتالوگ، مدیریت پنل و احراز هویت از طریق **Firebase Client SDK + Firestore Security Rules** انجام می‌شود.
  - عملیات دارای Secret (ارسال تلگرام، بررسی `ADMIN_PANEL_PASSCODE`، امضای آپلود Cloudinary و در صورت نیاز بررسی توکن گوگل با `verifyIdToken`) در سرور سبک **Node.js (Express)** انجام می‌شود.
  - برای **ثبت سفارش مهمان با کسر اتمی موجودی** و **پیگیری سفارش بدون افشای PII** در فاز بعد، لازم است درباره یکی از دو مسیر تصمیم‌گیری شود:
    1. اجرای تراکنش کنترل‌شده با قوانین دقیق Firestore (کلکشن جداگانه برای پیگیری هش‌شده + محدودیت دقیق) یا
    2. اتصال Service Account در پروژه شخصی Firebase مالک روی سرور Express تا کل تراکنش سفارش، تخفیف و موجودی ۱۰۰٪ سمت سرور انجام شود.
