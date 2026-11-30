'use strict';

const { PlayableExtractorPlugin, Playlist, DisTubeError } = require('distube');
const config = require('../config');
const { providerOf } = require('./providers');
const { parseTidalUrl } = require('./tidal');
const { parseAppleMusicUrl } = require('./applemusic');
const { parseDeezerUrl, isDeezerShortLink } = require('./deezer');
const { normalizeTitle, isExactTrackMatch } = require('./match');
const log = require('../core/logger').createLogger('songlink');

const SPOTIFY_COLLECTION = /^https?:\/\/(open|play)\.spotify\.com\/(?:intl-[\w-]+\/)?(album|playlist|artist)\//i;

class SongLinkPlugin extends PlayableExtractorPlugin {
    constructor({ youtube, tidal, spotify, fetchImpl = fetch }) {
        super();
        this.youtube = youtube;
        this.tidal = tidal;
        this.spotify = spotify;
        this.fetch = fetchImpl;
    }

    validate(url) {
        if (!config.songlink.apiUrl || !['spotify', 'applemusic', 'deezer', 'tidal'].includes(providerOf(url))) return false;
        if (SPOTIFY_COLLECTION.test(url) || isDeezerShortLink(url)) return false;
        if (['album', 'playlist'].includes(parseAppleMusicUrl(url)?.type)) return false;
        return !['album', 'playlist', 'artist'].includes(parseDeezerUrl(url)?.type);
    }

    async resolve(url, options = {}) {
        const tidalLink = providerOf(url) === 'tidal';
        if (tidalLink && this.tidal.validate(url)) {
            try {
                return await this.tidal.resolve(url, options);
            } catch (error) {
                log.warn(`Tidal could not play ${url}: ${error.message}`);
            }
        }
        const source = tidalLink && this.tidal.configured ? 'tidal' : options.metadata?.source;

        const params = new URLSearchParams({ url, songIfSingle: 'true' });
        if (config.songlink.apiKey) params.set('key', config.songlink.apiKey);
        let response = null;
        let data = null;
        try {
            response = await this.fetch(`${config.songlink.apiUrl}/v1/links?${params}`, { signal: AbortSignal.timeout(20_000) });
            data = await response.json().catch(() => null);
        } catch (error) {
            log.warn(`SongLink lookup failed for ${url}: ${error.message}`);
        }
        if (!response?.ok || !data) {
            if (providerOf(url) === 'spotify' && this.spotify.validate(url)) return this.spotify.resolve(url, options);
            const code = data?.code;
            let reason = 'SONGLINK_FAILED';
            if (response?.status === 401) reason = 'SONGLINK_INVALID_KEY';
            else if (code === 'platform_not_configured') reason = 'SONGLINK_PLATFORM_UNAVAILABLE';
            else if (code === 'could_not_resolve_entity' || code === 'invalid_url' || response?.status === 404) reason = 'SONGLINK_NOT_FOUND';
            throw new DisTubeError(reason, `SongLink lookup failed (${code || response?.status || 'no response'})`);
        }
        const entity = data.entitiesByUniqueId?.[data.entityUniqueId] || {};
        const links = data.linksByPlatform || {};

        if (source === 'tidal' && this.tidal.configured) {
            if (links.tidal?.url && parseTidalUrl(links.tidal.url)) {
                try {
                    const result = await this.tidal.resolve(links.tidal.url, options);
                    const exact = !entity.title || (result instanceof Playlist
                        ? normalizeTitle(entity.title) === normalizeTitle(result.name)
                        : isExactTrackMatch({ title: entity.title, artist: entity.artistName }, { title: result.name, artist: result.uploader.name }));
                    if (exact) return result;
                } catch (error) {
                    log.warn(`Tidal could not play ${links.tidal.url}: ${error.message}`);
                }
            }
            if (entity.type !== 'album' && entity.title) {
                try {
                    const target = { title: entity.title, artist: entity.artistName };
                    const songs = await this.tidal.search([entity.title, entity.artistName].filter(Boolean).join(' '), 5, options);
                    const match = songs.find((song) => isExactTrackMatch(target, { title: song.name, artist: song.uploader.name }));
                    if (match) return match;
                } catch (error) {
                    log.warn(`Tidal search failed for ${url}: ${error.message}`);
                }
            }
        }

        const youtubeUrl = links.youtube?.url || links.youtubeMusic?.url;
        if (entity.type === 'album' && !youtubeUrl) throw new DisTubeError('SONGLINK_ALBUM_UNSUPPORTED', 'Albums have no YouTube match');
        if (!config.providers.isEnabled('youtube')) throw new DisTubeError('PROVIDER_DISABLED', config.providers.displayName('youtube'));

        let song = youtubeUrl && this.youtube.validate(youtubeUrl)
            ? await this.youtube.resolve(youtubeUrl, options).catch((error) => log.warn(`YouTube could not resolve ${youtubeUrl}: ${error.message}`))
            : null;
        if (!song && entity.title) song = await this.youtube.searchSong([entity.title, entity.artistName].filter(Boolean).join(' '), options);
        if (!song) {
            if (providerOf(url) === 'spotify' && this.spotify.validate(url)) return this.spotify.resolve(url, options);
            throw new DisTubeError('SONGLINK_NOT_FOUND', `No match for ${url}`);
        }
        if (song instanceof Playlist) return song;
        song.name = entity.title || song.name;
        song.uploader = { ...song.uploader, name: entity.artistName || song.uploader?.name };
        song.thumbnail = entity.thumbnailUrl || song.thumbnail;
        return song;
    }

    getStreamURL(song) {
        return song.plugin.getStreamURL(song);
    }

    getRelatedSongs() {
        return [];
    }
}

module.exports = { SongLinkPlugin };
