'use strict';

const path = require('path');
const { Worker } = require('worker_threads');
const { EndBehaviorType } = require('@discordjs/voice');
const OpusScript = require('opusscript');
const config = require('../config');
const i18n = require('../core/i18n');
const views = require('../ui/views');
const { runCommand } = require('./prefix');
const log = require('../core/logger').createLogger('voice');

const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const BYTES_PER_SECOND = 48000 * 2;
const listening = new WeakSet();
let transcriber = null;
let pending = Promise.resolve();

function squash(word) {
    const plain = word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const number = NUMBERS.indexOf(plain);
    return number === -1 ? plain : String(number);
}

function parseSpeech(text, wakeWord, songs = []) {
    const wake = wakeWord.split(/\s+/).map(squash).join('');
    const words = text.replace(/\bhey(?=[\p{L}\p{N}])/giu, 'hey ').split(/\s+/).filter(Boolean);
    for (let start = 0; start < words.length; start++) {
        let heard = '';
        for (let end = start; end < words.length && heard.length < wake.length; end++) {
            heard += squash(words[end]);
            if (heard !== wake) continue;
            const rest = words.slice(end + 1).join(' ')
                .replace(/[,.!?;:]+(?=\s|$)/g, ' ')
                .replace(/\s+/g, ' ')
                .trim()
                .replace(/^(?:please|can you|could you)\s+/i, '')
                .replace(/,?\s+please$/i, '');

            const jump = rest.match(/^(?:skip(?:ped|s)?|skit|jump(?:ed|s)?|go|fast forward)\s+(?:ahead\s+)?to\s+(.+)/i);
            const remove = rest.match(/^(?:remove|delete|take|drop)\s+(.+)/i);
            if (jump || remove) {
                const target = (jump || remove)[1]
                    .replace(/\s+(?:in|from|off|out of)\s+(?:the\s+)?queue$/i, '')
                    .replace(/^(?:the\s+)?(?:song|track|number|position)\s+/i, '');
                if (jump && /^(?:the\s+)?next\b/i.test(target)) return { name: 'skip', args: '' };
                if (jump && /^(?:the\s+)?(?:previous|last)\b/i.test(target)) return { name: 'previous', args: '' };
                if (remove && /^(?:this|the current)(?:\s+(?:song|track|one))?$/i.test(target)) return { name: 'skip', args: '' };
                const name = jump ? 'jump' : 'remove';
                if (/^\d+$/.test(target)) return { name, args: target };
                const wanted = target.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter((word) => word && !['the', 'a', 'song', 'track', 'by'].includes(word));
                let best = 0;
                let position = 0;
                songs.forEach((song, index) => {
                    const title = String(song.name || '').toLowerCase();
                    const score = wanted.filter((word) => title.includes(word)).length;
                    if (index && score > best) {
                        best = score;
                        position = index;
                    }
                });
                return best && best * 2 >= wanted.length ? { name, args: String(position) } : { name, missing: target };
            }

            if (/^(?:go back|back)\b|\bprevious\b|\blast song\b/i.test(rest)) return { name: 'previous', args: '' };
            if (/^(?:skip(?:ped|s)?|skit|next)\b|\bnext song\b/i.test(rest)) return { name: 'skip', args: '' };
            if (/^(?:loop|repeat)\b|\bstop (?:looping|repeating)\b/i.test(rest)) {
                const mode = /\b(?:off|stop)\b/i.test(rest) ? 'off' : /\bqueue\b/i.test(rest) ? 'queue' : /\b(?:song|track|this|it)\b/i.test(rest) ? 'song' : '';
                return { name: 'loop', args: mode };
            }
            if (/^(?:pause[ds]?|paws|pose|stop|hold on)\b/i.test(rest)) return { name: 'pause', args: '' };
            if (/^(?:resume|unpause|continue|keep playing)\b|^(?:play|plays|played|plane|plate|place|pray)$/i.test(rest)) return { name: 'resume', args: '' };
            if (/\bwhat(?:'s| is) (?:playing|this song)\b|\bnow playing\b/i.test(rest)) return { name: 'nowplaying', args: '' };
            if (/^(?:show|what'?s in)\b.*\bqueue\b/i.test(rest)) return { name: 'queue', args: '' };
            const play = rest.match(/^(?:play|plays|played|plane|plate|place|pray|put on|queue up|add)\s+(.+?)(?:\s+to\s+the\s+queue)?$/i);
            if (play) {
                const when = play[1].match(/^(.+?)\s+(?:(right\s+)?now|next)$/i);
                if (!when) return { name: 'play', args: play[1] };
                return { name: 'play', args: `${when[1]} next:true`, now: !/next$/i.test(play[1]) };
            }
            const volume = /\bvolume\b/i.test(rest) && rest.match(/\b(\d{1,3})\b/);
            if (volume) return { name: 'volume', args: volume[1] };
            const name = squash(rest.split(/\s+/, 1)[0]);
            return name ? { name, args: '' } : null;
        }
    }
    return null;
}

function onVoiceState(oldState, newState) {
    const { client, guild } = newState;
    if (newState.id !== client.user.id || !newState.channelId) return;
    const voice = client.music.distube.voices.get(guild.id);
    if (!voice?.connection) return;
    if (voice.selfDeaf) voice.setSelfDeaf(false);
    const connection = voice.connection;
    if (listening.has(connection)) return;
    listening.add(connection);

    connection.receiver.speaking.on('start', (userId) => {
        const member = guild.voiceStates.cache.get(userId)?.member;
        if (!member || member.user.bot || connection.receiver.subscriptions.has(userId)) return;
        const stream = connection.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 800 } });
        const decoder = new OpusScript(48000, 1);
        const chunks = [];
        let size = 0;
        stream.on('data', (packet) => {
            try {
                const pcm = decoder.decode(packet);
                chunks.push(pcm);
                size += pcm.length;
            } catch {
                return;
            }
            if (size > BYTES_PER_SECOND * 15) stream.destroy();
        });
        stream.on('error', () => undefined);
        stream.once('close', async () => {
            decoder.delete();
            if (size < BYTES_PER_SECOND / 2) return;
            const pcm = Buffer.concat(chunks);
            const audio = new Float32Array(Math.floor(pcm.length / 6));
            for (let i = 0; i < audio.length; i++) {
                audio[i] = (pcm.readInt16LE(i * 6) + pcm.readInt16LE(i * 6 + 2) + pcm.readInt16LE(i * 6 + 4)) / 98304;
            }

            try {
                const run = pending.then(() => new Promise((resolve, reject) => {
                    if (!transcriber) {
                        const worker = new Worker(path.join(__dirname, 'whisper.js'), { workerData: { model: config.voice.model, cacheDir: path.join(config.binDir, 'whisper') } });
                        worker.on('error', (error) => log.warn(`Whisper failed: ${error.message}`));
                        worker.on('exit', () => {
                            if (transcriber === worker) transcriber = null;
                        });
                        transcriber = worker;
                    }
                    const worker = transcriber;
                    const exit = () => reject(new Error('Whisper stopped'));
                    worker.once('exit', exit);
                    worker.once('message', (reply) => {
                        worker.off('exit', exit);
                        if (reply.error) reject(new Error(reply.error));
                        else resolve(reply.text);
                    });
                    worker.postMessage(audio, [audio.buffer]);
                }));
                pending = run.catch(() => undefined);
                const text = await run;
                const wakeWord = config.voice.wakeWord || client.user.username;
                const queue = client.music.getQueue(guild.id);
                const parsed = parseSpeech(text, wakeWord, queue?.songs);
                const command = parsed && client.commands.get(parsed.name);
                if (!command) return;
                log.debug(`${member.user.tag}: ${text}`);
                const channel = queue?.textChannel ?? guild.channels.cache.get(connection.joinConfig.channelId);
                const t = i18n.forGuild(guild);
                if (parsed.missing || (parsed.name === 'pause' && queue?.paused)) {
                    return await channel.send(views.notice(parsed.missing ? t('ui.not_in_queue', { title: parsed.missing }) : t('ui.already_paused'), { ephemeral: false }));
                }
                const message = {
                    client,
                    guild,
                    guildId: guild.id,
                    member,
                    channel,
                    author: member.user,
                    attachments: new Map(),
                    reply: (payload) => channel.send(payload),
                };
                const next = queue?.songs[1];
                await runCommand(message, command, parsed.args);
                const after = client.music.getQueue(guild.id);
                if (parsed.now && queue?.songs.length && after?.songs[1] && after.songs[1] !== next) await runCommand(message, client.commands.get('skip'), '');
            } catch (error) {
                log.warn(`Voice command failed: ${error.message}`);
            }
        });
    });
}

module.exports = { onVoiceState, parseSpeech };
