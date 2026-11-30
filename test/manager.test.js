'use strict';

process.env.LEAVE_ON_EMPTY = '1';
process.env.PANEL_REFRESH = '0';
process.env.MAX_QUEUE_SIZE = '5';
const { makeSong, fakeMember, ids } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Client, Collection, GatewayIntentBits, MessageFlags } = require('discord.js');
const { DisTubeError, Playlist, RepeatMode, Song } = require('distube');
const { MusicManager } = require('../src/music/manager');
const { route } = require('../src/handlers/interactions');
const { loadCommands } = require('../src/commands');
const views = require('../src/ui/views');

function setup() {
    const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
    client.user = { id: ids.bot };
    const manager = new MusicManager(client);
    clearInterval(manager.saveTimer);
    client.music = manager;
    client.commands = loadCommands();
    return { client, manager };
}

function fakeChannel() {
    const channel = { id: ids.text, lastMessageId: null, sent: [], deleted: [] };
    let n = 0;
    channel.send = async (payload) => {
        const message = {
            id: `m${++n}`, channelId: channel.id, payload, edits: [],
            edit: async (p) => { message.edits.push(p); return message; },
            delete: async () => { channel.deleted.push(message.id); },
        };
        channel.sent.push(message);
        channel.lastMessageId = message.id;
        return message;
    };
    return channel;
}

function fakeQueue(songs, textChannel = fakeChannel()) {
    const queue = {
        id: ids.guild, songs, previousSongs: [], textChannel, paused: false, stopped: false, volume: 80,
        repeatMode: 0, autoplay: false, currentTime: 10, filters: { names: [], size: 0 },
        voiceChannel: { id: ids.voice }, calls: [], requesterId: ids.user,
        async pause() { queue.paused = true; queue.calls.push('pause'); },
        async resume() { queue.paused = false; queue.calls.push('resume'); },
        async stop() { queue.stopped = true; queue.calls.push('stop'); },
        setVolume(v) { queue.volume = v; },
        toggleAutoplay() { queue.autoplay = !queue.autoplay; return queue.autoplay; },
    };
    return queue;
}

test('play() joins the voice channel while the song is being resolved', async () => {
    const { manager } = setup();
    const events = [];
    const song = makeSong(1);
    manager.distube.voices.join = async () => { events.push('join:start'); await new Promise((r) => setTimeout(r, 30)); events.push('join:end'); };
    manager.distube.handler.resolve = async () => { events.push('resolve:start'); await new Promise((r) => setTimeout(r, 30)); events.push('resolve:end'); return song; };
    manager.distube.play = async (vc, resolved, options) => { events.push('play'); assert.equal(resolved, song); assert.equal(options.metadata.requesterId, ids.user); };
    const voiceChannel = { guild: { id: ids.guild } };
    const outcome = await manager.play({ voiceChannel, textChannel: undefined, member: fakeMember(), query: 'x' });
    assert.deepEqual(events.slice(0, 2).sort(), ['join:start', 'resolve:start']);
    assert.equal(events.at(-1), 'play');
    assert.equal(outcome.started, true);
});

test('play() truncates playlists to the queue capacity and refuses a full queue', async () => {
    const { manager } = setup();
    const existing = fakeQueue([makeSong(1), makeSong(2)]);
    manager.getQueue = () => existing;
    const playlist = new Playlist({ source: 'youtube', songs: Array.from({ length: 10 }, (_, i) => makeSong(i + 10)), name: 'pl' });
    manager.distube.handler.resolve = async () => playlist;
    let played;
    manager.distube.play = async (vc, resolved) => { played = resolved; };
    const outcome = await manager.play({ voiceChannel: { guild: { id: ids.guild } }, member: fakeMember(), query: 'x' });
    assert.equal(outcome.truncated, true);
    assert.equal(played.songs.length, 3);
    existing.songs.push(makeSong(3), makeSong(4), makeSong(5));
    await assert.rejects(manager.play({ voiceChannel: { guild: { id: ids.guild } }, member: fakeMember(), query: 'x' }), (e) => e.errorCode === 'QUEUE_FULL');
});

