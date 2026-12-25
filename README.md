# Profits Dashboard

לוח בקרה לרווחי פרויקטים. האתר סטטי (GitHub Pages), והנתונים, ההתחברות וההרשאות ב-Supabase.

- `web/` – האתר עצמו (HTML/CSS/JS, בלי שלב build)
- `supabase/schema.sql` – מבנה ה-DB, תפקידים וחוקי הרשאה (RLS)
- `supabase/002_work_days_quotes_keepalive.sql` – ימי עבודה, שדות הצעת מחיר ואחסון PDF, ופינג עם שאילתות SELECT
- `web/quote-parser.js` – קריאת הצעת מחיר PDF (פורמט morning) בדפדפן, בלי AI
- `.github/workflows/deploy-pages.yml` – פרסום `web/` ל-GitHub Pages בכל push
- `.github/workflows/keep-supabase-alive.yml` – שאילתות SELECT פעמיים ביום כדי שהפרויקט החינמי לא יושהה, ו-commit חודשי כדי ש-GitHub לא יכבה את התזמון

`web/config.js` לא נשמר בריפו. בזמן הפרסום הוא נכתב מתוך ה-Secrets של הריפו: `SUPABASE_URL` ו-`SUPABASE_PUBLISHABLE_KEY`. ההגנה על הנתונים נעשית ב-DB.
