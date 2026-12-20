/**
 * llmBridge.js
 * Pure vanilla ES module managing WebGPU capability detection, dynamic model selection,
 * lazy singleton WebWorkerMLCEngine initialization, and streaming/JSON completions.
 */

import * as webllm from "https://esm.run/@mlc-ai/web-llm";

const { CreateWebWorkerMLCEngine, prebuiltAppConfig } = webllm;
const hasModelInCacheFn = typeof webllm.hasModelInCache === "function" ? webllm.hasModelInCache : null;

const TIER_MODEL_PREFERENCES = {
    fast: [
        "Qwen2.5-1.5B-Instruct",
        "Llama-3.2-1B-Instruct"
    ],
    balanced: [
        "Qwen2.5-3B-Instruct",
        "Phi-3.5-mini-instruct",
        "Llama-3.2-3B-Instruct"
    ]
};

const TIER_SIZE_LABELS = {
    fast: "~830 MB",
    balanced: "~1.9 GB"
};

let singletonState = null; // { engine, modelId, gpuInfo, tier, worker }
let pendingInitPromise = null;
let pendingTier = null;
let lastTier = null;
let activeInitContext = null; // { aborted, worker, reject }
let activeStreamControl = null; // { stopped }
let cachedGpuInfoPromise = null;
let nativeJsonGrammarSupported = true;

const WEBGPU_FATAL_PATTERNS = [
    "devicelost",
    "device lost",
    "outofmemory",
    "out of memory",
    "oom",
    "instance dropped",
    "disposed",
    "worker terminated",
    "gpu"
];

/**
 * Checks whether an error indicates WebGPU context loss, device OOM, or worker crash.
 * @param {unknown} err
 * @returns {boolean}
 */
export function isWebGPUFatalError(err) {
    if (!err) return false;
    const text = `${err?.name || ""} ${err?.message || ""}`.toLowerCase();
    if (!text.trim()) return false;
    return WEBGPU_FATAL_PATTERNS.some((pattern) => text.includes(pattern));
}

/**
 * Safely terminates any active worker and resets singleton engine state while preserving `lastTier`
 * so subsequent completions can auto-reinitialize from local Cache Storage.
 * @param {Error} [pendingRejectError]
 */
function resetEngineState(pendingRejectError = null) {
    lastTier = singletonState?.tier ?? pendingTier ?? lastTier;

    const initCtx = activeInitContext;
    if (initCtx) {
        initCtx.aborted = true;
        try {
            initCtx.worker?.terminate();
        } catch {
            // Ignore worker termination errors
        }
    }

    if (singletonState?.worker && singletonState.worker !== initCtx?.worker) {
        try {
            singletonState.worker.terminate();
        } catch {
            // Ignore worker termination errors
        }
    }

    singletonState = null;
    pendingInitPromise = null;
    pendingTier = null;
    activeInitContext = null;
    activeStreamControl = null;
    nativeJsonGrammarSupported = true;

    if (pendingRejectError && typeof initCtx?.reject === "function") {
        initCtx.reject(pendingRejectError);
    }
}

/**
 * Probes WebGPU availability, shader-f16 support, mobile/touch form factor, and device memory.
 * @returns {Promise<{ supported: boolean, isMobile: boolean, hasF16: boolean, adapterInfo: string, reason: string }>}
 */
