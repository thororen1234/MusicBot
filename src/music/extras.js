'use strict';

const crypto = require('crypto');
const path = require('path');
const { Readable } = require('stream');
const { PlayableExtractorPlugin, Song, DisTubeError } = require('distube');
const config = require('../config');
const { getRelay } = require('./relay');
const { relayStream } = require('./plugins');

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const UPLOAD_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac', '.wma', '.opus', '.webm', '.mp4', '.mkv', '.avi', '.mov']);

async function fetchStream(url, signal) {
    const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    return Readable.fromWeb(response.body);
}

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');

class TtsPlugin extends PlayableExtractorPlugin {
    constructor({ relay = getRelay() } = {}) {
        super();
        this.relay = relay;
    }

    validate(query) {
        return /^(ftts:\/\/|tts:|speak:)/i.test(String(query || '').trim());
    }

    async resolve(query, options = {}) {
        const input = String(query).trim();
        if (/^speak:/i.test(input)) {
            const text = input.slice('speak:'.length).trim();
            if (!text) throw new DisTubeError('TTS_EMPTY', 'No text to speak');
            if (text.length > 200) throw new DisTubeError('TTS_TOO_LONG', 'Google TTS text is limited to 200 characters');
            const params = new URLSearchParams({ tl: config.speechTts.language, q: text, ie: 'UTF-8', total: '1', idx: '0', textlen: String(text.length), client: 'tw-ob' });
            return new Song({
                plugin: this,
                source: 'speechtts',
                playFromSource: true,
                id: hash(`${config.speechTts.language}:${text}`),
                name: `Speaking ${text}`,
                url: `https://translate.google.com/translate_tts?${params}`,
                duration: 0,
                uploader: { name: 'Google TTS' },
            }, options);
        }

        let text = input.replace(/^tts:/i, '');
        let settings = new URLSearchParams();
        if (/^ftts:\/\//i.test(input)) {
            const [encoded, ...rest] = input.slice('ftts://'.length).split('?');
            try {
                text = decodeURIComponent(encoded);
            } catch {
                text = encoded;
            }
            settings = new URLSearchParams(rest.join('?'));
        }
        text = text.trim();
        if (!text) throw new DisTubeError('TTS_EMPTY', 'No text to speak');
        if (text.length > 2048) throw new DisTubeError('TTS_TOO_LONG', 'Flowery TTS text is limited to 2048 characters');
        const params = new URLSearchParams({
            text,
            translate: settings.get('translate') ?? String(config.floweryTts.translate),
            silence: settings.get('silence') ?? String(config.floweryTts.silence),
            speed: settings.get('speed') ?? String(config.floweryTts.speed),
            audio_format: settings.get('audio_format') ?? config.floweryTts.audioFormat,
        });
        const voice = settings.get('voice') ?? config.floweryTts.voice;
        if (voice) params.set('voice', voice);
        return new Song({
            plugin: this,
            source: 'flowerytts',
            playFromSource: true,
            id: hash(text),
            name: text,
            url: `${config.floweryTts.apiUrl}?${params}`,
            duration: 0,
            uploader: { name: 'Flowery TTS' },
        }, options);
    }

    getStreamURL(song) {
        return relayStream(this.relay, { stream: (signal) => fetchStream(song.url, signal) });
    }

    getRelatedSongs() {
        return [];
    }
}

class StreamDeckPlugin extends PlayableExtractorPlugin {
    constructor({ relay = getRelay() } = {}) {
        super();
        this.relay = relay;
    }

    validate(url) {
        try {
            const parsed = new URL(url);
            return ['http:', 'https:'].includes(parsed.protocol) && parsed.pathname.toLowerCase().endsWith('.streamdeckaudio');
        } catch {
            return false;
        }
    }

    async resolve(url, options = {}) {
        const name = path.basename(new URL(url).pathname).replace(/\.streamdeckaudio$/i, '');
        return new Song({
            plugin: this,
            source: 'streamdeck',
            playFromSource: true,
            id: hash(url),
            name: name || 'Stream Deck audio',
            url,
            duration: 0,
            uploader: { name: 'Elgato Stream Deck' },
        }, options);
    }

    getStreamURL(song) {
        // Stream Deck sound files are audio with every byte XORed with 0x5E.
        return relayStream(this.relay, {
            stream: async function* (signal) {
                for await (const chunk of await fetchStream(song.url, signal)) {
                    const decoded = Buffer.from(chunk);
                    for (let index = 0; index < decoded.length; index++) decoded[index] ^= 0x5e;
                    yield decoded;
                }
            },
        });
    }

    getRelatedSongs() {
        return [];
    }
}

class UploadPlugin extends PlayableExtractorPlugin {
    constructor({ relay = getRelay() } = {}) {
        super();
        this.relay = relay;
    }

    validate() {
        return false;
    }

    async resolve(attachment, options = {}) {
        if (attachment.size > config.uploads.maxBytes) throw new DisTubeError('UPLOAD_TOO_LARGE', `Uploads are limited to ${config.uploads.maxMegabytes} MB`);
        const extension = path.extname(attachment.name).toLowerCase();
        if (!UPLOAD_EXTENSIONS.has(extension) && !/^(audio|video)\//i.test(attachment.contentType || '')) {
            throw new DisTubeError('UPLOAD_UNSUPPORTED', `Unsupported upload type ${extension || attachment.contentType || 'unknown'}`);
        }
        return new Song({
            plugin: this,
            source: 'upload',
            playFromSource: true,
            id: attachment.id || hash(attachment.url),
            name: path.basename(attachment.name, extension) || attachment.name,
            url: attachment.url,
            duration: 0,
            uploader: { name: 'Discord upload' },
        }, options);
    }

    getStreamURL(song) {
        return relayStream(this.relay, { stream: (signal) => fetchStream(song.url, signal) });
    }

    getRelatedSongs() {
        return [];
    }
}

module.exports = { TtsPlugin, StreamDeckPlugin, UploadPlugin };
