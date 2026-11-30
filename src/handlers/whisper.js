'use strict';

const { parentPort, workerData } = require('worker_threads');
const { pipeline, env } = require('@huggingface/transformers');

env.cacheDir = workerData.cacheDir;
const transcriber = pipeline('automatic-speech-recognition', workerData.model, {
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
});

parentPort.on('message', async (audio) => {
    try {
        parentPort.postMessage({ text: (await (await transcriber)(audio)).text });
    } catch (error) {
        parentPort.postMessage({ error: error.message });
        process.exit(1);
    }
});