export async function checkWebGPUSupport() {
    const isTouchOnly =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(pointer: coarse)").matches &&
        !window.matchMedia("(pointer: fine)").matches;

    const isMobileUA =
        typeof navigator !== "undefined" &&
        /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent || "");

    const isMobile = Boolean(isMobileUA || isTouchOnly);

    const lowRam =
        typeof navigator !== "undefined" &&
        typeof navigator.deviceMemory === "number" &&
        navigator.deviceMemory < 4;

    if (typeof navigator === "undefined" || !navigator.gpu) {
        return {
            supported: false,
            isMobile,
            hasF16: false,
            adapterInfo: "",
            reason: "WebGPU (navigator.gpu) is not available in this browser."
        };
    }

    let adapter = null;
    try {
        adapter = await navigator.gpu.requestAdapter();
    } catch (err) {
        return {
            supported: false,
            isMobile,
            hasF16: false,
            adapterInfo: "",
            reason: `Failed to request WebGPU adapter: ${err?.message || String(err)}`
        };
    }

    if (!adapter) {
        return {
            supported: false,
            isMobile,
            hasF16: false,
            adapterInfo: "",
            reason: "No compatible WebGPU GPU adapter found."
        };
    }

    const hasF16 = Boolean(
        adapter.features &&
        typeof adapter.features.has === "function" &&
        adapter.features.has("shader-f16")
    );

    let infoObj = adapter.info || null;
    if (!infoObj && typeof adapter.requestAdapterInfo === "function") {
        try {
            infoObj = await adapter.requestAdapterInfo();
        } catch {
            infoObj = null;
        }
    }

    const adapterInfo = infoObj
        ? [infoObj.vendor, infoObj.architecture, infoObj.device, infoObj.description]
            .filter(Boolean)
            .join(" / ") || "WebGPU Adapter"
        : "WebGPU Adapter";

    if (lowRam) {
        return {
            supported: false,
            isMobile,
            hasF16,
            adapterInfo,
            reason: `Device memory (${navigator.deviceMemory} GB) is below the 4 GB minimum recommended for in-browser LLM weights.`
        };
    }

    const reasonParts = ["WebGPU ready"];
    if (!hasF16) reasonParts.push("shader-f16 unsupported (using f32 fallback)");
    if (isMobile) reasonParts.push("mobile/touch device detected");

    return {
        supported: true,
        isMobile,
        hasF16,
        adapterInfo,
        reason: reasonParts.join("; ")
    };
}

/**
 * Searches `prebuiltAppConfig.model_list` for the best matching model ID for the requested tier and precision.
 *
 * @param {"fast" | "balanced"} [tier="fast"]
 * @param {boolean} [hasF16=true]
 * @param {Array<{ model_id: string }>} [modelList=prebuiltAppConfig?.model_list]
 * @returns {string}
 */
export function selectBestModel(tier = "fast", hasF16 = true, modelList = prebuiltAppConfig?.model_list) {
    const candidates = TIER_MODEL_PREFERENCES[tier];
    if (!candidates) {
        throw new Error(`Unsupported model tier "${tier}". Expected "fast" or "balanced".`);
    }

    if (!Array.isArray(modelList) || modelList.length === 0) {
        throw new Error("WebLLM prebuiltAppConfig.model_list is empty or unavailable.");
    }

    const preferredSuffixes = hasF16 ? ["q4f16_1", "q4f32_1"] : ["q4f32_1"];

    for (const suffix of preferredSuffixes) {
        for (const baseName of candidates) {
            const exactRegex = new RegExp(`^${baseName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-${suffix}-MLC$`, "i");
            const exactMatch = modelList.find((m) => exactRegex.test(m.model_id));
            if (exactMatch) {
                return exactMatch.model_id;
            }

            const baseLower = baseName.toLowerCase();
            const suffixLower = suffix.toLowerCase();
            const generalMatches = modelList.filter((m) => {
                const idLower = String(m.model_id || "").toLowerCase();
                return idLower.includes(baseLower) && idLower.includes(suffixLower);
            });

            if (generalMatches.length > 0) {
                const non1k = generalMatches.find((m) => !m.model_id.toLowerCase().includes("-1k"));
                return (non1k || generalMatches[0]).model_id;
            }
        }
    }

    throw new Error(
        `No matching WebLLM model found in prebuiltAppConfig.model_list for tier="${tier}" and precision="${hasF16 ? "q4f16_1" : "q4f32_1"}".`
    );
}

/**
 * Creates a standard DOMException/Error with name === "AbortError".
 * @param {string} message
 * @returns {Error}
 */
function createAbortError(message = "Operation aborted.") {
    const err = new Error(message);
    err.name = "AbortError";
    return err;
}

/**
 * Checks whether a model's weights/config are present in browser Cache Storage.
 * Falls back cleanly if `hasModelInCache` is unavailable in the CDN build.
 * @param {string} modelId
 * @returns {Promise<boolean>}
 */
