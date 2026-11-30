'use strict';

process.env.TIDAL_SUBSONIC_URL = 'http://tidal.test';
process.env.TIDAL_SUBSONIC_USER = 'user';
process.env.TIDAL_SUBSONIC_PASSWORD = 'pass';
process.env.SONGLINK_API_URL = 'http://songlink.test';
const { fakeMember } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { Playlist, Song } = require('distube');
const { normalizeTitle, isExactTrackMatch, isExactQueryMatch } = require('../src/music/match');
const { providerOf, aliasQuery } = require('../src/music/providers');
const { TidalPlugin, parseTidalUrl, coverUrl } = require('../src/music/tidal');
const { SongLinkPlugin } = require('../src/music/songlink');
const { AppleMusicPlugin, parseAppleMusicUrl } = require('../src/music/applemusic');
const { DeezerPlugin, parseDeezerUrl } = require('../src/music/deezer');

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

function fakeFetch(handler) {
    const calls = [];
    const impl = async (url, options) => {
        calls.push(String(url));
        return handler(new URL(url), options);
    };
    impl.calls = calls;
    return impl;
}

test('track matching ignores noise, features and accents but not different songs', () => {
    assert.equal(normalizeTitle('Café del Mar (Official Video) [Remastered 2011]'), 'cafe del mar');
    assert.equal(normalizeTitle('One More Time (feat. Romanthony) - Radio Edit'), 'one more time radio edit');
    assert.equal(normalizeTitle('Song - Official Audio'), 'song');
    assert.equal(isExactTrackMatch({ title: 'Song', artist: 'Daft Punk' }, { title: 'Song (Lyric Video)', artist: 'Daft Punk - Topic' }), true);
    assert.equal(isExactTrackMatch({ title: 'Song', artist: 'A & B' }, { title: 'Song', artist: 'B' }), true);
    assert.equal(isExactTrackMatch({ title: 'Song', artist: 'A' }, { title: 'Song', artist: 'C' }), false);
    assert.equal(isExactTrackMatch({ title: 'Song' }, { title: 'Song 2', artist: 'A' }), false);
    assert.equal(isExactQueryMatch('daft punk one more time', { title: 'One More Time', artist: 'Daft Punk' }), true);
    assert.equal(isExactQueryMatch('one more time by daft punk', { title: 'One More Time', artist: 'Daft Punk' }), true);
    assert.equal(isExactQueryMatch('one more time remix', { title: 'One More Time', artist: 'Daft Punk' }), false);
});

