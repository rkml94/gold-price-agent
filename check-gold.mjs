import fs from 'node:fs';
import path from 'node:path';

const DATA_FILE = path.resolve('data/history.json');
const GOLD_API_URL = 'https://api.gold-api.com/price/XAU';
const FX_API_URL = 'https://open.er-api.com/v6/latest/USD';
const PANDAI_EMAS_URL = 'https://pandaiemas.id/beli-emas';

const TARGET_WEIGHTS = [1, 5, 10];
const TIMEZONE = 'Asia/Jakarta';

// Otomatis ambil 3 tahun terakhir (contoh di 2026: [2026, 2025, 2024])
const CURRENT_YEAR = new Date().getFullYear();
const TARGET_YEARS = [CURRENT_YEAR, CURRENT_YEAR - 1, CURRENT_YEAR - 2];

function formatTimestampWIB(date = new Date()) {
  const formatted = new Intl.DateTimeFormat('id-ID', {
    timeZone: TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);

  return `${formatted.replace(/\./g, ':')} WIB`;
}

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
      disable_web_page_preview: true,
    }),
  });

  if (!res.ok) {
    throw new Error(`Telegram error: ${await res.text()}`);
  }
}

async function fetchWorldGold() {
  const goldRes = await fetch(GOLD_API_URL);
  if (!goldRes.ok) throw new Error(`Gold API error: ${goldRes.status}`);
  const goldData = await goldRes.json();

  const fxRes = await fetch(FX_API_URL);
  if (!fxRes.ok) throw new Error(`FX API error: ${fxRes.status}`);
  const fxData = await fxRes.json();

  const xauUsd = goldData.price;
  const usdIdr = fxData.rates.IDR;
  const idrPerGram = Math.round((xauUsd * usdIdr) / 31.1034768);

  return {
    xauUsd,
    usdIdr,
    idrPerGram,
    sources: {
      gold: GOLD_API_URL,
      fx: FX_API_URL,
    },
  };
}

function parseRupiah(str) {
  if (!str) return null;
  const digits = str.replace(/[^\d]/g, '');
  const val = Number(digits);
  return val > 0 ? val : null;
}

function extractBrandPricesByYear(plainText, labelPatterns, weightGram) {
  const result = {};
  for (const year of TARGET_YEARS) {
    result[year] = null;
  }

  for (const brandPattern of labelPatterns) {
    for (const year of TARGET_YEARS) {
      if (result[year]) continue;

      const patterns = [
        // Format: "ANTAM 1 gram 2026 ... Rp 2.xxx.xxx"
        new RegExp(
          `${brandPattern}[\\s\\S]{0,50}?${weightGram}\\s*gr(?:am)?[\\s\\S]{0,50}?\\b${year}\\b[\\s\\S]{0,120}?Rp\\s?([\\d.,]+)`,
          'i'
        ),
        // Format: "ANTAM 2026 1 gram ... Rp 2.xxx.xxx"
        new RegExp(
          `${brandPattern}[\\s\\S]{0,40}?\\b${year}\\b[\\s\\S]{0,40}?${weightGram}\\s*gr(?:am)?[\\s\\S]{0,120}?Rp\\s?([\\d.,]+)`,
          'i'
        ),
        // Format: "ANTAM 1 gram ... Rp 2.xxx.xxx (2025)"
        new RegExp(
          `${brandPattern}[\\s\\S]{0,50}?${weightGram}\\s*gr(?:am)?[\\s\\S]{0,120}?Rp\\s?([\\d.,]+)[\\s\\S]{0,30}?\\b${year}\\b`,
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

  // Fallback jika seluruh tahun 2024–2026 tidak cocok di HTML
  const hasAnyYear = TARGET_YEARS.some((y) => Boolean(result[y]));
  if (!hasAnyYear) {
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

  return {
    source: 'pandaiemas.id',
    url: PANDAI_EMAS_URL,
    antam,
    emasku,
  };
}

function formatWeightBlock(weight, currYears = {}, prevYears = {}) {
  const keys = Object.keys(currYears);
  if (keys.length === 0) {
    return [`• ${weight} gr: _tidak ditemukan_`];
  }

  if (keys.length === 1 && keys[0] === 'default') {
    const curr = currYears.default;
    const prev = prevYears?.default;
    const diffText = formatDiff(curr, prev);
    return [`• ${weight} gr (tanpa tahun): *Rp ${curr.toLocaleString('id-ID')}*${diffText}`];
  }

  const lines = [`• *${weight} gr*`];
  for (const year of TARGET_YEARS) {
    const curr = currYears?.[year];
    if (!curr) {
      lines.push(`   - Th ${year}: _N/A_`);
      continue;
    }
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
  const currComparable = { antam: currLocal?.antam, emasku: currLocal?.emasku };
  const prevComparable = { antam: prevLocal?.antam, emasku: prevLocal?.emasku };
  return JSON.stringify(currComparable) !== JSON.stringify(prevComparable);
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

  const now = new Date();
  const timestampWIB = formatTimestampWIB(now);

  const latest = {
    timestamp: now.toISOString(),
    timestampWIB,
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
      `🕒 *Waktu:* ${timestampWIB}`,
      '',
      '🌍 *Emas Dunia*',
      `• Sumber: gold-api.com & open.er-api.com`,
      `• URL: ${GOLD_API_URL} | ${FX_API_URL}`,
      `• XAU/USD: *$${world.xauUsd.toLocaleString('en-US')}*`,
      `• Kurs USD/IDR: Rp ${Math.round(world.usdIdr).toLocaleString('id-ID')}`,
      `• Estimasi Dunia/gr: Rp ${world.idrPerGram.toLocaleString('id-ID')}`,
      '',
      `🇮🇩 *ANTAM (${TARGET_YEARS[2]}–${TARGET_YEARS[0]})*`,
      `• Sumber: pandaiemas.id (${PANDAI_EMAS_URL})`,
      ...TARGET_WEIGHTS.flatMap((w) =>
        formatWeightBlock(w, local.antam[w], previous?.local?.antam?.[w])
      ),
      '',
      `🇮🇩 *Emasku - Hartadinata (${TARGET_YEARS[2]}–${TARGET_YEARS[0]})*`,
      `• Sumber: pandaiemas.id (${PANDAI_EMAS_URL})`,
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