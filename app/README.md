# Marketpluse darslik: kirish nazorati

Cloudflare Worker (bepul tarif). Kalit -> so'rov -> admin ruxsati -> darslar.

1. Cloudflare: Workers & Pages -> Create application -> GitHub -> `mpkurs` -> Save and Deploy.
2. Worker -> Settings -> Variables and Secrets -> Add: turi Secret, nomi `BOT_TOKEN`, qiymati BotFather bergan token.
3. Worker manzilini bir marta brauzerda oching: bot avtomatik ulanadi.
4. Botda /start -> Darslik -> Boshqaruv -> Sozlama: eski kodlarni yozib darslarni ulang.

Admin: `wrangler.jsonc` dagi `ADMIN_USERNAME`. Birinchi kirishda Telegram ID si doimiy bog'lanadi.
Yangi video: faylni `video/` ga, yozuvini `app/public/index.html` dagi `VIDS` ga qo'shing (nomi fx-, st- yoki cr- bilan boshlanadi).