test('play() surfaces resolve errors and voice join errors', async () => {
    const { manager } = setup();
    manager.distube.voices.join = async () => undefined;
    manager.distube.handler.resolve = async () => { throw new Error('no results'); };
    await assert.rejects(manager.play({ voiceChannel: { guild: { id: ids.guild } }, member: fakeMember(), query: 'x' }), /no results/);
    manager.distube.voices.join = async () => { throw new Error('VOICE_CONNECT_FAILED'); };
    manager.distube.handler.resolve = async () => makeSong(1);
    await assert.rejects(manager.play({ voiceChannel: { guild: { id: ids.guild } }, member: fakeMember(), query: 'x' }), /VOICE_CONNECT_FAILED/);
});

test('play() refuses disabled providers and NSFW sources outside NSFW channels, and resolves aliases', async () => {
    const config = require('../src/config');
    const { manager } = setup();
    manager.distube.voices.join = async () => undefined;
    const resolved = [];
    manager.distube.handler.resolve = async (query) => { resolved.push(query); return makeSong(1); };
    manager.generic.resolve = async (query) => { resolved.push(`generic:${query}`); return makeSong(2, { ageRestricted: true }); };
    manager.distube.play = async () => undefined;
    const voiceChannel = { guild: { id: ids.guild } };
    const textChannel = (nsfw) => ({ id: ids.text, guildId: ids.guild, type: 0, nsfw, send: async () => undefined, isThread: () => false });
    config.providers.disabled.add('mixcloud');
    try {
        await assert.rejects(manager.play({ voiceChannel, member: fakeMember(), query: 'https://www.mixcloud.com/a/b/' }), (e) => e.errorCode === 'PROVIDER_DISABLED' && e.message === 'Mixcloud');
    } finally {
        config.providers.disabled.delete('mixcloud');
    }
    await assert.rejects(manager.play({ voiceChannel, textChannel: textChannel(false), member: fakeMember(), query: 'phsearch:x' }), (e) => e.errorCode === 'NSFW_SOURCE');
    await manager.play({ voiceChannel, textChannel: textChannel(true), member: fakeMember(), query: 'phsearch: x y' });
    await manager.play({ voiceChannel, member: fakeMember(), query: 'ocr01234' });
    assert.deepEqual(resolved, ['generic:phsearch1:x y', 'https://ocremix.org/remix/OCR01234']);
});

test('prefetchNext warms the next song (direct and Spotify-style)', async () => {
    const { manager } = setup();
    const calls = [];
    const direct = makeSong(2, { plugin: { prefetch: async (s) => calls.push(`prefetch:${s.id}`) } });
    const queue = fakeQueue([makeSong(1), direct]);
    manager.prefetchNext(queue);
    const info = makeSong(3, { playFromSource: false, plugin: { createSearchQuery: (s) => `${s.name} ${s.uploader.name}` } });
    manager.youtube.prefetchQuery = async (query, guildId) => calls.push(`query:${query}:${guildId}`);
    manager.prefetchNext(fakeQueue([makeSong(1), info]));
    const looping = fakeQueue([makeSong(1), direct]);
    looping.repeatMode = RepeatMode.SONG;
    manager.prefetchNext(looping);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(calls, [`prefetch:${direct.id}`, `query:Song 3 Artist 3:${ids.guild}`]);
});

test('panel is sent once, edited in place while it is the last message, re-posted otherwise', async () => {
    const { manager } = setup();
    const queue = fakeQueue([makeSong(1), makeSong(2)]);
    manager.client.guilds.cache.set(ids.guild, { id: ids.guild, preferredLocale: 'en-US' });
    await manager.sendPanel(queue);
    const channel = queue.textChannel;
    assert.equal(channel.sent.length, 1);
    assert.ok(channel.sent[0].payload.flags & MessageFlags.IsComponentsV2);
    await manager.sendPanel(queue);
    assert.equal(channel.sent.length, 1);
    assert.equal(channel.sent[0].edits.length, 1);
    channel.lastMessageId = 'someone-else';
    await manager.sendPanel(queue);
    assert.equal(channel.sent.length, 2);
    assert.deepEqual(channel.deleted, ['m1']);
    assert.ok(manager.isCurrentPanel(ids.guild, 'm2'));
    await manager.endPanel(ids.guild, { titleKey: 'musicplayer.queue_completed' });
    assert.equal(manager.state(ids.guild).panel, null);
    assert.equal(channel.sent[1].edits.at(-1).components.length, 1);
});

