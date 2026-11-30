'use strict';

const { randomBytes } = require('node:crypto');
const config = require('../config');
const { command } = require('./_shared');
const { checkVoice, say, respond } = require('../handlers/guards');
const { TTLCache } = require('../core/cache');
const views = require('../ui/views');
const log = require('../core/logger').createLogger('search');

const RESULTS = 10;
// token -> { userId, results, source }
const searches = new TTLCache({ ttlMs: 10 * 60_000, maxSize: 500 });

module.exports = {
    category: 'playback',
    searches,
    data: command('search', 'Search YouTube, Tidal or SoundCloud and pick a song from the results')
        .addStringOption((option) => option.setName('query').setDescription('What to search for').setRequired(true).setMaxLength(200))
        .addStringOption((option) => option
            .setName('source')
            .setDescription('Where to search')
            .addChoices({ name: 'YouTube', value: 'youtube' }, { name: 'Tidal', value: 'tidal' }, { name: 'SoundCloud', value: 'soundcloud' })),

    async execute(interaction, ctx) {
        const { t, manager } = ctx;
        const check = checkVoice(interaction, manager, t, { requireQueue: false, join: true });
        if (check.error) return say(interaction, check.error);

        await interaction.deferReply({ flags: 'Ephemeral' });
        const query = interaction.options.getString('query', true).trim();
        const source = interaction.options.getString('source') || config.bot.defaultSource;
        if (!config.providers.isEnabled(source)) return say(interaction, t('providers.disabled', { provider: config.providers.displayName(source) }));
        if (source === 'tidal' && !manager.tidal.configured) return say(interaction, t('tidal.not_configured'));
        let results = [];
        try {
            if (source === 'tidal') {
                results = await manager.tidal.search(query, RESULTS).catch((error) => {
                    log.warn(`Tidal search failed for "${query}": ${error.message}`);
                    return [];
                });
            } else if (source === 'soundcloud') {
                results = await manager.soundcloud.search(query, 'track', RESULTS * 2).then((songs) => songs.filter((song) => !(song.duration > 0 && song.duration <= 30)).slice(0, RESULTS), (error) => {
                    log.warn(`SoundCloud search failed for "${query}": ${error.message}`);
                    return [];
                });
            }
            if (!results.length && config.providers.isEnabled('youtube')) results = await manager.youtube.search(query, RESULTS, interaction.guildId);
        } catch (error) {
            return say(interaction, t(manager.explainError(error)));
        }
        if (!results.length) return say(interaction, t('commands.search.no_results'));

        const token = randomBytes(6).toString('hex');
        searches.set(token, { userId: interaction.user.id, results, source });
        return respond(interaction, views.searchView(t, { query, results, token }));
    },
};
