<div align="center">

# Beatra Discord Music Bot - Public Version

![GitHub Stars](https://img.shields.io/github/stars/umutxyp/musicbot?style=social)
![GitHub Forks](https://img.shields.io/github/forks/umutxyp/musicbot?style=social)
![GitHub License](https://img.shields.io/github/license/umutxyp/musicbot)

[Invite the public Beatra bot](https://discord.com/oauth2/authorize?client_id=774043716797071371&permissions=277028620608&scope=applications.commands%20bot) • [Beatra Web Dashboard](https://beatra.app) • [Codeshare](https://codeshare.me)

A fast Discord music bot for YouTube, Spotify, Tidal, SoundCloud, Apple Music, Deezer and direct links, with a clean button panel.
You only need **Node.js**, **pnpm** and a **bot token**: everything else is installed and checked automatically.

</div>

---

## Contents

1. [Setup (step by step)](#setup-step-by-step)
2. [Starting the bot](#starting-the-bot)
3. [What the startup check does](#what-the-startup-check-does)
4. [Updating](#updating)
5. [Settings (.env)](#settings-env)
6. [Sources](#sources)
7. [YouTube: Sign in to confirm you're not a bot](#youtube-sign-in-to-confirm-youre-not-a-bot)
8. [Commands](#commands)
9. [Troubleshooting](#troubleshooting)
10. [Features](#features)
11. [For developers](#for-developers)

---

## Setup (step by step)

### 1. Install Node.js and pnpm

Download and install the **LTS** version from **<https://nodejs.org>** (version 22.12 or newer), then install pnpm:

```bash
npm install -g pnpm
```

After installing, close and reopen your terminal.

**You do not need to install Python, ffmpeg or yt-dlp**: the bot downloads the right versions for your computer by itself. An ffmpeg on your PATH is used first when there is one (set `FFMPEG_PATH` to pick a specific binary).

### 2. Download the bot

- **With git:** `git clone https://github.com/umutxyp/musicbot.git` and then `cd musicbot`
- **Without git:** on GitHub press **Code > Download ZIP** and extract it.

### 3. Create the Discord bot and get its token

1. Open **<https://discord.com/developers/applications>** and press **New Application**.
2. Open the **Bot** page and press **Reset Token**. Copy the token. It is a password: never share it.
3. On the same page turn on **Message Content Intent** under "Privileged Gateway Intents". Prefix commands (`!!play`) need it. To run without it, set `PREFIX=` (blank) in `.env`.
4. Open the **OAuth2** page, under **OAuth2 URL Generator** tick `bot` and `applications.commands`, then tick these bot permissions: *View Channels, Send Messages, Embed Links, Read Message History, Connect, Speak*. Open the generated link and add the bot to your server.

### 4. Put the token into `.env`

In the bot folder, copy `.env.example` to a file named `.env` (the bot also creates it for you on the first start) and fill in:

```env
DISCORD_TOKEN=paste_your_token_here
```

That is the only required setting. Everything else in [Settings](#settings-env) is optional.

> On a hosting panel (Pterodactyl, Railway, ...) you can set `DISCORD_TOKEN` as an environment variable instead of using a `.env` file.

---

## Starting the bot

```bash
pnpm start
```

`node .` or `node index.js` does the same.

The first start takes a little longer: it installs the packages and downloads yt-dlp and ffmpeg.
When you see `1 shard(s) running`, the bot is online. Use `/play` in your server.

The bot always runs with **sharding**: one shard for small bots, as many as Discord recommends for large ones, and a crashed shard restarts by itself. `pnpm run shard` is the same as `pnpm start`.

To stop the bot press **Ctrl + C**. The queue is saved and continues when the bot starts again.

### Docker

The image ships Jellyfin's ffmpeg and downloads yt-dlp at build time. Settings come from environment variables, saved data lives in `/app/data`.

```bash
docker build -t musicbot .
docker run -d --name musicbot --env-file .env -v musicbot-data:/app/data musicbot
```

To use a cookies file, mount it and point `COOKIES_FILE` at it, for example `-v "$(pwd)/cookies.txt:/app/cookies.txt:ro"` with `COOKIES_FILE=./cookies.txt`.

---

## What the startup check does

Every start begins with a checklist. It fixes what it can by itself and stops with clear instructions for everything else, so the bot never runs half-broken:

```
Beatra startup check

  [ OK ] Node.js 22.12.0
  [ OK ] Packages
  [ OK ] Discord token  Beatra (application 123456789012345678)
  [ OK ] yt-dlp  2026.09.01
  [ OK ] ffmpeg  ffmpeg version 7.1
  [ OK ] Voice libraries  opus, encryption, DAVE
  [INFO] Spotify API keys not set  optional: large Spotify playlists load only their first 100 songs
```

| Check | Fixed automatically | If it cannot be fixed |
| --- | --- | --- |
| Node.js version | | Stops and tells you to install Node.js 22.12+ |
| Packages | Runs `pnpm install` when packages are missing or after an update | Stops and shows the commands to reinstall |
| `.env` file | Created from `.env.example` | Stops and explains how to get the token |
| Discord token | `CLIENT_ID` is detected from the token | Stops when the token is empty or rejected by Discord |
| yt-dlp | Downloaded (no Python needed) and updated once a day, also while the bot runs | Stops and shows how to install it by hand |
| ffmpeg | Uses ffmpeg from PATH, else downloads it | Stops and shows how to install it by hand |
| Voice libraries | | Stops and tells you to delete `node_modules` |
| `PROXY_URL`, `COOKIES_FILE`, `GUILD_ID` | | Stops when a value is invalid or the file does not exist |

Example of a stop:

```
  [FAIL] Discord rejected DISCORD_TOKEN (wrong or reset token)
         1. Open https://discord.com/developers/applications and select your bot
         2. Go to "Bot" and press "Reset Token", then copy the token
         3. Paste it into the .env file in the bot folder:  DISCORD_TOKEN=your_token

The bot was not started: 1 problem(s) above must be fixed first.
```

---

## Updating

**If you downloaded with git:**

```bash
git pull
pnpm start
```

**If you downloaded the ZIP:** download the new ZIP, extract it, and copy your **`.env`** file (and the `data` folder, to keep server settings and playlists) from the old folder into the new one. Then start the bot.

The startup check installs new packages by itself after an update, so `pnpm install` is not needed.

<details>
<summary><b>Updating from v16 (the version before this rewrite)</b></summary>

v16 kept `.env` inside the repository; v17 does not (so a token can never be committed by accident). With git, a plain `git pull` therefore says *"Your local changes to .env would be overwritten"*. Run this once instead:

```bash
# Linux / macOS
cp .env .env.backup && git checkout -- .env && git pull && cp .env.backup .env
```

```bat
:: Windows (cmd)
copy .env .env.backup && git checkout -- .env && git pull && copy /Y .env.backup .env
```

Server languages from v16 (`database/languages.json`) are not carried over: pick them again with `/language`. Saved playlists (`playlists.json`) and the 24/7 setting (`playerState.json`) are imported once, from `DATA_DIR` or the old `database` folder, when `data/playlists/` and `data/247/` do not exist yet. All old `.env` names still work (`QUEUE_END_TIMEOUT` is read as `LEAVE_ON_FINISH`), the volume goes up to 200 (default 100), and the old `audio_cache` folder is deleted automatically (v17 streams music and never downloads songs).

</details>

---

## Settings (.env)

Only `DISCORD_TOKEN` is required. See `.env.example` for the full list with comments.

| Setting | Default | What it does |
| --- | --- | --- |
| `DISCORD_TOKEN` | | Bot token (**required**) |
| `CLIENT_ID` | from the token | Application id, detected automatically |
| `GUILD_ID` | | Register commands only in this server (for testing) |
| `STATUS` | `/play` | Text after "Listening to" |
| `EMBED_COLOR` | `#5865F2` | Color of the panels |
| `SUPPORT_SERVER` / `WEBSITE` | | Links on the `/help` panel |
| `DEFAULT_LANGUAGE` | `en` | Language when a server has not chosen one (servers also follow their Discord language automatically) |
| `DEFAULT_VOLUME` | `100` | Starting volume (1-200) |
| `MAX_QUEUE_SIZE` | `500` | Maximum songs in a queue |
| `MAX_PLAYLIST_SIZE` | `200` | Maximum songs loaded from one playlist, and in one `/playlist` |
| `LEAVE_ON_EMPTY` | `60` | Seconds before leaving when nobody listens (`0` = never) |
| `LEAVE_ON_FINISH` | `120` | Seconds to stay after the queue ends (`0` = never leave) |
| `PANEL_REFRESH` | `20` | Seconds between progress bar updates (`0` = only on changes) |
| `PREFIX` | `!!` | Prefix for text commands. Blank turns them off (and the Message Content intent is no longer requested) |
| `DEFAULT_SOURCE` | `youtube` | Source for `/play` and `/search` when none is picked: `youtube`, `tidal` or `soundcloud` |
| `DJ_ROLE_ID` | | Role that can control any queue. Blank = any role with "dj" in its name |
| `MAX_UPLOAD_SIZE_MB` | `25` | Largest file accepted by `/play file` |
| `DISABLED_PROVIDERS` | | Comma-separated sources to turn off, see [Sources](#sources) |
| `DATA_DIR` | `data` | Folder for settings, saved queues, playlists and 24/7 |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | | Needed only for Spotify playlists with more than 100 songs ([create an app](https://developer.spotify.com/dashboard)) |
| `SONGLINK_API_URL` / `SONGLINK_API_KEY` | | SongLink API for Spotify, Apple Music, Deezer and Tidal song links, see [SongLink](#songlink) |
| `TIDAL_SUBSONIC_URL` / `TIDAL_SUBSONIC_USER` / `TIDAL_SUBSONIC_PASSWORD` | | Tidal playback, see [Tidal](#tidal) |
| `FLOWERY_TTS_API_URL` | `https://api.flowery.pw/v1/tts` | Flowery TTS API |
| `FLOWERY_TTS_VOICE` | `Andrew` | Flowery voice |
| `FLOWERY_TTS_TRANSLATE` / `FLOWERY_TTS_SILENCE` / `FLOWERY_TTS_SPEED` / `FLOWERY_TTS_AUDIO_FORMAT` | `false` / `0` / `1` / `mp3` | Flowery options (silence in ms, speed 0.5-10) |
| `GOOGLE_TTS_LANGUAGE` | `en-US` | Language and accent of `speak:` |
| `VOICE_COMMANDS` | `false` | Listen for spoken commands, see [Voice commands](#voice-commands) |
| `WAKE_WORD` | bot's username | Name to say before a voice command |
| `WHISPER_MODEL` | `onnx-community/whisper-base.en` | Whisper model for voice commands. `whisper-tiny.en` is faster, `whisper-small.en` more accurate |
| `COOKIES_FILE` | | YouTube cookies file, see [the cookies fix](#youtube-sign-in-to-confirm-youre-not-a-bot) |
| `COOKIES_FROM_BROWSER` | | Read YouTube cookies from a browser on this machine (`chrome`, `firefox`, `edge`, `safari`...) |
| `YOUTUBE_PO_TOKEN` | | YouTube PO token (advanced) |
| `YTDLP_EXTRACTOR_ARGS` | | Extra yt-dlp `--extractor-args` (advanced) |
| `YOUTUBE_FALLBACK` | `soundcloud` | When YouTube fails for a song, play it from SoundCloud (the user is told). `off` shows the error instead |
| `YTDLP_PATH` / `FFMPEG_PATH` | downloaded | Use your own yt-dlp / ffmpeg |
| `BIN_DIR` | `bin` | Folder for the downloaded yt-dlp |
| `YTDLP_CONCURRENCY` | `4` | yt-dlp processes at the same time per shard |
| `YTDLP_TIMEOUT` | `30` | Seconds before a yt-dlp lookup gives up |
| `PROXY_URL` | | Proxy for YouTube and audio downloads, several separated by commas |
| `TOTAL_SHARDS` | `auto` | Number of shards |
| `SHARD_LIST` | `auto` | Only start these shards, for example `0,1` |
| `SHARD_MODE` | `process` | `process` or `worker` |
| `SHARD_RESPAWN` | `true` | Restart crashed shards |
| `SHARD_SPAWN_DELAY` / `SHARD_SPAWN_TIMEOUT` | `5500` / `60000` | Milliseconds between shard starts / before a shard counts as failed |
| `DEBUG` | `false` | Detailed logs for troubleshooting |

### Proxy

```env
PROXY_URL=http://user:password@host:port
PROXY_URL=http://proxy-a:8080,http://proxy-b:8080
```

HTTP(S) and SOCKS proxies both work: songs are found and downloaded by yt-dlp, which uses the proxy. YouTube locks a stream to the IP that requested it, so each server always uses the same proxy from the list.

---

## Sources

`/play` takes a search or a link from YouTube (videos, Shorts, Music, playlists, albums), Spotify, Tidal, SoundCloud, Apple Music, Deezer, direct audio links and every other site yt-dlp supports. Searches play from YouTube unless `source` (or `DEFAULT_SOURCE`) says `tidal` or `soundcloud`; both fall back to YouTube when they find nothing.

### Tidal

Tidal plays through a [TidalSubsonic](https://github.com/vMohammad24/TidalSubsonic) server, which exposes a Tidal account over the Subsonic API. The bot only gets a Subsonic user on that server, never your Tidal login.

1. Run a TidalSubsonic server and link your Tidal account to it.
2. Create a Subsonic user on that server for the bot.
3. Add the server and that user to `.env` and restart the bot:

   ```env
   TIDAL_SUBSONIC_URL=https://your-tidalsubsonic-server
   TIDAL_SUBSONIC_USER=subsonic_user
   TIDAL_SUBSONIC_PASSWORD=subsonic_password
   # Optional: make Tidal the default source for /play and /search
   DEFAULT_SOURCE=tidal
   ```

| You queue | Plays from |
| --- | --- |
| A Tidal track, album or playlist link | Tidal |
| `/play <song> source:Tidal` | Tidal if it has an **exact** match, otherwise YouTube |
| A Spotify, Apple Music or Deezer link with `source:Tidal` | The exact Tidal match, otherwise YouTube |
| `/search <song> source:Tidal` | A list of Tidal results (YouTube if Tidal has none) |

With Tidal set up, `/play` suggests Tidal tracks while you type. Tidal songs get their lyrics from Tidal, and autoplay after a Tidal song uses Tidal's similar songs. "Exact" ignores accents, case, "Remastered" and "feat." tags, but treats Live, Remix or Radio Edit as different songs unless you asked for them.

### SongLink

With `SONGLINK_API_URL` set to an Odesli-compatible SongLink API, Spotify, Apple Music, Deezer and Tidal song links are converted and play from YouTube, or from Tidal with `source:Tidal`. Set `SONGLINK_API_KEY` if that server requires one. It is off by default: Spotify links then play through a YouTube search, Apple Music and Deezer playlists, albums and Deezer tracks still work, but single Apple Music songs (`?i=` links) need SongLink.

### SoundCloud

SoundCloud tracks and playlists play directly; profile links go through yt-dlp. Some tracks are only 30-second previews on SoundCloud: searches skip them, and preview links play the full song from YouTube instead.

### Other sources

- Yandex Music, VK Music, Qobuz, JioSaavn, Mixcloud, OC Remix (links or an `OCR12345` id), Clyp.it, Reddit, getyarn, TikTok, Soundgasm, Pixeldrain and Tumblr links play through yt-dlp. Some need an account or cookies (`COOKIES_FILE` / `COOKIES_FROM_BROWSER`).
- Text to speech: `/play tts:Hello` or `/play ftts://Hello?voice=Andrew&speed=1.2` uses Flowery (up to 2048 characters, options in `FLOWERY_TTS_*`). `/play speak:Hello` uses Google Translate (up to 200 characters, `GOOGLE_TTS_LANGUAGE`).
- `.streamDeckAudio` file links are decoded and played.
- File uploads: attach an audio or video file to `/play` (the `file` option) instead of a query. Limit `MAX_UPLOAD_SIZE_MB`.
- Pornhub links and `phsearch:<text>` only work in age-restricted channels.

### Turning sources off

```env
DISABLED_PROVIDERS=tiktok,reddit,pornhub,flowerytts
```

Disabled sources are refused before anything is looked up. Turning off `youtube` also stops searches and SongLink links from falling back to YouTube.

Names: `youtube`, `soundcloud`, `tidal`, `spotify`, `applemusic`, `deezer`, `yandex`, `vk`, `qobuz`, `jiosaavn`, `mixcloud`, `ocremix`, `clypit`, `reddit`, `getyarn`, `tiktok`, `soundgasm`, `pixeldrain`, `tumblr`, `pornhub`, `flowerytts`, `speechtts`, `streamdeck`, `upload`, `direct`.

---

## YouTube: Sign in to confirm you're not a bot

YouTube blocks many VPS and data center IP addresses. When that happens the bot tells you in Discord and in the console. Fix it with cookies from a YouTube account (a secondary account is recommended):

1. In Chrome or Edge install the extension **"Get cookies.txt LOCALLY"** (Firefox: **"cookies.txt"**).
2. Open **youtube.com**, log in, play any video.
3. Click the extension and export the cookies. Save the file as **`cookies.txt`** in the bot folder.
4. Add this line to `.env` and restart the bot:

   ```env
   COOKIES_FILE=./cookies.txt
   ```

The startup check confirms that the file exists. If the bot runs on the same computer where you use YouTube, `COOKIES_FROM_BROWSER=chrome` (or `firefox`, `edge`, `safari`) works without exporting anything. Other options: `YOUTUBE_PO_TOKEN` or `PROXY_URL` with a residential proxy.

yt-dlp updates itself once a day, which fixes most other YouTube errors.

---

## Commands

| Command | What it does |
| --- | --- |
| `/play [song or link] [file] [source] [next]` | Play a song, playlist, link or uploaded file. Suggestions appear while typing. `source` picks YouTube, Tidal or SoundCloud. `next` plays it right after the current song |
| `/search <text> [source]` | Pick a song from YouTube, Tidal or SoundCloud results |
| `/nowplaying` | Move the player panel to the bottom of the chat |
| `/pause` `/resume` `/skip` `/previous` `/stop` | Playback. `/pause` also resumes |
| `/seek <time>` | Jump to a time, for example `1:30` |
| `/volume [0-200]` | Volume. Without a level it opens the volume dialog |
| `/loop [off/song/queue]` | Repeat. Without a mode it cycles like the button |
| `/autoplay [genre]` | Keep playing when the queue ends, see [Autoplay](#autoplay) |
| `/filter <name>` | Bass Boost, Nightcore, Vaporwave, 8D, Karaoke, Echo, Surround, Tremolo |
| `/queue [page]` | Show the queue |
| `/remove` `/move` `/jump` `/clear` `/shuffle` | Edit the queue |
| `/lyrics [song]` | Lyrics. Synced lyrics mark the current line |
| `/playlist save/import/load/list/delete` | Your own playlists: save the current queue, import a Spotify, Apple Music, Deezer, Tidal or YouTube playlist, queue one again |
| `/247` | Stay in the voice channel when the queue is empty. Run it again to turn it off |
| `/language` | Change the bot language for the server (needs Manage Server). When no server language is set, replies use each user's Discord language (English if it is not supported) |
| `/help` | All commands and bot statistics |

The player panel has buttons for the same things. Only people in the bot's voice channel can control the music, and changing a playing queue needs one of: the person who started it, **Manage Server**, or the DJ role (`DJ_ROLE_ID`, or any role with "dj" in its name). When everyone leaves, the music pauses; it continues when someone comes back.

Every command also works with the `!!` prefix (change it with `PREFIX`, leave it blank to turn prefix commands off). The text after the command fills its main option, `name:value` sets the others, and an attached file goes to `/play`'s file option: `!!play never gonna give you up source:soundcloud`, `!!volume 50`, `!!loop song`, `!!playlist load chill`. Replies that would be private are public, and `!!volume` without a level needs `/volume` for the dialog. Permission overrides set in Server Settings > Integrations do not apply to prefix commands.

### Voice commands

With `VOICE_COMMANDS=true` the bot listens in its voice channel and transcribes speech on your machine with Whisper (no API or key, the model downloads on first use). Say the wake word, then a command: "hey 7Box play never gonna give you up", "hey 7Box change the volume to 50", "hey 7Box skip to american pie", "hey 7Box remove bohemian rhapsody from the queue", "hey 7Box go back", "hey 7Box loop this song", "hey 7Box what's playing". "Stop" pauses instead of leaving. Other commands without options work by name. The bot has to be in the channel already, and replies go to the panel's channel.

### Autoplay

The autoplay button and `/autoplay` without a genre show a picker when autoplay is off and turn it off when it is on.

- **Similar songs** (default): continues from the last song's source (a YouTube mix, Tidal's similar songs), skipping the last 50 songs played, and uses Deezer's artist radio when that finds nothing.
- **A genre** (Pop, Rock, Hip-Hop, Electronic, Jazz, Classical, Metal, Country, R&B, Indie, Latin, K-Pop, Anime, Lo-Fi, or Random): searches YouTube and skips anything that is not a song (under 30 seconds, over 10 minutes, tutorials, podcasts and similar). With `DEFAULT_SOURCE=tidal` the exact Tidal match plays.

---

## Troubleshooting

| Problem | Solution |
| --- | --- |
| `'node' is not recognized` / `command not found: node` | Node.js is not installed or the terminal was opened before installing it. Install it from <https://nodejs.org> and open a new terminal. |
| `'pnpm' is not recognized` / `pnpm was not found` | Run `npm install -g pnpm` and open a new terminal. |
| The bot stops with `[FAIL]` lines | Do what the lines say; they explain each problem. |
| Login fails with `Used disallowed intents` | Turn on **Message Content Intent** on the Bot page of the Developer Portal, or set `PREFIX=` to turn off prefix commands. |
| Commands do not show up in Discord | Wait a minute and press **Ctrl + R** in Discord. Check that the bot was invited with `applications.commands`. If `GUILD_ID` is set, the bot must be in that server. |
| The bot joins but there is no sound | Give the bot the **Speak** permission in that channel, make sure it is not server-muted, and check the volume with `/volume`. |
| "Only authorized users and the person who started the music can use this button" | Only the person who started the queue, Manage Server or the DJ role can change it, see [Commands](#commands). |
| "YouTube blocked this request (bot detection)" | See [YouTube: Sign in to confirm you're not a bot](#youtube-sign-in-to-confirm-youre-not-a-bot). |
| A song is skipped with "Audio stream failed" | The console shows the real reason next to it. `HTTP Error 403` or "Sign in to confirm" means YouTube is blocking this IP: see [the cookies fix](#youtube-sign-in-to-confirm-youre-not-a-bot). Meanwhile songs are played from SoundCloud automatically (`YOUTUBE_FALLBACK`). |
| Songs take long to start | The console prints one line per song: `Playing "..." from youtube: found in 3.4s, audio after 4.6s`. Finding a YouTube song takes 2-4 seconds; if it is much slower, check the server's connection or use `PROXY_URL`. The very first start also downloads yt-dlp and ffmpeg once. |
| Songs play from SoundCloud instead of YouTube | YouTube refused them; the console says why (usually the IP is blocked). Use [the cookies fix](#youtube-sign-in-to-confirm-youre-not-a-bot). |
| Spotify, Apple Music or Deezer song links fail | Check that `SONGLINK_API_URL` is reachable and set `SONGLINK_API_KEY` if that server needs one. |
| Tidal fails or plays from YouTube | An auth error means `TIDAL_SUBSONIC_USER` / `TIDAL_SUBSONIC_PASSWORD` are wrong; a connection error means `TIDAL_SUBSONIC_URL` is unreachable. |
| `Your local changes to .env would be overwritten` on `git pull` | See "Updating from v16" in [Updating](#updating). |
| "Voice libraries do not load" | `node_modules` was copied from another computer. Delete the `node_modules` folder and start again. |
| Anything else | Start with `DEBUG=true` in `.env` and read the log. |

---

## Features

| | |
| --- | --- |
| **Fast start** | Songs are streamed, never saved to disk. One yt-dlp call finds the song and its audio, joining the voice channel happens at the same time, and the next song is prepared while the current one plays. |
| **Reliable audio** | yt-dlp downloads the audio the way YouTube expects and passes it to ffmpeg through a local relay, so YouTube's "403 Forbidden" on direct links does not happen. If YouTube still refuses a song, it is played from SoundCloud. |
| **Sources** | YouTube, Spotify, Tidal, SoundCloud, Apple Music, Deezer, text to speech, file uploads, direct audio links and every other site yt-dlp supports. See [Sources](#sources). |
| **Player panel** | One panel with cover art, progress, queue preview, text buttons and an audio filter menu (Discord Components V2). |
| **Playlists and 24/7** | Personal playlists with `/playlist`, and `/247` keeps the bot in its voice channel. |
| **Sharding** | Always on, crashed shards restart automatically. |
| **Resume after restart** | Queue and position are saved and restored. |
| **Proxy, cookies, PO token** | For hosts that YouTube blocks. |
| **23 languages** | Replies use the server language set with `/language`; if none is set, each user's Discord language, and English when that is not supported. Saved as local JSON in `data/guilds/`, no database needed. |
| **Intents** | `Guilds` and `GuildVoiceStates`, plus `GuildMessages` and `MessageContent` while `PREFIX` is set. |

---

## For developers

```bash
pnpm test         # tests
pnpm run check    # syntax check of every file and language
pnpm run deploy   # register slash commands again
```

```
index.js               Entry point: startup check, then the sharding manager
src/
  setup/               Startup check (bootstrap needs no packages), launcher
  bot.js               One shard: Discord client, events, graceful shutdown
  config.js            Reads .env
  deploy.js            Slash command registration (only when commands changed)
  commands/            Slash commands
  handlers/            Interaction router, prefix commands and permission checks
  music/               DisTube setup, source plugins (YouTube, Tidal, SongLink, Apple Music, Deezer, TTS, uploads),
                       yt-dlp runner, audio relay, sessions, lyrics
  ui/views.js          Components V2 layouts
  core/                Logger, i18n, cache, JSON store, formatting, yt-dlp/ffmpeg download
languages/             Translations
test/                  Tests
bin/                   yt-dlp program folder (downloaded and updated automatically, git-ignored)
data/                  Settings, saved queues, playlists and 24/7 (created automatically, git-ignored)
Dockerfile             Container image
```

## Privacy and legal

- [Privacy Policy](PRIVACY_POLICY.md)
- [Terms of Service](TERMS_OF_SERVICE.md)

## License

MIT
