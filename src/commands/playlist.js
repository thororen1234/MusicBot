'use strict';

const fs = require('fs');
const path = require('path');
const { Playlist, isNsfwChannel } = require('distube');
const config = require('../config');
const { JsonStore } = require('../core/store');
const { escapeMarkdown } = require('../core/format');
const { command } = require('./_shared');
const { say } = require('../handlers/guards');
const { playFromInteraction } = require('./play');
const { providerOf, NSFW_PROVIDERS } = require('../music/providers');
const { isExactTrackMatch } = require('../music/match');
const log = require('../core/logger').createLogger('playlist');

const OLD_PLUGINS = { youtube: 'youtube', spotify: 'spotify', applemusic: 'applemusic', deezer: 'deezer', tidal: 'tidal', soundcloud: 'soundcloud', direct: 'direct', flowerytts: 'tts', speechtts: 'tts', streamdeck: 'streamdeck', upload: 'upload' };

let store = null;

function openStore() {
    if (store) return store;
    const dir = path.join(config.dataDir, 'playlists');
    const importOld = !fs.existsSync(dir);
    store = new JsonStore(dir);
    const legacy = importOld && [config.dataDir, path.join(config.root, 'database')].map((folder) => path.join(folder, 'playlists.json')).find((file) => fs.existsSync(file));
    if (!legacy) return store;
    try {
        for (const [userId, lists] of Object.entries(JSON.parse(fs.readFileSync(legacy, 'utf8')).users || {})) {
            store.set(userId, lists.map((list) => ({
                name: list.name,
                updatedAt: list.updatedAt,
                songs: (list.tracks || []).filter((track) => track?.url).map((track) => ({
                    plugin: OLD_PLUGINS[track.platform] || 'generic',
                    source: track.platform || 'generic',
                    playFromSource: !['spotify', 'applemusic', 'deezer'].includes(track.platform),
                    id: track.id || undefined,
                    name: track.title || track.url,
                    url: track.url,
                    duration: Number(track.duration) || 0,
                    isLive: Boolean(track.isLive),
                    thumbnail: track.thumbnail || undefined,
                    uploader: { name: track.artist || undefined },
                    ageRestricted: false,
                    requesterId: track.requesterId || null,
                    preferredSource: track.preferredSource || null,
                    autoplay: false,
                })),
            })).filter((list) => list.name && list.songs.length));
        }
        log.info(`Imported playlists from ${legacy}`);
    } catch (error) {
        log.warn(`Could not import ${legacy}: ${error.message}`);
    }
    return store;
}

async function saved(userId) {
    const lists = openStore();
    await lists.drain();
    // Users are not tied to one shard, so another shard may have written this file.
    lists.cache.delete(userId);
    return lists.get(userId) || [];
}

const nameOption = (option) => option.setName('name').setDescription('Playlist name').setMaxLength(100).setRequired(true);

