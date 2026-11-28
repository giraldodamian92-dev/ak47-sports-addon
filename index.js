const express = require('express');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

const BASE_URL = 'https://alexander-4n8.pages.dev/';
const AES_KEY = Buffer.from('l9K5bT5xC1wP7pK1', 'utf8');
const AES_IV = Buffer.from('k5K4nN7oU8hL6l19', 'utf8');

let cacheCatalog = null;
let cacheTimestamp = 0;
const CACHE_TTL = 60 * 1000;

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  next();
});

function decryptAES(base64Text) {
  const clean = base64Text.trim();
  const decipher = crypto.createDecipheriv('aes-128-cbc', AES_KEY, AES_IV);
  let decrypted = decipher.update(clean, 'base64', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

async function fetchAndDecrypt(relativePath) {
  const url = relativePath.startsWith('http')
    ? relativePath
    : BASE_URL + relativePath.replace(/^\/+/, '');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'okhttp/4.9.3' },
      signal: controller.signal
    });
    const text = (await res.text()).trim();
    if (!text || text.startsWith('<') || text.length < 32) return null;
    return JSON.parse(decryptAES(text));
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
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
  es: '🇪🇸/🇲🇽 Español (Pista real)',
  spa: '🇪🇸/🇲🇽 Español (Pista real)',
  en: '🇺🇸/🇬🇧 Inglés (Pista real)',
  eng: '🇺🇸/🇬🇧 Inglés (Pista real)',
  pt: '🇧🇷 Portugués (Pista real)',
  por: '🇧🇷 Portugués (Pista real)',
  fr: '🇫🇷 Francés (Pista real)',
  fra: '🇫🇷 Francés (Pista real)',
  it: '🇮🇹 Italiano (Pista real)',
  ita: '🇮🇹 Italiano (Pista real)',
  de: '🇩🇪 Alemán (Pista real)',
  ar: '🇸🇦 Árabe (Pista real)'
};

function fallbackLanguageFromName(channelName, serverName, categoryName) {
  const full = `${channelName} ${serverName} ${categoryName}`.toUpperCase();
  if (/(LAT|ESP|ESPAÑOL|TUDN|ESPN SUR|ESPN MX|FOX SPORTS MX|FOX SPORTS AR|WIN|DIRECTV|DSPORTS|CANAL 5|AZTECA|TYC|MOVISTAR|DAZN ES|GOL|LALIGA)/.test(full)) {
    return '🇲🇽 Español (Según cadena)';
  }
  if (/(UK|USA|US|EN|ENGLISH|TNT|SKY|BT|NBC|CBS|PEACOCK|PARAMOUNT|ABC|FOX US|ESPN US|TSN|SPORTSNET)/.test(full)) {
    return '🇺🇸 Inglés (Según cadena)';
  }
  if (/(BR|PT|PORTUGUES|SPORTV|PREMIERE|GLOBO|BAND)/.test(full)) {
    return '🇧🇷 Portugués (Según cadena)';
  }
  return '🌐 Idioma no declarado en el archivo';
}

async function probeStreamManifest(url, userAgent, fallbackText) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': userAgent },
      signal: controller.signal
    });

    if (!res.ok) {
      return { alive: false, lang: fallbackText, quality: 'Sin confirmar', verified: false };
    }

    const body = await res.text();
    const detectedLangs = new Set();
    let maxHeight = 0;

    if (body.includes('#EXTM3U')) {
      const langMatches = [...body.matchAll(/TYPE=AUDIO[^\n]*LANGUAGE="([^"]+)"/gi)];
      for (const m of langMatches) {
        const code = m[1].toLowerCase().split('-')[0];
        detectedLangs.add(LANG_MAP[code] || `🎙️ ${m[1].toUpperCase()} (Pista real)`);
      }

      const resMatches = [...body.matchAll(/RESOLUTION=\d+x(\d+)/gi)];
      for (const m of resMatches) {
        const h = parseInt(m[1], 10);
        if (h > maxHeight) maxHeight = h;
      }
    }

    if (body.includes('<MPD')) {
      const dashLangs = [...body.matchAll(/contentType="audio"[^>]*lang="([^"]+)"/gi)];
      for (const m of dashLangs) {
        const code = m[1].toLowerCase().split('-')[0];
        detectedLangs.add(LANG_MAP[code] || `🎙️ ${m[1].toUpperCase()} (Pista real)`);
      }

      const heightMatches = [...body.matchAll(/height="(\d+)"/gi)];
      for (const m of heightMatches) {
        const h = parseInt(m[1], 10);
        if (h > maxHeight) maxHeight = h;
      }
    }

    let quality = 'HD (Estándar)';
    if (maxHeight >= 2160) quality = '4K UHD (2160p real)';
    else if (maxHeight >= 1080) quality = '1080p Full HD (Real)';
    else if (maxHeight >= 720) quality = '720p HD (Real)';
    else if (maxHeight > 0) quality = `${maxHeight}p SD (Real)`;

    const lang = detectedLangs.size > 0
      ? Array.from(detectedLangs).join(' + ')
      : fallbackText;

    return { alive: true, lang, quality, verified: true };
  } catch {
    return { alive: true, lang: fallbackText, quality: 'No verificable (Geo/Timeout)', verified: false };
  } finally {
    clearTimeout(timeout);
  }
}

