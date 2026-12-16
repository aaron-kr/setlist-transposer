// Finding videos: YouTube's official API, straight from the browser. If it isn't switched on, or its
// free daily limit (100 searches) is used up, our own server does it instead, if there is one.
import { GOOGLE_API_KEY } from './config.js';
import { apiGet, serverUp } from './api.js';

let officialOff = false; // not enabled, or out of searches: don't keep asking
async function yt(path, params) {
  const r = await fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams({ ...params, key: GOOGLE_API_KEY })}`);
  if (!r.ok) throw Object.assign(new Error(`YouTube error ${r.status}`), { status: r.status });
  return r.json();
}
const seconds = iso => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || ''); return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0; };

/** Titles, channels and lengths for up to 50 videos, in the order asked for. */
async function details(ids) {
  if (!ids.length) return [];
  const j = await yt('videos', { part: 'snippet,contentDetails,statistics', id: ids.slice(0, 50).join(',') });
  const by = new Map(j.items.map(i => [i.id, { v: i.id, t: i.snippet.title, ch: i.snippet.channelTitle, d: seconds(i.contentDetails.duration), views: Number(i.statistics?.viewCount) || 0 }]));
  return ids.map(id => by.get(id)).filter(Boolean);
}
async function viaServer(path, q, whenOff) {
  if (!await serverUp()) throw new Error(whenOff);
  return apiGet(path, q);
}

const cache = new Map();
export async function searchYouTube(q) {
  const id = q.toLowerCase();
  if (cache.has(id)) return cache.get(id);
  let items;
  if (GOOGLE_API_KEY && !officialOff) {
    try {
      const j = await yt('search', { part: 'id', type: 'video', videoEmbeddable: 'true', maxResults: '20', q });
      items = await details(j.items.map(i => i.id.videoId).filter(Boolean));
    } catch (e) { if (e.status === 403 || e.status === 429) officialOff = true; }
  }
  if (!items) {
    const j = await viaServer('/api/search', { q }, 'YouTube search isn’t available right now. You can still paste a YouTube link.');
    items = j.items.map(i => ({ v: i.id, t: i.title, ch: i.channel, d: i.duration, views: i.views }));
  }
  cache.set(id, items);
  return items;
}

/** { t, ch } of one video. */
export async function videoInfo(v) {
  if (GOOGLE_API_KEY) { try { const [i] = await details([v]); if (i) return i; } catch {} }
  const j = await viaServer('/api/info', { v }, 'No title');
  return { v, t: j.title || '', ch: j.channel };
}

/** { t, items: [{ v, t }] } of a public playlist. */
export async function playlistItems(list) {
  if (GOOGLE_API_KEY) {
    try {
      const [meta, j] = await Promise.all([yt('playlists', { part: 'snippet', id: list }), yt('playlistItems', { part: 'snippet', maxResults: '50', playlistId: list })]);
      const items = j.items.map(i => ({ v: i.snippet.resourceId?.videoId, t: i.snippet.title, ch: i.snippet.videoOwnerChannelTitle })).filter(i => i.v && i.ch);
      if (items.length) return { t: meta.items[0]?.snippet.title || '', items };
    } catch {}
  }
  const j = await viaServer('/api/playlist', { list }, 'Playlists can’t be read right now');
  return { t: j.title || '', items: j.items.map(i => ({ v: i.id, t: i.title || '' })) };
}