test('concurrent panel sends never create duplicate panels', async () => {
    const { manager } = setup();
    const queue = fakeQueue([makeSong(1)]);
    await Promise.all([manager.sendPanel(queue), manager.sendPanel(queue), manager.sendPanel(queue)]);
    assert.equal(queue.textChannel.sent.length, 1);
});

test('empty voice channel: pause, resume when someone returns, leave after the timeout', async () => {
    const { manager } = setup();
    const queue = fakeQueue([makeSong(1)]);
    manager.getQueue = () => (queue.stopped ? undefined : queue);
    let left = 0;
    manager.distube.voices.leave = () => { left++; };
    const voiceStates = new Collection();
    const guild = { id: ids.guild, members: { me: { voice: { channelId: ids.voice } } }, voiceStates: { cache: voiceStates } };
    voiceStates.set(ids.bot, { id: ids.bot, channelId: ids.voice, member: fakeMember(ids.bot, true) });
    voiceStates.set('otherbot', { id: 'otherbot', channelId: ids.voice, member: fakeMember('otherbot', true) });

    await manager.handleVoiceStateUpdate({ guild }, { guild });
    assert.deepEqual(queue.calls, ['pause']);
    voiceStates.set(ids.user, { id: ids.user, channelId: ids.voice, member: null });
    await manager.handleVoiceStateUpdate({ guild }, { guild });
    assert.deepEqual(queue.calls, ['pause', 'resume']);

    queue.paused = true; // paused by a user: must stay paused after people come back
    voiceStates.delete(ids.user);
    await manager.handleVoiceStateUpdate({ guild }, { guild });
    voiceStates.set(ids.user, { id: ids.user, channelId: ids.voice, member: fakeMember() });
    await manager.handleVoiceStateUpdate({ guild }, { guild });
    assert.equal(queue.paused, true);

    voiceStates.delete(ids.user);
    await manager.handleVoiceStateUpdate({ guild }, { guild });
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(queue.stopped, true);
    assert.equal(left, 1);
});

// ─── Interactions ─────────────────────────────────────────────────────

function fakeInteraction(client, overrides = {}) {
    const replies = [];
    const voiceChannel = { id: ids.voice };
    const interaction = {
        client,
        guildId: ids.guild,
        user: { id: ids.user },
        guild: { id: ids.guild, preferredLocale: 'en-US', members: { me: { voice: { channelId: ids.voice } } } },
        member: { id: ids.user, voice: { channel: voiceChannel } },
        memberPermissions: { has: () => false },
        replied: false,
        deferred: false,
        replies,
        inCachedGuild: () => true,
        isChatInputCommand: () => false,
        isAutocomplete: () => false,
        isModalSubmit: () => false,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isFromMessage: () => true,
        reply: async (p) => { interaction.replied = true; replies.push(['reply', p]); },
        update: async (p) => { interaction.replied = true; replies.push(['update', p]); },
        deferUpdate: async () => { interaction.deferred = true; replies.push(['deferUpdate']); },
        deferReply: async () => { interaction.deferred = true; replies.push(['deferReply']); },
        editReply: async (p) => { replies.push(['editReply', p]); },
        followUp: async (p) => { replies.push(['followUp', p]); },
        showModal: async (m) => { replies.push(['modal', m]); },
        ...overrides,
    };
    return interaction;
}

async function withPanel() {
    const { client, manager } = setup();
    const queue = fakeQueue([makeSong(1), makeSong(2), makeSong(3)]);
    manager.getQueue = () => queue;
    await manager.sendPanel(queue);
    const message = queue.textChannel.sent[0];
    return { client, manager, queue, message };
}

