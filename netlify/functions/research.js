// Netlify Function: Social-Media-Recherche für die Bewertungsmatrix
const https = require('https');
const zlib = require('zlib');

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function get(url, extraHeaders = {}) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch { return resolve(null); }

    const req = https.request(
      {
        hostname: u.hostname,
        port: 443,
        path: u.pathname + u.search,
        method: 'GET',
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
          'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
          'Accept-Encoding': 'gzip',
          ...extraHeaders,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const enc = res.headers['content-encoding'];
          if (enc === 'gzip') {
            zlib.gunzip(buf, (e, d) => resolve(e ? null : d.toString('utf-8')));
          } else {
            resolve(buf.toString('utf-8'));
          }
        });
        res.on('error', () => resolve(null));
      }
    );
    req.setTimeout(6500, () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.end();
  });
}

function parseNum(s) {
  if (!s) return null;
  s = String(s)
    .replace(/\s/g, '')
    .replace(/Mio\./gi, 'M')
    .replace(/Tsd\./gi, 'K');
  const m = s.match(/^([\d.,]+)\s*([KkMmBb]?)$/);
  if (!m) return null;
  // Handle both German (1.234,56) and English (1,234.56) notation
  let num = m[1];
  if (/,\d{3}/.test(num)) num = num.replace(/,/g, '');        // English thousands
  else if (/\.\d{3}/.test(num)) num = num.replace(/\./g, ''); // German thousands
  num = parseFloat(num.replace(',', '.'));
  if (isNaN(num)) return null;
  const suf = m[2].toUpperCase();
  if (suf === 'K') num *= 1_000;
  else if (suf === 'M') num *= 1_000_000;
  else if (suf === 'B') num *= 1_000_000_000;
  return Math.round(num);
}

async function ddg(query) {
  const html = await get(
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`
  );
  if (!html) return [];
  const urls = [...html.matchAll(/class="result__a"[^>]+href="([^"]+)"/g)].map(
    (m) => m[1]
  );
  const snips = [
    ...html.matchAll(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|span)>/g),
  ].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
  return urls.map((url, i) => ({ url, snippet: snips[i] || '' }));
}

// ── Instagram ────────────────────────────────────────────────────────────────

async function instagram(name, homepage) {
  const BAD_IG = new Set(['p', 'explore', 'reel', 'stories', 'accounts', 'tv', '']);

  const igHandle = (url) => {
    const m = url.match(/instagram\.com\/([A-Za-z0-9._]+)/);
    if (!m) return null;
    const h = m[1].split('?')[0].split('/')[0];
    return BAD_IG.has(h) ? null : h;
  };

  let handle = null;
  if (homepage) {
    const html = await get(homepage);
    if (html) handle = igHandle(html.match(/instagram\.com\/[A-Za-z0-9._]+/)?.[0] || '');
  }
  if (!handle) {
    for (const r of await ddg(`${name} instagram`)) {
      handle = igHandle(r.url);
      if (handle) break;
    }
  }
  if (!handle) return {};

  // Try private API
  const api = await get(
    `https://i.instagram.com/api/v1/users/web_profile_info/?username=${handle}`,
    { 'x-ig-app-id': '936619743392459', Accept: 'application/json' }
  );
  if (api) {
    try {
      const user = JSON.parse(api)?.data?.user;
      const followers = user?.edge_followed_by?.count;
      if (followers) {
        const posts = user.edge_owner_to_timeline_media?.edges || [];
        let engagement = null;
        if (posts.length && followers > 0) {
          const n = Math.min(posts.length, 12);
          const total = posts
            .slice(0, n)
            .reduce(
              (s, p) =>
                s +
                (p.node?.edge_liked_by?.count || 0) +
                (p.node?.edge_media_to_comment?.count || 0),
              0
            );
          engagement = Math.round((total / n / followers) * 10000) / 100;
        }
        return { followers, engagement, handle };
      }
    } catch {}
  }

  // Fallback page scrape
  const page = await get(`https://www.instagram.com/${handle}/`);
  const m = page?.match(/"edge_followed_by":\{"count":(\d+)\}/);
  return { followers: m ? +m[1] : null, engagement: null, handle };
}

// ── TikTok ───────────────────────────────────────────────────────────────────

