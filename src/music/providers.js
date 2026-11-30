'use strict';

const PROVIDERS = [
    { id: 'youtube', hosts: [/(^|\.)youtube(-nocookie)?\.com$/, /(^|\.)youtu\.be$/] },
    { id: 'soundcloud', hosts: [/(^|\.)soundcloud\.com$/] },
    { id: 'spotify', hosts: [/^(open|play)\.spotify\.com$/, /^spotify(\.app)?\.link$/], identifiers: [/^spotify:[a-z]+:/i] },
    { id: 'applemusic', hosts: [/^(geo\.)?(music|itunes)\.apple\.com$/, /^apple\.co$/] },
    { id: 'deezer', hosts: [/(^|\.)deezer\.com$/, /^(deezer|dzr)\.page\.link$/] },
    { id: 'tidal', hosts: [/(^|\.)tidal\.(com|link)$/] },
    { id: 'yandex', hosts: [/(^|\.)music\.yandex\.(ru|com|kz|by|ua)$/] },
    { id: 'vk', hosts: [/(^|\.)vk\.com$/, /(^|\.)vkvideo\.ru$/] },
    { id: 'qobuz', hosts: [/(^|\.)qobuz\.com$/] },
    { id: 'jiosaavn', hosts: [/(^|\.)jiosaavn\.com$/, /(^|\.)saavn\.com$/] },
    { id: 'mixcloud', hosts: [/(^|\.)mixcloud\.com$/] },
    { id: 'ocremix', hosts: [/(^|\.)ocremix\.org$/], identifiers: [/^OCR\d+$/i] },
    { id: 'clypit', hosts: [/(^|\.)clyp\.it$/] },
    { id: 'reddit', hosts: [/(^|\.)reddit\.com$/, /(^|\.)redd\.it$/] },
    { id: 'getyarn', hosts: [/(^|\.)getyarn\.io$/, /(^|\.)yarn\.co$/] },
    { id: 'tiktok', hosts: [/(^|\.)tiktok\.com$/] },
    { id: 'soundgasm', hosts: [/(^|\.)soundgasm\.net$/] },
    { id: 'pixeldrain', hosts: [/(^|\.)pixeldrain\.com$/] },
    { id: 'tumblr', hosts: [/(^|\.)tumblr\.com$/] },
    { id: 'flowerytts', hosts: [], identifiers: [/^(ftts:\/\/|tts:)/i] },
    { id: 'speechtts', hosts: [], identifiers: [/^speak:/i] },
    { id: 'pornhub', hosts: [/(^|\.)pornhub\.com$/, /(^|\.)pornhubpremium\.com$/], identifiers: [/^phsearch1?:.+/i] },
];

const NSFW_PROVIDERS = new Set(['pornhub']);

function providerOf(query) {
    const input = String(query || '').trim();
    const identified = PROVIDERS.find((provider) => provider.identifiers?.some((pattern) => pattern.test(input)));
    if (identified) return identified.id;
    let url;
    try {
        url = new URL(input);
    } catch {
        return 'youtube';
    }
    if (!['http:', 'https:'].includes(url.protocol)) return 'youtube';
    if (/\.streamdeckaudio$/i.test(url.pathname)) return 'streamdeck';
    const hostname = url.hostname.toLowerCase();
    const provider = PROVIDERS.find((entry) => entry.hosts.some((pattern) => pattern.test(hostname)));
    if (provider) return provider.id;
    return /\.(mp3|wav|ogg)$/i.test(url.pathname) ? 'direct' : null;
}

function aliasQuery(query) {
    const input = String(query || '').trim();
    if (/^OCR\d+$/i.test(input)) return `https://ocremix.org/remix/${input.toUpperCase()}`;
    if (/^phsearch:/i.test(input)) return `phsearch1:${input.slice('phsearch:'.length).trim()}`;
    const spotify = input.match(/^spotify:(track|album|playlist|artist):(\w+)$/i);
    if (spotify) return `https://open.spotify.com/${spotify[1].toLowerCase()}/${spotify[2]}`;
    return input;
}

module.exports = { providerOf, aliasQuery, NSFW_PROVIDERS };
