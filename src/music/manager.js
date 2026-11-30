'use strict';

const fs = require('node:fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { DisTube, DisTubeError, Events: DisTubeEvents, Playlist, RepeatMode, Song, isNsfwChannel } = require('distube');
const { SpotifyPlugin } = require('@distube/spotify');
const { RESTJSONErrorCodes } = require('discord.js');
const config = require('../config');
const i18n = require('../core/i18n');
const { JsonStore } = require('../core/store');
const { YouTubePlugin, GenericPlugin, RelayedSoundCloudPlugin, RelayedDirectLinkPlugin } = require('./plugins');
const { TidalPlugin } = require('./tidal');
const { SongLinkPlugin } = require('./songlink');
const { AppleMusicPlugin } = require('./applemusic');
const { DeezerPlugin } = require('./deezer');
const { TtsPlugin, StreamDeckPlugin, UploadPlugin } = require('./extras');
const { normalizeTitle, isExactQueryMatch, isExactTrackMatch } = require('./match');
const { providerOf, aliasQuery, NSFW_PROVIDERS } = require('./providers');
const { getRelay } = require('./relay');
const { SessionStore } = require('./session');
const { describeError, hostHint } = require('./errors');
const views = require('../ui/views');
const log = require('../core/logger').createLogger('music');

const SESSION_SAVE_INTERVAL_MS = 15_000;
const PANEL_DEBOUNCE_MS = 750;

const GENRE_KEYWORDS = {
    pop: ['pop music 2024', 'top pop songs', 'pop hits official', 'best pop music'],
    rock: ['rock music official', 'rock songs 2024', 'classic rock hits', 'best rock music'],
    hiphop: ['hip hop music', 'rap songs official', 'hip hop 2024', 'best rap music'],
    electronic: ['edm music', 'electronic dance music', 'house music official', 'best edm'],
    jazz: ['jazz music', 'jazz standards', 'smooth jazz official', 'best jazz'],
    classical: ['classical music', 'classical piano', 'orchestra music', 'best classical'],
    metal: ['metal music official', 'heavy metal songs', 'metal 2024', 'best metal'],
    country: ['country music official', 'country songs 2024', 'best country music'],
    rnb: ['r&b music official', 'rnb songs 2024', 'soul music', 'best rnb'],
    indie: ['indie music official', 'indie songs 2024', 'alternative music', 'best indie'],
    latin: ['latin music official', 'reggaeton 2024', 'latin hits', 'best latin music'],
    kpop: ['kpop official mv', 'kpop songs 2024', 'korean music official', 'best kpop'],
    anime: ['anime opening official', 'anime songs official', 'anime music 2024', 'best anime op'],
    lofi: ['lofi hip hop music', 'lofi beats official', 'chill lofi music', 'best lofi'],
    random: ['music official video', 'top songs 2024', 'music video official', 'best music'],
};
const NOT_MUSIC = [
    'tutorial', 'lesson', 'course', 'learn', 'learning', 'podcast', 'interview', 'talk', 'speech', 'lecture',
    'review', 'unboxing', 'reaction', 'gameplay', 'full movie', 'full album', 'full episode', 'documentary',
    'how to', 'guide', 'tips', 'tricks', 'vlog', 'practice', 'exercise', 'workout', 'meditation',
    'asmr', 'story', 'audiobook', 'mix |', 'compilation',
];

/**
 * ffmpeg: FFMPEG_PATH > ffmpeg on PATH > ffmpeg-static (if installed).
 */
function resolveFfmpeg() {
    if (config.ffmpegPath) return config.ffmpegPath;
    const system = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true });
    if (!system.error && system.status === 0) return 'ffmpeg';
    try {
        const bundled = require('ffmpeg-static');
        if (bundled && fs.existsSync(bundled)) return bundled;
    } catch {
        // optional dependency not installed
    }
    return 'ffmpeg';
}


const DISCORD_GONE = new Set([
    RESTJSONErrorCodes.UnknownMessage,
    RESTJSONErrorCodes.UnknownChannel,
    RESTJSONErrorCodes.MissingAccess,
    RESTJSONErrorCodes.MissingPermissions,
]);