test('pause button updates the panel in place through the interaction', async () => {
    const { client, queue, message } = await withPanel();
    const interaction = fakeInteraction(client, { customId: views.ID.pause, message });
    await route(interaction);
    assert.equal(queue.paused, true);
    assert.equal(interaction.replies[0][0], 'update');
    assert.ok(interaction.replies[0][1].flags & MessageFlags.IsComponentsV2);
    assert.match(JSON.stringify(interaction.replies[0][1].components.map((c) => c.toJSON())), /"Resume"/);
});

test('buttons on an old panel turn it into an ended card', async () => {
    const { client, queue } = await withPanel();
    const interaction = fakeInteraction(client, { customId: views.ID.pause, message: { id: 'old' } });
    await route(interaction);
    assert.equal(queue.paused, false);
    assert.equal(interaction.replies[0][0], 'update');
    assert.match(JSON.stringify(interaction.replies[0][1].components[0].toJSON()), /Music Ended/);
});

test('users outside the bot voice channel cannot control playback', async () => {
    const { client, queue, message } = await withPanel();
    const interaction = fakeInteraction(client, { customId: views.ID.skip, message, member: { id: ids.user, voice: { channel: { id: 'elsewhere' } } } });
    await route(interaction);
    assert.equal(queue.paused, false);
    assert.equal(interaction.replies[0][0], 'reply');
    assert.ok(interaction.replies[0][1].flags & MessageFlags.Ephemeral);
    assert.match(JSON.stringify(interaction.replies[0][1].components[0].toJSON()), /same voice channel/);
});

test('volume button opens a modal; modal submit validates and updates the panel', async () => {
    const { client, queue, message } = await withPanel();
    const open = fakeInteraction(client, { customId: views.ID.volume, message });
    await route(open);
    assert.equal(open.replies[0][0], 'modal');
    assert.equal(open.replies[0][1].toJSON().components[0].component.value, '80');

    const submit = (value) => fakeInteraction(client, {
        customId: views.ID.volumeModal, message, isButton: () => false, isModalSubmit: () => true,
        fields: { getTextInputValue: () => value },
    });
    const bad = submit('abc');
    await route(bad);
    assert.equal(bad.replies[0][0], 'reply');
    assert.equal(queue.volume, 80);
    const good = submit('35');
    await route(good);
    assert.equal(queue.volume, 35);
    assert.equal(good.replies[0][0], 'update');
});

test('queue button replies with an ephemeral queue view', async () => {
    const { client, message } = await withPanel();
    const interaction = fakeInteraction(client, { customId: views.ID.queue, message });
    await route(interaction);
    assert.equal(interaction.replies[0][0], 'reply');
    assert.ok(interaction.replies[0][1].flags & MessageFlags.Ephemeral);
});

test('language menu requires Manage Server', async () => {
    const { client } = await withPanel();
    const interaction = fakeInteraction(client, { customId: views.ID.language, values: ['tr'], isButton: () => false, isStringSelectMenu: () => true });
    await route(interaction);
    assert.match(JSON.stringify(interaction.replies[0][1].components[0].toJSON()), /Manage Server/);
    const allowed = fakeInteraction(client, { customId: views.ID.language, values: ['tr'], isButton: () => false, isStringSelectMenu: () => true, memberPermissions: { has: () => true } });
    await route(allowed);
    assert.equal(allowed.replies[0][0], 'update');
    assert.match(JSON.stringify(allowed.replies[0][1].components[0].toJSON()), /Türkçe/);
});

test('slash commands without a queue answer with a friendly message', async () => {
    const { client, manager } = setup();
    manager.getQueue = () => undefined;
    for (const name of ['skip', 'pause', 'queue', 'nowplaying', 'volume']) {
        const interaction = fakeInteraction(client, {
            commandName: name, isButton: () => false, isChatInputCommand: () => true,
            options: { getInteger: () => 50, getString: () => null },
        });
        await route(interaction);
        assert.equal(interaction.replies.length, 1, name);
        assert.ok(interaction.replies[0][1].flags & MessageFlags.Ephemeral, name);
    }
});

