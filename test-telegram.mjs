const token = process.env.TELEGRAM_BOT_TOKEN;
const chatId = process.env.TELEGRAM_CHAT_ID;

if (!token || !chatId) {
  console.error('❌ TELEGRAM_BOT_TOKEN atau TELEGRAM_CHAT_ID kosong.');
  process.exit(1);
}

const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    chat_id: chatId,
    text: '🔔 *Tes Gold Price Agent*\n\nBerhasil terkirim tanpa TS/dotenv!',
    parse_mode: 'Markdown',
  }),
});

const data = await res.json();
console.log(data);