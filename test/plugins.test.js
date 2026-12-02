'use strict';

const { fakeMember } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Playlist, Song } = require('distube');
const { YouTubePlugin, GenericPlugin, RelayedSoundCloudPlugin, parseYouTubeUrl, youtubeInfo, streamTtl } = require('../src/music/plugins');
const { TtsPlugin, StreamDeckPlugin, UploadPlugin } = require('../src/music/extras');

const VIDEO = 'dQw4w9WgXcQ';
const streamUrl = (id) => `https://rr1.googlevideo.com/videoplayback?id=${id}&expire=${Math.floor(Date.now() / 1000) + 6 * 3600}`;

// Records what would be handed to the relay instead of starting downloads.
function fakeRelay({ failWarm = null } = {}) {
    const registered = [];
    return {
        registered,
        async register(source) {
            registered.push(source);
            return `http://127.0.0.1:1/${registered.length}`;
        },
        async warm(url) {
            if (failWarm) throw failWarm;
            return url;
        },
    };
}

function fakeRunner(handler) {
    const calls = [];
    const runner = async (target, args, options) => {
        calls.push({ target, args, options });
        return handler(target, args, options);
    };
    runner.calls = calls;
    return runner;
}

const fullInfo = (id = VIDEO, extra = {}) => ({
    id, title: `Title ${id}`, duration: 213, uploader: 'Rick Astley', uploader_url: 'https://youtube.com/@rick',
    view_count: 10, age_limit: 0, url: streamUrl(id), ...extra,
});

test('parseYouTubeUrl handles every common URL shape', () => {
    const cases = [
        [`https://www.youtube.com/watch?v=${VIDEO}`, { type: 'video', id: VIDEO }],
        [`https://youtu.be/${VIDEO}?si=abc`, { type: 'video', id: VIDEO }],
        [`https://m.youtube.com/watch?v=${VIDEO}&t=10`, { type: 'video', id: VIDEO }],
        [`https://music.youtube.com/watch?v=${VIDEO}`, { type: 'video', id: VIDEO }],
        [`https://www.youtube.com/shorts/${VIDEO}`, { type: 'video', id: VIDEO }],
        [`https://www.youtube.com/live/${VIDEO}`, { type: 'video', id: VIDEO }],
        ['https://www.youtube.com/playlist?list=PL1234567890', { type: 'playlist', id: 'PL1234567890' }],
        [`https://www.youtube.com/watch?v=${VIDEO}&list=PL1234567890`, { type: 'playlist', id: 'PL1234567890' }],
        [`https://www.youtube.com/watch?v=${VIDEO}&list=RD${VIDEO}`, { type: 'video', id: VIDEO }],
        ['https://music.youtube.com/browse/VLPL1234567890', { type: 'playlist', id: 'PL1234567890' }],
        ['https://music.youtube.com/browse/MPREb_abc123', { type: 'album', id: 'MPREb_abc123' }],
        ['https://www.youtube.com/channel/abc', null],
        ['https://soundcloud.com/a/b', null],
        ['not a url', null],
        ['https://www.youtube.com/watch?v=short', null],
    ];
    for (const [url, expected] of cases) assert.deepEqual(parseYouTubeUrl(url), expected, url);
});

test('youtubeInfo builds stable URLs and thumbnails, handles live and age limits', () => {
    const info = youtubeInfo({ id: VIDEO, title: 'T', duration: 100, channel: 'C', age_limit: 18 });
    assert.equal(info.url, `https://www.youtube.com/watch?v=${VIDEO}`);
    assert.equal(info.thumbnail, `https://i.ytimg.com/vi/${VIDEO}/hqdefault.jpg`);
    assert.equal(info.uploader.name, 'C');
    assert.equal(info.ageRestricted, true);
    const live = youtubeInfo({ id: VIDEO, title: 'L', duration: 999, live_status: 'is_live' });
    assert.equal(live.isLive, true);
    assert.equal(live.duration, 0);
});

test('streamTtl follows the googlevideo expiry with a safety margin', () => {
    const ttl = streamTtl(streamUrl('x'));
    assert.ok(ttl > 3600_000 && ttl <= 4 * 3600_000);
    assert.equal(streamTtl('https://example.com/a.mp3'), 3600_000);
    assert.equal(streamTtl(`https://x/?expire=${Math.floor(Date.now() / 1000)}`), 60_000);
});

