const express = require('express');
const https = require('https');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

const BASE_HOST = 'alexander-4n8.pages.dev';
const AES_KEY = Buffer.from('l9K5bT5xC1wP7pK1', 'utf8');
const AES_IV = Buffer.from('k5K4nN7oU8hL6l19', 'utf8');

let cacheItems = [];
let cacheTimestamp = 0;
let lastError = null;
const CACHE_TTL = 2 * 60 * 1000;

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  next();
});

function httpGetOkHttp(urlStr) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const options = {
      hostname: parsed.hostname,
      path: parsed.pathname + parsed.search,
      method: 'GET',
      headers: {
        'User-Agent': 'okhttp/4.9.3',
        'Accept-Encoding': 'identity'
      },
      timeout: 8000
    };

    const req = https.request(options, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => (data += chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: data.trim() }));
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Timeout'));
    });
    req.on('error', err => reject(err));
    req.end();
  });
}

function decryptAES(rawText) {
  // 1. Si ya viene como JSON plano sin cifrar, devolverlo directo
  if (rawText.startsWith('[') || rawText.startsWith('{')) {
    return rawText;
  }

  // 2. Limpiar BOM, espacios, saltos de línea y caracteres fuera de Base64
  let cleanB64 = rawText.replace(/^\uFEFF/, '').replace(/[^A-Za-z0-9+/=]/g, '');

  // Asegurar padding Base64 múltiplo de 4
  const pad = cleanB64.length % 4;
  if (pad > 0) {
    cleanB64 += '='.repeat(4 - pad);
  }

  let cipherBuf = Buffer.from(cleanB64, 'base64');

  // Asegurar bloque AES múltiplo de 16 bytes
  const remainder = cipherBuf.length % 16;
  if (remainder !== 0) {
    cipherBuf = cipherBuf.subarray(0, cipherBuf.length - remainder);
  }

  const decipher = crypto.createDecipheriv('aes-128-cbc', AES_KEY, AES_IV);
  const decryptedBuf = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
  return decryptedBuf.toString('utf8').replace(/^\uFEFF/, '').trim();
}

async function fetchAndDecrypt(relativePath) {
  const fullUrl = relativePath.startsWith('http')
    ? relativePath
    : `https://${BASE_HOST}/${relativePath.replace(/^\/+/, '')}`;

  try {
    const { status, body } = await httpGetOkHttp(fullUrl);
    if (status !== 200 || !body || body.startsWith('<') || body.length < 16) {
      lastError = `HTTP ${status} en ${relativePath} (len=${body ? body.length : 0})`;
      return null;
    }
    const plain = decryptAES(body);
    return JSON.parse(plain);
  } catch (err) {
    lastError = `${relativePath}: ${err.message}`;
    return null;
  }
}

const FIXED_CATALOGS = [
  { id: 'ak47_canales_es', name: '📺 Canales de Fútbol en Español' },
  { id: 'ak47_laliga', name: '🇪🇸 LaLiga y Fútbol Español' },
  { id: 'ak47_premier', name: '🏴󠁧󠁢󠁥󠁮󠁧󠁿 Premier League y Fútbol Británico' },
  { id: 'ak47_europa', name: '🇪🇺 Serie A, Bundesliga y Ligue 1' },
  { id: 'ak47_copas', name: '🏆 Copas Internacionales y Selecciones' },
  { id: 'ak47_latam', name: '🌎 Fútbol Latinoamericano y MLS' },
  { id: 'ak47_otros', name: '⚽ Otros Partidos de Fútbol en Vivo' }
];