async function safeHasModelInCache(modelId) {
    if (hasModelInCacheFn) {
        try {
            return Boolean(await hasModelInCacheFn(modelId, prebuiltAppConfig));
        } catch {
            // Fall through to manual Cache API check
        }
    }
    if (typeof caches === "undefined") return false;
    try {
        const record = (prebuiltAppConfig?.model_list || []).find((m) => m.model_id === modelId);
        if (!record) return false;
        const baseUrl = resolveModelBaseUrl(record.model);
        const [cfgCache, modelCache] = await Promise.all([
            caches.open("webllm/config"),
            caches.open("webllm/model")
        ]);
        const [hasCfg, hasNd] = await Promise.all([
            cfgCache.match(`${baseUrl}mlc-chat-config.json`),
            modelCache.match(`${baseUrl}ndarray-cache.json`)
        ]);
        return Boolean(hasCfg && hasNd);
    } catch {
        return false;
    }
}

/**
 * Resolves a model base URL ensuring HuggingFace `/resolve/main/` and trailing slash.
 * @param {string} modelUrl
 * @returns {string}
 */
function resolveModelBaseUrl(modelUrl) {
    let url = String(modelUrl || "").trim();
    if (url.includes("huggingface.co/") && !url.includes("/resolve/")) {
        url = url.replace(/\/+$/, "") + "/resolve/main/";
    } else if (!url.endsWith("/")) {
        url += "/";
    }
    return url;
}

/**
 * Returns cached WebGPU support info to avoid redundant adapter probes.
 */
async function getGpuInfoCached() {
    if (!cachedGpuInfoPromise) {
        cachedGpuInfoPromise = checkWebGPUSupport().catch((err) => {
            cachedGpuInfoPromise = null;
            throw err;
        });
    }
    return cachedGpuInfoPromise;
}

/**
 * Returns model metadata, estimated download size, and cache status for both tiers.
 * @returns {Promise<{
 *   fast: { tier: "fast", modelId: string, sizeLabel: string, isCached: boolean },
 *   balanced: { tier: "balanced", modelId: string, sizeLabel: string, isCached: boolean }
 * }>}
 */
export async function getTierStatuses() {
    let hasF16 = true;
    try {
        const gpuInfo = await getGpuInfoCached();
        hasF16 = gpuInfo.supported ? gpuInfo.hasF16 : true;
    } catch {
        hasF16 = true;
    }

    const fastId = selectBestModel("fast", hasF16);
    const balancedId = selectBestModel("balanced", hasF16);

    const [fastCached, balancedCached] = await Promise.all([
        safeHasModelInCache(fastId),
        safeHasModelInCache(balancedId)
    ]);

    return {
        fast: {
            tier: "fast",
            modelId: fastId,
            sizeLabel: TIER_SIZE_LABELS.fast,
            isCached: fastCached
        },
        balanced: {
            tier: "balanced",
            modelId: balancedId,
            sizeLabel: TIER_SIZE_LABELS.balanced,
            isCached: balancedCached
        }
    };
}

/**
 * Cleanly aborts an in-flight foreground `initLLMEngine()` call.
 */
export function cancelActiveInit() {
    if (!activeInitContext) return false;
    const ctx = activeInitContext;
    ctx.aborted = true;
    try {
        ctx.worker?.terminate();
    } catch {
        // Ignore worker termination errors
    }
    activeInitContext = null;
    pendingInitPromise = null;
    pendingTier = null;
    if (!singletonState) {
        lastTier = null;
    }
    singletonState = null;

    if (typeof ctx.reject === "function") {
        ctx.reject(createAbortError("Model initialization cancelled by user."));
    }
    return true;
}

/**
 * Fetches a URL into a Cache Storage bucket unless already cached.
 */
async function cacheFileIfMissing(cache, url, { signal, optional = false } = {}) {
    if (signal?.aborted) {
        throw createAbortError("Background model download cancelled.");
    }

    const existing = await cache.match(url);
    if (existing) {
        return existing;
    }

    const response = await fetch(url, { signal });
    if (!response.ok) {
        if (optional && response.status === 404) {
            return null;
        }
        throw new Error(`Failed to fetch ${url} (HTTP ${response.status})`);
    }

    const cloned = response.clone();
    await cache.put(url, response);
    return cloned;
}

/**
 * Zero-VRAM background downloader that pre-populates Chrome's WebLLM Cache Storage buckets
 * (`webllm/config`, `webllm/wasm`, `webllm/model`) while keeping any active model responsive.
 *
 * @param {"fast" | "balanced"} tier
 * @param {{ onProgress?: (info: { progress: number, completedFiles: number, totalFiles: number, text: string }) => void, signal?: AbortSignal }} [options]
 * @returns {Promise<{ modelId: string, completedFiles: number, totalFiles: number }>}
 */
