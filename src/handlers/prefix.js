'use strict';

const { ApplicationCommandOptionType: Type, MessageFlags } = require('discord.js');
const config = require('../config');
const i18n = require('../core/i18n');
const { say, IGNORED_CODES } = require('./guards');
const log = require('../core/logger').createLogger('prefix');

function parseOptions(command, text, attachments, t) {
    let definitions = command.data.toJSON().options || [];
    let subcommand = null;
    if (definitions.some((option) => option.type === Type.Subcommand)) {
        const [name = ''] = text.split(/\s+/, 1);
        subcommand = definitions.find((option) => option.name === name.toLowerCase());
        if (!subcommand) return { error: t('prefix.subcommand', { usage: `${command.data.name} <${definitions.map((option) => option.name).join('|')}>` }) };
        definitions = subcommand.options || [];
        text = text.slice(name.length);
    }

    const values = new Map();
    for (const option of definitions) {
        if (option.type === Type.Attachment) continue;
        const match = text.match(new RegExp(`(?:^|\\s)${option.name}:(\\S+)`, 'i'));
        if (!match) continue;
        values.set(option.name, match[1]);
        text = text.slice(0, match.index) + text.slice(match.index + match[0].length);
    }
    text = text.trim();
    if (text) {
        const positional = definitions.find((option) => !values.has(option.name) && option.type !== Type.Attachment);
        if (!positional) return { error: t('prefix.no_arguments', { command: command.data.name }) };
        values.set(positional.name, text);
    }

    const parsed = new Map();
    const files = [...attachments];
    for (const option of definitions) {
        if (option.type === Type.Attachment) {
            if (files.length) parsed.set(option.name, files.shift());
        } else if (values.has(option.name)) {
            let raw = values.get(option.name);
            if (option.choices?.length) {
                const choice = option.choices.find((entry) => String(entry.value).toLowerCase() === raw.toLowerCase() || entry.name.toLowerCase() === raw.toLowerCase());
                if (!choice) return { error: t('prefix.choice', { option: option.name, choices: option.choices.map((entry) => entry.value).join(', ') }) };
                raw = String(choice.value);
            }
            let value = raw;
            if (option.type === Type.Integer || option.type === Type.Number) {
                if (!(option.type === Type.Integer ? /^-?\d+$/ : /^-?\d+(\.\d+)?$/).test(raw)) return { error: t('prefix.number', { option: option.name }) };
                value = Number(raw);
                if (value < (option.min_value ?? -Infinity) || value > (option.max_value ?? Infinity)) {
                    return { error: t('prefix.range', { option: option.name, min: option.min_value ?? '-∞', max: option.max_value ?? '∞' }) };
                }
            } else if (option.type === Type.Boolean) {
                if (!/^(true|yes|on|1|false|no|off|0)$/i.test(raw)) return { error: t('prefix.boolean', { option: option.name }) };
                value = /^(true|yes|on|1)$/i.test(raw);
            }
            parsed.set(option.name, value);
        }
        if (option.required && !parsed.has(option.name)) return { error: t('prefix.missing', { option: option.name }) };
    }

    const get = (name) => (parsed.has(name) ? parsed.get(name) : null);
    return {
        get: (name) => (parsed.has(name) ? { name, value: parsed.get(name) } : null),
        getString: get,
        getInteger: get,
        getNumber: get,
        getBoolean: get,
        getAttachment: get,
        getSubcommand: () => subcommand?.name ?? null,
    };
}

function messagePayload(payload) {
    const { flags, withResponse, ...rest } = typeof payload === 'string' ? { content: payload } : payload;
    return { ...rest, flags: flags && flags & ~MessageFlags.Ephemeral };
}

async function onMessage(message) {
    const prefix = config.bot.prefix;
    if (!prefix || message.author.bot || !message.inGuild() || !message.member || !message.content.startsWith(prefix)) return;
    const body = message.content.slice(prefix.length).trim();
    const [name] = body.split(/\s+/, 1);
    const command = name && message.client.commands.get(name.toLowerCase());
    if (!command) return;
    await runCommand(message, command, body.slice(name.length).trim());
}

async function runCommand(message, command, args) {
    const t = i18n.forInteraction(message);
    let reply = null;
    const interaction = {
        client: message.client,
        guild: message.guild,
        guildId: message.guildId,
        member: message.member,
        memberPermissions: message.member.permissionsIn(message.channel),
        channel: message.channel,
        user: message.author,
        deferred: false,
        replied: false,
        async deferReply() {
            this.deferred = true;
            await message.channel.sendTyping().catch(() => undefined);
        },
        async reply(payload) {
            const out = messagePayload(payload);
            reply = await message.reply({ ...out, allowedMentions: { ...out.allowedMentions, repliedUser: false } });
            this.replied = true;
            return payload?.withResponse ? { resource: { message: reply } } : reply;
        },
        async editReply(payload) {
            if (!reply) return this.reply(payload);
            reply = await reply.edit(messagePayload(payload));
            return reply;
        },
        followUp: (payload) => message.channel.send(messagePayload(payload)),
        showModal: () => say(interaction, t('prefix.needs_slash', { command: command.data.name })),
    };

    try {
        const required = command.data.default_member_permissions;
        if (required && !interaction.memberPermissions?.has(BigInt(required))) return await say(interaction, t('prefix.not_allowed'));
        interaction.options = parseOptions(command, args, message.attachments.values(), t);
        if (interaction.options.error) return await say(interaction, interaction.options.error);
        await command.execute(interaction, { client: message.client, manager: message.client.music, t });
    } catch (error) {
        if (IGNORED_CODES.has(error?.code)) return;
        log.error(`${command.data.name} failed:`, error);
        await say(interaction, t('buttonhandler.processing_error')).catch(() => undefined);
    }
}

module.exports = { onMessage, runCommand, parseOptions };