test('resolving a video needs a single yt-dlp call for metadata and stream', async () => {
    const runner = fakeRunner(() => fullInfo(VIDEO, { format_id: '251' }));
    const relay = fakeRelay();
    const plugin = new YouTubePlugin({ runner, relay });
    const member = fakeMember();
    const song = await plugin.resolve(`https://youtu.be/${VIDEO}`, { member, metadata: { requesterId: member.id } });
    assert.ok(song instanceof Song);
    assert.equal(song.name, `Title ${VIDEO}`);
    assert.equal(song.duration, 213);
    assert.equal(song.metadata.requesterId, member.id);
    assert.equal(await plugin.getStreamURL(song), 'http://127.0.0.1:1/1');
    assert.equal(runner.calls.length, 1, 'the stream reuses the info from resolve');
    assert.equal(relay.registered[0].info.format_id, '251', 'the relay downloads the already chosen format');
    assert.ok(runner.calls[0].args.includes('--no-playlist'));
});

test('playlists are resolved flat and skip private/deleted entries', async () => {
    const runner = fakeRunner(() => ({
        id: 'PL1', title: 'My list', entries: [
            { id: 'aaaaaaaaaaa', title: 'A', duration: 100 },
            { id: 'bbbbbbbbbbb', title: '[Private video]' },
            { id: 'ccccccccccc', title: 'C', duration: 50 },
            null,
        ],
    }));
    const plugin = new YouTubePlugin({ runner });
    const playlist = await plugin.resolve('https://www.youtube.com/playlist?list=PL1', {});
    assert.ok(playlist instanceof Playlist);
    assert.equal(playlist.name, 'My list');
    assert.deepEqual(playlist.songs.map((s) => s.id), ['aaaaaaaaaaa', 'ccccccccccc']);
    assert.ok(runner.calls[0].args.includes('--flat-playlist'));
    await assert.rejects(new YouTubePlugin({ runner: fakeRunner(() => ({ entries: [] })) }).resolve('https://www.youtube.com/playlist?list=PL2', {}));
});

test('searchSong caches results and the stream info; concurrent calls share one process', async () => {
    const runner = fakeRunner(async () => {
        await new Promise((r) => setTimeout(r, 20));
        return { entries: [fullInfo(VIDEO, { format_id: '251' })] };
    });
    const relay = fakeRelay();
    const plugin = new YouTubePlugin({ runner, relay });
    const [a, b] = await Promise.all([plugin.searchSong('never gonna', {}), plugin.searchSong('Never Gonna', {})]);
    assert.equal(a.id, VIDEO);
    assert.equal(b.id, VIDEO);
    assert.notEqual(a, b, 'each call gets its own Song object');
    await plugin.getStreamURL(a);
    assert.equal(runner.calls.length, 1);
    assert.equal(runner.calls[0].target, 'ytsearch1:never gonna');
    assert.equal(relay.registered[0].info.id, VIDEO);
});

test('searchSong falls back to SoundCloud when YouTube fails, and marks the song', async () => {
    const scSong = new Song({ source: 'soundcloud', playFromSource: true, id: 'sc1', name: 'SC version', url: 'https://soundcloud.com/a/b' });
    const fallback = { searchSong: async () => scSong };
    const plugin = new YouTubePlugin({ runner: fakeRunner(() => { throw new Error('Sign in to confirm'); }), relay: fakeRelay(), fallback });
    const song = await plugin.searchSong('x', {});
    assert.equal(song, scSong);
    assert.equal(song.fallbackFrom, 'youtube');
    assert.match(plugin.lastSearchError.message, /Sign in/);
    assert.ok(plugin.lastSearchErrorAt > 0);
});