export async function prefetchModelInBackground(tier, { onProgress, signal } = {}) {
    if (signal?.aborted) {
        throw createAbortError("Background model download cancelled.");
    }
    if (typeof caches === "undefined") {
        throw new Error("Browser Cache Storage API is unavailable.");
    }

    const gpuInfo = await getGpuInfoCached();
    if (!gpuInfo.supported) {
        throw new Error(`WebGPU unavailable: ${gpuInfo.reason}`);
    }

    const modelId = selectBestModel(tier, gpuInfo.hasF16);
    const modelRecord = (prebuiltAppConfig?.model_list || []).find((m) => m.model_id === modelId);
    if (!modelRecord) {
        throw new Error(`Model record not found in prebuiltAppConfig for "${modelId}".`);
    }

    const baseUrl = resolveModelBaseUrl(modelRecord.model);
    const configUrl = `${baseUrl}mlc-chat-config.json`;
    const ndarrayUrl = `${baseUrl}ndarray-cache.json`;
    const wasmUrl = modelRecord.model_lib;

    const [configCache, wasmCache, modelCache] = await Promise.all([
        caches.open("webllm/config"),
        caches.open("webllm/wasm"),
        caches.open("webllm/model")
    ]);

    let completedFiles = 0;
    let totalFiles = 4; // Initial estimate: config + ndarray + wasm + shards (updated after ndarray-cache.json)

    const emitProgress = (text) => {
        if (typeof onProgress === "function") {
            const progress = totalFiles > 0 ? Math.min(1, completedFiles / totalFiles) : 0;
            onProgress({ progress, completedFiles, totalFiles, text });
        }
    };

    emitProgress(`Fetching metadata for ${modelId}...`);

    // 1. Fetch & store mlc-chat-config.json (webllm/config & webllm/model) and ndarray-cache.json (webllm/model & webllm/config)
    await cacheFileIfMissing(configCache, configUrl, { signal });
    await cacheFileIfMissing(modelCache, configUrl, { signal });
    completedFiles += 1;
    emitProgress("Cached model configuration");

    const ndarrayResponse = await cacheFileIfMissing(modelCache, ndarrayUrl, { signal });
    await cacheFileIfMissing(configCache, ndarrayUrl, { signal });
    const ndarrayData = await ndarrayResponse.clone().json();
    completedFiles += 1;

    // Deduplicate shard dataPaths from ndarray-cache.json
    const shardPaths = Array.from(
        new Set(
            (Array.isArray(ndarrayData?.records) ? ndarrayData.records : [])
                .map((rec) => rec?.dataPath)
                .filter((p) => typeof p === "string" && p.trim().length > 0)
        )
    );

    const optionalTokenizers = [
        "tokenizer.json",
        "tokenizer_config.json",
        "vocab.json",
        "merges.txt"
    ];

    totalFiles = 2 + (wasmUrl ? 1 : 0) + optionalTokenizers.length + shardPaths.length;
    emitProgress(`Downloading ${shardPaths.length} weight shards...`);

    // 2. Fetch & store model_lib WASM binary into webllm/wasm
    if (wasmUrl) {
        await cacheFileIfMissing(wasmCache, wasmUrl, { signal });
        completedFiles += 1;
        emitProgress("Cached WebGPU WASM runtime");
    }

    // 3. Fetch & store tokenizer files (ignore 404 on optional files) into webllm/model
    for (const fileName of optionalTokenizers) {
        await cacheFileIfMissing(modelCache, `${baseUrl}${fileName}`, { signal, optional: true });
        completedFiles += 1;
        emitProgress(`Checked ${fileName}`);
    }

    // 4. Fetch & store every deduplicated shard into webllm/model
    for (let i = 0; i < shardPaths.length; i++) {
        const shardPath = shardPaths[i];
        await cacheFileIfMissing(modelCache, `${baseUrl}${shardPath}`, { signal });
        completedFiles += 1;
        emitProgress(`Cached shard ${i + 1} of ${shardPaths.length}`);
    }

    return { modelId, completedFiles, totalFiles };
}

/**
 * Lazily initializes the singleton WebWorkerMLCEngine. Must be explicitly invoked by user action.
 * Unloads any previously loaded tier before switching to a different tier.
 *
 * @param {{ tier?: "fast" | "balanced", onProgress?: (info: { progress: number, text: string, timeElapsed: number }) => void }} [options]
 * @returns {Promise<{ engine: object, modelId: string, gpuInfo: object }>}
 */
