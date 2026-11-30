'use strict';

const i18n = require('../core/i18n');
const { command, queueAction } = require('./_shared');
const actions = require('../music/actions');
const { checkVoice, say } = require('../handlers/guards');
const views = require('../ui/views');

module.exports = {
    category: 'playback',
    data: command('autoplay', 'Turn autoplay on or off (shows the genre picker when no genre is given)')
        .addStringOption((option) => option
            .setName('genre')
            .setDescription('Genre to autoplay, or Off to disable')
            .addChoices({ name: 'Off', value: 'off' }, ...views.AUTOPLAY_MODES.map((mode) => ({ name: i18n.t('en', `genres.${mode}`), value: mode })))),

    execute(interaction, ctx) {
        const genre = interaction.options.getString('genre') ?? (ctx.manager.getQueue(interaction.guildId)?.autoplay ? 'off' : null);
        if (genre) return queueAction(interaction, ctx, (queue, t) => actions.setAutoplay(queue, t, genre));
        const check = checkVoice(interaction, ctx.manager, ctx.t);
        if (check.error) return say(interaction, check.error);
        return interaction.reply(views.autoplayView(ctx.t));
    },
};
