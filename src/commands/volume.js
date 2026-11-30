'use strict';

const config = require('../config');
const { command, queueAction } = require('./_shared');
const actions = require('../music/actions');
const { checkVoice, say } = require('../handlers/guards');
const { volumeModal } = require('../handlers/interactions');

module.exports = {
    category: 'playback',
    data: command('volume', 'Change the volume (opens the volume dialog when no level is given)')
        .addIntegerOption((option) => option
            .setName('level')
            .setDescription(`Volume from 0 to ${config.bot.maxVolume}`)
            .setMinValue(0)
            .setMaxValue(config.bot.maxVolume)),

    execute(interaction, ctx) {
        const level = interaction.options.getInteger('level');
        if (level !== null) return queueAction(interaction, ctx, (queue, t) => actions.setVolume(queue, t, level));
        const check = checkVoice(interaction, ctx.manager, ctx.t);
        if (check.error) return say(interaction, check.error);
        return interaction.showModal(volumeModal(ctx.t, check.queue.volume));
    },
};