test('simultaneous /play calls are added one after another (no duplicate queues)', async () => {
    const { manager } = setup();
    let queue = null;
    let active = 0;
    let maxActive = 0;
    manager.getQueue = () => queue;
    manager.distube.voices.join = async () => undefined;
    manager.distube.handler.resolve = async (query) => makeSong(Number(query));
    manager.distube.play = async (vc, song) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 20));
        queue ??= fakeQueue([]);
        queue.songs.push(song);
        active--;
    };
    const voiceChannel = { guild: { id: ids.guild } };
    const results = await Promise.all(['1', '2', '3'].map((query) => manager.play({ voiceChannel, member: fakeMember(), query })));
    assert.equal(maxActive, 1);
    assert.deepEqual(results.map((r) => r.started), [true, false, false]);
    assert.deepEqual(results.map((r) => r.position), [0, 1, 2]);
});

test('play() searches the chosen source first, then YouTube, and routes TTS and uploads to their plugins', async () => {
    const config = require('../src/config');
    const { manager } = setup();
    manager.distube.voices.join = async () => undefined;
    const played = [];
    manager.distube.play = async (vc, resolved, options) => played.push([resolved, options.metadata.source]);
    const resolved = [];
    manager.distube.handler.resolve = async (query, options) => { resolved.push([query, options.metadata.source]); return makeSong(9); };
    const voiceChannel = { guild: { id: ids.guild } };
    const play = (query, extra = {}) => manager.play({ voiceChannel, member: fakeMember(), query, ...extra });

    await assert.rejects(play('one more time', { source: 'tidal' }), (e) => e.errorCode === 'TIDAL_NOT_CONFIGURED');
    Object.defineProperty(manager.tidal, 'configured', { value: true });
    const exact = makeSong(2, { name: 'One More Time', uploader: { name: 'Daft Punk' } });
    let tidalResults = [makeSong(1, { name: 'One More Time (Live)', uploader: { name: 'Someone' } }), exact];
    manager.tidal.search = async () => tidalResults;
    await play('daft punk one more time', { source: 'tidal' });
    assert.equal(played.at(-1)[0], exact);
    assert.equal(played.at(-1)[1], 'tidal');
    tidalResults = [makeSong(3)];
    await play('something else', { source: 'tidal' });
    assert.equal(played.at(-1)[0], tidalResults[0], 'the top Tidal result when none is exact');
    tidalResults = [];
    await play('nothing on tidal', { source: 'tidal' });
    await play('https://open.spotify.com/track/abc', { source: 'tidal' });
    assert.deepEqual(resolved, [['nothing on tidal', 'tidal'], ['https://open.spotify.com/track/abc', 'tidal']]);

    const soundcloudSong = makeSong(4);
    manager.soundcloud.searchSong = async () => soundcloudSong;
    await play('a song', { source: 'soundcloud' });
    assert.equal(played.at(-1)[0], soundcloudSong);

    config.providers.disabled.add('youtube');
    try {
        await assert.rejects(play('nothing on tidal', { source: 'tidal' }), (e) => e.errorCode === 'PROVIDER_DISABLED' && e.message === 'YouTube');
        await play('a song', { source: 'soundcloud' });
    } finally {
        config.providers.disabled.delete('youtube');
    }

    manager.tts.resolve = async (query) => makeSong(5, { name: query });
    await play('tts:hello');
    assert.equal(played.at(-1)[0].name, 'tts:hello');
    manager.upload.resolve = async (file) => makeSong(6, { name: file.name });
    await play('', { file: { name: 'clip.mp3' } });
    assert.equal(played.at(-1)[0].name, 'clip.mp3');
    config.providers.disabled.add('upload');
    config.providers.disabled.add('streamdeck');
    try {
        await assert.rejects(play('', { file: { name: 'clip.mp3' } }), (e) => e.errorCode === 'PROVIDER_DISABLED' && e.message === 'File uploads');
        await assert.rejects(play('https://example.com/a.streamdeckaudio'), (e) => e.errorCode === 'PROVIDER_DISABLED');
    } finally {
        config.providers.disabled.delete('upload');
        config.providers.disabled.delete('streamdeck');
    }
});

