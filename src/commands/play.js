'use strict';

const { Playlist } = require('distube');
const config = require('../config');
const i18n = require('../core/i18n');
const { command } = require('./_shared');
const { checkVoice, panelChannel, say } = require('../handlers/guards');
const { choices } = require('../music/suggest');
const log = require('../core/logger').createLogger('play');

/**
 * Shared by /play and the /search menu.
 */
async function playFromInteraction(interaction, ctx, query, { next = false, source, file = null, playlist = null } = {}) {
    const { t, manager } = ctx;
    const check = checkVoice(interaction, manager, t, { requireQueue: false, join: true });
    if (check.error) return say(interaction, check.error);

    const startedAt = Date.now();
    let answered = false;
    const answer = async (outcome) => {
        answered = true;
        const { resolved } = outcome;
        let message;
        if (resolved instanceof Playlist) {
            message = `${t('commands.play.playlist_success', { count: resolved.songs.length })}\n-# ${resolved.name}`;
            if (outcome.truncated) message += `\n-# ${t('ui.playlist_truncated', { max: config.bot.maxQueueSize })}`;
        } else if (outcome.started) {
            message = t('commands.play.track_started', { title: resolved.name });
        } else {
            message = t('commands.play.track_queued', { title: resolved.name, position: outcome.position });
        }
        if (!(resolved instanceof Playlist) && resolved.fallbackFrom) message += `\n-# ${t('ui.fallback_soundcloud')}`;
        await say(interaction, message);
    };

    try {
        const outcome = await manager.play({
            voiceChannel: check.channel,
            textChannel: panelChannel(interaction),
            member: interaction.member,
            query,
            file,
            playlist,
            source,
            position: next ? 1 : 0,
            onQueued: answer,
        });
        if (!answered) await answer(outcome);
        return null;
    } catch (error) {
        if (error?.errorCode === 'QUEUE_FULL') return say(interaction, t('ui.queue_full', { max: config.bot.maxQueueSize }));
        if (error?.errorCode === 'PROVIDER_DISABLED') return say(interaction, t('providers.disabled', { provider: error.message }));
        if (error?.errorCode === 'UPLOAD_TOO_LARGE') return say(interaction, t('uploads.too_large', { max: config.uploads.maxMegabytes }));
        const key = manager.explainError(error, startedAt);
        if (key === 'errors.unknown') log.error(`Failed to play "${query || file?.name || playlist?.name}":`, error);
        else log.warn(`Failed to play "${query || file?.name || playlist?.name}": ${error.message}`);
        return say(interaction, t(key));
    }
}

module.exports = {
    category: 'playback',
    data: command('play', 'Play a song, playlist or file from YouTube, Spotify, Tidal, SoundCloud and more')
        .addStringOption((option) => option
            .setName('query')
            .setDescription('Song name, link, tts:text or speak:text')
            .setDescriptionLocalizations(i18n.localizations('commands.play.query_description'))
            .setMaxLength(1000)
            .setAutocomplete(true))
        .addAttachmentOption((option) => option
            .setName('file')
            .setDescription('An audio or video file to play'))
        .addStringOption((option) => option
            .setName('source')
            .setDescription('Where to play searches and Spotify, Apple Music or Deezer links from')
            .addChoices({ name: 'YouTube', value: 'youtube' }, { name: 'Tidal', value: 'tidal' }, { name: 'SoundCloud', value: 'soundcloud' }))
        .addBooleanOption((option) => option
            .setName('next')
            .setDescription('Play it right after the current song')),

    async execute(interaction, ctx) {
        await interaction.deferReply({ flags: 'Ephemeral' });
        const query = interaction.options.getString('query')?.trim() || '';
        const file = interaction.options.getAttachment('file');
        if (!query && !file) return say(interaction, ctx.t('uploads.need_query'));
        if (query && file) return say(interaction, ctx.t('uploads.not_both'));
        return playFromInteraction(interaction, ctx, query, {
            next: interaction.options.getBoolean('next') ?? false,
            source: interaction.options.getString('source') || config.bot.defaultSource,
            file,
        });
    },

    async autocomplete(interaction, { manager }) {
        await interaction.respond(await choices(interaction.options.getFocused(), manager.tidal));
    },

    playFromInteraction,
};
