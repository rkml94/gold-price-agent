import fs from 'node:fs';
import path from 'node:path';

const DATA_FILE = path.resolve('data/history.json');
const PANDAI_EMAS_URL = 'https://pandaiemas.id/beli-emas';

const TARGET_WEIGHTS = [1, 5, 10];

// Otomatis ambil 3 tahun terakhir (contoh di 2026: [2026, 2025, 2024])
const CURRENT_YEAR = new Date().getFullYear();
const TARGET_YEARS = [CURRENT_YEAR, CURRENT_YEAR - 1, CURRENT_YEAR - 2];

async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  if (!token || !chatId) {
    throw new Error('TELEGRAM_BOT_TOKEN atau TELEGRAM_CHAT_ID belum di-set.');
  }

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'Markdown',
    }),
  });

  if (!res.ok) {
    throw new Error(`Telegram error: ${await res.text()}`);
  }
}

async function fetchWorldGold() {
  const goldRes = await fetch('https://api.gold-api.com/price/XAU');
  if (!goldRes.ok) throw new Error(`Gold API error: ${goldRes.status}`);
  const goldData = await goldRes.json();

  const fxRes = await fetch('https://open.er-api.com/v6/latest/USD');
  if (!fxRes.ok) throw new Error(`FX API error: ${fxRes.status}`);
  const fxData = await fxRes.json();

  const xauUsd = goldData.price;
  const usdIdr = fxData.rates.IDR;
  const idrPerGram = Math.round((xauUsd * usdIdr) / 31.1034768);

  return { xauUsd, usdIdr, idrPerGram };
}

function parseRupiah(str) {
  if (!str) return null;
  const digits = str.replace(/[^\d]/g, '');
  const val = Number(digits);
  return val > 0 ? val : null;
}

function extractBrandPricesByYear(plainText, labelPatterns, weightGram) {
  const result = {};

  for (const brandPattern of labelPatterns) {
    // 1. Cari yang ada keterangan tahun (format: "ANTAM 1 gram 2026 ... Rp 2.xxx.xxx"
    //    atau "ANTAM 1 gram (2026) ... Rp 2.xxx.xxx" atau "ANTAM 2026 1 gram ... Rp 2.xxx.xxx")
    for (const year of TARGET_YEARS) {
      if (result[year]) continue;

      const patterns = [
        new RegExp(
          `${brandPattern}[\\s\\S]{0,40}?${weightGram}\\s*gr(?:am)?[\\s\\S]{0,40}?\\b${year}\\b[\\s\\S]{0,100}?Rp\\s?([\\d.,]+)`,
          'i'
        ),
        new RegExp(
          `${brandPattern}[\\s\\S]{0,30}?\\b${year}\\b[\\s\\S]{0,30}?${weightGram}\\s*gr(?:am)?[\\s\\S]{0,100}?Rp\\s?([\\d.,]+)`,
          'i'
        ),
      ];

      for (const regex of patterns) {
        const match = plainText.match(regex);
        if (match?.[1]) {
          result[year] = parseRupiah(match[1]);
          break;
        }
      }
    }
  }

  // 2. Fallback: jika tidak ada satupun yang cocok dengan tahun spesifik,
  //    ambil harga default tanpa filter tahun
  if (Object.keys(result).length === 0) {
    for (const brandPattern of labelPatterns) {
      const regex = new RegExp(
        `${brandPattern}\\s+${weightGram}\\s*gr(?:am)?[\\s\\S]{0,120}?Rp\\s?([\\d.,]+)`,
        'i'
      );
      const match = plainText.match(regex);
      if (match?.[1]) {
        result.default = parseRupiah(match[1]);
        break;
      }
    }
  }

  return result;
}

async function fetchPandaiEmas() {
  const res = await fetch(PANDAI_EMAS_URL, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    },
  });

  if (!res.ok) {
    throw new Error(`PandaiEmas HTTP ${res.status}`);
  }

  const html = await res.text();
  const plainText = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ');

  const antam = {};
  const emasku = {};

  for (const w of TARGET_WEIGHTS) {
    antam[w] = extractBrandPricesByYear(plainText, ['ANTAM'], w);
    emasku[w] = extractBrandPricesByYear(
      plainText,
      ['Emasku\\s*\\(Hartadinata\\)', 'Emasku\\s*Hartadinata', 'Emasku'],
      w
    );
  }

  return { antam, emasku };
}

