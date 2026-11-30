'use strict';

const { InfoExtractorPlugin, Playlist, Song, DisTubeError } = require('distube');
const config = require('../config');
const log = require('../core/logger').createLogger('deezer');

function isDeezerShortLink(input) {
    try {
        return /^(link\.deezer\.com|(deezer|dzr)\.page\.link)$/.test(new URL(input).hostname.toLowerCase());
    } catch {
        return false;
    }
}

function parseDeezerUrl(input) {
    const match = String(input || '').match(/^https?:\/\/(?:www\.)?deezer\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(track|album|playlist|artist)\/(\d+)/i);
    return match ? { type: match[1].toLowerCase(), id: match[2] } : null;
}

class DeezerPlugin extends InfoExtractorPlugin {
    constructor({ fetchImpl = fetch } = {}) {
        super();
        this.fetch = fetchImpl;
    }

    toSong(item, album, options = {}) {
        return new Song({
            plugin: this,
            source: 'deezer',
            playFromSource: false,
            id: String(item.id),
            name: item.title || String(item.id),
            url: item.link || `https://www.deezer.com/track/${item.id}`,
            duration: Number(item.duration) || 0,
            thumbnail: album?.cover_xl || album?.cover_big || undefined,
            uploader: { name: item.artist?.name },
        }, options);
    }

    validate(url) {
        return isDeezerShortLink(url) || parseDeezerUrl(url) !== null;
    }

    async resolve(url, options = {}) {
        let target = url;
        if (isDeezerShortLink(url)) {
            target = await this.fetch(url, { signal: AbortSignal.timeout(10_000) }).then((response) => {
                response.body?.cancel().catch(() => undefined);
                return response.url || url;
            }, () => url);
        }
        const ref = parseDeezerUrl(target);
        if (!ref) throw new DisTubeError('NOT_SUPPORTED_URL');

        let data;
        try {
            const endpoint = ref.type === 'artist' ? `artist/${ref.id}/top?limit=10` : `${ref.type}/${ref.id}`;
            data = await (await this.fetch(`https://api.deezer.com/${endpoint}`, { signal: AbortSignal.timeout(15_000) })).json();
            if (data?.error) throw new Error(data.error.message || data.error.type);
        } catch (error) {
            log.warn(`Deezer ${ref.type} ${ref.id} lookup failed: ${error.message}`);
            throw new DisTubeError('NO_RESULT', url);
        }
        if (ref.type === 'track') return this.toSong(data, data.album, options);

        const items = ref.type === 'artist' ? data.data : data.tracks?.data;
        const songs = (items || [])
            .filter((item) => item.readable !== false)
            .slice(0, config.bot.maxPlaylistSize)
            .map((item) => this.toSong(item, ref.type === 'album' ? data : item.album, options));
        if (!songs.length) throw new DisTubeError('EMPTY_PLAYLIST');
        return new Playlist({
            source: 'deezer',
            songs,
            id: ref.id,
            name: (ref.type === 'artist' ? items[0]?.artist?.name : data.title) || 'Deezer',
            url: target,
            thumbnail: data.picture_xl || data.cover_xl || songs[0].thumbnail,
        }, options);
    }

    async getArtistRadio(title, artist, options = {}) {
        let artistId = null;
        // YouTube channel names ("ArtistVEVO", "Artist - Topic") make Deezer's search return nothing
        for (const q of [`${title} ${artist || ''}`.trim(), title]) {
            const found = await (await this.fetch(`https://api.deezer.com/search?${new URLSearchParams({ q, limit: 1 })}`, { signal: AbortSignal.timeout(10_000) })).json();
            artistId = found?.data?.[0]?.artist?.id;
            if (artistId) break;
        }
        if (!artistId) return [];
        const data = await (await this.fetch(`https://api.deezer.com/artist/${artistId}/radio?limit=25`, { signal: AbortSignal.timeout(10_000) })).json();
        return (data?.data || [])
            .filter((item) => item.readable !== false)
            .map((item) => this.toSong(item, item.album, options));
    }

    createSearchQuery(song) {
        return [song.name, song.uploader?.name].filter(Boolean).join(' ');
    }

    getRelatedSongs() {
        return [];
    }
}

module.exports = { DeezerPlugin, parseDeezerUrl, isDeezerShortLink };