test('only the requester, a DJ or someone with Manage Server can control playback', async () => {
    const { client, queue, message } = await withPanel();
    const other = { id: 'other', voice: { channel: { id: ids.voice } } };
    const denied = fakeInteraction(client, { customId: views.ID.pause, message, user: { id: 'other' }, member: other });
    await route(denied);
    assert.equal(queue.paused, false);
    assert.equal(denied.replies[0][0], 'reply');
    const dj = fakeInteraction(client, { customId: views.ID.pause, message, user: { id: 'other' }, member: { ...other, roles: { cache: new Collection([['r', { name: 'Club DJs' }]]) } } });
    await route(dj);
    assert.equal(queue.paused, true);
    const admin = fakeInteraction(client, { customId: views.ID.pause, message, user: { id: 'other' }, member: other, memberPermissions: { has: () => true } });
    await route(admin);
    assert.equal(queue.paused, false);
});

test('/volume without a level opens the modal, /pause toggles, /loop without a mode cycles', async () => {
    const { client, queue } = await withPanel();
    const slash = (commandName) => fakeInteraction(client, {
        commandName, isButton: () => false, isChatInputCommand: () => true, options: { getInteger: () => null, getString: () => null },
    });
    const volume = slash('volume');
    await route(volume);
    assert.equal(volume.replies[0][0], 'modal');
    await route(slash('pause'));
    await route(slash('pause'));
    assert.deepEqual(queue.calls, ['pause', 'resume']);
    await route(slash('loop'));
    assert.equal(queue.repeatMode, RepeatMode.SONG);
});

test('autoplay button and /autoplay show the genre picker; a pick enables that mode', async () => {
    const { client, queue, message } = await withPanel();
    const button = fakeInteraction(client, { customId: views.ID.autoplay, message });
    await route(button);
    assert.equal(button.replies[0][0], 'reply');
    assert.match(JSON.stringify(button.replies[0][1].components[0].toJSON()), /ap:mode/);
    const pick = fakeInteraction(client, { customId: views.ID.autoplayMode, values: ['jazz'], isButton: () => false, isStringSelectMenu: () => true });
    await route(pick);
    assert.deepEqual([queue.autoplay, queue.autoplayMode], [true, 'jazz']);
    assert.equal(pick.replies[0][0], 'update');
    await route(fakeInteraction(client, { customId: views.ID.autoplay, message }));
    assert.equal(queue.autoplay, false);
    await route(fakeInteraction(client, { commandName: 'autoplay', isButton: () => false, isChatInputCommand: () => true, options: { getString: () => 'similar' } }));
    assert.deepEqual([queue.autoplay, queue.autoplayMode], [true, null]);
});

test('autoplay: genre searches, the source own related songs, Deezer artist radio as the fallback', async () => {
    const { manager } = setup();
    const queue = fakeQueue([makeSong(1)]);
    manager.getQueue = () => queue;
    const withGuild = (song) => Object.assign(song, { metadata: { guildId: ids.guild, source: song.source } });
    const current = withGuild(makeSong(1, { plugin: manager.youtube }));
    const info = (name, duration) => ({ source: 'youtube', playFromSource: true, id: name, name, url: `https://www.youtube.com/watch?v=${name}`, duration, uploader: { name: 'Band' } });
    manager.youtube.search = async () => [info('Guitar tutorial', 200), info('Too long', 4000), info('Rock Anthem', 200)];
    queue.autoplayMode = 'rock';
    const [genre] = await manager.youtube.getRelatedSongs(current);
    assert.equal(genre.name, 'Rock Anthem');
    assert.equal(genre.plugin, manager.youtube);

    queue.autoplayMode = null;
    queue.previousSongs = [makeSong(2, { name: 'Played', uploader: { name: 'X' } })];
    const radio = (name) => new Song({ plugin: manager.deezer, source: 'deezer', playFromSource: false, id: name, name, url: `https://www.deezer.com/track/${name}`, uploader: { name: 'X' } });
    const seeds = [];
    manager.deezer.getArtistRadio = async (title, artist) => { seeds.push([title, artist]); return [radio('Played'), radio('Fresh')]; };
    manager.youtube.base.run = async () => ({ entries: [{ id: 'mixvideo01a', title: 'Mix Song', duration: 200 }, { id: 'playedvid01', title: 'Played', uploader: 'X', duration: 200 }] });
    assert.deepEqual((await manager.youtube.getRelatedSongs(current)).map((song) => song.name), ['Mix Song'], 'YouTube songs get the YouTube mix without recently played songs');
    assert.equal(seeds.length, 0);

    Object.defineProperty(manager.tidal, 'configured', { value: true });
    const tidalSong = withGuild(makeSong(3, { plugin: manager.tidal, source: 'tidal' }));
    manager.tidal.request = async (endpoint, params) => {
        assert.deepEqual([endpoint, params], ['getSimilarSongs', { id: tidalSong.id, count: '20' }]);
        return { similarSongs: { song: [{ id: 7, title: 'Played', artist: 'X' }, { id: 8, title: 'Tidal Pick', artist: 'Y' }] } };
    };
    const [tidalPick] = await manager.tidal.getRelatedSongs(tidalSong);
    assert.deepEqual([tidalPick.name, tidalPick.plugin, tidalPick.metadata.source], ['Tidal Pick', manager.tidal, 'tidal']);

    manager.tidal.request = async () => { throw new DisTubeError('TIDAL_NOT_FOUND', 'no recommendations'); };
    assert.equal((await manager.tidal.getRelatedSongs(tidalSong))[0].name, 'Fresh', 'nothing from Tidal: Deezer artist radio');
    assert.deepEqual(seeds, [['played', 'X']]);
    const spotifySong = withGuild(makeSong(4, { plugin: manager.spotify, playFromSource: false }));
    assert.deepEqual(await manager.spotify.getRelatedSongs(spotifySong), [], 'DisTube asks the streamed song next');
    assert.equal(seeds.length, 1);
});

