'use strict';

const { InfoExtractorPlugin, Playlist, Song, DisTubeError } = require('distube');
const config = require('../config');
const log = require('../core/logger').createLogger('applemusic');

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

function parseAppleMusicUrl(input) {
    let url;
    try {
        url = new URL(input);
    } catch {
        return null;
    }
    if (!/^(geo\.)?music\.apple\.com$/.test(url.hostname.toLowerCase())) return null;
    const match = url.pathname.match(/^\/(?:[a-z]{2}\/)?(playlist|album)\/(?:[^/]+\/)?((?:pl\.)?[\w.-]+)$/i);
    if (!match) return null;
    if (match[1].toLowerCase() === 'album' && url.searchParams.has('i')) return { type: 'track', id: url.searchParams.get('i') };
    return { type: match[1].toLowerCase(), id: match[2] };
}

function artworkUrl(artwork) {
    const template = artwork?.dictionary?.url;
    return template ? template.replace('{w}', '600').replace('{h}', '600').replace('{f}', 'jpg') : undefined;
}

class AppleMusicPlugin extends InfoExtractorPlugin {
    constructor({ fetchImpl = fetch } = {}) {
        super();
        this.fetch = fetchImpl;
    }

    validate(url) {
        return ['album', 'playlist'].includes(parseAppleMusicUrl(url)?.type);
    }

    async resolve(url, options = {}) {
        const ref = parseAppleMusicUrl(url);
        let sections;
        try {
            const response = await this.fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(15_000) });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const json = (await response.text()).match(/<script[^>]*id="serialized-server-data"[^>]*>([\s\S]*?)<\/script>/)?.[1];
            sections = json ? JSON.parse(json).data?.[0]?.data?.sections : null;
        } catch (error) {
            log.warn(`Apple Music ${ref.type} ${ref.id} lookup failed: ${error.message}`);
        }
        if (!sections) throw new DisTubeError('NO_RESULT', url);

        const header = sections.find((section) => section.itemKind === 'containerDetailHeaderLockup')?.items?.[0];
        const cover = artworkUrl(header?.artwork);
        const songs = (sections.find((section) => section.itemKind === 'trackLockup')?.items || [])
            .filter((item) => item.title && !item.isDisabled)
            .slice(0, config.bot.maxPlaylistSize)
            .map((item) => new Song({
                plugin: this,
                source: 'applemusic',
                playFromSource: false,
                id: String(item.contentDescriptor?.identifiers?.storeAdamID || item.id),
                name: item.title,
                url: item.contentDescriptor?.url || url,
                duration: Math.floor((item.duration || 0) / 1000),
                thumbnail: artworkUrl(item.artwork) || cover,
                uploader: { name: item.artistName },
            }, options));
        if (!songs.length) throw new DisTubeError('EMPTY_PLAYLIST');
        return new Playlist({
            source: 'applemusic',
            songs,
            id: ref.id,
            name: header?.title || 'Apple Music',
            url,
            thumbnail: cover || songs[0].thumbnail,
        }, options);
    }

    createSearchQuery(song) {
        return [song.name, song.uploader?.name].filter(Boolean).join(' ');
    }

    getRelatedSongs() {
        return [];
    }
}

module.exports = { AppleMusicPlugin, parseAppleMusicUrl };