test('queries map to provider ids, aliases are rewritten', () => {
    const cases = [
        ['some song', 'youtube'],
        ['https://youtu.be/dQw4w9WgXcQ', 'youtube'],
        ['https://music.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube'],
        ['https://open.spotify.com/track/abc', 'spotify'],
        ['https://music.apple.com/us/album/x/1?i=2', 'applemusic'],
        ['https://deezer.page.link/abc', 'deezer'],
        ['https://link.deezer.com/s/abc', 'deezer'],
        ['https://listen.tidal.com/album/1', 'tidal'],
        ['https://m.soundcloud.com/a/b', 'soundcloud'],
        ['https://www.mixcloud.com/a/b/', 'mixcloud'],
        ['https://v.redd.it/abc', 'reddit'],
        ['OCR01234', 'ocremix'],
        ['phsearch1:x', 'pornhub'],
        ['https://example.com/a.mp3', 'direct'],
        ['https://bandcamp.com/x', null],
        ['ftts://Hello%20world?voice=Emma', 'flowerytts'],
        ['tts:hello', 'flowerytts'],
        ['speak:hello', 'speechtts'],
        ['https://example.com/sounds/Airhorn.streamdeckaudio', 'streamdeck'],
    ];
    for (const [query, id] of cases) assert.equal(providerOf(query), id, query);
    assert.equal(aliasQuery('ocr01234'), 'https://ocremix.org/remix/OCR01234');
    assert.equal(aliasQuery('phsearch: some thing'), 'phsearch1:some thing');
    assert.equal(aliasQuery('spotify:track:4uLU6hMCjMI75M1A2tKUQC'), 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC');
    assert.equal(aliasQuery(' plain text '), 'plain text');
});

test('Tidal links and covers are parsed', () => {
    assert.deepEqual(parseTidalUrl('https://tidal.com/browse/track/123'), { type: 'track', id: '123' });
    assert.deepEqual(parseTidalUrl('https://listen.tidal.com/album/5/track/6'), { type: 'track', id: '6' });
    assert.deepEqual(parseTidalUrl('https://tidal.com/album/5'), { type: 'album', id: '5' });
    assert.deepEqual(parseTidalUrl('https://tidal.com/browse/playlist/0a1b2c3d-0000-1111-2222-333344445555'), { type: 'playlist', id: '0a1b2c3d-0000-1111-2222-333344445555' });
    assert.equal(parseTidalUrl('https://tidal.link/abc'), null);
    assert.equal(parseTidalUrl('https://example.com/track/1'), null);
    assert.equal(coverUrl('0a1b2c3d-0000-1111-2222-333344445555'), 'https://resources.tidal.com/images/0a1b2c3d/0000/1111/2222/333344445555/640x640.jpg');
    assert.equal(coverUrl('nope'), undefined);
});

test('Tidal uses Subsonic token auth, builds songs and playlists, and maps errors', async () => {
    const fetchImpl = fakeFetch((url) => {
        const params = url.searchParams;
        assert.equal(params.get('t'), crypto.createHash('md5').update(`pass${params.get('s')}`).digest('hex'));
        assert.equal(params.get('u'), 'user');
        if (url.pathname === '/rest/getSong') return json({ 'subsonic-response': { status: 'ok', song: { id: 7, title: 'T', artist: 'A', duration: 100 } } });
        if (url.pathname === '/rest/getAlbum') return json({ 'subsonic-response': { status: 'ok', album: { name: 'Album', song: [{ id: 1, title: 'One' }, { id: 2, title: 'Two' }] } } });
        if (url.pathname === '/rest/search3') return json({ 'subsonic-response': { status: 'ok', searchResult3: { song: [{ id: 3, title: 'Song Live', artist: 'A' }, { id: 4, title: 'Song', artist: 'A' }] } } });
        if (url.pathname === '/rest/getPlaylist') return json({ 'subsonic-response': { status: 'failed', error: { code: 70, message: 'not found' } } });
        return json({ 'subsonic-response': { status: 'failed', error: { code: 40, message: 'Wrong username or password' } } });
    });
    const relay = { registered: [], async register(source) { relay.registered.push(source); return 'http://127.0.0.1:1/x'; }, async warm(url) { return url; } };
    const tidal = new TidalPlugin({ relay, fetchImpl });
    assert.equal(tidal.validate('https://tidal.com/browse/track/7'), true);

    const song = await tidal.resolve('https://tidal.com/browse/track/7', { member: fakeMember() });
    assert.equal(song.name, 'T');
    assert.equal(song.uploader.name, 'A');
    assert.equal(song.url, 'https://tidal.com/browse/track/7');
    assert.equal(song.stream.playFromSource, true);

    const album = await tidal.resolve('https://tidal.com/album/5', {});
    assert.ok(album instanceof Playlist);
    assert.equal(album.name, 'Album');
    assert.equal(album.songs.length, 2);

    await assert.rejects(tidal.resolve('https://tidal.com/playlist/0a1b2c3d-0000-1111-2222-333344445555', {}), (e) => e.errorCode === 'TIDAL_NOT_FOUND');
    await assert.rejects(tidal.request('ping'), (e) => e.errorCode === 'TIDAL_AUTH_FAILED');

    assert.equal(await tidal.searchSong('a song', {}), null, 'only answers when Tidal was asked for');
    assert.equal((await tidal.searchSong('a song', { metadata: { source: 'tidal' } })).id, '4');

    await tidal.getStreamURL(song);
    const stream = new URL(relay.registered[0].url);
    assert.equal(stream.pathname, '/rest/stream');
    assert.equal(stream.searchParams.get('id'), '7');
});

function songlinkFixture(extra = {}) {
    return {
        entityUniqueId: 'S',
        entitiesByUniqueId: { S: { type: 'song', title: 'Real Title', artistName: 'Real Artist', thumbnailUrl: 'https://img/x.jpg' } },
        linksByPlatform: { youtube: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } },
        pageUrl: 'https://song.link/x',
        ...extra,
    };
}