test('songs from Tidal links keep Tidal as their source for autoplay', async () => {
    const { manager } = setup();
    manager.distube.voices.join = async () => undefined;
    let metadata;
    manager.distube.handler.resolve = async (query, options) => { metadata = options.metadata; return makeSong(1); };
    manager.distube.play = async () => undefined;
    Object.defineProperty(manager.tidal, 'configured', { value: true });
    await manager.play({ voiceChannel: { guild: { id: ids.guild } }, member: fakeMember(), query: 'https://tidal.com/browse/track/123', source: 'youtube' });
    assert.equal(metadata.source, 'tidal');
});

test('24/7: /247 toggles, the bot stays when the queue ends or the channel empties, old flags are imported', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const config = require('../src/config');
    fs.rmSync(path.join(config.dataDir, '247'), { recursive: true, force: true });
    fs.writeFileSync(path.join(config.dataDir, 'playerState.json'), JSON.stringify({ players: {
        '123456789012345678': { stayConnected247: true, voiceChannelId: '9' },
        '223456789012345678': { stayConnected247: false, voiceChannelId: '8' },
    } }));
    const { client, manager } = setup();
    await manager.stay247.drain();
    fs.rmSync(path.join(config.dataDir, 'playerState.json'));
    assert.deepEqual(manager.stay247.keys(), ['123456789012345678']);

    let left = 0;
    manager.distube.voices.leave = () => { left++; };
    const toggle = () => fakeInteraction(client, { commandName: '247', isButton: () => false, isChatInputCommand: () => true });
    const queue = fakeQueue([makeSong(1)]);
    manager.getQueue = () => (queue.stopped ? undefined : queue);
    const on = toggle();
    await route(on);
    assert.deepEqual(manager.stay247.get(ids.guild), { voiceChannelId: ids.voice });
    assert.equal(on.replies[0][1].flags & MessageFlags.Ephemeral, 0);

    manager.distube.emit('finish', queue);
    assert.equal(manager.state(ids.guild).leave, null);
    const voiceStates = new Collection([[ids.bot, { id: ids.bot, channelId: ids.voice, member: fakeMember(ids.bot, true) }]]);
    const guild = { id: ids.guild, members: { me: { voice: { channelId: ids.voice } } }, voiceStates: { cache: voiceStates } };
    await manager.handleVoiceStateUpdate({ guild }, { guild });
    await new Promise((r) => setTimeout(r, 1200));
    assert.deepEqual([queue.paused, queue.stopped, left], [true, false, 0]);

    await manager.handleVoiceStateUpdate({ guild }, { guild, id: ids.bot, channelId: 'moved' });
    assert.deepEqual(manager.stay247.get(ids.guild), { voiceChannelId: 'moved' });
    queue.stopped = true;
    await route(toggle());
    assert.equal(manager.stay247.get(ids.guild), null);
    assert.equal(left, 1);

    await route(toggle());
    await manager.handleVoiceStateUpdate({ guild }, { guild, id: ids.bot, channelId: null });
    assert.equal(manager.stay247.get(ids.guild), null, 'leaving voice turns 24/7 off');
    manager.distube.emit('finish', queue);
    assert.notEqual(manager.state(ids.guild).leave, null);
    clearTimeout(manager.state(ids.guild).leave);
    clearTimeout(manager.state(ids.guild).empty);
});