class MusicManager {
    constructor(client) {
        this.client = client;
        this.shuttingDown = false;
        this.guilds = new Map();

        this.relay = getRelay();
        this.soundcloud = new RelayedSoundCloudPlugin({ relay: this.relay });
        this.youtube = new YouTubePlugin({ relay: this.relay, fallback: config.youtubeFallback ? this.soundcloud : null });
        this.soundcloud.youtube = this.youtube;
        this.spotify = new SpotifyPlugin(config.spotify.clientId && config.spotify.clientSecret
            ? { api: { clientId: config.spotify.clientId, clientSecret: config.spotify.clientSecret } }
            : {});
        this.tidal = new TidalPlugin({ relay: this.relay });
        this.soundcloud.tidal = this.tidal;
        this.songlink = new SongLinkPlugin({ youtube: this.youtube, tidal: this.tidal, spotify: this.spotify });
        this.applemusic = new AppleMusicPlugin();
        this.deezer = new DeezerPlugin();
        this.direct = new RelayedDirectLinkPlugin({ relay: this.relay });
        this.streamdeck = new StreamDeckPlugin({ relay: this.relay });
        this.tts = new TtsPlugin({ relay: this.relay });
        this.upload = new UploadPlugin({ relay: this.relay });
        this.generic = new GenericPlugin({ relay: this.relay });

        const stayDir = path.join(config.dataDir, '247');
        const importStay = !fs.existsSync(stayDir);
        this.stay247 = new JsonStore(stayDir);
        const legacyState = importStay && [config.dataDir, path.join(config.root, 'database')].map((dir) => path.join(dir, 'playerState.json')).find((file) => fs.existsSync(file));
        if (legacyState) {
            try {
                for (const [guildId, saved] of Object.entries(JSON.parse(fs.readFileSync(legacyState, 'utf8')).players || {})) {
                    if (saved?.stayConnected247 && saved.voiceChannelId) this.stay247.set(guildId, { voiceChannelId: saved.voiceChannelId });
                }
                log.info(`Imported 24/7 servers from ${legacyState}`);
            } catch (error) {
                log.warn(`Could not import ${legacyState}: ${error.message}`);
            }
        }

        this.distube = new DisTube(client, {
            // Order matters: extractors handle text searches in order (Tidal only for source tidal, then YouTube); SongLink before the services it converts; the generic yt-dlp plugin must be last.
            plugins: [this.songlink, this.tidal, this.youtube, this.applemusic, this.deezer, this.spotify, this.soundcloud, this.direct, this.streamdeck, this.tts, this.upload, this.generic],
            savePreviousSongs: true,
            emitAddSongWhenCreatingQueue: false,
            emitAddListWhenCreatingQueue: false,
            joinNewVoiceChannel: false,
            ffmpeg: {
                path: resolveFfmpeg(),
                // ffmpeg only reads from the local relay; reconnecting would restart the song.
                args: { input: { reconnect: 0, reconnect_streamed: 0, reconnect_delay_max: null } },
            },
        });

        // Autoplay genres and the Deezer fallback apply whichever plugin the finished song came from.
        for (const plugin of this.distube.plugins) {
            const related = plugin.getRelatedSongs.bind(plugin);
            plugin.getRelatedSongs = (song) => this.relatedSongs(song, related);
        }

        this.sessions = new SessionStore({
            youtube: this.youtube,
            spotify: this.spotify,
            tidal: this.tidal,
            applemusic: this.applemusic,
            deezer: this.deezer,
            soundcloud: this.soundcloud,
            direct: this.direct,
            streamdeck: this.streamdeck,
            tts: this.tts,
            upload: this.upload,
            generic: this.generic,
        });

        this.#bindEvents();
        this.saveTimer = setInterval(() => this.saveAllSessions(), SESSION_SAVE_INTERVAL_MS);
        this.saveTimer.unref();
    }

    // ─── Per guild runtime state ───────────────────────────────────────

    state(guildId) {
        let state = this.guilds.get(guildId);
        if (!state) {
            state = { panel: null, chain: Promise.resolve(), playLock: Promise.resolve(), debounce: null, refresh: null, leave: null, empty: null, pausedForEmpty: false };
            this.guilds.set(guildId, state);
        }
        return state;
    }

