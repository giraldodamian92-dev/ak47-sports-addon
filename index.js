const express = require('express');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

const BASE_URL = 'https://alexander-4n8.pages.dev/';
const AES_KEY = Buffer.from('l9K5bT5xC1wP7pK1', 'utf8');
const AES_IV = Buffer.from('k5K4nN7oU8hL6l19', 'utf8');

let cacheCatalog = [];
let cacheTimestamp = 0;
let isFetching = false;
const CACHE_TTL = 2 * 60 * 1000; // 2 minutos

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
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'okhttp/4.9.3',
        'Accept': '*/*',
        'Connection': 'keep-alive'
      },
      signal: controller.signal
    });
    const text = (await res.text()).trim();
    if (!text || text.startsWith('<') || text.length < 32) return null;
    return JSON.parse(decryptAES(text));
  } catch (err) {
    console.error('Error descargando:', relativePath, err.message);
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
  es: '🇲🇽 Español (Pista real)',
  spa: '🇲🇽 Español (Pista real)',
  en: '🇺🇸 Inglés (Pista real)',
  eng: '🇺🇸 Inglés (Pista real)',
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
  if (/(LAT|ESP|ESPAÑOL|TUDN|ESPN SUR|ESPN MX|FOX SPORTS MX|FOX SPORTS AR|WIN|DIRECTV|DSPORTS|CANAL 5|AZTECA|TYC|MOVISTAR|DAZN ES|GOL|LALIGA|DISNEY)/.test(full)) {
    return '🇲🇽 Español Latino (Según cadena)';
  }
  if (/(UK|USA|US|EN|ENGLISH|TNT|SKY|BT|NBC|CBS|PEACOCK|PARAMOUNT|ABC|FOX US|ESPN US|TSN|SPORTSNET)/.test(full)) {
    return '🇺🇸 Inglés (Según cadena)';
  }
  if (/(BR|PT|PORTUGUES|SPORTV|PREMIERE|GLOBO|BAND)/.test(full)) {
    return '🇧🇷 Portugués (Según cadena)';
  }
  return '🌐 Multi / Original';
}

