'use strict';

const { TTLCache } = require('../core/cache');
const log = require('../core/logger').createLogger('lyrics');

const API = 'https://lrclib.net/api';
const cache = new TTLCache({ ttlMs: 6 * 3600_000, maxSize: 500 });

/**
 * Remove the usual video-title noise: "(Official Video)", "[Lyrics]", "ft. X", "Artist - Title"...
 */
function cleanTitle(title = '', artist = '') {
    let value = String(title)
        .replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, ' ')
        .replace(/\b(official|music|lyric|lyrics|audio|video|visualizer|hd|4k|mv|remastered)\b/gi, ' ')
        .replace(/\s(ft|feat)\.?\s.*$/i, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    let guessedArtist = String(artist || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
    const dash = value.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (dash) {
        guessedArtist = dash[1].trim();
        value = dash[2].trim();
    }
    return { title: value || String(title).trim(), artist: guessedArtist };
}

async function request(path, params) {
    const url = `${API}${path}?${new URLSearchParams(params)}`;
    const response = await fetch(url, {
        headers: { 'User-Agent': 'MusicBot (https://github.com/umutxyp/musicbot)' },
        signal: AbortSignal.timeout(8000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`LRCLIB responded with ${response.status}`);
    return response.json();
}

function parseLrc(lrc = '') {
    const synced = [];
    const plain = String(lrc)
        .split('\n')
        .map((line) => {
            const stamps = line.match(/^(\[\d+:\d+(?:[.:]\d+)?\])+/)?.[0] || '';
            const text = line.slice(stamps.length).trim();
            for (const [, min, sec, frac = ''] of stamps.matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)) {
                synced.push({ timeMs: (Number(min) * 60 + Number(sec)) * 1000 + Math.round(Number(`0.${frac}`) * 1000), text });
            }
            return text;
        })
        .join('\n')
        .trim();
    return { plain: plain || null, synced: synced.length ? synced.sort((a, b) => a.timeMs - b.timeMs) : null };
}

function pickBest(results, duration) {
    const withLyrics = (results || []).filter((item) => item?.plainLyrics && !item.instrumental);
    if (!withLyrics.length) return null;
    if (!duration) return withLyrics[0];
    return withLyrics.reduce((best, item) =>
        Math.abs((item.duration || 0) - duration) < Math.abs((best.duration || 0) - duration) ? item : best);
}

/**
 * Find lyrics for a song: Tidal's own for Tidal songs, else LRCLIB. Returns { title, artist, lyrics, synced, source } or null.
 */
async function findLyrics(song, tidal) {
    if (song?.source === 'tidal' && song.id && tidal?.configured) {
        const found = await cache.wrap(`tidal:${song.id}`, async () => {
            try {
                const { plain, synced } = parseLrc((await tidal.request('getLyrics', { id: song.id })).lyrics?.value || '');
                return plain ? { title: song.name, artist: song.uploader?.name, lyrics: plain, synced, source: 'Tidal' } : false;
            } catch (error) {
                log.warn(`Tidal lookup failed for "${song.name}": ${error.message}`);
                return false;
            }
        }, 6 * 3600_000);
        if (found) return found;
    }
    const { title, artist } = cleanTitle(song?.name, song?.uploader?.name);
    if (!title) return null;
    const key = `${title}|${artist}`.toLowerCase();

    return cache.wrap(key, async () => {
        try {
            let results = artist ? await request('/search', { track_name: title, artist_name: artist }) : null;
            if (!results?.length) results = await request('/search', { q: [artist, title].filter(Boolean).join(' ') });
            const best = pickBest(results, song?.duration);
            if (!best) return false;
            return { title: best.trackName || title, artist: best.artistName || artist, lyrics: best.plainLyrics.trim(), synced: parseLrc(best.syncedLyrics || '').synced, source: 'LRCLIB' };
        } catch (error) {
            log.warn(`Lookup failed for "${title}": ${error.message}`);
            throw error;
        }
    }, 6 * 3600_000).then((value) => value || null);
}

module.exports = { findLyrics, cleanTitle, pickBest, parseLrc };