    translator(guildId) {
        return i18n.forGuild(this.client.guilds.cache.get(guildId));
    }

    getQueue(guildId) {
        return this.distube.getQueue(guildId);
    }

    /**
     * Plain snapshot of a queue for the panel view.
     */
    snapshot(queue) {
        const upcoming = queue.songs.slice(1);
        return {
            song: queue.songs[0],
            paused: queue.paused,
            currentTime: queue.currentTime,
            volume: queue.volume,
            repeatMode: queue.repeatMode,
            autoplay: queue.autoplay,
            autoplayMode: queue.autoplayMode || null,
            filter: queue.filters.names[0] || null,
            upcoming,
            upcomingDuration: upcoming.reduce((sum, song) => sum + (song.duration || 0), 0),
        };
    }

    panelPayload(queue) {
        return views.playerPanel(this.translator(queue.id), this.snapshot(queue));
    }

    // ─── Errors ────────────────────────────────────────────────────────

    /**
     * Translation key for an error shown to users; logs setup instructions for the bot owner when needed.
     */
    explainError(error, since = 0) {
        const key = describeError(error, { youtube: this.youtube, since });
        const hint = hostHint(key);
        if (hint) log.warn(hint);
        return key;
    }

    // ─── Playing ───────────────────────────────────────────────────────