function classifyIntoCatalog(itemName, categoryName) {
  const text = `${itemName} ${categoryName}`.toUpperCase();
  const isMatch = /\bVS\b|\bV\b| - /.test(text);

  if (!isMatch && /(ESPN|FOX|TNT|TUDN|DSPORTS|DIRECTV|WIN|TYC|GOL|BEIN|CANAL 5|AZTECA|MOVISTAR|DAZN|DISNEY|STAR|SKY|PARAMOUNT|PEACOCK)/.test(text)) {
    return 'ak47_canales_es';
  }
  if (/(LALIGA|LA LIGA|ESPAÑA|SPANISH|REAL MADRID|BARCELONA|ATLETICO|SEVILLA|BETIS|VALENCIA|VILLARREAL|ATHLETIC|REAL SOCIEDAD|GIRONA|COPA DEL REY|SEGUNDA)/.test(text)) {
    return 'ak47_laliga';
  }
  if (/(PREMIER|EPL|ENGLAND|INGLATERRA|CHAMPIONSHIP|FA CUP|CARABAO|ARSENAL|CHELSEA|LIVERPOOL|MANCHESTER|TOTTENHAM|NEWCASTLE|ASTON VILLA|WEST HAM|SCOTTISH|CELTIC|RANGERS)/.test(text)) {
    return 'ak47_premier';
  }
  if (/(SERIE A|ITALIA|JUVENTUS|MILAN|INTER|NAPOLI|ROMA|LAZIO|ATALANTA|BUNDESLIGA|ALEMANIA|BAYERN|DORTMUND|LEVERKUSEN|LEIPZIG|FRANKFURT|STUTTGART|LIGUE 1|FRANCIA|PSG|MARSEILLE|LYON|MONACO|LENS|ANGERS)/.test(text)) {
    return 'ak47_europa';
  }
  if (/(CHAMPIONS|EUROPA LEAGUE|CONFERENCE|LIBERTADORES|SUDAMERICANA|MUNDIAL|WORLD CUP|ELIMINATORIAS|COPA AMERICA|EUROCOPA|NATIONS LEAGUE|SELECCION|CAF|AFC|CONCACAF)/.test(text)) {
    return 'ak47_copas';
  }
  if (/(LIGA MX|MEXICO|AMERICA|CHIVAS|CRUZ AZUL|TIGRES|MONTERREY|PUMAS|ARGENTINA|BOCA|RIVER|RACING|INDEPENDIENTE|COLOMBIA|BETPLAY|NACIONAL|MILLONARIOS|BRASIL|BRASILEIRAO|FLAMENGO|PALMEIRAS|MLS|INTER MIAMI|CHILE|PERU|ECUADOR|URUGUAY)/.test(text)) {
    return 'ak47_latam';
  }
  return 'ak47_otros';
}

function parseStreamLink(rawLink) {
  if (!rawLink) return { url: '', userAgent: 'Mozilla/5.0' };
  const parts = rawLink.split('|');
  const url = parts[0].trim();
  let userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

  for (let i = 1; i < parts.length; i++) {
    if (parts[i].toLowerCase().startsWith('user-agent=')) {
      userAgent = parts[i].substring('user-agent='.length).trim();
    }
  }
  return { url, userAgent };
}

const LANG_MAP = {
  es: '🇲🇽 Español (Pista real)',
  spa: '🇲🇽 Español (Pista real)',
  en: '🇺🇸 Inglés (Pista real)',
  eng: '🇺🇸 Inglés (Pista real)',
  pt: '🇧🇷 Portugués (Pista real)',
  por: '🇧🇷 Portugués (Pista real)',
  fr: '🇫🇷 Francés (Pista real)',
  it: '🇮🇹 Italiano (Pista real)',
  de: '🇩🇪 Alemán (Pista real)',
  ar: '🇸🇦 Árabe (Pista real)'
};

function detectFallbackLang(itemName, serverName, categoryName) {
  const full = `${itemName} ${serverName} ${categoryName}`.toUpperCase();
  if (/(LAT|ESP|ESPAÑOL|TUDN|ESPN SUR|ESPN MX|ESPN DEPORTES|FOX SPORTS MX|FOX SPORTS AR|WIN|DIRECTV|DSPORTS|CANAL 5|AZTECA|TYC|MOVISTAR|DAZN ES|GOL|LALIGA|DISNEY)/.test(full)) {
    return '🇲🇽 Español Latino';
  }
  if (/(UK|USA|US|EN|ENGLISH|TNT|SKY|BT|NBC|CBS|PEACOCK|PARAMOUNT|ABC|FOX US|ESPN US|TSN|SPORTSNET)/.test(full)) {
    return '🇺🇸 Inglés (EN)';
  }
  if (/(BR|PT|PORTUGUES|SPORTV|PREMIERE|GLOBO|BAND)/.test(full)) {
    return '🇧🇷 Portugués (PT)';
  }
  return '🌐 Multi / Original';
}

