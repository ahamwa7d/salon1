# معمارية التخزين — Sheets وDrive وSupabase

هذا المستند يوضّح أين تُحفظ كل بيانات النظام بعد إعادة الهيكلة: **Google Sheets وGoogle Drive هما
مستودع السجلات والملفات الفعلي**، بينما **Supabase طبقة تنظيمية خفيفة** للتشغيل والصلاحيات
والمراجع فقط.

---

## 1. الأدوار

| الطبقة | ما تحتفظ به | ما لا تحتفظ به |
|---|---|---|
| **Google Sheets** (Relay مشترك عبر Apps Script) | أرشيف الحجوزات في تبويب `Bookings`، والمصروفات في تبويب `Expenses`. كل صف يُحدَّث بـ upsert حسب `invoice_no` أو معرّف المصروف. الجدول يُنشأ تلقائياً داخل حساب العميل ويُشارَك مع حساب Relay واحد. | كلمات المرور، مفاتيح API، أكواد الموظفات |
| **Google Drive** (نطاق `drive.file`) | الشعار وصور الواجهة والنسخ الاحتياطية داخل مجلد `Salon Branding — <اسم الصالون>`. | أي بايتات صورة داخل قاعدة البيانات |
| **Supabase** (PostgreSQL + RLS) | التراخيص، الإعدادات، الخدمات، الموظفات، الحجوزات والمصروفات التشغيلية، الأدوار/الصلاحيات، وجدول `storage_refs` الذي يحفظ معرّفات وروابط ملفات Drive/Sheets. | صور Base64، ملفات النسخ الاحتياطي نفسها، أي أسرار Google |

> الحجوزات والمصروفات تبقى في Supabase كنسخة تشغيلية خفيفة لازمة لفحص التعارض، الفواتير، التقارير
> الضريبية، وسياسات RLS. المرجع الدائم والأرشيف القابل للقراءة من المالك هو Google Sheets.

---

## 2. مسار كتابة الحجز

1. المتصفح ينشئ الحجز في Supabase (أو عبر RPC للموظفة).
2. **فوراً** يرسل المتصفح الصف إلى Relay المشترك (Apps Script) عبر `sendSheetRecord` باستخدام
   `Content-Type: text/plain` لتجنّب CORS preflight. الرابط يحمل توقيعاً خاصاً بالجدول
   `?sheet=<id>&sig=<HMAC-SHA256>` (بدون المفتاح الرئيسي)، والـ Relay يتحقق من التوقيع ثم يفتح
   جدول العميل بـ `SpreadsheetApp.openById()`.
3. في نفس الوقت يرسل trigger قاعدة البيانات `sync_appointment_sheet` الصف من الخادم عبر `pg_net`.
4. إذا فشل الإرسال من المتصفح (شبكة، انقطاع، مهلة) يُحفظ الصف في **outbox** داخل `localStorage`،
   ويظهر تنبيه «تم الحفظ وسيُعاد الإرسال تلقائياً». عند فتح الإدارة لاحقاً يُعاد إرسال كل ما في
   الـ outbox.
5. الـ Relay يستخدم `upsert` بمفتاح `invoice_no`، لذلك إعادة المحاولة لا تُنشئ صفاً مكرراً.

نفس المسار ينطبق على المصروفات، بمفتاح `id` وتبويب `Expenses`.

---

## 3. مسار حفظ الصور

1. المدير يرفع الصورة من **الإعدادات**.
2. التطبيق يطلب رمز Google (نطاق `drive.file`) وينشئ/يعيد استخدام مجلد `Salon Branding — <الصالون>`.
3. يرفع الملف إلى Drive ويجعله قابلاً للعرض عبر الرابط (`role: reader`, `type: anyone`).
4. Supabase يحفظ **الرابط فقط** في `settings` (مثل `logo_url`) ومعرّف الملف في
   `settings.logo_drive_id`، ويسجل المرجع في `storage_refs`.
5. قيد قاعدة البيانات `settings_no_base64_images` / `services_no_base64_images` يمنع أي قيمة تبدأ
   بـ `data:image/` من الدخول إلى الجداول.

---

## 4. النسخ الاحتياطي