export async function initLLMEngine({ tier = "fast", onProgress } = {}) {
    if (singletonState && singletonState.tier === tier) {
        return {
            engine: singletonState.engine,
            modelId: singletonState.modelId,
            gpuInfo: singletonState.gpuInfo
        };
    }

    if (pendingInitPromise && pendingTier === tier) {
        return pendingInitPromise;
    }

    if (pendingInitPromise) {
        await pendingInitPromise.catch(() => {});
    }

    if (singletonState && singletonState.tier !== tier) {
        try {
            if (typeof singletonState.engine?.unload === "function") {
                await singletonState.engine.unload();
            }
            singletonState.worker?.terminate();
        } catch {
            // Ignore cleanup errors during tier switch
        }
        singletonState = null;
    }

    const initCtx = { aborted: false, worker: null, reject: null };
    activeInitContext = initCtx;
    pendingTier = tier;
    lastTier = tier;

    const rawPromise = new Promise((resolve, reject) => {
        initCtx.reject = reject;

        (async () => {
            const gpuInfo = await getGpuInfoCached();
            if (initCtx.aborted) throw createAbortError("Model initialization cancelled by user.");
            if (!gpuInfo.supported) {
                throw new Error(`WebGPU unavailable: ${gpuInfo.reason}`);
            }

            const modelId = selectBestModel(tier, gpuInfo.hasF16);
            const worker = new Worker(new URL("./llmWorker.js", import.meta.url), { type: "module" });
            worker.onerror = (event) => {
                console.warn("[Copilot] WebLLM worker error detected; resetting engine state.", event?.message || event);
                resetEngineState(new Error("WebLLM worker crashed during execution."));
            };
            worker.onmessageerror = (event) => {
                console.warn("[Copilot] WebLLM worker message error detected; resetting engine state.", event);
                resetEngineState(new Error("WebLLM worker message serialization failed."));
            };
            initCtx.worker = worker;

            if (initCtx.aborted) {
                worker.terminate();
                throw createAbortError("Model initialization cancelled by user.");
            }

            try {
                nativeJsonGrammarSupported = true;
                const engine = await CreateWebWorkerMLCEngine(worker, modelId, {
                    initProgressCallback: (report) => {
                        if (initCtx.aborted) return;
                        if (typeof onProgress === "function") {
                            onProgress({
                                progress: typeof report?.progress === "number" ? report.progress : 0,
                                text: report?.text || "",
                                timeElapsed: typeof report?.timeElapsed === "number" ? report.timeElapsed : 0
                            });
                        }
                    }
                });

                if (initCtx.aborted) {
                    try {
                        await engine?.unload?.();
                    } catch {
                        // Ignore cleanup errors
                    }
                    worker.terminate();
                    throw createAbortError("Model initialization cancelled by user.");
                }

                singletonState = { engine, modelId, gpuInfo, tier, worker };
                resolve({ engine, modelId, gpuInfo });
            } catch (err) {
                worker.terminate();
                throw err;
            }
        })().catch(reject);
    });

    pendingInitPromise = rawPromise;

    try {
        return await rawPromise;
    } finally {
        if (activeInitContext === initCtx) {
            activeInitContext = null;
        }
        if (pendingInitPromise === rawPromise) {
            pendingInitPromise = null;
            pendingTier = null;
        }
    }
}

/**
 * Stops an active streaming completion cleanly and signals WebLLM to interrupt generation.
 */
export async function stopGeneration() {
    if (activeStreamControl) {
        activeStreamControl.stopped = true;
    }
    const engine = singletonState?.engine;
    if (!engine) return;

    try {
        if (typeof engine.interruptGenerate === "function") {
            await Promise.race([
                Promise.resolve(engine.interruptGenerate()),
                new Promise((resolve) => setTimeout(resolve, 1200))
            ]);
        }
    } catch {
        try {
            if (typeof engine.resetChat === "function") {
                await engine.resetChat();
            }
        } catch {
            // Ignore reset failure
        }
    }
}

/**
 * Strips optional markdown code fences, locates the first balanced `{ ... }` JSON object
 * (respecting string literals and escape sequences), and parses it with `JSON.parse()`.
 *
 * @param {string} text
 * @returns {object}
 */
