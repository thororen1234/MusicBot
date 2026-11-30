'use strict';

const { command } = require('./_shared');
const { checkVoice, say } = require('../handlers/guards');

module.exports = {
    category: 'settings',
    data: command('247', 'Stay in the voice channel when the queue is empty'),

    async execute(interaction, { t, manager }) {
        const check = checkVoice(interaction, manager, t, { requireQueue: false });
        if (check.error) return say(interaction, check.error);
        if (!interaction.guild.members.me?.voice?.channelId) return say(interaction, t('commands.nowplaying.no_track'));
        const state = manager.state(interaction.guildId);
        clearTimeout(state.leave);
        state.leave = null;
        if (!manager.stay247.get(interaction.guildId)) {
            await manager.stay247.set(interaction.guildId, { voiceChannelId: check.channel.id });
            return say(interaction, t('stay247.enabled'), { ephemeral: false });
        }
        await manager.stay247.delete(interaction.guildId);
        if (!manager.getQueue(interaction.guildId)) manager.distube.voices.leave(interaction.guildId);
        return say(interaction, t('stay247.disabled'), { ephemeral: false });
    },
};