async function probeStreamManifest(url, userAgent, fallbackText) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': userAgent },
      signal: controller.signal
    });

    if (!res.ok) return { alive: false, lang: fallbackText, quality: 'HD' };

    const body = await res.text();
    const detectedLangs = new Set();
    let maxHeight = 0;

    if (body.includes('#EXTM3U')) {
      for (const m of body.matchAll(/TYPE=AUDIO[^\n]*LANGUAGE="([^"]+)"/gi)) {
        const code = m[1].toLowerCase().split('-')[0];
        detectedLangs.add(LANG_MAP[code] || `🎙️ ${m[1].toUpperCase()}`);
      }
      for (const m of body.matchAll(/RESOLUTION=\d+x(\d+)/gi)) {
        const h = parseInt(m[1], 10);
        if (h > maxHeight) maxHeight = h;
      }
    }

    if (body.includes('<MPD')) {
      for (const m of body.matchAll(/contentType="audio"[^>]*lang="([^"]+)"/gi)) {
        const code = m[1].toLowerCase().split('-')[0];
        detectedLangs.add(LANG_MAP[code] || `🎙️ ${m[1].toUpperCase()}`);
      }
      for (const m of body.matchAll(/height="(\d+)"/gi)) {
        const h = parseInt(m[1], 10);
        if (h > maxHeight) maxHeight = h;
      }
    }

    let quality = 'HD 720p/1080p';
    if (maxHeight >= 2160) quality = '4K UHD (2160p)';
    else if (maxHeight >= 1080) quality = '1080p Full HD';
    else if (maxHeight >= 720) quality = '720p HD';
    else if (maxHeight > 0) quality = `${maxHeight}p SD`;

    const lang = detectedLangs.size > 0
      ? Array.from(detectedLangs).join(' + ')
      : fallbackText;

    return { alive: true, lang, quality };
  } catch {
    return { alive: true, lang: fallbackText, quality: 'HD (Directo)' };
  } finally {
    clearTimeout(timeout);
  }
}

async function getAllItems(force = false) {
  if (!force && cacheItems.length > 0 && Date.now() - cacheTimestamp < CACHE_TTL) {
    return cacheItems;
  }

  const events = await fetchAndDecrypt('events.txt');
  if (!Array.isArray(events)) return cacheItems;

  const validCategories = events
    .map(item => (typeof item.cat === 'string' ? JSON.parse(item.cat) : item.cat))
    .filter(cat => cat && cat.visible === true && cat.type === 'custom' && cat.api);

  const collected = [];
  await Promise.all(
    validCategories.map(async cat => {
      const channelList = await fetchAndDecrypt(cat.api);
      if (!Array.isArray(channelList)) return;

      for (const entry of channelList) {
        const ch = typeof entry.channel === 'string' ? JSON.parse(entry.channel) : entry.channel;
        if (!ch || ch.visible !== true || !ch.links) continue;

        const name = ch.name.trim();
        const categoryName = cat.name.trim();
        collected.push({
          id: 'ak47_pro_' + Buffer.from(`${categoryName}::${name}`).toString('base64url'),
          catalogId: classifyIntoCatalog(name, categoryName),
          name,
          logo: ch.logo || cat.logo || 'https://i.ibb.co/vZs9dmq/reduced-20231220-140843.jpg',
          category: categoryName,
          linksPath: ch.links
        });
      }
    })
  );

  if (collected.length > 0) {
    cacheItems = collected;
    cacheTimestamp = Date.now();
    lastError = null;
  }
  return cacheItems;
}

getAllItems(true);

app.get('/manifest.json', (req, res) => {
  res.json({
    id: 'community.ak47.sports.pro.v5',
    version: '5.0.0',
    name: 'AK47 Sports Pro (7 Catálogos + Opciones)',
    description: 'Fútbol en vivo ordenado por ligas y canales con opciones numeradas, cadena, idioma y calidad.',
    logo: 'https://i.ibb.co/vZs9dmq/reduced-20231220-140843.jpg',
    resources: ['catalog', 'meta', 'stream'],
    types: ['tv'],
    idPrefixes: ['ak47_pro_'],
    catalogs: FIXED_CATALOGS.map(c => ({
      type: 'tv',
      id: c.id,
      name: c.name,
      extra: [{ name: 'search', isRequired: false }]
    }))
  });
});

