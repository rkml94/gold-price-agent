import 'dotenv/config';
import telegram = require('./notifiers/telegram');
import email = require('./notifiers/email');

async function main() {
  // 1. Tes Telegram
  await telegram.sendTelegram(
    '🔔 *Tes Gold Price Agent*\n\nAntam (dummy): Rp 1.550.000/gr\nPerubahan: +Rp 10.000 📈'
  );
  console.log('✅ Telegram terkirim!');

  // 2. Tes Email Rekap Mingguan
  await email.sendWeeklyEmail(
    '[Tes] Rekap Mingguan Harga Emas',
    `
      <h2>Rekap Harga Emas (Dummy)</h2>
      <p>Antam minggu ini naik <strong>Rp 25.000/gr</strong>.</p>
      <p>Harga dunia (XAU/USD): $2,650</p>
    `
  );
  console.log('✅ Email terkirim!');
}

main().catch(console.error);