module.exports = {
    category: 'queue',
    data: command('playlist', 'Save and load your own playlists')
        .addSubcommand((sub) => sub.setName('save').setDescription('Save the current song and queue as a playlist')
            .addStringOption(nameOption))
        .addSubcommand((sub) => sub.setName('import').setDescription('Add the songs of a Spotify, Apple Music, Deezer, Tidal or YouTube playlist to a playlist')
            .addStringOption((option) => option.setName('url').setDescription('Playlist or album link').setRequired(true))
            .addStringOption((option) => nameOption(option).setDescription('Playlist name (songs are added if it already exists)').setAutocomplete(true)))
        .addSubcommand((sub) => sub.setName('load').setDescription('Queue one of your playlists')
            .addStringOption((option) => nameOption(option).setAutocomplete(true)))
        .addSubcommand((sub) => sub.setName('list').setDescription('List your playlists'))
        .addSubcommand((sub) => sub.setName('delete').setDescription('Delete one of your playlists')
            .addStringOption((option) => nameOption(option).setAutocomplete(true))),

    async execute(interaction, ctx) {
        const { t, manager } = ctx;
        const subcommand = interaction.options.getSubcommand();
        const name = interaction.options.getString('name')?.trim().slice(0, 100);
        const userId = interaction.user.id;
        const lists = await saved(userId);
        const index = name ? lists.findIndex((list) => list.name.toLowerCase() === name.toLowerCase()) : -1;

        if (subcommand === 'list') {
            return say(interaction, lists.length
                ? lists.map((list) => `**${escapeMarkdown(list.name)}** · ${t('playlists.songs', { count: list.songs.length })}`).join('\n')
                : t('playlists.none'));
        }
        if (!name) return say(interaction, t('playlists.need_name'));

        if (subcommand === 'save') {
            const songs = (manager.getQueue(interaction.guildId)?.songs || [])
                .slice(0, config.bot.maxPlaylistSize)
                .map((song) => manager.sessions.serializeSong(song))
                .filter((song) => song.plugin && song.url);
            if (!songs.length) return say(interaction, t('commands.nowplaying.no_track'));
            const list = { name, songs, updatedAt: Date.now() };
            if (index === -1) lists.push(list);
            else lists[index] = list;
            await openStore().set(userId, lists);
            return say(interaction, t('playlists.saved', { name: escapeMarkdown(name), count: songs.length }));
        }

        if (subcommand === 'import') {
            const url = interaction.options.getString('url', true).trim();
            if (!/^https?:\/\//i.test(url)) return say(interaction, t('playlists.need_link'));
            const provider = providerOf(url);
            if (provider && !config.providers.isEnabled(provider)) return say(interaction, t('providers.disabled', { provider: config.providers.displayName(provider) }));
            if (NSFW_PROVIDERS.has(provider) && !isNsfwChannel(interaction.channel)) return say(interaction, t('providers.nsfw_only'));

            await interaction.deferReply({ flags: 'Ephemeral' });
            let resolved;
            try {
                resolved = await manager.distube.handler.resolve(url, {
                    member: interaction.member,
                    metadata: { requesterId: userId, guildId: interaction.guildId, source: config.bot.defaultSource },
                });
            } catch (error) {
                if (error?.errorCode === 'PROVIDER_DISABLED') return say(interaction, t('providers.disabled', { provider: error.message }));
                log.warn(`Could not import ${url}: ${error.message}`);
                return say(interaction, t(manager.explainError(error)));
            }

            const latest = await saved(userId);
            const latestIndex = latest.findIndex((list) => list.name.toLowerCase() === name.toLowerCase());
            const existing = latestIndex === -1 ? [] : latest[latestIndex].songs;
            const songs = [...existing];
            let duplicates = 0;
            let full = false;
            for (const song of (resolved instanceof Playlist ? resolved.songs : [resolved]).map((item) => manager.sessions.serializeSong(item))) {
                if (!song.plugin || !song.url) continue;
                if (songs.some((other) => other.url === song.url || isExactTrackMatch({ title: other.name, artist: other.uploader?.name }, { title: song.name, artist: song.uploader?.name }))) duplicates++;
                else if (songs.length >= config.bot.maxPlaylistSize) full = true;
                else songs.push(song);
            }
            const list = { name: latestIndex === -1 ? name : latest[latestIndex].name, songs, updatedAt: Date.now() };
            if (latestIndex === -1) latest.push(list);
            else latest[latestIndex] = list;
            await openStore().set(userId, latest);
            return say(interaction, [
                t('playlists.added', { count: songs.length - existing.length, name: escapeMarkdown(list.name) }),
                duplicates ? t('playlists.duplicates', { count: duplicates }) : null,
                full ? t('playlists.full', { max: config.bot.maxPlaylistSize }) : null,
            ].filter(Boolean).join(' '));
        }

        if (index === -1) return say(interaction, t('playlists.not_found', { name: escapeMarkdown(name) }));

        if (subcommand === 'delete') {
            const [removed] = lists.splice(index, 1);
            await (lists.length ? openStore().set(userId, lists) : openStore().delete(userId));
            return say(interaction, t('playlists.deleted', { name: escapeMarkdown(removed.name) }));
        }

        const list = lists[index];
        if (list.songs.some((song) => NSFW_PROVIDERS.has(providerOf(song.url))) && !isNsfwChannel(interaction.channel)) return say(interaction, t('providers.nsfw_only'));
        await interaction.deferReply({ flags: 'Ephemeral' });
        const playlist = new Playlist({ source: 'playlist', songs: manager.sessions.buildSongs({ songs: list.songs }, interaction.guild), name: list.name }, { member: interaction.member });
        return playFromInteraction(interaction, ctx, '', { playlist });
    },

    async autocomplete(interaction) {
        const focused = interaction.options.getFocused().toLowerCase();
        await interaction.respond((await saved(interaction.user.id))
            .filter((list) => list.name.toLowerCase().includes(focused))
            .slice(0, 25)
            .map((list) => ({ name: list.name, value: list.name })));
    },
};