test('/playlist saves, lists, imports, loads and deletes playlists; old playlists are imported', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const config = require('../src/config');
    fs.writeFileSync(path.join(config.dataDir, 'playlists.json'), JSON.stringify({ users: { [ids.user]: [{ name: 'Old Mix', updatedAt: 1, tracks: [
        { title: 'A', artist: 'B', url: 'https://open.spotify.com/track/abc', platform: 'spotify', duration: 100 },
        { title: 'C', url: 'https://www.youtube.com/watch?v=abcdefghijk', platform: 'youtube', duration: 50 },
    ] }] } }));
    const { client, manager } = setup();
    const queue = fakeQueue([makeSong(1, { plugin: manager.youtube }), makeSong(2, { plugin: manager.youtube })]);
    manager.getQueue = () => queue;
    const guild = { id: ids.guild, preferredLocale: 'en-US', members: { me: { voice: { channelId: ids.voice } }, cache: new Collection() } };
    const run = async (subcommand, values = {}, extra = {}) => {
        const interaction = fakeInteraction(client, {
            commandName: 'playlist', guild, member: { id: ids.user, voice: { channel: { id: ids.voice, guild } } }, isButton: () => false, isChatInputCommand: () => true,
            options: { getSubcommand: () => subcommand, getString: (name) => values[name] ?? null, getFocused: () => values.focused ?? '' },
            respond: async (choices) => interaction.replies.push(['respond', choices]),
            ...extra,
        });
        await route(interaction);
        return interaction;
    };
    const text = (interaction) => JSON.stringify(interaction.replies.at(-1)[1].components[0].toJSON());

    assert.match(text(await run('list')), /Old Mix.{0,10}2 songs/);
    assert.ok(text(await run('save', { name: 'Mine' })).includes('Saved **Mine** (2 songs).'));

    const resolve = manager.distube.handler.resolve;
    manager.distube.handler.resolve = async () => new Playlist({ source: 'youtube', name: 'YT', songs: [makeSong(2, { plugin: manager.youtube }), makeSong(3, { plugin: manager.youtube })] });
    assert.ok(text(await run('import', { url: 'https://www.youtube.com/playlist?list=PL1', name: 'mine' })).includes('Added 1 songs to **Mine**. Skipped 1 already in it.'));
    assert.ok(text(await run('import', { url: 'not a link', name: 'mine' })).includes('Give a playlist link.'));
    manager.distube.handler.resolve = resolve;

    const complete = await run('load', { focused: 'old' }, { isChatInputCommand: () => false, isAutocomplete: () => true });
    assert.deepEqual(complete.replies[0][1], [{ name: 'Old Mix', value: 'Old Mix' }]);

    let played = null;
    manager.distube.play = async (vc, resolved) => { played = resolved; };
    await run('load', { name: 'old mix' });
    assert.deepEqual(played.songs.map((song) => [song.name, song.plugin, song.stream.playFromSource]), [['A', manager.spotify, false], ['C', manager.youtube, true]]);

    assert.ok(text(await run('delete', { name: 'Old Mix' })).includes('Deleted **Old Mix**.'));
    assert.ok(text(await run('load', { name: 'old mix' })).includes('No playlist named **old mix**.'));
    assert.match(text(await run('list')), /Mine.{0,10}3 songs/);
    fs.rmSync(path.join(config.dataDir, 'playlists.json'));
});
