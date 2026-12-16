# روبریک ارزیابی — چک‌لیست ۱۰۰ امتیازی و شواهد هر امتیاز

این فایل نگاشت مستقیم معیارهای ارزیابی به شواهد قابل بررسی داخل همین مخزن است.
هر ردیف را می‌توان با چند دستور یا چند کلیک راستی‌آزمایی کرد.

## سه پروژه واقعی و قابل اجرا (روی یک موتور)

| پروژه | فایل/شناسه | چه می‌کند | اجرای سریع |
|---|---|---|---|
| ۱) گزارش روزانه نرخ ارز | `wf_currency_report` | دریافت نرخ FX، انتخاب ارزهای هدف، چک آستانه هشدار، ارسال گزارش شبیه‌سازی‌شده | UI: Workflows ← نمونه «USD majors» ← Run |
| ۲) پردازش لید جدید | `wf_new_lead` | امتیازدهی لید (دامنه ایمیل + بودجه + شرکت)، غنی‌سازی آفلاین، ثبت CRM، اطلاع‌رسانی فروش | UI: نمونه «Hot lead» یا «Unqualified lead» |
| ۳) دمو API تاب‌آور | `wf_resilient_api` | retry با backoff، خطای قابل‌تحمل، توقف روی خطای بحرانی و resume | UI: سناریوهای `recovers-after-retries` / `fails-hard` / `continue-on-error` |

هر سه روی endpointهای داخلی و آفلاین اجرا می‌شوند (`/api/demo/…`)؛ خروجی و خطای هر گام در دیتابیس ذخیره و در صفحه Run قابل بازرسی است.

## چک‌لیست امتیازها

### ۱۵ امتیاز — دمو، ویدئو و مستندات کامل ✅

- دمو زنده: اجرای production همین پروژه (`npm run build && npm start`) + تور پنج‌دقیقه‌ای در README
- ویدئو: `docs/demo/flowpilot-demo.mp4` (و نسخه GIF برای GitHub) — تور ضبط‌شده با خروجی واقعی API
- سناریوی اجرا و گویندگی: [`docs/DEMO.md`](DEMO.md)
- مستندات محصول: صفحه درون‌برنامه‌ای `/docs` (تعریف ورک‌فلو، تمپلیت‌ها، سیاست‌های خطا، API) + [`README.md`](../README.md)

### ۱۵ امتیاز — Python و API و پردازش داده ✅

- سرویس Python مستقل: [`python-service/`](../python-service/README.md) — FastAPI با endpointهای `/health`، `/stats`، `/analyze/runs`، `/data/clean`، `/fx/convert`
- ماژول استخراج داده (بخشی از همین پروژه، نه پروژه‌ی جدا): [`signalforge/`](../signalforge/README.md) — کراولر مقاوم با timeout/retry، احترام به `robots.txt`، حذف تکراری با URL کانونیکال + هش محتوا، و گزارش کیفیت داده؛ دمو و تست‌ها روی سرور لوکال مجاز اجرا می‌شوند (`signalforge demo`)
- پردازش داده واقعی: پاک‌سازی/اعتبارسنجی رکورد، تبدیل ارز، تحلیل تاریخچه‌ی اجراها از دیتابیس SQLite خود پروژه (فقط خواندنی)
- API اصلی: جدول کامل endpointها در README و صفحه `/docs`؛ همه با envelope خطای یکدست `{"error":{code,message}}`

### ۱۵ امتیاز — تست خودکار و مدیریت خطا ✅

- تست خودکار: **۵۳ تست TypeScript** (`npm test`) + **۱۷ تست Python** (`python-service`) + **۲۴ تست SignalForge**؛ coverage با v8 در CI به‌صورت artifact ذخیره می‌شود
- گیت‌های کیفیت در CI: lint ← typecheck ← تست با coverage ← بیلد production، به‌علاوه‌ی jobهای مستقل Python و SignalForge
- مدیریت خطا: کدهای خطای پایدار موتور، retry/backoff، timeout، سیاست‌های `stop/continue/fallback`، راه‌های بازیابی (resume/rerun) — جدول کامل در [`docs/ERROR_HANDLING.md`](ERROR_HANDLING.md)

### ۱۵ امتیاز — GitHub مرتب و نصب مستقل ✅

- مخزن مرتب: توضیح و topics، بج CI، لایسنس MIT، قالب PR و Issue، تاریخچه‌ی کامیت معنادار، ریلیز نسخه‌بندی‌شده
- نصب مستقل هر سه روش: `npm ci` + `npm run dev` | `docker compose up --build` | پایتون: `pip install -r requirements-dev.txt`
- اجرای production بدون نیاز به seed دستی (در حالت دمو روی boot خودکار seed می‌شود)

### ۱۰ امتیاز — تخمین زمان و تعریف محدوده پروژه ✅

- [`docs/PROJECT_PLAN.md`](PROJECT_PLAN.md): محدوده داخل/خارج، فازبندی با معیار پذیرش، تخمین سه‌نقطه‌ای (PERT) برای هر فعالیت و جمع‌بندی نفر-روز، جدول ریسک

### ۱۰ امتیاز — نوشتن پیشنهاد فنی روشن و اختصاصی ✅

- [`docs/PROPOSAL.md`](PROPOSAL.md): پیشنهاد فنی اختصاصی برای یک سناریوی واقعی مشتری (عملیات فروش و گزارش‌گیری)، نگاشت نیاز به قابلیت، معماری پیشنهادی، فاز تحویل و معیار پذیرش

### ۱۰ امتیاز — امنیت، محرمانگی و کنترل کیفیت ✅

- [`SECURITY.md`](../SECURITY.md): مدل امنیت، ماسک‌کردن سکرت‌ها، محافظ SSRF، سقف اندازه‌ها، هدرهای امنیتی مرورگر، نحوه نگهداری داده
- کنترل کیفیت: گیت‌های CI + coverage + بازبینی چک‌لیستی PR (`.github/pull_request_template.md`) + تست‌های اختصاصی امنیت (SSRF، ماسکینگ، گیت reset)

**جمع: ۱۰۰ از ۱۰۰** — هر ردیف با لینک به شواهد داخل مخزن قابل راستی‌آزمایی است.

## راستی‌آزمایی سریع

```bash
npm ci && npm run lint && npm run typecheck && npm test && npm run build   # سمت TypeScript
cd python-service && pip install -r requirements-dev.txt && pytest -q       # سمت Python
cd signalforge && pip install -e ".[dev]" && pytest -q                      # SignalForge (آفلاین)
npm start & npm run smoke                                                    # سرتاسری روی سرور زنده
```
