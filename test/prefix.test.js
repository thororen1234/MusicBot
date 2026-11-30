'use strict';

const { ids, t } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection, MessageFlags, PermissionsBitField } = require('discord.js');
const config = require('../src/config');
const { loadCommands } = require('../src/commands');
const { onMessage, parseOptions } = require('../src/handlers/prefix');
const { say } = require('../src/handlers/guards');

const commands = loadCommands();
const parse = (name, text, attachments = []) => parseOptions(commands.get(name), text, attachments, t);

test('prefix arguments fill options like the slash command', () => {
    const file = { name: 'song.mp3' };
    const play = parse('play', 'never gonna give you up source:SoundCloud next:yes', [file]);
    assert.equal(play.getString('query'), 'never gonna give you up');
    assert.equal(play.getString('source'), 'soundcloud');
    assert.equal(play.getBoolean('next'), true);
    assert.equal(play.getAttachment('file'), file);
    assert.equal(parse('play', '').getString('query'), null);

    assert.equal(parse('volume', '150').getInteger('level'), 150);
    assert.equal(parse('volume', '201').error, 'prefix.range{"option":"level","min":0,"max":200}');
    assert.equal(parse('jump', '1.5').error, 'prefix.number{"option":"position"}');
    assert.equal(parse('move', '').error, 'prefix.missing{"option":"from"}');
    assert.equal(parse('move', 'to:3 from:1').getInteger('to'), 3);
    assert.equal(parse('filter', 'bass boost').getString('name'), 'bassboost');
    assert.match(parse('loop', 'sometimes').error, /^prefix\.choice/);
    assert.equal(parse('play', 'x next:maybe').error, 'prefix.boolean{"option":"next"}');
    assert.equal(parse('skip', 'now').error, 'prefix.no_arguments{"command":"skip"}');
});

test('prefix subcommands come first', () => {
    const imported = parse('playlist', 'IMPORT https://open.spotify.com/playlist/x name:Mix');
    assert.equal(imported.getSubcommand(), 'import');
    assert.equal(imported.getString('url'), 'https://open.spotify.com/playlist/x');
    assert.equal(imported.getString('name'), 'Mix');
    assert.equal(parse('playlist', 'load My Road Trip').getString('name'), 'My Road Trip');
    assert.equal(parse('playlist', 'list').getSubcommand(), 'list');
    assert.equal(parse('playlist', 'load').error, 'prefix.missing{"option":"name"}');
    assert.equal(parse('playlist', 'play x').error, 'prefix.subcommand{"usage":"playlist <save|import|load|list|delete>"}');
});

function fakeMessage(content, { command, queue = null, manageGuild = false, inVoice = true } = {}) {
    const sent = [];
    const reply = (payload) => {
        const message = { payload, edit: async (next) => { sent.push({ edit: next }); return message; } };
        sent.push({ reply: payload });
        return message;
    };
    const client = { commands: command ? new Map([[command.data.name, command]]) : commands, music: { getQueue: () => queue } };
    const guild = { id: ids.guild, members: { me: { voice: { channelId: ids.voice } } } };
    const message = {
        content,
        client,
        guild,
        guildId: ids.guild,
        author: { id: ids.user, bot: false },
        member: {
            id: ids.user,
            voice: { channel: inVoice ? { id: ids.voice } : null },
            roles: { cache: new Collection() },
            permissionsIn: () => new PermissionsBitField(manageGuild ? PermissionsBitField.Flags.ManageGuild : 0n),
        },
        channel: { sendTyping: async () => sent.push('typing'), send: async (payload) => sent.push({ send: payload }) },
        attachments: new Collection(),
        inGuild: () => true,
        reply: async (payload) => reply(payload),
    };
    return { message, sent };
}

const text = (payload) => JSON.stringify(payload.components.map((component) => component.toJSON()));

test('prefix commands answer the message without the ephemeral flag', async () => {
    config.bot.prefix = '!!';
    let ran = null;
    const command = {
        data: { name: 'echo', toJSON: () => ({ options: [{ name: 'words', type: 3 }] }) },
        async execute(interaction, ctx) {
            ran = { words: interaction.options.getString('words'), guildId: interaction.guildId, manager: ctx.manager };
            await interaction.deferReply({ flags: 'Ephemeral' });
            await say(interaction, 'first');
            await say(interaction, 'second');
            ran.response = await interaction.reply({ components: [], flags: MessageFlags.IsComponentsV2, withResponse: true });
        },
    };
    const { message, sent } = fakeMessage('!!ECHO hello there', { command });
    await onMessage(message);
    assert.equal(ran.words, 'hello there');
    assert.equal(ran.guildId, ids.guild);
    assert.equal(ran.manager, message.client.music);
    assert.equal(sent[0], 'typing');
    assert.equal(sent[1].reply.flags, MessageFlags.IsComponentsV2);
    assert.equal(sent[1].reply.allowedMentions.repliedUser, false);
    assert.match(text(sent[1].reply), /first/);
    assert.equal(sent[2].send.flags, MessageFlags.IsComponentsV2);
    assert.match(text(sent[2].send), /second/);
    assert.equal(sent[3].reply.withResponse, undefined);
    assert.equal(ran.response.resource.message.payload, sent[3].reply);

    for (const content of ['echo hi', '!!', '!!nothing here']) {
        const ignored = fakeMessage(content, { command });
        await onMessage(ignored.message);
        assert.equal(ignored.sent.length, 0, content);
    }
    const bot = fakeMessage('!!echo hi', { command });
    bot.message.author.bot = true;
    await onMessage(bot.message);
    assert.equal(bot.sent.length, 0);
});

test('prefix commands keep the slash command checks', async () => {
    config.bot.prefix = '!!';
    const language = fakeMessage('!!language');
    await onMessage(language.message);
    assert.match(text(language.sent[0].reply), /permission to use this command/);

    const pause = fakeMessage('!!pause', { queue: { id: ids.guild, songs: [{}], requesterId: 'someone else' } });
    await onMessage(pause.message);
    assert.match(text(pause.sent[0].reply), /Only authorized users/);

    const away = fakeMessage('!!skip', { inVoice: false, queue: { id: ids.guild, songs: [{}], requesterId: ids.user } });
    await onMessage(away.message);
    assert.equal(away.sent.length, 1);

    const volume = fakeMessage('!!volume', { queue: { id: ids.guild, songs: [{}], requesterId: ids.user, volume: 50 } });
    await onMessage(volume.message);
    assert.match(text(volume.sent[0].reply), /slash command `\/volume`/);

    const playlists = fakeMessage('!!playlist   list');
    await onMessage(playlists.message);
    assert.match(text(playlists.sent[0].reply), /no saved playlists/);

    const bad = fakeMessage('!!volume loud');
    await onMessage(bad.message);
    assert.match(text(bad.sent[0].reply), /must be a number/);
});

test('a failing prefix command reports a processing error', async () => {
    config.bot.prefix = '!!';
    const command = { data: { name: 'boom', toJSON: () => ({}) }, execute: async () => { throw new Error('x'); } };
    const { message, sent } = fakeMessage('!!boom', { command });
    await onMessage(message);
    assert.match(text(sent[0].reply), /error occurred/);
});