test('SongLink only takes single songs and keeps the source metadata on the YouTube song', async () => {
    const youtubeSong = new Song({ source: 'youtube', playFromSource: true, id: 'dQw4w9WgXcQ', name: 'Video title', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', uploader: { name: 'Channel' } });
    const youtube = { validate: () => true, resolve: async () => youtubeSong, searchSong: async () => null };
    const tidal = new TidalPlugin({ fetchImpl: async () => { throw new Error('not used'); } });
    const spotify = { validate: () => true, resolve: async () => 'spotify' };
    const fetchImpl = fakeFetch(() => json(songlinkFixture()));
    const songlink = new SongLinkPlugin({ youtube, tidal, spotify, fetchImpl });

    assert.equal(songlink.validate('https://open.spotify.com/track/abc'), true);
    assert.equal(songlink.validate('https://open.spotify.com/playlist/abc'), false);
    assert.equal(songlink.validate('https://music.apple.com/us/album/x/1?i=2'), true);
    assert.equal(songlink.validate('https://music.apple.com/us/album/x/1'), false);
    assert.equal(songlink.validate('https://www.deezer.com/track/1'), true);
    assert.equal(songlink.validate('https://www.deezer.com/en/playlist/1'), false);
    assert.equal(songlink.validate('https://deezer.page.link/abc'), false);
    assert.equal(songlink.validate('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), false);

    const song = await songlink.resolve('https://open.spotify.com/track/abc', {});
    assert.equal(song, youtubeSong);
    assert.equal(song.name, 'Real Title');
    assert.equal(song.uploader.name, 'Real Artist');
    assert.equal(song.thumbnail, 'https://img/x.jpg');
    assert.match(fetchImpl.calls[0], /^http:\/\/songlink\.test\/v1\/links\?url=https%3A%2F%2Fopen\.spotify\.com%2Ftrack%2Fabc&songIfSingle=true/);
});

test('SongLink errors map to reasons; Spotify falls back to the Spotify plugin; albums without YouTube fail', async () => {
    const youtube = { validate: () => true, resolve: async () => null, searchSong: async () => null };
    const tidal = new TidalPlugin({ fetchImpl: async () => { throw new Error('not used'); } });
    const spotify = { validate: () => true, resolve: async () => 'spotify' };
    const plugin = (response) => new SongLinkPlugin({ youtube, tidal, spotify, fetchImpl: async () => response });

    assert.equal(await plugin(json({ code: 'could_not_resolve_entity' }, 400)).resolve('https://open.spotify.com/track/abc', {}), 'spotify');
    await assert.rejects(plugin(json({}, 401)).resolve('https://music.apple.com/us/album/x/1?i=2', {}), (e) => e.errorCode === 'SONGLINK_INVALID_KEY');
    await assert.rejects(plugin(json({ code: 'platform_not_configured' }, 400)).resolve('https://www.deezer.com/track/1', {}), (e) => e.errorCode === 'SONGLINK_PLATFORM_UNAVAILABLE');
    await assert.rejects(plugin(json({ code: 'invalid_url' }, 400)).resolve('https://www.deezer.com/track/1', {}), (e) => e.errorCode === 'SONGLINK_NOT_FOUND');
    await assert.rejects(plugin(json({}, 500)).resolve('https://www.deezer.com/track/1', {}), (e) => e.errorCode === 'SONGLINK_FAILED');
    const album = songlinkFixture({ entitiesByUniqueId: { S: { type: 'album', title: 'Album' } }, linksByPlatform: {} });
    await assert.rejects(plugin(json(album)).resolve('https://www.deezer.com/track/1', {}), (e) => e.errorCode === 'SONGLINK_ALBUM_UNSUPPORTED');
    await assert.rejects(plugin(json(songlinkFixture())).resolve('https://www.deezer.com/track/1', {}), (e) => e.errorCode === 'SONGLINK_NOT_FOUND');
});

test('SongLink plays an exact Tidal match when Tidal is the source', async () => {
    const youtube = { validate: () => true, resolve: async () => { throw new Error('YouTube must not be used'); }, searchSong: async () => null };
    const tidalFetch = fakeFetch((url) => {
        if (url.pathname === '/rest/search3') return json({ 'subsonic-response': { status: 'ok', searchResult3: { song: [{ id: 1, title: 'Real Title (Live)', artist: 'Real Artist' }, { id: 2, title: 'Real Title', artist: 'Real Artist' }] } } });
        throw new Error(url.pathname);
    });
    const tidal = new TidalPlugin({ fetchImpl: tidalFetch });
    const songlink = new SongLinkPlugin({ youtube, tidal, spotify: { validate: () => false }, fetchImpl: async () => json(songlinkFixture()) });
    const song = await songlink.resolve('https://open.spotify.com/track/abc', { metadata: { source: 'tidal' } });
    assert.equal(song.source, 'tidal');
    assert.equal(song.id, '2');
});

test('Apple Music playlists are read from the page and play through a search', async () => {
    const data = {
        data: [{ data: { sections: [
            { itemKind: 'containerDetailHeaderLockup', items: [{ title: 'My Playlist', artwork: { dictionary: { url: 'https://img/{w}x{h}.{f}' } } }] },
            { itemKind: 'trackLockup', items: [
                { title: 'One', artistName: 'A', duration: 200500, contentDescriptor: { url: 'https://music.apple.com/us/song/one/1', identifiers: { storeAdamID: '1' } } },
                { title: 'Gone', artistName: 'B', isDisabled: true },
                { title: 'Two', artistName: 'C', duration: 1000, artwork: { dictionary: { url: 'https://img/two/{w}x{h}.{f}' } } },
            ] },
        ] } }],
    };
    const html = `<html><script type="application/json" id="serialized-server-data">${JSON.stringify(data)}</script></html>`;
    const plugin = new AppleMusicPlugin({ fetchImpl: async () => ({ ok: true, status: 200, text: async () => html }) });
    assert.deepEqual(parseAppleMusicUrl('https://music.apple.com/us/playlist/my/pl.abc123'), { type: 'playlist', id: 'pl.abc123' });
    assert.deepEqual(parseAppleMusicUrl('https://music.apple.com/us/album/x/123?i=456'), { type: 'track', id: '456' });
    assert.equal(plugin.validate('https://music.apple.com/us/album/x/123?i=456'), false);
    assert.equal(plugin.validate('https://music.apple.com/us/playlist/my/pl.abc123'), true);

    const playlist = await plugin.resolve('https://music.apple.com/us/playlist/my/pl.abc123', {});
    assert.equal(playlist.name, 'My Playlist');
    assert.deepEqual(playlist.songs.map((song) => song.name), ['One', 'Two']);
    assert.equal(playlist.songs[0].duration, 200);
    assert.equal(playlist.songs[0].thumbnail, 'https://img/600x600.jpg');
    assert.equal(playlist.songs[1].thumbnail, 'https://img/two/600x600.jpg');
    assert.equal(playlist.songs[0].stream.playFromSource, false);
    assert.equal(plugin.createSearchQuery(playlist.songs[0]), 'One A');

    const broken = new AppleMusicPlugin({ fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html></html>' }) });
    await assert.rejects(broken.resolve('https://music.apple.com/us/album/x/123', {}), (e) => e.errorCode === 'NO_RESULT');
});

test('Deezer collections, artist top tracks, short links and single tracks', async () => {
    const track = (id, extra = {}) => ({ id, title: `T${id}`, duration: 100, link: `https://www.deezer.com/track/${id}`, artist: { name: 'Artist' }, album: { cover_xl: `https://cover/${id}` }, ...extra });
    const fetchImpl = fakeFetch((url) => {
        if (url.hostname === 'deezer.page.link') return { url: 'https://www.deezer.com/en/album/9?utm=x', body: { cancel: async () => undefined } };
        if (url.pathname === '/album/9') return json({ title: 'Album', cover_xl: 'https://cover/album', tracks: { data: [track(1), track(2, { readable: false })] } });
        if (url.pathname === '/artist/5/top') return json({ data: [track(3), track(4)] });
        if (url.pathname === '/track/6') return json(track(6));
        return json({ error: { type: 'DataException', message: 'no data' } });
    });
    const plugin = new DeezerPlugin({ fetchImpl });
    assert.deepEqual(parseDeezerUrl('https://www.deezer.com/fr/playlist/123'), { type: 'playlist', id: '123' });
    assert.equal(plugin.validate('https://dzr.page.link/abc'), true);

    const album = await plugin.resolve('https://deezer.page.link/abc', {});
    assert.equal(album.name, 'Album');
    assert.deepEqual(album.songs.map((song) => song.id), ['1']);
    assert.equal(album.songs[0].thumbnail, 'https://cover/album');
    assert.equal(plugin.createSearchQuery(album.songs[0]), 'T1 Artist');

    const artist = await plugin.resolve('https://www.deezer.com/artist/5', {});
    assert.equal(artist.name, 'Artist');
    assert.equal(artist.songs.length, 2);

    const single = await plugin.resolve('https://www.deezer.com/track/6', {});
    assert.equal(single.name, 'T6');
    assert.equal(single.stream.playFromSource, false);

    await assert.rejects(plugin.resolve('https://www.deezer.com/playlist/404', {}), (e) => e.errorCode === 'NO_RESULT');
});

test('Deezer artist radio searches title and artist, then the title alone', async () => {
    const fetchImpl = fakeFetch((url) => {
        if (url.pathname === '/search') return json({ data: url.searchParams.get('q') === 'Song' ? [{ artist: { id: 7 } }] : [] });
        if (url.pathname === '/artist/7/radio') return json({ data: [{ id: 1, title: 'A', artist: { name: 'X' }, album: { cover_xl: 'https://cover/1' } }, { id: 2, title: 'B', readable: false }] });
        return json({ error: {} });
    });
    const plugin = new DeezerPlugin({ fetchImpl });
    const songs = await plugin.getArtistRadio('Song', 'ArtistVEVO', { metadata: { guildId: '1' } });
    assert.deepEqual(songs.map((song) => [song.name, song.uploader.name, song.metadata.guildId]), [['A', 'X', '1']]);
    assert.equal(fetchImpl.calls.length, 3);
    assert.deepEqual(await new DeezerPlugin({ fetchImpl: fakeFetch(() => json({ data: [] })) }).getArtistRadio('x', 'y'), []);
});

test('lyrics: Tidal songs use Tidal lyrics first, LRC is parsed into synced lines', async () => {
    const { findLyrics, parseLrc } = require('../src/music/lyrics');
    assert.deepEqual(parseLrc('[00:01.50]One\n[00:03.00][00:10.00]Two\nPlain'), {
        plain: 'One\nTwo\nPlain',
        synced: [{ timeMs: 1500, text: 'One' }, { timeMs: 3000, text: 'Two' }, { timeMs: 10000, text: 'Two' }],
    });
    assert.deepEqual(parseLrc('just text'), { plain: 'just text', synced: null });
    const tidal = new TidalPlugin({ fetchImpl: fakeFetch((url) => json({ 'subsonic-response': { status: 'ok', lyrics: { value: url.searchParams.get('id') === '42' ? '[00:01.00]Hello' : '' } } })) });
    const found = await findLyrics({ source: 'tidal', id: '42', name: 'Hello', uploader: { name: 'Adele' } }, tidal);
    assert.deepEqual(found, { title: 'Hello', artist: 'Adele', lyrics: 'Hello', synced: [{ timeMs: 1000, text: 'Hello' }], source: 'Tidal' });
});

test('Tidal related songs come from getSimilarSongs and keep the song metadata', async () => {
    const fetchImpl = fakeFetch((url) => {
        assert.equal(url.pathname, '/rest/getSimilarSongs');
        assert.equal(url.searchParams.get('count'), '20');
        if (url.searchParams.get('id') === '70') return json({ 'subsonic-response': { status: 'failed', error: { code: 70, message: 'none' } } });
        return json({ 'subsonic-response': { status: 'ok', similarSongs: { song: [{ id: 5, title: 'Next', artist: 'Band', duration: 120 }] } } });
    });
    const tidal = new TidalPlugin({ fetchImpl });
    const metadata = { guildId: '1', source: 'tidal' };
    const [song] = await tidal.getRelatedSongs({ id: '42', name: 'Seed', metadata });
    assert.deepEqual([song.id, song.name, song.uploader.name, song.url, song.metadata], ['5', 'Next', 'Band', 'https://tidal.com/browse/track/5', metadata]);
    assert.deepEqual(await tidal.getRelatedSongs({ id: '70', name: 'Seed', metadata }), []);
    assert.deepEqual(await tidal.getRelatedSongs({ name: 'no id' }), []);
});
