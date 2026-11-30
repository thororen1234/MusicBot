'use strict';

// Start the bot with any of: pnpm start, node ., node index.js.
// 1) Node.js version and packages (installed automatically with pnpm, no package needed for this step)
require('./src/setup/bootstrap').run();
// 2) Configuration, Discord token, yt-dlp, ffmpeg, then the sharding manager
require('./src/setup/launcher').main();