async function tiktok(name, homepage) {
  let handle = null;
  const ttHandle = (s) => s?.match(/tiktok\.com\/@([A-Za-z0-9._]+)/)?.[1] ?? null;

  if (homepage) {
    const html = await get(homepage);
    if (html) handle = ttHandle(html);
  }
  if (!handle) {
    for (const r of await ddg(`${name} tiktok`)) {
      handle = ttHandle(r.url);
      if (handle) break;
    }
  }
  if (!handle) return {};

  const html = await get(`https://www.tiktok.com/@${handle}`);
  if (!html) return { handle };

  const fm = html.match(/"followerCount"\s*:\s*(\d+)/);
  const views = [...html.matchAll(/"playCount"\s*:\s*(\d+)/g)].map((m) => +m[1]);
  return {
    followers: fm ? +fm[1] : null,
    avgViews: views.length
      ? Math.round(views.slice(0, 20).reduce((a, b) => a + b, 0) / Math.min(views.length, 20))
      : null,
    handle,
  };
}

// ── Facebook ─────────────────────────────────────────────────────────────────

async function facebook(name, homepage) {
  const BAD_FB = new Set([
    'sharer', 'share', 'login', 'groups', 'events', 'pages', 'watch',
    'profile.php', 'permalink.php', '',
  ]);
  const fbHandle = (url) => {
    const m = url.match(/facebook\.com\/([A-Za-z0-9.]+)/);
    if (!m) return null;
    const h = m[1].split('?')[0];
    return BAD_FB.has(h) ? null : h;
  };

  let handle = null;
  if (homepage) {
    const html = await get(homepage);
    if (html) handle = fbHandle(html.match(/facebook\.com\/[A-Za-z0-9.]+/)?.[0] || '');
  }
  if (!handle) {
    for (const r of await ddg(`${name} facebook page`)) {
      handle = fbHandle(r.url);
      if (handle) break;
    }
  }
  if (!handle) return {};

  const html = await get(`https://www.facebook.com/${handle}`);
  if (!html) return { handle };

  for (const pat of [
    /"follower_count"\s*:\s*(\d+)/,
    /([\d,.]+)\s*Follower/i,
    /([\d,.]+)\s*followers/i,
  ]) {
    const m = html.match(pat);
    if (m) {
      const n = parseNum(m[1]);
      if (n) return { followers: n, handle };
    }
  }
  return { followers: null, handle };
}

// ── YouTube ──────────────────────────────────────────────────────────────────

async function youtube(name, homepage) {
  const ytPat = /youtube\.com\/((?:channel\/|@|c\/)[A-Za-z0-9_@-]+)/;
  let channelUrl = null;

  if (homepage) {
    const html = await get(homepage);
    const m = html?.match(ytPat);
    if (m) channelUrl = `https://www.youtube.com/${m[1]}`;
  }
  if (!channelUrl) {
    for (const r of await ddg(`${name} youtube channel`)) {
      const m = r.url.match(ytPat);
      if (m) { channelUrl = `https://www.youtube.com/${m[1]}`; break; }
    }
  }
  if (!channelUrl) return {};

  const html = await get(channelUrl);
  if (!html) return { channelUrl };

  for (const pat of [
    /"subscriberCountText":\{"simpleText":"([^"]+)"\}/,
    /"subscriberCountText":"([^"]+)"/,
  ]) {
    const m = html.match(pat);
    if (m) {
      const n = parseNum(m[1].split(' ')[0]);
      if (n) return { subscribers: n, channelUrl };
    }
  }
  return { subscribers: null, channelUrl };
}

// ── Handler ──────────────────────────────────────────────────────────────────

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

exports.handler = async (event, context) => {
  context.callbackWaitsForEmptyEventLoop = false;

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers: CORS, body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: CORS, body: 'Method Not Allowed' };
  }

  let bandName, homepage;
  try {
    ({ bandName, homepage } = JSON.parse(event.body || '{}'));
  } catch {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Invalid JSON' }) };
  }
  if (!bandName?.trim()) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'bandName required' }) };
  }

  const [ig, tt, fb, yt] = await Promise.all([
    instagram(bandName, homepage || null).catch(() => ({})),
    tiktok(bandName, homepage || null).catch(() => ({})),
    facebook(bandName, homepage || null).catch(() => ({})),
    youtube(bandName, homepage || null).catch(() => ({})),
  ]);

  return {
    statusCode: 200,
    headers: { ...CORS, 'Content-Type': 'application/json' },
    body: JSON.stringify({ instagram: ig, tiktok: tt, facebook: fb, youtube: yt }),
  };
};