export function extractJsonObject(text) {
    if (typeof text !== "string" || !text.trim()) {
        throw new Error("Cannot extract JSON object from empty or non-string model output.");
    }

    // Strip markdown code fences (```json ... ``` or ``` ... ```)
    let cleaned = text.trim();
    const fencedMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (fencedMatch) {
        cleaned = fencedMatch[1].trim();
    } else {
        cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    }

    let lastParseError = null;
    let searchFrom = 0;

    while (searchFrom < cleaned.length) {
        const startIdx = cleaned.indexOf("{", searchFrom);
        if (startIdx === -1) break;

        let depth = 0;
        let inString = false;
        let escaped = false;
        let endIdx = -1;

        for (let i = startIdx; i < cleaned.length; i++) {
            const ch = cleaned[i];
            if (escaped) {
                escaped = false;
                continue;
            }
            if (inString) {
                if (ch === "\\") {
                    escaped = true;
                } else if (ch === "\"") {
                    inString = false;
                }
                continue;
            }
            if (ch === "\"") {
                inString = true;
            } else if (ch === "{") {
                depth += 1;
            } else if (ch === "}") {
                depth -= 1;
                if (depth === 0) {
                    endIdx = i;
                    break;
                }
            }
        }

        if (endIdx !== -1) {
            const candidate = cleaned.slice(startIdx, endIdx + 1);
            try {
                const parsed = JSON.parse(candidate);
                if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
                    return parsed;
                }
            } catch (err) {
                lastParseError = err;
            }
        }

        searchFrom = startIdx + 1;
    }

    const detail = lastParseError ? ` (${lastParseError.message})` : "";
    throw new Error(`No valid JSON object found in model output${detail}.`);
}

/**
 * Checks whether an error from WebLLM is a native grammar-matcher initialization failure.
 * @param {unknown} err
 * @returns {boolean}
 */
function isGrammarMatcherError(err) {
    const combined = `${err?.name || ""} ${err?.message || ""} ${String(err || "")}`;
    return combined.includes("GrammarMatcherInitError") || combined.includes("std::string");
}

/**
 * Injects a strict JSON-only system instruction for prompt-enforced JSON fallback mode.
 * @param {Array<{ role: string, content: string }>} messages
 * @param {object|string|null} jsonSchema
 * @returns {Array<{ role: string, content: string }>}
 */
function buildStrictJsonMessages(messages, jsonSchema) {
    const schemaHint = jsonSchema
        ? ` The JSON object MUST conform to this schema: ${typeof jsonSchema === "string" ? jsonSchema : JSON.stringify(jsonSchema)}`
        : "";
    const instruction =
        "CRITICAL OUTPUT RULE: Respond with ONLY a single raw valid JSON object. " +
        "Do NOT include markdown code fences (```json), explanations, or extra text before or after the JSON object." +
        schemaHint;

    const cloned = messages.map((m) => ({ ...m }));
    if (cloned.length > 0 && cloned[0].role === "system") {
        cloned[0].content = `${cloned[0].content}\n\n${instruction}`;
        return cloned;
    }
    return [{ role: "system", content: instruction }, ...cloned];
}

/**
 * Executes a single WebLLM chat completion request (streaming or non-streaming).
 */
async function executeChatCompletion(engine, request, stream, onToken) {
    const streamControl = { stopped: false };
    activeStreamControl = streamControl;

    try {
        const response = await engine.chat.completions.create(request);

        if (stream === true) {
            let fullText = "";
            for await (const chunk of response) {
                if (streamControl.stopped) break;
                const delta = chunk?.choices?.[0]?.delta?.content || "";
                if (delta) {
                    fullText += delta;
                    if (typeof onToken === "function") {
                        onToken(delta, fullText);
                    }
                }
                if (streamControl.stopped) break;
            }
            return fullText;
        }

        return response?.choices?.[0]?.message?.content ?? "";
    } finally {
        if (activeStreamControl === streamControl) {
            activeStreamControl = null;
        }
    }
}