async function handleCatalogRequest(req, res) {
  const all = await getAllItems();
  const catalogId = req.params.catalogId;
  const extraStr = req.params.extra || '';
  const params = new URLSearchParams(extraStr);
  const searchFilter = (params.get('search') || '').toLowerCase();

  let filtered = all.filter(item => item.catalogId === catalogId);
  if (searchFilter) {
    filtered = filtered.filter(i => i.name.toLowerCase().includes(searchFilter));
  }

  const metas = filtered.map(item => ({
    id: item.id,
    type: 'tv',
    name: item.name,
    poster: item.logo,
    posterShape: 'landscape',
    background: item.logo,
    logo: item.logo,
    genres: [item.category],
    description: `🔴 EN VIVO • ${item.category}\n⚽ ${item.name}\n\nToca para elegir entre todas las opciones de transmisión (ESPN, Disney+, Fox Sports, etc.).`
  }));

  res.json({ metas });
}

app.get('/catalog/tv/:catalogId.json', handleCatalogRequest);
app.get('/catalog/tv/:catalogId/:extra.json', handleCatalogRequest);

app.get('/meta/tv/:id.json', async (req, res) => {
  const all = await getAllItems();
  const found = all.find(i => i.id === req.params.id);

  if (!found) return res.status(404).json({ meta: null });

  res.json({
    meta: {
      id: found.id,
      type: 'tv',
      name: found.name,
      poster: found.logo,
      posterShape: 'landscape',
      background: found.logo,
      genres: [found.category],
      description: `🏆 Liga / Categoría: ${found.category}\n⚽ Encuentro: ${found.name}\n\nSelecciona cualquiera de las opciones numeradas abajo para reproducir.`
    }
  });
});

app.get('/stream/tv/:id.json', async (req, res) => {
  const all = await getAllItems();
  const targetItem = all.find(i => i.id === req.params.id);
  if (!targetItem) return res.json({ streams: [] });

  const rawStreams = await fetchAndDecrypt(targetItem.linksPath);
  if (!Array.isArray(rawStreams)) return res.json({ streams: [] });

  const streams = await Promise.all(
    rawStreams.map(async (s, index) => {
      const num = index + 1;
      const chainName = (s.name || `Señal ${num}`).trim();
      const { url, userAgent } = parseStreamLink(s.link);
      const fallbackLang = detectFallbackLang(targetItem.name, chainName, targetItem.category);
      const probe = await probeStreamManifest(url, userAgent, fallbackLang);
      const hasClearKey = s.api && s.api.includes(':');

      const titleCard = [
        `📺 Cadena: ${chainName}`,
        `⚽ Partido: ${targetItem.name}`,
        `🏆 Categoría: ${targetItem.category}`,
        `🎙️ Idioma: ${probe.lang}  |  🎞️ ${probe.quality}`,
        hasClearKey ? `🔐 DASH ClearKey DRM` : `${probe.alive ? '🟢' : '🔴'} Señal directa en vivo`
      ].join('\n');

      const streamObj = {
        name: `Opción ${num}\n${chainName}`,
        title: titleCard,
        url,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: {
            request: { 'User-Agent': userAgent }
          }
        }
      };

      if (hasClearKey) {
        const [kid, key] = s.api.split(':');
        streamObj.behaviorHints.drm = {
          clearKeys: { [kid.trim()]: key.trim() }
        };
      }

      return streamObj;
    })
  );

  res.json({ streams });
});

app.get('/debug', async (req, res) => {
  const all = await getAllItems();
  res.json({
    totalEventos: all.length,
    ultimoError: lastError,
    porCatalogo: FIXED_CATALOGS.map(c => ({
      catalogo: c.name,
      cantidad: all.filter(i => i.catalogId === c.id).length
    }))
  });
});

app.get('/', (req, res) => {
  res.send('<h1>AK47 Sports Pro v5 activo</h1><p>7 Catálogos listos en <code>/manifest.json</code> | Diagnóstico: <code>/debug</code></p>');
});

app.listen(PORT, () => console.log(`Addon AK47 Sports Pro v5 activo en puerto ${PORT}`));