test('without a fallback (or when it finds nothing) the YouTube error is reported', async () => {
    const failing = () => { throw new Error('Sign in to confirm'); };
    await assert.rejects(new YouTubePlugin({ runner: fakeRunner(failing), relay: fakeRelay() }).searchSong('x', {}), /Sign in/);
    const empty = { searchSong: async () => { throw new Error('SOUNDCLOUD_PLUGIN_NO_RESULT'); } };
    await assert.rejects(new YouTubePlugin({ runner: fakeRunner(failing), relay: fakeRelay(), fallback: empty }).searchSong('x', {}), /Sign in/);
    const none = new YouTubePlugin({ runner: fakeRunner(() => ({ entries: [] })), relay: fakeRelay() });
    assert.equal(await none.searchSong('nothing', {}), null, 'no results at all may still try the next source');
});

test('a YouTube stream that fails (403) plays the same song from SoundCloud', async () => {
    const scSong = new Song({ source: 'soundcloud', playFromSource: true, id: 'sc1', name: 'SC', url: 'https://soundcloud.com/a/b' });
    const queries = [];
    const fallback = {
        searchSong: async (query) => { queries.push(query); return scSong; },
        getStreamURL: async () => 'http://127.0.0.1:1/sc',
    };
    const relay = fakeRelay({ failWarm: new Error('HTTP Error 403: Forbidden') });
    const plugin = new YouTubePlugin({ runner: fakeRunner(() => fullInfo(VIDEO, { format_id: '251' })), relay, fallback });
    const song = new Song({ plugin, source: 'youtube', playFromSource: true, id: VIDEO, name: 'Susamam', url: `https://www.youtube.com/watch?v=${VIDEO}`, uploader: { name: 'Sagopa' } });
    assert.equal(await plugin.getStreamURL(song), 'http://127.0.0.1:1/sc');
    assert.equal(song.fallbackFrom, 'youtube');
    assert.deepEqual(queries, ['Susamam Sagopa']);

    const strict = new YouTubePlugin({ runner: fakeRunner(() => fullInfo(VIDEO, { format_id: '251' })), relay });
    const strictSong = new Song({ plugin: strict, source: 'youtube', playFromSource: true, id: VIDEO, name: 'Susamam', url: `https://www.youtube.com/watch?v=${VIDEO}` });
    await assert.rejects(strict.getStreamURL(strictSong), /403/);
});

test('stream info is extracted once per song; prefetch uses low priority and starts no download', async () => {
    const runner = fakeRunner((target) => ({ ...fullInfo(target.slice(-11)), format_id: '251' }));
    const relay = fakeRelay();
    const plugin = new YouTubePlugin({ runner, relay });
    const song = new Song({ plugin, source: 'youtube', playFromSource: true, id: VIDEO, name: 'x', url: `https://www.youtube.com/watch?v=${VIDEO}` });
    await plugin.prefetch(song);
    assert.equal(runner.calls[0].options.priority, 'low');
    assert.equal(relay.registered.length, 0, 'prefetch does not download');
    await Promise.all([plugin.getStreamURL(song), plugin.getStreamURL(song)]);
    assert.equal(runner.calls.length, 1);
    const broken = new YouTubePlugin({ runner: fakeRunner(() => ({})), relay });
    const brokenSong = new Song({ plugin: broken, source: 'youtube', playFromSource: true, id: VIDEO, name: 'x', url: `https://www.youtube.com/watch?v=${VIDEO}` });
    await assert.rejects(broken.getStreamURL(brokenSong), /NO_STREAM_URL|x/);
});

test('related songs exclude the current song, shorts and very long videos', async () => {
    const runner = fakeRunner(() => ({
        entries: [
            { id: VIDEO, title: 'self', duration: 200 },
            { id: 'aaaaaaaaaaa', title: 'ok', duration: 200 },
            { id: 'bbbbbbbbbbb', title: 'short', duration: 30 },
            { id: 'ccccccccccc', title: 'mix', duration: 3600 },
            { id: 'ddddddddddd', title: 'unknown length' },
        ],
    }));
    const plugin = new YouTubePlugin({ runner });
    const current = new Song({ plugin, source: 'youtube', playFromSource: true, id: VIDEO, name: 'x', url: 'u' });
    const related = await plugin.getRelatedSongs(current);
    assert.deepEqual(related.map((s) => s.id), ['aaaaaaaaaaa', 'ddddddddddd']);
    assert.equal(runner.calls[0].target, `https://www.youtube.com/watch?v=${VIDEO}&list=RD${VIDEO}`);
    assert.deepEqual(await plugin.getRelatedSongs({ id: 'sc-123' }), []);
});