/**
 * Generates a chat completion from the initialized WebLLM engine.
 * Handles WebLLM `GrammarMatcherInitError` automatically by falling back to prompt-enforced JSON.
 *
 * @param {{
 *   messages: Array<{ role: "system" | "user" | "assistant", content: string }>,
 *   stream?: boolean,
 *   jsonMode?: boolean,
 *   jsonSchema?: object|string|null,
 *   temperature?: number,
 *   maxTokens?: number,
 *   onToken?: (delta: string, fullText: string) => void
 * }} [options]
 * @returns {Promise<string | { text: string, parsedJson: object|null }>}
 */
export async function generateCompletion({
    messages,
    stream = true,
    jsonMode = false,
    jsonSchema = null,
    temperature = 0.2,
    maxTokens = 512,
    onToken
} = {}) {
    if (pendingInitPromise) {
        await pendingInitPromise;
    }
    if (!singletonState?.engine && lastTier) {
        await initLLMEngine({ tier: lastTier });
    }
    if (!singletonState?.engine) {
        throw new Error("LLM engine is not initialized. Call initLLMEngine() first.");
    }
    if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error("generateCompletion requires a non-empty messages array.");
    }

    let text = "";

    try {
        if (jsonMode === true && nativeJsonGrammarSupported === true) {
            const responseFormat = jsonSchema
                ? {
                    type: "json_object",
                    schema: typeof jsonSchema === "string" ? jsonSchema : JSON.stringify(jsonSchema)
                }
                : { type: "json_object" };

            const nativeRequest = {
                messages,
                stream: Boolean(stream),
                temperature,
                max_tokens: maxTokens,
                response_format: responseFormat
            };

            try {
                text = await executeChatCompletion(singletonState.engine, nativeRequest, stream, onToken);
            } catch (err) {
                if (!isGrammarMatcherError(err)) {
                    throw err;
                }
                nativeJsonGrammarSupported = false;
                console.warn("[Copilot] Native JSON grammar unsupported for this model; switching to prompt-enforced JSON mode.");

                const fallbackRequest = {
                    messages: buildStrictJsonMessages(messages, jsonSchema),
                    stream: Boolean(stream),
                    temperature,
                    max_tokens: maxTokens
                };
                text = await executeChatCompletion(singletonState.engine, fallbackRequest, stream, onToken);
            }
        } else {
            const effectiveMessages = jsonMode === true
                ? buildStrictJsonMessages(messages, jsonSchema)
                : messages;

            const request = {
                messages: effectiveMessages,
                stream: Boolean(stream),
                temperature,
                max_tokens: maxTokens
            };
            text = await executeChatCompletion(singletonState.engine, request, stream, onToken);
        }
    } catch (err) {
        if (isWebGPUFatalError(err)) {
            resetEngineState();
            throw new Error(
                "WebGPU context was interrupted (sleep or memory limit). Engine reset—send your message again to reload from local cache."
            );
        }
        throw err;
    }

    if (jsonMode === true) {
        let parsedJson = null;
        try {
            parsedJson = extractJsonObject(text);
        } catch {
            parsedJson = null;
        }
        return { text, parsedJson };
    }

    return text;
}

/**
 * Generates and parses a JSON object response, performing 1 automatic retry if JSON parsing fails.
 *
 * @param {{
 *   messages: Array<{ role: "system" | "user" | "assistant", content: string }>,
 *   jsonSchema?: object|string|null,
 *   stream?: boolean,
 *   temperature?: number,
 *   maxTokens?: number,
 *   onToken?: (delta: string, fullText: string) => void
 * }} [options]
 * @returns {Promise<object>}
 */
export async function generateJSON({
    messages,
    jsonSchema = null,
    stream = true,
    temperature = 0.2,
    maxTokens = 512,
    onToken
} = {}) {
    const first = await generateCompletion({
        messages,
        stream,
        jsonMode: true,
        jsonSchema,
        temperature,
        maxTokens,
        onToken
    });

    if (first.parsedJson !== null) {
        return first.parsedJson;
    }

    const retryMessages = [
        ...messages,
        { role: "assistant", content: first.text || "" },
        {
            role: "user",
            content:
                "Your previous output was not valid JSON. " +
                "Reply with ONLY a single raw valid JSON object (no markdown fences, no commentary)."
        }
    ];

    const retry = await generateCompletion({
        messages: retryMessages,
        stream,
        jsonMode: true,
        jsonSchema,
        temperature: 0,
        maxTokens,
        onToken
    });

    return retry.parsedJson !== null ? retry.parsedJson : extractJsonObject(retry.text);
}