    /**
     * Resolve a query/URL and add it to the queue. Joining the voice channel and resolving the
     * song run in parallel, so the first song starts as early as possible.
     */
    async play({ voiceChannel, textChannel, member, query, file = null, playlist = null, source = config.bot.defaultSource, position = 0, onQueued = null }) {
        const guildId = voiceChannel.guild.id;
        if (this.#remaining(guildId) <= 0) throw this.#queueFull();
        query = aliasQuery(query);
        const provider = file ? 'upload' : playlist ? null : providerOf(query);
        const search = !file && !playlist && provider === 'youtube' && !/^https?:\/\//i.test(query);
        if (!file && source !== 'youtube' && !config.providers.isEnabled(source)) throw new DisTubeError('PROVIDER_DISABLED', config.providers.displayName(source));
        if (!file && source === 'tidal' && !this.tidal.configured) throw new DisTubeError('TIDAL_NOT_CONFIGURED', 'Tidal is not configured');
        if (provider && !(search && source !== 'youtube') && !config.providers.isEnabled(provider)) throw new DisTubeError('PROVIDER_DISABLED', config.providers.displayName(provider));
        if (NSFW_PROVIDERS.has(provider) && !isNsfwChannel(this.getQueue(guildId)?.textChannel || textChannel)) throw new DisTubeError('NSFW_SOURCE', `${provider} needs an age-restricted channel`);

        const requestedAt = Date.now();
        const metadata = { requesterId: member.id, guildId, source: provider === 'tidal' ? 'tidal' : source };
        const existing = this.getQueue(guildId);
        const joining = existing ? null : this.distube.voices.join(voiceChannel).then(() => null, (error) => error);

        let resolved;
        try {
            if (search && source === 'tidal') {
                const songs = await this.tidal.search(query, 5, { member, metadata }).catch((error) => {
                    log.warn(`Tidal search failed for "${query}": ${error.message}`);
                    return [];
                });
                resolved = songs.find((song) => isExactQueryMatch(query, { title: song.name, artist: song.uploader.name })) || songs[0];
            } else if (search && source === 'soundcloud') {
                resolved = await this.soundcloud.searchSong(query, { member, metadata }).catch((error) => log.warn(`SoundCloud search failed for "${query}": ${error.message}`));
            }
            if (!resolved && search && !config.providers.isEnabled('youtube')) throw new DisTubeError('PROVIDER_DISABLED', config.providers.displayName('youtube'));
            const plugin = file ? this.upload : query.startsWith('phsearch1:') ? this.generic : this.tts.validate(query) ? this.tts : null;
            resolved ??= await (plugin ? plugin.resolve(file || query, { member, metadata }) : this.distube.handler.resolve(playlist || query, { member, metadata }));
        } catch (error) {
            if (joining && !(await joining) && !this.getQueue(guildId)) this.#scheduleLeave(guildId);
            throw error;
        }
        const resolvedAt = Date.now();
        if (joining) {
            const joinError = await joining;
            if (joinError) throw joinError;
        }

        // Adding to the queue is serialized per guild: two /play commands at the same moment
        // must not both create a queue (DisTube registers a new queue only after joining).
        return this.#withPlayLock(guildId, async () => {
            const capacity = this.#remaining(guildId);
            if (capacity <= 0) throw this.#queueFull();
            let truncated = false;
            if (resolved instanceof Playlist && resolved.songs.length > capacity) {
                resolved.songs = resolved.songs.slice(0, capacity);
                truncated = true;
            }
            const queue = this.getQueue(guildId);
            const started = !queue;
            const nsfwAllowed = isNsfwChannel(queue?.textChannel || textChannel);
            // Same rules DisTube applies, checked here so the user is answered before the stream starts.
            if (resolved instanceof Playlist) {
                if (!nsfwAllowed && resolved.songs.every((song) => song.ageRestricted)) throw new DisTubeError('EMPTY_FILTERED_PLAYLIST');
            } else if (!nsfwAllowed && resolved.ageRestricted) {
                throw new DisTubeError('NON_NSFW');
            }

            const first = resolved instanceof Playlist ? resolved.songs[0] : resolved;
            first.timing = { requestedAt, resolvedAt };
            const outcome = {
                resolved,
                truncated,
                started,
                position: started ? 0 : position > 0 ? position : queue.songs.length,
            };
            // Answer the user now: starting the audio stream can take a moment more.
            if (onQueued) await Promise.resolve(onQueued(outcome)).catch((error) => log.debug(`Reply failed: ${error.message}`));

            await this.distube.play(voiceChannel, resolved, { member, textChannel, metadata, position });
            const current = this.getQueue(guildId);
            if (current && !current.textChannel && textChannel) current.textChannel = textChannel;
            if (current && started) current.requesterId = member.id;
            if (current) outcome.position = current.songs.indexOf(first);
            return outcome;
        });
    }

    #remaining(guildId) {
        return config.bot.maxQueueSize - (this.getQueue(guildId)?.songs.length || 0);
    }

    #queueFull() {
        return new DisTubeError('QUEUE_FULL', `Queue is full (${config.bot.maxQueueSize})`);
    }

    #withPlayLock(guildId, task) {
        const state = this.state(guildId);
        const run = state.playLock.then(task);
        state.playLock = run.catch(() => undefined);
        return run;
    }

    /**
     * After the queue was edited outside of DisTube events (remove, move, clear, shuffle...).
     */
    changed(queue, { refresh = true } = {}) {
        if (refresh) this.refreshPanel(queue.id);
        this.prefetchNext(queue);
        if (!this.shuttingDown) this.sessions.save(queue);
    }

    // ─── Panel lifecycle ───────────────────────────────────────────────

    /**
     * Run panel operations for a guild one after another so sends/edits never race.
     */
    #enqueue(guildId, task) {
        const state = this.state(guildId);
        state.chain = state.chain.then(task).catch((error) => log.warn(`Panel update failed in ${guildId}: ${error.message}`));
        return state.chain;
    }

    #forgetPanelOnError(state, error) {
        if (DISCORD_GONE.has(error?.code)) {
            state.panel = null;
            return true;
        }
        return false;
    }

    /**
     * Send a fresh panel for a new song. Re-uses the old panel when it is still the latest
     * message in the channel, otherwise deletes it and posts a new one at the bottom.
     */
    sendPanel(queue) {
        return this.#enqueue(queue.id, async () => {
            const state = this.state(queue.id);
            const channel = queue.textChannel;
            if (!channel || queue.stopped || !queue.songs.length) return;
            const payload = this.panelPayload(queue);

            if (state.panel && state.panel.channelId === channel.id && channel.lastMessageId === state.panel.id) {
                try {
                    await state.panel.edit(payload);
                    return;
                } catch (error) {
                    if (!this.#forgetPanelOnError(state, error)) throw error;
                }
            }
            if (state.panel) {
                const old = state.panel;
                state.panel = null;
                old.delete().catch(() => undefined);
            }
            state.panel = await channel.send(payload);
        });
    }

    /**
     * Edit the current panel (debounced) after a state change.
     */
    refreshPanel(guildId, { immediate = false } = {}) {
        const state = this.state(guildId);
        clearTimeout(state.debounce);
        const run = () => this.#enqueue(guildId, async () => {
            const queue = this.getQueue(guildId);
            if (!state.panel || !queue || queue.stopped || !queue.songs.length) return;
            try {
                await state.panel.edit(this.panelPayload(queue));
            } catch (error) {
                if (!this.#forgetPanelOnError(state, error)) throw error;
            }
        });
        if (immediate) return run();
        state.debounce = setTimeout(run, PANEL_DEBOUNCE_MS);
        state.debounce.unref?.();
        return undefined;
    }

    /**
     * Replace the panel with a final, control-less message.
     */
    endPanel(guildId, { titleKey, descriptionKey, song } = {}) {
        const state = this.state(guildId);
        clearTimeout(state.debounce);
        this.#stopRefresh(state);
        return this.#enqueue(guildId, async () => {
            if (!state.panel) return;
            const t = this.translator(guildId);
            const panel = state.panel;
            state.panel = null;
            await panel.edit(views.endedPanel(t, {
                title: t(titleKey),
                description: descriptionKey ? t(descriptionKey) : null,
                song,
            })).catch(() => undefined);
        });
    }

    /**
     * Make `message` the panel (e.g. /nowplaying reply) and delete the previous one.
     */
    replacePanel(guildId, message) {
        return this.#enqueue(guildId, async () => {
            const state = this.state(guildId);
            clearTimeout(state.debounce);
            const old = state.panel;
            state.panel = message;
            if (old && old.id !== message.id) await old.delete().catch(() => undefined);
        });
    }

    isCurrentPanel(guildId, messageId) {
        return this.state(guildId).panel?.id === messageId;
    }

    /**
     * Called after a button already updated the panel through the interaction.
     */
    adoptPanel(guildId, message) {
        const state = this.state(guildId);
        clearTimeout(state.debounce);
        if (message) state.panel = message;
    }

    #startRefresh(queue) {
        const state = this.state(queue.id);
        this.#stopRefresh(state);
        if (!config.bot.panelRefreshMs) return;
        state.refresh = setInterval(() => {
            const current = this.getQueue(queue.id);
            if (!current || current.stopped) return this.#stopRefresh(state);
            if (!current.paused) this.refreshPanel(queue.id, { immediate: true });
        }, config.bot.panelRefreshMs);
        state.refresh.unref?.();
    }

    #stopRefresh(state) {
        clearInterval(state.refresh);
        state.refresh = null;
    }

    // ─── Timers: leave when idle / alone ───────────────────────────────

    #clearLeave(state) {
        clearTimeout(state.leave);
        state.leave = null;
    }

    #scheduleLeave(guildId) {
        const state = this.state(guildId);
        this.#clearLeave(state);
        if (!config.bot.leaveOnFinishMs || this.stay247.get(guildId)) return;
        state.leave = setTimeout(() => {
            state.leave = null;
            if (!this.getQueue(guildId)) this.distube.voices.leave(guildId);
        }, config.bot.leaveOnFinishMs);
        state.leave.unref?.();
    }

    /**
     * Humans (non-bot users) in the bot's voice channel. Uses voice states so it works
     * without the privileged GuildMembers intent.
     */
    listenerCount(guild, channelId = guild.members.me?.voice?.channelId) {
        if (!channelId) return 0;
        return guild.voiceStates.cache.filter((voiceState) =>
            voiceState.channelId === channelId && voiceState.id !== this.client.user.id && !voiceState.member?.user?.bot).size;
    }

    /**
     * Pause when everyone leaves, resume when someone returns, leave after LEAVE_ON_EMPTY.
     */
    async handleVoiceStateUpdate(oldState, newState) {
        const guild = newState.guild || oldState.guild;
        const stay = this.stay247.get(guild.id);
        if (stay && newState.id === this.client.user.id && newState.channelId !== stay.voiceChannelId && !this.shuttingDown) {
            if (newState.channelId) this.stay247.set(guild.id, { voiceChannelId: newState.channelId });
            else this.stay247.delete(guild.id);
        }
        const queue = this.getQueue(guild.id);
        if (!queue) return;
        const state = this.state(guild.id);
        const listeners = this.listenerCount(guild);

        if (listeners === 0 && !state.empty && config.bot.leaveOnEmptyMs) {
            // Arm the timer before any await so concurrent voice updates can't start a second one.
            state.empty = setTimeout(async () => {
                if (this.stay247.get(guild.id)) return;
                state.empty = null;
                const current = this.getQueue(guild.id);
                if (!current || this.listenerCount(guild) > 0) return;
                state.pausedForEmpty = false;
                await this.endPanel(guild.id, { titleKey: 'musicmanager.playback_ended', descriptionKey: 'ui.left_empty' });
                await current.stop().catch(() => undefined);
                this.distube.voices.leave(guild.id);
            }, config.bot.leaveOnEmptyMs);
            state.empty.unref?.();
            if (!queue.paused) {
                state.pausedForEmpty = true;
                await queue.pause().catch(() => undefined);
                this.refreshPanel(guild.id);
            }
        } else if (listeners > 0 && state.empty) {
            clearTimeout(state.empty);
            state.empty = null;
            if (state.pausedForEmpty && queue.paused) {
                await queue.resume().catch(() => undefined);
                this.refreshPanel(guild.id);
            }
            state.pausedForEmpty = false;
        }
    }

    // ─── Prefetch ──────────────────────────────────────────────────────

    /**
     * Resolve the next song's stream in the background so it starts without delay.
     */
    prefetchNext(queue) {
        if (queue.repeatMode === RepeatMode.SONG) return;
        const next = queue.songs[1];
        if (!next) return;
        let task = null;
        if (next.stream.playFromSource) {
            if (!next.stream.url && typeof next.plugin?.prefetch === 'function') task = next.plugin.prefetch(next);
        } else if (!next.stream.song && typeof next.plugin?.createSearchQuery === 'function' && !(next.metadata?.source === 'tidal' && this.tidal.configured)) {
            task = this.youtube.prefetchQuery(next.plugin.createSearchQuery(next), queue.id);
        }
        task?.catch((error) => log.debug(`Prefetch failed for ${next.name}: ${error.message}`));
    }

    // ─── Sessions ──────────────────────────────────────────────────────

    saveAllSessions() {
        if (this.shuttingDown) return Promise.resolve();
        return Promise.all([...this.distube.queues.collection.values()]
            .filter((queue) => !queue.stopped && queue.songs.length)
            .map((queue) => this.sessions.save(queue)));
    }

    /**
     * Restore saved queues for guilds on this shard.
     */
    async restoreSessions() {
        let restored = 0;
        for (const guildId of this.sessions.guildIds()) {
            const guild = this.client.guilds.cache.get(guildId);
            if (!guild) continue; // belongs to another shard
            const data = this.sessions.load(guildId);
            try {
                if (!data) continue;
                const voiceChannel = await guild.channels.fetch(data.voiceChannelId).catch(() => null);
                const textChannel = data.textChannelId ? await guild.channels.fetch(data.textChannelId).catch(() => null) : null;
                if (!voiceChannel?.isVoiceBased() || !voiceChannel.joinable) continue;
                if (!this.listenerCount(guild, voiceChannel.id) && !this.stay247.get(guildId)) continue;

                const songs = this.sessions.buildSongs(data, guild);
                if (!songs.length) continue;

                const ok = await this.#withPlayLock(guildId, async () => {
                    if (this.getQueue(guildId)) return false; // someone started music meanwhile
                    const queue = await this.distube.queues.create(voiceChannel, textChannel?.isTextBased() ? textChannel : undefined);
                    queue.addToQueue(songs);
                    queue.volume = data.volume ?? config.bot.defaultVolume;
                    queue.repeatMode = [0, 1, 2].includes(data.repeatMode) ? data.repeatMode : 0;
                    queue.autoplay = Boolean(data.autoplay);
                    queue.autoplayMode = data.autoplayMode || null;
                    queue.requesterId = data.requesterId || null;
                    for (const name of data.filters || []) {
                        if (this.distube.filters[name]) queue.filters.collection.set(name, { name, value: this.distube.filters[name] });
                    }
                    // Same mechanism Queue#seek uses: the first stream starts at this offset.
                    if (songs[0].duration && data.position > 0 && data.position < songs[0].duration - 2) queue._beginTime = data.position;
                    await queue.play();
                    return true;
                });
                if (ok) restored++;
            } catch (error) {
                log.warn(`Could not restore session for ${guild.name} (${guildId}): ${error.message}`);
            } finally {
                if (!this.getQueue(guildId)) await this.sessions.remove(guildId);
            }
        }
        if (restored) log.ok(`Restored ${restored} music session(s)`);
        for (const guildId of this.stay247.keys()) {
            const guild = this.client.guilds.cache.get(guildId);
            const channelId = this.stay247.get(guildId)?.voiceChannelId;
            if (!guild || !channelId || this.distube.voices.get(guildId)) continue;
            const voiceChannel = await guild.channels.fetch(channelId).catch(() => null);
            if (voiceChannel?.isVoiceBased() && voiceChannel.joinable) {
                await this.distube.voices.join(voiceChannel).catch((error) => log.warn(`Could not rejoin ${guild.name} (${guildId}) for 24/7: ${error.message}`));
            }
        }
        return restored;
    }

    async relatedSongs(song, related) {
        const queue = this.getQueue(song.metadata?.guildId);
        if (!queue) return related(song);
        const recent = queue.previousSongs.slice(-50);
        const fresh = (candidate) => !recent.some((played) => isExactTrackMatch({ title: candidate.name, artist: candidate.uploader?.name }, { title: played.name, artist: played.uploader?.name })
            || isExactQueryMatch(normalizeTitle(played.name), { title: candidate.name, artist: candidate.uploader?.name }));
        if (!queue.autoplayMode) {
            const songs = (await related(song)).filter(fresh);
            if (songs.length || !song.stream?.playFromSource) return songs;
            const seed = recent.length ? recent[recent.length - 1 - Math.floor(Math.random() * Math.min(5, recent.length))] : song;
            const candidates = (await this.deezer.getArtistRadio(normalizeTitle(seed.name), seed.uploader?.name, { metadata: song.metadata })).filter(fresh);
            return candidates.length ? [candidates[Math.floor(Math.random() * candidates.length)]] : [];
        }

        const keywords = GENRE_KEYWORDS[queue.autoplayMode] || GENRE_KEYWORDS.random;
        let results = (await this.youtube.search(keywords[Math.floor(Math.random() * keywords.length)], 15, queue.id)).filter((info) => {
            const title = info.name.toLowerCase();
            return info.duration >= 30 && info.duration <= 600 && !NOT_MUSIC.some((word) => title.includes(word))
                && (title.match(/[\u{1F300}-\u{1F9FF}]/gu) || []).length <= 3 && (title.match(/[[\]【】]/g) || []).length <= 4;
        });
        if (!results.length) {
            results = (await this.youtube.search(keywords[Math.floor(Math.random() * keywords.length)], 10, queue.id)).filter((info) => info.duration >= 30 && info.duration <= 600);
        }
        const info = results[Math.floor(Math.random() * results.length)];
        if (!info) return [];
        if (config.bot.defaultSource === 'tidal' && this.tidal.configured) {
            const query = `${normalizeTitle(info.name)} ${info.uploader?.name || ''}`.trim();
            const songs = await this.tidal.search(query, 5, { metadata: song.metadata }).catch((error) => {
                log.warn(`Tidal search failed for "${query}": ${error.message}`);
                return [];
            });
            const match = songs.find((candidate) => isExactQueryMatch(query, { title: candidate.name, artist: candidate.uploader?.name }));
            if (match) return [match];
        }
        return [new Song({ ...info, plugin: this.youtube }, { metadata: song.metadata })];
    }

    /**
     * Save every queue and disconnect cleanly (SIGINT/SIGTERM).
     */
    async shutdown() {
        await this.saveAllSessions();
        this.shuttingDown = true;
        clearInterval(this.saveTimer);
        await this.sessions.drain();
        for (const state of this.guilds.values()) {
            clearTimeout(state.debounce);
            clearTimeout(state.leave);
            clearTimeout(state.empty);
            clearInterval(state.refresh);
        }
        for (const voice of [...this.distube.voices.collection.values()]) {
            try {
                voice.leave();
            } catch {
                // already gone
            }
        }
    }

    // ─── DisTube events ────────────────────────────────────────────────

    #bindEvents() {
        const d = this.distube;

        d.on(DisTubeEvents.INIT_QUEUE, (queue) => {
            queue.volume = config.bot.defaultVolume;
            this.#clearLeave(this.state(queue.id));
        });

        d.on(DisTubeEvents.PLAY_SONG, (queue, song) => {
            if (song?.timing) {
                const { requestedAt, resolvedAt } = song.timing;
                delete song.timing;
                const source = song.fallbackFrom ? 'soundcloud (youtube failed)' : song.source;
                log.info(`Playing "${song.name}" from ${source}: found in ${((resolvedAt - requestedAt) / 1000).toFixed(1)}s, audio after ${((Date.now() - requestedAt) / 1000).toFixed(1)}s`);
            }
            const state = this.state(queue.id);
            this.#clearLeave(state);
            this.sendPanel(queue);
            this.#startRefresh(queue);
            this.prefetchNext(queue);
            if (!this.shuttingDown) this.sessions.save(queue);
        });

        const onQueueChange = (queue) => this.changed(queue);
        d.on(DisTubeEvents.ADD_SONG, onQueueChange);
        d.on(DisTubeEvents.ADD_LIST, onQueueChange);

        d.on(DisTubeEvents.FINISH, (queue) => {
            this.endPanel(queue.id, { titleKey: 'musicplayer.queue_completed', descriptionKey: 'musicplayer.queue_completed_desc' });
            this.#scheduleLeave(queue.id);
        });

        d.on(DisTubeEvents.DISCONNECT, (queue) => {
            this.endPanel(queue.id, { titleKey: 'musicmanager.playback_ended' });
        });

        d.on(DisTubeEvents.DELETE_QUEUE, (queue) => {
            const state = this.state(queue.id);
            clearTimeout(state.empty);
            state.empty = null;
            state.pausedForEmpty = false;
            this.#stopRefresh(state);
            if (!this.shuttingDown) this.sessions.remove(queue.id);
        });

        d.on(DisTubeEvents.NO_RELATED, (queue) => {
            const t = this.translator(queue.id);
            queue.textChannel?.send(views.notice(t('ui.no_related'), { ephemeral: false })).catch(() => undefined);
        });

        d.on(DisTubeEvents.ERROR, (error, queue, song) => {
            // ffmpeg only reports "exited with code 1"; the relay knows what yt-dlp said.
            const played = song?.stream?.playFromSource ? song : song?.stream?.song;
            const cause = this.relay.errorFor(played?.stream?.url);
            log.warn(`[${queue?.id ?? '?'}] ${song ? `${song.name}: ` : ''}${error.message}${cause ? ` (cause: ${cause.message})` : ''}`);
            if (!queue?.textChannel || this.shuttingDown) return;
            const t = this.translator(queue.id);
            const header = song ? `${t('musicplayer.track_could_not_play')} **${song.name}**\n` : '';
            const key = this.explainError(cause || error, Date.now() - 60_000);
            queue.textChannel.send(views.notice(`${header}${t(key)}`, { ephemeral: false })).catch(() => undefined);
        });

        if (config.debug) {
            d.on(DisTubeEvents.DEBUG, (message) => log.debug(message));
            d.on(DisTubeEvents.FFMPEG_DEBUG, (message) => log.debug(message));
        }
    }
}

module.exports = { MusicManager, resolveFfmpeg };