function formatWeightBlock(weight, currYears = {}, prevYears = {}) {
  const keys = Object.keys(currYears);
  if (keys.length === 0) {
    return [`• ${weight} gr: _tidak ditemukan_`];
  }

  // Jika hanya ada fallback 'default' (tidak ada tahun)
  if (keys.length === 1 && keys[0] === 'default') {
    const curr = currYears.default;
    const prev = prevYears?.default;
    const diffText = formatDiff(curr, prev);
    return [`• ${weight} gr: *Rp ${curr.toLocaleString('id-ID')}*${diffText}`];
  }

  // Urutkan tahun terbaru ke terlama (2026 -> 2025 -> 2024)
  const lines = [`• *${weight} gr*`];
  const sortedYears = keys.sort((a, b) => Number(b) - Number(a));
  for (const year of sortedYears) {
    const curr = currYears[year];
    const prev = prevYears?.[year];
    const diffText = formatDiff(curr, prev);
    lines.push(`   - Th ${year}: Rp ${curr.toLocaleString('id-ID')}${diffText}`);
  }
  return lines;
}

function formatDiff(curr, prev) {
  if (!prev || prev === curr) return '';
  const diff = curr - prev;
  const sign = diff > 0 ? '+' : '';
  const emoji = diff > 0 ? '📈' : '📉';
  return ` (${emoji} ${sign}Rp ${diff.toLocaleString('id-ID')})`;
}

function hasLocalPriceChanged(currLocal, prevLocal) {
  if (!prevLocal) return true;
  return JSON.stringify(currLocal) !== JSON.stringify(prevLocal);
}

function loadHistory() {
  if (!fs.existsSync(DATA_FILE)) return [];
  return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
}

function saveHistory(history) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(history, null, 2));
}

async function main() {
  const [world, local] = await Promise.all([
    fetchWorldGold(),
    fetchPandaiEmas(),
  ]);

  const latest = {
    timestamp: new Date().toISOString(),
    world,
    local,
  };

  console.log('Data terbaru:', JSON.stringify(latest, null, 2));

  const history = loadHistory();
  const previous = history[history.length - 1];

  const localChanged = hasLocalPriceChanged(local, previous?.local);

  const worldPct = previous?.world?.xauUsd
    ? ((world.xauUsd - previous.world.xauUsd) / previous.world.xauUsd) * 100
    : 0;
  const worldChanged = !previous || Math.abs(worldPct) >= 0.3;

  history.push(latest);
  saveHistory(history.slice(-30));

  if (localChanged || worldChanged) {
    const lines = [
      '🔔 *Update Harga Emas*',
      '',
      '🌍 *Emas Dunia*',
      `• XAU/USD: *$${world.xauUsd.toLocaleString('en-US')}*`,
      `• Kurs USD/IDR: Rp ${Math.round(world.usdIdr).toLocaleString('id-ID')}`,
      `• Estimasi Dunia/gr: Rp ${world.idrPerGram.toLocaleString('id-ID')}`,
      '',
      `🇮🇩 *ANTAM (${TARGET_YEARS[2]}–${TARGET_YEARS[0]})*`,
      ...TARGET_WEIGHTS.flatMap((w) =>
        formatWeightBlock(w, local.antam[w], previous?.local?.antam?.[w])
      ),
      '',
      `🇮🇩 *Emasku - Hartadinata (${TARGET_YEARS[2]}–${TARGET_YEARS[0]})*`,
      ...TARGET_WEIGHTS.flatMap((w) =>
        formatWeightBlock(w, local.emasku[w], previous?.local?.emasku?.[w])
      ),
    ];

    await sendTelegram(lines.join('\n'));
    console.log('✅ Notifikasi Telegram terkirim!');
  } else {
    console.log('ℹ️ Tidak ada perubahan harga signifikan, tidak kirim notif.');
  }
}

main().catch((err) => {
  console.error('❌ Error:', err.message);
  process.exit(1);
});