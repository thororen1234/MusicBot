'use strict';

const crypto = require('crypto');
const { ExtractorPlugin, Playlist, Song, DisTubeError } = require('distube');
const config = require('../config');
const ytdlp = require('./ytdlp');
const { getRelay } = require('./relay');
const { relayStream, guildIdOf } = require('./plugins');
const { isExactQueryMatch } = require('./match');
const log = require('../core/logger').createLogger('tidal');

function parseTidalUrl(input) {
    let url;
    try {
        url = new URL(input);
    } catch {
        return null;
    }
    if (!/(^|\.)tidal\.com$/.test(url.hostname.toLowerCase())) return null;
    const path = url.pathname.replace(/^\/browse/, '');
    const trackInAlbum = path.match(/^\/album\/\d+\/track\/(\d+)/);
    if (trackInAlbum) return { type: 'track', id: trackInAlbum[1] };
    const match = path.match(/^\/(track|album)\/(\d+)/) || path.match(/^\/(playlist)\/([0-9a-f-]{36})/i);
    return match ? { type: match[1], id: match[2] } : null;
}

function coverUrl(coverArt) {
    if (!coverArt || !/^[0-9a-f-]{36}$/i.test(coverArt)) return undefined;
    return `https://resources.tidal.com/images/${coverArt.replace(/-/g, '/')}/640x640.jpg`;
}

class TidalPlugin extends ExtractorPlugin {
    constructor({ relay = getRelay(), fetchImpl = fetch } = {}) {
        super();
        this.relay = relay;
        this.fetch = fetchImpl;
    }

    get configured() {
        const { url, username, password } = config.tidal;
        return config.providers.isEnabled('tidal') && Boolean(url && username && password);
    }

    authParams() {
        const salt = crypto.randomBytes(8).toString('hex');
        return {
            u: config.tidal.username,
            t: crypto.createHash('md5').update(config.tidal.password + salt).digest('hex'),
            s: salt,
            v: '1.16.1',
            c: 'MusicBot',
        };
    }

    async request(endpoint, params = {}) {
        let response;
        let data;
        try {
            response = await this.fetch(`${config.tidal.url}/rest/${endpoint}?${new URLSearchParams({ ...this.authParams(), f: 'json', ...params })}`, {
                signal: AbortSignal.timeout(15_000),
            });
            data = response.ok ? (await response.json())?.['subsonic-response'] : null;
        } catch (error) {
            throw new DisTubeError('TIDAL_FAILED', `Tidal ${endpoint} failed (${error.message})`);
        }
        if (data?.status === 'ok') return data;
        const reason = data?.error?.message || `HTTP ${response.status}`;
        if (response.status === 401 || data?.error?.code === 40 || data?.error?.code === 41) throw new DisTubeError('TIDAL_AUTH_FAILED', `Tidal ${endpoint} failed (${reason})`);
        throw new DisTubeError(data?.error?.code === 70 ? 'TIDAL_NOT_FOUND' : 'TIDAL_FAILED', `Tidal ${endpoint} failed (${reason})`);
    }

    toSong(song, options = {}) {
        return new Song({
            plugin: this,
            source: 'tidal',
            playFromSource: true,
            id: String(song.id),
            name: song.title || String(song.id),
            url: `https://tidal.com/browse/track/${song.id}`,
            duration: Number(song.duration) || 0,
            thumbnail: coverUrl(song.coverArt),
            uploader: { name: song.artist || undefined },
        }, options);
    }

    validate(url) {
        return this.configured && parseTidalUrl(url) !== null;
    }

    async resolve(url, options = {}) {
        const ref = parseTidalUrl(url);
        if (!ref) throw new DisTubeError('NOT_SUPPORTED_URL');
        if (ref.type === 'track') {
            const data = await this.request('getSong', { id: ref.id });
            if (!data.song) throw new DisTubeError('TIDAL_NOT_FOUND', `Tidal track ${ref.id} not found`);
            return this.toSong(data.song, options);
        }
        const collection = ref.type === 'album'
            ? (await this.request('getAlbum', { id: ref.id })).album
            : (await this.request('getPlaylist', { id: ref.id })).playlist;
        const songs = (collection?.song || collection?.entry || []).slice(0, config.bot.maxPlaylistSize).map((song) => this.toSong(song, options));
        if (!songs.length) throw new DisTubeError('EMPTY_PLAYLIST');
        return new Playlist({
            source: 'tidal',
            songs,
            id: ref.id,
            name: collection.name || collection.title || 'Tidal',
            url: `https://tidal.com/browse/${ref.type}/${ref.id}`,
            thumbnail: coverUrl(collection.coverArt) || songs[0].thumbnail,
        }, options);
    }

    async search(query, limit = 5, options = {}) {
        const data = await this.request('search3', { query, songCount: String(limit), albumCount: '0', artistCount: '0' });
        return (data.searchResult3?.song || []).slice(0, limit).map((song) => this.toSong(song, options));
    }

    async searchSong(query, options = {}) {
        if (options.metadata?.source !== 'tidal' || !this.configured) return null;
        try {
            const songs = await this.search(query, 5, options);
            return songs.find((song) => isExactQueryMatch(query, { title: song.name, artist: song.uploader.name })) || null;
        } catch (error) {
            log.warn(`Tidal search failed for "${query}": ${error.message}`);
            return null;
        }
    }

    getStreamURL(song) {
        const params = new URLSearchParams({ ...this.authParams(), id: song.id });
        return relayStream(this.relay, { url: `${config.tidal.url}/rest/stream?${params}`, proxy: ytdlp.proxyFor(guildIdOf(song)) });
    }

    async getRelatedSongs(song) {
        if (!this.configured || !song?.id) return [];
        const data = await this.request('getSimilarSongs', { id: song.id, count: '20' }).catch((error) => {
            if (error.errorCode !== 'TIDAL_NOT_FOUND') log.warn(`Tidal similar songs failed for "${song.name}": ${error.message}`);
            return null;
        });
        return (data?.similarSongs?.song || []).map((item) => this.toSong(item, { member: song.member, metadata: song.metadata }));
    }
}

module.exports = { TidalPlugin, parseTidalUrl, coverUrl };