test('search() returns metadata for the /search menu', async () => {
    const plugin = new YouTubePlugin({ runner: fakeRunner(() => ({ entries: [{ id: 'aaaaaaaaaaa', title: 'A', duration: 10 }, { id: 'bad' }] })) });
    const results = await plugin.search('query', 5);
    assert.equal(results.length, 1);
    assert.equal(results[0].name, 'A');
});

test('GenericPlugin handles single media and playlists from other sites', async () => {
    const relay = fakeRelay();
    const single = new GenericPlugin({ relay, runner: fakeRunner(() => ({ id: 1, title: 'Track', extractor_key: 'Bandcamp', duration: 60, format_id: 'mp3', url: 'https://cdn/x.mp3', webpage_url: 'https://band.bandcamp.com/track/x' })) });
    assert.equal(single.validate('https://example.com/x'), true);
    assert.equal(single.validate('file:///etc/passwd'), false);
    const song = await single.resolve('https://band.bandcamp.com/track/x', {});
    assert.equal(song.source, 'bandcamp');
    assert.equal(await single.getStreamURL(song), 'http://127.0.0.1:1/1');
    assert.equal(relay.registered[0].info.url, 'https://cdn/x.mp3');

    const list = new GenericPlugin({ relay, runner: fakeRunner(() => ({ id: 'al', title: 'Album', entries: [{ id: 1, title: 'a', url: 'https://x/1' }, { id: 2, title: 'b', url: 'https://x/2' }] })) });
    const playlist = await list.resolve('https://x/album', {});
    assert.equal(playlist.songs.length, 2);
});

test('a SoundCloud fallback song is streamed by its own plugin', async () => {
    const scPlugin = { getStreamURL: async () => 'http://127.0.0.1:1/sc' };
    const yt = new YouTubePlugin({ runner: fakeRunner(() => { throw new Error('must not extract'); }), relay: fakeRelay() });
    const scSong = new Song({ plugin: scPlugin, source: 'soundcloud', playFromSource: true, id: 'sc', name: 'SC', url: 'https://soundcloud.com/a/b' });
    assert.equal(await yt.getStreamURL(scSong), 'http://127.0.0.1:1/sc');
});

test('after 3 refused YouTube streams, SoundCloud is used directly for a while', async () => {
    const scSong = new Song({ source: 'soundcloud', playFromSource: true, id: 'sc1', name: 'SC', url: 'https://soundcloud.com/a/b' });
    const fallback = { searchSong: async () => scSong, getStreamURL: async () => 'http://127.0.0.1:1/sc' };
    const relay = fakeRelay({ failWarm: new Error('HTTP Error 403: Forbidden') });
    const runner = fakeRunner(() => fullInfo(VIDEO, { format_id: '251' }));
    const plugin = new YouTubePlugin({ runner, relay, fallback });
    const song = () => new Song({ plugin, source: 'youtube', playFromSource: true, id: VIDEO, name: 'S', url: `https://www.youtube.com/watch?v=${VIDEO}` });
    for (let i = 0; i < 3; i++) assert.equal(await plugin.getStreamURL(song()), 'http://127.0.0.1:1/sc');
    assert.equal(relay.registered.length, 3);
    assert.ok(plugin.skipYouTubeUntil > Date.now());
    assert.equal(await plugin.getStreamURL(song()), 'http://127.0.0.1:1/sc');
    assert.equal(relay.registered.length, 3, 'YouTube is not tried while paused');
    plugin.skipYouTubeUntil = Date.now() - 1;
    await plugin.getStreamURL(song());
    assert.equal(relay.registered.length, 4, 'YouTube is tried again after the pause');
});

test('YouTube Music album pages resolve through yt-dlp as playlists', async () => {
    const runner = fakeRunner(() => ({ id: 'OLAK5uy_x', title: 'Album', entries: [{ id: VIDEO, title: 'One' }] }));
    const plugin = new YouTubePlugin({ runner, relay: fakeRelay() });
    const playlist = await plugin.resolve('https://music.youtube.com/browse/MPREb_abc123', { member: fakeMember() });
    assert.equal(runner.calls[0].target, 'https://music.youtube.com/browse/MPREb_abc123');
    assert.equal(playlist.url, 'https://music.youtube.com/browse/MPREb_abc123');
    assert.equal(playlist.songs.length, 1);
});