async function probeStreamManifest(url, userAgent, fallbackText) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2200);

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': userAgent },
      signal: controller.signal
    });

    if (!res.ok) {
      return { alive: false, lang: fallbackText, quality: 'HD' };
    }

    const body = await res.text();
    const detectedLangs = new Set();
    let maxHeight = 0;

    if (body.includes('#EXTM3U')) {
      for (const m of body.matchAll(/TYPE=AUDIO[^\n]*LANGUAGE="([^"]+)"/gi)) {
        const code = m[1].toLowerCase().split('-')[0];
        detectedLangs.add(LANG_MAP[code] || `🎙️ ${m[1].toUpperCase()} (Real)`);
      }
      for (const m of body.matchAll(/RESOLUTION=\d+x(\d+)/gi)) {
        const h = parseInt(m[1], 10);
        if (h > maxHeight) maxHeight = h;
      }
    }

    if (body.includes('<MPD')) {
      for (const m of body.matchAll(/contentType="audio"[^>]*lang="([^"]+)"/gi)) {
        const code = m[1].toLowerCase().split('-')[0];
        detectedLangs.add(LANG_MAP[code] || `🎙️ ${m[1].toUpperCase()} (Real)`);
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

function makeSlug(text) {
  return 'ak47_cat_' + Buffer.from(text).toString('base64url');
}

async function getFullData(force = false) {
  if (!force && cacheCatalog.length > 0 && Date.now() - cacheTimestamp < CACHE_TTL) {
    return cacheCatalog;
  }

  if (isFetching && cacheCatalog.length > 0) {
    return cacheCatalog;
  }

  isFetching = true;
  try {
    const events = await fetchAndDecrypt('events.txt');
    if (!Array.isArray(events)) return cacheCatalog;

    const validCategories = events
      .map(item => (typeof item.cat === 'string' ? JSON.parse(item.cat) : item.cat))
      .filter(cat => cat && cat.visible === true && cat.type === 'custom' && cat.api);

    // Descargar en lotes de 4 para evitar bloqueo por ráfaga en Cloudflare
    const loadedGroups = [];
    for (let i = 0; i < validCategories.length; i += 4) {
      const batch = validCategories.slice(i, i + 4);
      const batchResults = await Promise.all(
        batch.map(async cat => {
          const channelList = await fetchAndDecrypt(cat.api);
          if (!Array.isArray(channelList)) return null;

          const items = [];
          for (const entry of channelList) {
            const ch = typeof entry.channel === 'string' ? JSON.parse(entry.channel) : entry.channel;
            if (!ch || ch.visible !== true || !ch.links) continue;

            items.push({
              id: 'ak47_item_' + Buffer.from(`${cat.name}::${ch.name}`).toString('base64url'),
              name: ch.name.trim(),
              logo: ch.logo || cat.logo || 'https://i.ibb.co/vZs9dmq/reduced-20231220-140843.jpg',
              category: cat.name.trim(),
              linksPath: ch.links
            });
          }

          if (items.length === 0) return null;
          return {
            catalogId: makeSlug(cat.name.trim()),
            category: cat.name.trim(),
            logo: cat.logo,
            items
          };
        })
      );
      loadedGroups.push(...batchResults.filter(Boolean));
    }

    if (loadedGroups.length > 0) {
      cacheCatalog = loadedGroups;
      cacheTimestamp = Date.now();
    }
    return cacheCatalog;
  } finally {
    isFetching = false;
  }
}

// Precargar datos al arrancar el servidor en Render
getFullData(true);

// 1. MANIFIESTO CON CATÁLOGOS SEPARADOS POR CATEGORÍA/LIGA (igual que AK47 Fútbol en Vivo)
app.get('/manifest.json', async (req, res) => {
  const data = await getFullData();

  const catalogs = data.map(group => ({
    type: 'tv',
    id: group.catalogId,
    name: `⚽ ${group.category}`,
    extra: [{ name: 'search', isRequired: false }]
  }));

  // Si aún está cargando por primera vez, exponer catálogo general para que nunca marque 0
  if (catalogs.length === 0) {
    catalogs.push({
      type: 'tv',
      id: 'ak47_all',
      name: '⚽ AK47 Deportes en Vivo',
      extra: [{ name: 'search', isRequired: false }]
    });
  }

  res.json({
    id: 'community.ak47.sports.pro.v2',
    version: '2.0.0',
    name: 'AK47 Sports Pro (Canales y Eventos)',
    description: 'Canales deportivos y partidos en vivo separados por cadena/liga con múltiples opciones detalladas.',
    logo: 'https://i.ibb.co/vZs9dmq/reduced-20231220-140843.jpg',
    resources: ['catalog', 'meta', 'stream'],
    types: ['tv'],
    idPrefixes: ['ak47_item_'],
    catalogs
  });
});

// 2. RESPUESTA DE CADA CATÁLOGO (cada fila horizontal en Inicio de Nuvio)
app.get('/catalog/tv/:catalogId/:extra?.json', async (req, res) => {
  const data = await getFullData();
  const { catalogId } = req.params;
  const params = new URLSearchParams(req.params.extra || '');
  const searchFilter = (params.get('search') || '').toLowerCase();

  let items = [];
  if (catalogId === 'ak47_all') {
    items = data.flatMap(g => g.items);
  } else {
    const group = data.find(g => g.catalogId === catalogId);
    if (group) items = group.items;
  }

  if (searchFilter) {
    items = items.filter(i => i.name.toLowerCase().includes(searchFilter));
  }

  const metas = items.map(item => ({
    id: item.id,
    type: 'tv',
    name: item.name,
    poster: item.logo,
    posterShape: 'landscape',
    background: item.logo,
    logo: item.logo,
    genres: [item.category],
    description: `🔴 EN VIVO • ${item.category}\n📺 ${item.name}\n\nToca para ver todas las opciones de transmisión disponibles.`
  }));

  res.json({ metas });
});

// 3. FICHA DEL PARTIDO / CANAL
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
          posterShape: 'landscape',
          background: found.logo,
          genres: [found.category],
          description: `🏆 Categoría / Liga: ${found.category}\n⚽ Transmisión: ${found.name}\n\nSelecciona cualquiera de las opciones numeradas abajo.`
        }
      });
    }
  }

  res.status(404).json({ meta: null });
});

// 4. OPCIONES DE REPRODUCCIÓN (Opción 1, Opción 2, Opción 3... con toda la info)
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

  const streams = await Promise.all(
    rawStreams.map(async (s, index) => {
      const num = index + 1;
      const chainName = (s.name || `Señal ${num}`).trim();
      const { url, userAgent } = parseStreamLink(s.link);
      const fallbackLang = fallbackLanguageFromName(targetItem.name, chainName, targetItem.category);
      const probe = await probeStreamManifest(url, userAgent, fallbackLang);
      const hasClearKey = s.api && s.api.includes(':');

      const statusIcon = probe.alive ? '🟢' : '🔴';

      const descriptionCard = [
        `📺 ${chainName}`,
        `⚽ ${targetItem.name}  •  🏆 ${targetItem.category}`,
        `🎙️ ${probe.lang}  |  🎞️ ${probe.quality}`,
        hasClearKey ? `🔐 DASH ClearKey DRM` : `${statusIcon} Señal directa en vivo`
      ].join('\n');

      const streamObj = {
        name: `Opción ${num}\n${chainName}`,
        title: descriptionCard,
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

// Ruta de diagnóstico para comprobar desde el navegador cuántos catálogos cargó Render
app.get('/debug', async (req, res) => {
  const data = await getFullData();
  res.json({
    totalCatalogos: data.length,
    catalogos: data.map(g => ({ nombre: g.category, canales: g.items.length }))
  });
});

app.get('/', (req, res) => {
  res.send('<h1>AK47 Sports Pro v2 activo</h1><p>Catálogos listos en <code>/manifest.json</code> | Diagnóstico en <code>/debug</code></p>');
});

app.listen(PORT, () => console.log(`Addon AK47 Sports Pro v2 activo en puerto ${PORT}`));
