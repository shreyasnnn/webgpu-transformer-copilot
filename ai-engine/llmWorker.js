/**
 * llmWorker.js
 * ES Module Web Worker hosting WebLLM's MLCEngine handler off the main UI thread.
 */

import { WebWorkerMLCEngineHandler } from "https://esm.run/@mlc-ai/web-llm";

const handler = new WebWorkerMLCEngineHandler();

self.onmessage = (msg) => {
    handler.onmessage(msg);
};