- زر **نسخ احتياطي** ينشئ/يحدّث جدول Google باسم الصالون، بتبويب لكل جدول.
- إذا حُدّد `google_drive_folder_id` في الإعدادات يُنقل ملف النسخة إلى ذلك المجلد عبر Drive API.
- يُسجَّل مرجع الملف في `storage_refs` (`entity = 'sheet'`, `entity_key = 'backup'`).
- الاستعادة تتم عبر `admin_restore_backup(jsonb)` فقط، وهي ترفض أسرار الموظفات ومفاتيح API.

---

## 5. مراجع التخزين في Supabase

جدول `public.storage_refs`:

| العمود | المعنى |
|---|---|
| `entity` | نوع المورد: `drive_folder` / `drive_file` / `sheet` |
| `entity_key` | المفتاح داخل النوع، مثل `branding` أو `logo_url` أو `backup` |
| `external_id` | معرّف Drive/Sheets |
| `url` | رابط HTTPS للعرض أو الفتح |
| `metadata` | بيانات إضافية (اسم الملف، النوع، الحجم…) |

الكتابة تتم عبر `admin_save_storage_ref(...)`، والقراءة المباشرة ممنوعة على `anon` و`authenticated`.
الدالة تتحقق من `public.is_admin()` وترفض `data:` (Base64).

---

## 6. صحة المزامنة وإعادة المحاولة

- `admin_sheet_health()` يعيد عدد الصفوف الناجحة والفاشلة وقيد الإرسال خلال 30 يوماً، محسوباً مرة
  واحدة لكل سجل (آخر محاولة فقط)، مع وقت آخر نجاح.
- `admin_retry_failed_sheet(p_limit)` يعيد إرسال آخر صف فاشل لكل حجز/مصروف.
- `sheets_log` يحمل الآن `entity` و`record_id` لربط كل محاولة بسجلها بدقة.

---

## 7. تقليل استهلاك Supabase

- كل استعلامات الجداول تستخدم أعمدة صريحة (لا `select('*')`) و`.limit(...)`.
- `settings` يُقرأ بعمودين فقط (`setting_key`, `setting_value`) وبحد أقصى 500 صف.
- لا توجد اشتراكات Realtime دائمة ولا polling دوري؛ تحديث الحالة يحدث عند إجراء المستخدم.
- الإعدادات تحمّل صحة المزامنة مرة واحدة عند الدخول/الفتح، لا كل ثانية.

---

## 8. متطلبات الإعداد

1. نشر Relay المشترك **مرة واحدة**: اتباع [`relay/README.md`](../relay/README.md)، ثم وضع رابط
   `/exec` ومفتاح HMAC في متغيّرات n8n (`google_relay_url` و`google_relay_key`)، ووضع نفس المفتاح
   في **Script properties** داخل Apps Script باسم `RELAY_MASTER_KEY`، ووضع **بريد حساب الـ Relay
   فقط** في `GOOGLE_RELAY_EMAIL` داخل `install.html`. المفتاح لا يُنشر في أي ملف عام.
2. `install.html` ينشئ Google Sheet ومجلد Drive داخل حساب المديرة بضغطة Allow واحدة، ويشارك الجدول
   مع حساب الـ Relay، ويرسل معرّفات الملفات إلى n8n. يبني n8n قيمة `google_sheet_url` موقّعة
   (`?sheet=<id>&sig=<HMAC-SHA256>`) على الخادم ويحفظها مع `google_sheet_id` و`google_drive_folder_id`.
3. تفعيل Google Drive API وSheets API في Google Cloud، وإضافة أصل صفحة التثبيت إلى
   **Authorised JavaScript origins**، ونشر شاشة الموافقة إلى **Production**.
4. إدخال `GOOGLE_CLIENT_ID` في `config.js` (أو عبر متغيّر n8n `google_client_id`).
5. تطبيق `schema.sql` على مشروع الصالون لإنشاء `storage_refs` والدوال الجديدة.

> لا يُنشر Apps Script لكل عميل. الاستثناء الوحيد هو النسخة اليدوية الاحتياطية المذكورة في
> **الإعدادات → Google Sheets** لصالون واحد بدون المثبّت.

> أسرار OAuth تبقى في `config.js` وملفات البيئة خارج Git. لا يُرفع أي مفتاح سري إلى المستودع.