test('SoundCloud profiles go to yt-dlp, previews are skipped in search and play the full song from YouTube', async () => {
    const relay = fakeRelay();
    const plugin = new RelayedSoundCloudPlugin({ relay });
    assert.equal(plugin.validate('https://soundcloud.com/artist/song'), true);
    assert.equal(plugin.validate('https://soundcloud.com/artist/sets/album'), true);
    assert.equal(plugin.validate('https://soundcloud.com/artist'), false);
    assert.equal(plugin.validate('https://soundcloud.com/artist/tracks'), false);

    const scSong = (duration) => new Song({ plugin, source: 'soundcloud', playFromSource: true, id: String(duration), name: 'Song', url: 'https://soundcloud.com/artist/song', duration, uploader: { name: 'Label' } });
    const drm = { format: { protocol: 'ctr-encrypted-hls' } };
    const hls = { format: { protocol: 'hls' } };
    plugin.soundcloud.util = { resolveTrack: async (url) => ({ media: { transcodings: url.endsWith('drm') ? [drm] : [drm, hls] } }) };
    plugin.search = async () => [scSong(30), Object.assign(scSong(250), { url: 'https://soundcloud.com/label/drm' }), scSong(200)];
    assert.equal((await plugin.searchSong('song', {})).duration, 200);

    const streamed = [];
    plugin.soundcloud.util = {
        resolveTrack: async () => ({ title: 'Song', policy: 'SNIP', publisher_metadata: { artist: 'Artist' }, media: { transcodings: [{ snipped: true }] } }),
        streamLink: async (track) => { streamed.push(track); return 'https://cf-media.sndcdn.com/x'; },
    };
    const searches = [];
    plugin.youtube = { searchInfo: async (query) => { searches.push(query); return fullInfo(VIDEO, { format_id: '251', duration: 215 }); } };
    const preview = scSong(30);
    await plugin.getStreamURL(preview);
    assert.deepEqual(searches, ['Song Artist']);
    assert.equal(relay.registered[0].info.id, VIDEO);
    assert.equal(preview.duration, 215);
    assert.equal(streamed.length, 0);

    plugin.soundcloud.util.resolveTrack = async () => ({ title: 'Song', policy: 'ALLOW', media: { transcodings: [{ snipped: false }] } });
    await plugin.getStreamURL(scSong(200));
    assert.equal(relay.registered[1].url, 'https://cf-media.sndcdn.com/x');

    plugin.soundcloud.util.resolveTrack = async () => ({ title: 'Song', policy: 'MONETIZE', media: { transcodings: [drm, hls] } });
    await plugin.getStreamURL(scSong(200));
    assert.deepEqual(streamed.at(-1).media.transcodings, [hls]);

    plugin.soundcloud.util.resolveTrack = async () => ({ title: 'Song', policy: 'MONETIZE', media: { transcodings: [drm] } });
    await plugin.getStreamURL(scSong(200));
    assert.equal(relay.registered[3].info.id, VIDEO);
    plugin.youtube = null;
    await assert.rejects(plugin.getStreamURL(scSong(200)), /DRM protected/);
});

test('SoundCloud previews play an exact Tidal match when Tidal is the chosen source', async () => {
    const relay = fakeRelay();
    const plugin = new RelayedSoundCloudPlugin({ relay });
    plugin.soundcloud.util = { resolveTrack: async () => ({ title: 'Song', policy: 'SNIP', publisher_metadata: { artist: 'Artist' }, media: { transcodings: [] } }) };
    const streamed = [];
    plugin.tidal = {
        configured: true,
        search: async () => [{ name: 'Song (Remix)', uploader: { name: 'Artist' } }, { name: 'Song', uploader: { name: 'Artist' }, duration: 240 }],
        getStreamURL: async (match) => { streamed.push(match); return 'http://127.0.0.1:1/tidal'; },
    };
    plugin.youtube = { searchInfo: async () => assert.fail('YouTube is not needed') };
    const preview = new Song({ plugin, source: 'soundcloud', playFromSource: true, id: '1', name: 'Song', url: 'https://soundcloud.com/a/song', duration: 30 }, { metadata: { source: 'tidal' } });
    assert.equal(await plugin.getStreamURL(preview), 'http://127.0.0.1:1/tidal');
    assert.equal(streamed[0].name, 'Song');
    assert.equal(preview.duration, 240);
});