async function getFullData() {
  if (cacheCatalog && Date.now() - cacheTimestamp < CACHE_TTL) {
    return cacheCatalog;
  }

  const events = await fetchAndDecrypt('events.txt');
  if (!Array.isArray(events)) return [];

  const validCategories = events
    .map(item => (typeof item.cat === 'string' ? JSON.parse(item.cat) : item.cat))
    .filter(cat => cat && cat.visible === true && cat.type === 'custom' && cat.api);

  const results = await Promise.all(
    validCategories.map(async cat => {
      const channelList = await fetchAndDecrypt(cat.api);
      if (!Array.isArray(channelList)) return null;

      const items = [];
      for (const entry of channelList) {
        const ch = typeof entry.channel === 'string' ? JSON.parse(entry.channel) : entry.channel;
        if (!ch || ch.visible !== true || !ch.links) continue;

        items.push({
          id: 'ak47_' + Buffer.from(`${cat.name}::${ch.name}`).toString('base64url'),
          name: ch.name.trim(),
          logo: ch.logo || cat.logo || '',
          category: cat.name.trim(),
          linksPath: ch.links
        });
      }
      return items.length > 0 ? { category: cat.name.trim(), logo: cat.logo, items } : null;
    })
  );

  cacheCatalog = results.filter(Boolean);
  cacheTimestamp = Date.now();
  return cacheCatalog;
}

app.get('/manifest.json', async (req, res) => {
  const data = await getFullData();
  const genres = data.map(c => c.category);

  res.json({
    id: 'community.ak47.sports.pro',
    version: '1.1.0',
    name: 'AK47 Sports Pro',
    description: 'Deportes en vivo con verificación real de pistas de audio, resolución y estado del enlace.',
    logo: 'https://i.ibb.co/vZs9dmq/reduced-20231220-140843.jpg',
    resources: ['catalog', 'meta', 'stream'],
    types: ['tv'],
    idPrefixes: ['ak47_'],
    catalogs: [
      {
        type: 'tv',
        id: 'ak47_live_sports',
        name: 'AK47 Deportes en Vivo',
        extra: [
          { name: 'genre', isRequired: false, options: genres },
          { name: 'search', isRequired: false }
        ]
      }
    ]
  });
});

app.get('/catalog/tv/:id/:extra?.json', async (req, res) => {
  const data = await getFullData();
  const extraStr = req.params.extra || '';
  const params = new URLSearchParams(extraStr);
  const genreFilter = params.get('genre');
  const searchFilter = (params.get('search') || '').toLowerCase();

  let metas = [];
  for (const group of data) {
    if (genreFilter && group.category !== genreFilter) continue;

    for (const item of group.items) {
      if (searchFilter && !item.name.toLowerCase().includes(searchFilter) && !group.category.toLowerCase().includes(searchFilter)) {
        continue;
      }
      metas.push({
        id: item.id,
        type: 'tv',
        name: item.name,
        poster: item.logo,
        posterShape: 'square',
        background: item.logo,
        logo: item.logo,
        genres: [group.category],
        description: `🏆 Liga / Categoría: ${group.category}\n📺 Señal: ${item.name}\n\nSelecciona este evento para inspeccionar y elegir entre las opciones disponibles.`
      });
    }
  }

  res.json({ metas });
});

app.get('/meta/tv/:id.json', async (req, res) => {
  const data = await getFullData();
  const targetId = req.params.id;

  for (const group of data) {
    const found = group.items.find(i => i.id === targetId);
    if (found) {
      return res.json({
        meta: {
          id: found.id,
          type: 'tv',
          name: found.name,
          poster: found.logo,
          posterShape: 'square',
          background: found.logo,
          genres: [group.category],
          description: `🏆 Liga / Categoría: ${group.category}\n⚽ Transmisión: ${found.name}\n\nCada opción analiza el manifiesto real del video para mostrarte idioma y calidad exactos.`
        }
      });
    }
  }

  res.status(404).json({ meta: null });
});

app.get('/stream/tv/:id.json', async (req, res) => {
  const data = await getFullData();
  const targetId = req.params.id;

  let targetItem = null;
  for (const group of data) {
    const found = group.items.find(i => i.id === targetId);
    if (found) {
      targetItem = found;
      break;
    }
  }

  if (!targetItem) return res.json({ streams: [] });

  const rawStreams = await fetchAndDecrypt(targetItem.linksPath);
  if (!Array.isArray(rawStreams)) return res.json({ streams: [] });

  const inspected = await Promise.all(
    rawStreams.map(async (s, index) => {
      const optionNum = index + 1;
      const serverName = (s.name || `Servidor ${optionNum}`).trim();
      const { url, userAgent } = parseStreamLink(s.link);
      const fallbackLang = fallbackLanguageFromName(targetItem.name, serverName, targetItem.category);
      const probe = await probeStreamManifest(url, userAgent, fallbackLang);
      const hasClearKey = s.api && s.api.includes(':');

      const statusBadge = probe.alive ? '🟢 En línea' : '🔴 Caído / Error HTTP';

      const titleLines = [
        `${statusBadge}  |  🏆 ${targetItem.category}`,
        `⚽ Encuentro / Canal: ${targetItem.name}`,
        `📡 Cadena: ${serverName}`,
        `🎙️ Audio: ${probe.lang}`,
        `📺 Resolución: ${probe.quality}`,
        hasClearKey
          ? `🔐 Señal: DASH ClearKey (${s.api})`
          : `▶️ Señal: Directa sin DRM`
      ].join('\n');

      const streamObj = {
        name: `Opción ${optionNum}\n${serverName}`,
        title: titleLines,
        url,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: {
            request: {
              'User-Agent': userAgent
            }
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

  res.json({ streams: inspected });
});

app.get('/', (req, res) => {
  res.send('<h1>AK47 Sports Pro Addon activo</h1><p>Manifiesto: <code>/manifest.json</code></p>');
});

app.listen(PORT, () => console.log(`Addon AK47 Sports Pro escuchando en puerto ${PORT}`));