test('TTS queries build Flowery and Google TTS songs streamed through the relay', async (t) => {
    const relay = fakeRelay();
    const plugin = new TtsPlugin({ relay });
    assert.equal(plugin.validate('tts:hi'), true);
    assert.equal(plugin.validate('Speak:hi'), true);
    assert.equal(plugin.validate('https://example.com'), false);

    const flowery = await plugin.resolve('ftts://Hello%20world?voice=Emma&speed=2', { member: fakeMember() });
    const params = new URL(flowery.url).searchParams;
    assert.equal(flowery.name, 'Hello world');
    assert.equal(flowery.uploader.name, 'Flowery TTS');
    assert.equal(params.get('text'), 'Hello world');
    assert.equal(params.get('voice'), 'Emma');
    assert.equal(params.get('speed'), '2');
    assert.equal(params.get('audio_format'), 'mp3');
    assert.equal(new URL((await plugin.resolve('tts: hi there')).url).searchParams.get('voice'), 'Andrew');

    const speech = await plugin.resolve('speak:Good morning');
    assert.equal(speech.name, 'Speaking Good morning');
    assert.equal(new URL(speech.url).searchParams.get('tl'), 'en-AU');

    await assert.rejects(plugin.resolve('tts:  '), (e) => e.errorCode === 'TTS_EMPTY');
    await assert.rejects(plugin.resolve(`speak:${'x'.repeat(201)}`), (e) => e.errorCode === 'TTS_TOO_LONG');

    const fetched = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        fetched.push([url, options.headers['User-Agent']]);
        return new Response('mp3');
    });
    await plugin.getStreamURL(speech);
    const chunks = [];
    for await (const chunk of await relay.registered[0].stream(new AbortController().signal)) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), 'mp3');
    assert.equal(fetched[0][0], speech.url);
    assert.match(fetched[0][1], /Mozilla/);
});

test('Stream Deck audio is XOR decoded; uploads are checked for size and type', async (t) => {
    const relay = fakeRelay();
    const deck = new StreamDeckPlugin({ relay });
    assert.equal(deck.validate('https://example.com/Air%20Horn.streamdeckaudio'), true);
    assert.equal(deck.validate('https://example.com/a.mp3'), false);
    const song = await deck.resolve('https://example.com/Airhorn.streamdeckaudio');
    assert.equal(song.name, 'Airhorn');
    t.mock.method(globalThis, 'fetch', async () => new Response(Buffer.from([0x52 ^ 0x5e, 0x49 ^ 0x5e])));
    await deck.getStreamURL(song);
    const chunks = [];
    for await (const chunk of relay.registered[0].stream(new AbortController().signal)) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), 'RI');

    const upload = new UploadPlugin({ relay });
    assert.equal(upload.validate('https://cdn.discordapp.com/x.mp3'), false);
    const file = { id: '9', name: 'My Song.flac', url: 'https://cdn.discordapp.com/attachments/1/2/My_Song.flac', size: 1000, contentType: 'audio/flac' };
    const uploaded = await upload.resolve(file);
    assert.equal(uploaded.name, 'My Song');
    assert.equal(uploaded.source, 'upload');
    assert.equal((await upload.resolve({ ...file, name: 'clip.bin', contentType: 'video/mp4' })).name, 'clip');
    await assert.rejects(upload.resolve({ ...file, size: 26 * 1024 * 1024 }), (e) => e.errorCode === 'UPLOAD_TOO_LARGE');
    await assert.rejects(upload.resolve({ ...file, name: 'notes.txt', contentType: 'text/plain' }), (e) => e.errorCode === 'UPLOAD_UNSUPPORTED');
});
