/**
 * copilotWidget.js
 * Self-contained, drop-in floating Chat Widget & faulty-input highlighter
 * for multi-phase transformer calculators powered by WebGPU + WebLLM.
 */

import { initErrorTelemetry, collectPageState } from "./stateCollector.js";
import { evaluateSnapshot, buildCompactIndex } from "./dagEngine.js";
import {
    checkWebGPUSupport,
    getTierStatuses,
    initLLMEngine,
    cancelActiveInit,
    prefetchModelInBackground,
    stopGeneration
} from "./llmBridge.js";
import {
    createCopilotController,
    matchSmallTalk,
    matchStepsByQuery,
    detectVagueMultiPhaseAmbiguity
} from "./copilotController.js";

const THEME_STORAGE_KEY = "wtc-theme";
const THEME_CYCLE = ["system", "light", "dark"];
const STARTER_PROMPTS = [
    "Why are my values looking wrong?",
    "Why is my total core mass high?",
    "How can I reduce total core mass?"
];

const TIER_SHORT_LABELS = {
    fast: "1.5B Fast",
    balanced: "3B Balanced"
};

let activeHighlightEl = null;
let activeHighlightCleanup = null;

/**
 * Escapes HTML special characters to prevent XSS before formatting markdown.
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/**
 * Formats inline markdown (`**bold**`, `` `code` ``) on an already-escaped string.
 * @param {string} escapedLine
 * @returns {string}
 */
function formatInlineMarkdown(escapedLine) {
    return escapedLine
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/`([^`]+)`/g, "<code>$1</code>");
}

/**
 * Safe markdown-to-HTML formatter for streamed assistant text.
 * Escapes HTML entities first, then formats bold, inline code, bullet/numbered lists, and paragraphs.
 * @param {string} rawText
 * @returns {string}
 */
export function formatSafeMarkdown(rawText) {
    const escaped = escapeHtml(rawText);
    const lines = escaped.split(/\r?\n/);
    const htmlParts = [];
    let listType = null;

    const closeList = () => {
        if (listType) {
            htmlParts.push(`</${listType}>`);
            listType = null;
        }
    };

    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
            closeList();
            continue;
        }

        const ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
        const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);

        if (ulMatch) {
            if (listType !== "ul") {
                closeList();
                listType = "ul";
                htmlParts.push("<ul>");
            }
            htmlParts.push(`<li>${formatInlineMarkdown(ulMatch[1])}</li>`);
        } else if (olMatch) {
            if (listType !== "ol") {
                closeList();
                listType = "ol";
                htmlParts.push("<ol>");
            }
            htmlParts.push(`<li>${formatInlineMarkdown(olMatch[1])}</li>`);
        } else {
            closeList();
            htmlParts.push(`<p>${formatInlineMarkdown(trimmed)}</p>`);
        }
    }

    closeList();
    return htmlParts.join("") || `<p>${formatInlineMarkdown(escaped)}</p>`;
}

/**
 * Removes any active `.wtc-highlight-fault` state from the page.
 */
export function clearFaultHighlight() {
    if (activeHighlightCleanup) {
        activeHighlightCleanup();
        activeHighlightCleanup = null;
    } else if (activeHighlightEl) {
        activeHighlightEl.classList.remove("wtc-highlight-fault");
        activeHighlightEl = null;
    }
}

/**
 * Highlights a faulty calculator input, scrolls it smoothly into view,
 * and auto-clears the highlight once the engineer edits the field.
 * @param {string} elementId
 */
export function highlightFaultyInput(elementId) {
    if (typeof document === "undefined") return;

    clearFaultHighlight();

    if (!elementId) return;
    const target = document.getElementById(elementId);
    if (!target) return;

    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.classList.add("wtc-highlight-fault");
    activeHighlightEl = target;

    const cleanup = () => {
        target.classList.remove("wtc-highlight-fault");
        target.removeEventListener("input", cleanup);
        target.removeEventListener("change", cleanup);
        if (activeHighlightEl === target) {
            activeHighlightEl = null;
            activeHighlightCleanup = null;
        }
    };

    target.addEventListener("input", cleanup, { once: true });
    target.addEventListener("change", cleanup, { once: true });
    activeHighlightCleanup = cleanup;
}

/**
 * Creates the widget DOM tree inside `.wtc-root`.
 */
function buildWidgetDom(defaultTier) {
    const root = document.createElement("div");
    root.className = "wtc-root";

    root.innerHTML = `
        <button type="button" class="wtc-launcher" aria-label="Open Design Copilot" aria-expanded="false">
            <span class="wtc-launcher-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"></path>
                    <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"></path>
                </svg>
            </span>
            <span>Design Copilot</span>
            <span class="wtc-badge wtc-is-hidden" aria-live="polite"></span>
        </button>

        <section class="wtc-panel" role="dialog" aria-label="Transformer Design Copilot" aria-hidden="true">
            <header class="wtc-header">
                <div class="wtc-header-left">
                    <span class="wtc-status-dot wtc-status-idle" aria-hidden="true"></span>
                    <div class="wtc-title-wrap">
                        <span class="wtc-title">Design Copilot</span>
                        <span class="wtc-status-label">Idle</span>
                    </div>
                </div>
                <div class="wtc-header-controls">
                    <select class="wtc-tier-select" aria-label="Model Tier">
                        <option value="fast">1.5B Fast</option>
                        <option value="balanced">3B Balanced</option>
                    </select>
                    <button type="button" class="wtc-theme-btn" title="Theme: System (click to switch)">
                        <span class="wtc-theme-icon" aria-hidden="true">◐</span>
                        <span class="wtc-theme-label">System</span>
                    </button>
                    <button type="button" class="wtc-clear-btn" title="Clear Chat" aria-label="Clear Chat">↺</button>
                    <button type="button" class="wtc-close-btn" aria-label="Close Design Copilot">&times;</button>
                </div>
            </header>

            <div class="wtc-privacy-bar">
                <span>100% Local WebGPU • Zero Cloud Data</span>
                <span class="wtc-privacy-model">Model not loaded</span>
            </div>

            <div class="wtc-bg-banner wtc-is-hidden">
                <div class="wtc-bg-row">
                    <span class="wtc-bg-text">Downloading in background…</span>
                    <div class="wtc-bg-actions">
                        <button type="button" class="wtc-bg-btn wtc-bg-btn-primary wtc-bg-switch wtc-is-hidden">Switch Now</button>
                        <button type="button" class="wtc-bg-btn wtc-bg-cancel">Cancel</button>
                    </div>
                </div>
                <div class="wtc-bg-track">
                    <div class="wtc-bg-fill"></div>
                </div>
            </div>

            <div class="wtc-consent-card wtc-is-hidden">
                <div class="wtc-consent-title">One-Time Local WebGPU Model Download</div>
                <div class="wtc-consent-desc">
                    Downloads quantized weights into your browser cache so all engineering analysis runs 100% offline with zero cloud calls. Deterministic quick checks still work immediately.
                </div>
                <div class="wtc-consent-footer">
                    <span class="wtc-consent-meta">~830 MB • Cached locally</span>
                    <button type="button" class="wtc-consent-btn">Download &amp; Start</button>
                </div>
            </div>

            <div class="wtc-progress-card wtc-is-hidden">
                <div class="wtc-progress-top">
                    <span class="wtc-progress-heading">Preparing WebGPU Model…</span>
                    <div class="wtc-progress-meta">
                        <span class="wtc-progress-pct">0%</span>
                        <button type="button" class="wtc-cancel-btn">Cancel</button>
                    </div>
                </div>
                <div class="wtc-progress-track">
                    <div class="wtc-progress-fill"></div>
                </div>
                <div class="wtc-progress-text">Initializing…</div>
            </div>

            <div class="wtc-error-card wtc-is-hidden">
                <span class="wtc-error-msg">Model failed to load.</span>
                <button type="button" class="wtc-retry-btn">Retry</button>
            </div>

            <div class="wtc-messages" aria-live="polite"></div>

            <form class="wtc-input-row">
                <input type="text" class="wtc-input" placeholder="Ask about any phase, value, or error..." autocomplete="off">
                <button type="submit" class="wtc-send-btn">Send</button>
            </form>
        </section>
    `;

    const tierSelect = root.querySelector(".wtc-tier-select");
    tierSelect.value = defaultTier === "balanced" ? "balanced" : "fast";

    return {
        root,
        launcher: root.querySelector(".wtc-launcher"),
        badge: root.querySelector(".wtc-badge"),
        panel: root.querySelector(".wtc-panel"),
        statusDot: root.querySelector(".wtc-status-dot"),
        statusLabel: root.querySelector(".wtc-status-label"),
        tierSelect,
        tierFastOpt: tierSelect.querySelector('option[value="fast"]'),
        tierBalancedOpt: tierSelect.querySelector('option[value="balanced"]'),
        themeBtn: root.querySelector(".wtc-theme-btn"),
        themeIcon: root.querySelector(".wtc-theme-icon"),
        themeLabel: root.querySelector(".wtc-theme-label"),
        clearBtn: root.querySelector(".wtc-clear-btn"),
        closeBtn: root.querySelector(".wtc-close-btn"),
        privacyModel: root.querySelector(".wtc-privacy-model"),
        bgBanner: root.querySelector(".wtc-bg-banner"),
        bgText: root.querySelector(".wtc-bg-text"),
        bgSwitchBtn: root.querySelector(".wtc-bg-switch"),
        bgCancelBtn: root.querySelector(".wtc-bg-cancel"),
        bgTrack: root.querySelector(".wtc-bg-track"),
        bgFill: root.querySelector(".wtc-bg-fill"),
        consentCard: root.querySelector(".wtc-consent-card"),
        consentMeta: root.querySelector(".wtc-consent-meta"),
        consentBtn: root.querySelector(".wtc-consent-btn"),
        progressCard: root.querySelector(".wtc-progress-card"),
        progressPct: root.querySelector(".wtc-progress-pct"),
        progressFill: root.querySelector(".wtc-progress-fill"),
        progressText: root.querySelector(".wtc-progress-text"),
        cancelBtn: root.querySelector(".wtc-cancel-btn"),
        errorCard: root.querySelector(".wtc-error-card"),
        errorMsg: root.querySelector(".wtc-error-msg"),
        retryBtn: root.querySelector(".wtc-retry-btn"),
        messagesEl: root.querySelector(".wtc-messages"),
        form: root.querySelector(".wtc-input-row"),
        input: root.querySelector(".wtc-input"),
        sendBtn: root.querySelector(".wtc-send-btn")
    };
}

/**
 * Mounts the floating WebGPU Transformer Design Copilot widget onto the page.
 *
 * @param {{ rulesUrl: string, defaultTier?: "fast" | "balanced" }} options
 */
export async function mountTransformerCopilot({ rulesUrl, defaultTier = "fast" } = {}) {
    if (typeof document === "undefined" || !rulesUrl) return null;

    // 1. WebGPU & device gatekeeper (no DOM injected if unsupported or mobile)
    const gpuInfo = await checkWebGPUSupport();
    if (!gpuInfo.supported || gpuInfo.isMobile) {
        console.log("[Copilot] WebGPU unavailable or mobile device detected; widget hidden.");
        return null;
    }

    // 2. Telemetry + Rules + Controller setup (zero LLM download on load)
    initErrorTelemetry();
    const res = await fetch(rulesUrl);
    if (!res.ok) {
        throw new Error(`[Copilot] Failed to load rules from ${rulesUrl}: ${res.status}`);
    }
    const rules = await res.json();
    const controller = createCopilotController({ rules });

    // 3. Inject scoped widget DOM
    const ui = buildWidgetDom(defaultTier);
    document.body.appendChild(ui.root);

    // 4. Theme Manager (System / Light / Dark)
    const mediaQuery = typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;

    let savedTheme = "system";
    try {
        const stored = localStorage.getItem(THEME_STORAGE_KEY);
        if (THEME_CYCLE.includes(stored)) {
            savedTheme = stored;
        }
    } catch {
        // Ignore storage restrictions
    }

    const THEME_META = {
        system: { icon: "◐", label: "System", title: "Theme: System (click to switch to Light)" },
        light: { icon: "☀", label: "Light", title: "Theme: Light (click to switch to Dark)" },
        dark: { icon: "☾", label: "Dark", title: "Theme: Dark (click to switch to System)" }
    };

    function applyTheme(pref) {
        const resolved = pref === "system"
            ? (mediaQuery?.matches ? "dark" : "light")
            : pref;
        ui.root.setAttribute("data-wtc-theme", resolved);
        const meta = THEME_META[pref] || THEME_META.system;
        ui.themeIcon.textContent = meta.icon;
        ui.themeLabel.textContent = meta.label;
        ui.themeBtn.title = meta.title;
        ui.themeBtn.setAttribute("aria-label", meta.title);
    }

    applyTheme(savedTheme);

    if (mediaQuery && typeof mediaQuery.addEventListener === "function") {
        mediaQuery.addEventListener("change", () => {
            if (savedTheme === "system") {
                applyTheme("system");
            }
        });
    }

    ui.themeBtn.addEventListener("click", () => {
        const nextIdx = (THEME_CYCLE.indexOf(savedTheme) + 1) % THEME_CYCLE.length;
        savedTheme = THEME_CYCLE[nextIdx];
        try {
            localStorage.setItem(THEME_STORAGE_KEY, savedTheme);
        } catch {
            // Ignore storage errors
        }
        applyTheme(savedTheme);
    });

    // 5. Live Anomaly Badge (Zero AI Cost, debounced 400ms)
    function updateAnomalyBadge() {
        try {
            const snapshot = collectPageState(rules);
            const evaluated = evaluateSnapshot(rules, snapshot);
            const compact = buildCompactIndex(rules, evaluated);
            const count = compact.anomalies.length;
            const hasCritical = compact.anomalies.some((a) => a.severity === "CRITICAL");

            if (count > 0) {
                ui.badge.textContent = String(count);
                ui.badge.classList.remove("wtc-is-hidden");
                ui.badge.classList.toggle("wtc-badge-critical", hasCritical);
                ui.badge.title = `${count} out-of-range or invalid parameter(s)`;
            } else {
                ui.badge.textContent = "";
                ui.badge.classList.add("wtc-is-hidden");
                ui.badge.classList.remove("wtc-badge-critical");
            }
        } catch {
            // Never interrupt host calculator input handling
        }
    }

    updateAnomalyBadge();

    let badgeTimer = null;
    const scheduleBadgeRefresh = (event) => {
        if (event?.target && ui.root.contains(event.target)) return;
        clearTimeout(badgeTimer);
        badgeTimer = setTimeout(updateAnomalyBadge, 400);
    };
    document.addEventListener("input", scheduleBadgeRefresh, { passive: true });
    document.addEventListener("change", scheduleBadgeRefresh, { passive: true });

    // 6. Tier Status, Consent, Foreground Load, Cancel, & Background Prefetch
    let currentTier = ui.tierSelect.value;
    let loadedTier = null;
    let activeInitPromise = null;
    let loadingTier = null;
    let cachedTierStatuses = null;

    let bgAbortController = null;
    let bgTargetTier = null;
    let bgReadyToSwitch = false;

    function setEngineStatus(state, label) {
        ui.statusDot.className = `wtc-status-dot wtc-status-${state}`;
        ui.statusLabel.textContent = label;
    }

    function showConsentCard(tier, statuses) {
        const info = statuses?.[tier];
        const sizeLabel = info?.sizeLabel || (tier === "balanced" ? "~1.9 GB" : "~830 MB");
        ui.consentMeta.textContent = `${TIER_SHORT_LABELS[tier] || tier} • ${sizeLabel}`;
        ui.consentCard.classList.remove("wtc-is-hidden");
    }

    function hideConsentCard() {
        ui.consentCard.classList.add("wtc-is-hidden");
    }

    function showErrorCard(message) {
        ui.errorMsg.textContent = message || "Failed to initialize local WebGPU model.";
        ui.errorCard.classList.remove("wtc-is-hidden");
    }

    function hideErrorCard() {
        ui.errorCard.classList.add("wtc-is-hidden");
    }

    function hideBgBanner() {
        ui.bgBanner.classList.add("wtc-is-hidden");
        ui.bgBanner.classList.remove("wtc-bg-ready");
        ui.bgSwitchBtn.classList.add("wtc-is-hidden");
        ui.bgTrack.style.display = "block";
        ui.bgFill.style.width = "0%";
        bgTargetTier = null;
        bgReadyToSwitch = false;
    }

    async function refreshTierDropdownLabels() {
        try {
            const statuses = await getTierStatuses();
            cachedTierStatuses = statuses;
            ui.tierFastOpt.textContent = statuses.fast.isCached
                ? `1.5B Fast (Cached)`
                : `1.5B Fast (${statuses.fast.sizeLabel})`;
            ui.tierBalancedOpt.textContent = statuses.balanced.isCached
                ? `3B Balanced (Cached)`
                : `3B Balanced (${statuses.balanced.sizeLabel})`;
            return statuses;
        } catch {
            return null;
        }
    }

    function ensureModelLoaded(tier = currentTier) {
        if (loadedTier === tier && !activeInitPromise) {
            return Promise.resolve();
        }
        if (activeInitPromise && loadingTier === tier) {
            return activeInitPromise;
        }

        hideConsentCard();
        hideErrorCard();
        loadingTier = tier;
        setEngineStatus("loading", "Loading AI…");
        ui.progressCard.classList.remove("wtc-is-hidden");
        ui.progressPct.textContent = "0%";
        ui.progressFill.style.width = "0%";
        ui.progressText.textContent = "Checking WebGPU & preparing shards…";

        const runInit = async () => {
            if (activeInitPromise) {
                await activeInitPromise.catch(() => {});
            }
            const resInit = await initLLMEngine({
                tier,
                onProgress: ({ progress, text }) => {
                    const pct = Math.max(0, Math.min(100, Math.round((progress || 0) * 100)));
                    ui.progressPct.textContent = `${pct}%`;
                    ui.progressFill.style.width = `${pct}%`;
                    if (text) ui.progressText.textContent = text;
                }
            });
            loadedTier = tier;
            currentTier = tier;
            ui.tierSelect.value = tier;
            ui.privacyModel.textContent = resInit.modelId;
            ui.progressCard.classList.add("wtc-is-hidden");
            setEngineStatus("ready", "Ready");
            refreshTierDropdownLabels();
            return resInit;
        };

        const p = runInit();
        activeInitPromise = p;

        p.catch((err) => {
            ui.progressCard.classList.add("wtc-is-hidden");
            if (err?.name === "AbortError") {
                setEngineStatus(loadedTier ? "ready" : "idle", loadedTier ? "Ready" : "Idle");
                if (!loadedTier) {
                    showConsentCard(currentTier, cachedTierStatuses);
                }
                return;
            }
            setEngineStatus("error", "Load Failed");
            showErrorCard(err?.message || "Failed to initialize WebGPU model.");
        }).finally(() => {
            if (activeInitPromise === p) {
                activeInitPromise = null;
                loadingTier = null;
            }
        });

        return p;
    }

    function startBackgroundPrefetch(targetTier) {
        if (bgAbortController) {
            bgAbortController.abort();
            bgAbortController = null;
        }

        const abortCtrl = new AbortController();
        bgAbortController = abortCtrl;
        bgTargetTier = targetTier;
        bgReadyToSwitch = false;

        const label = TIER_SHORT_LABELS[targetTier] || targetTier;
        ui.bgBanner.classList.remove("wtc-is-hidden", "wtc-bg-ready");
        ui.bgSwitchBtn.classList.add("wtc-is-hidden");
        ui.bgCancelBtn.textContent = "Cancel";
        ui.bgTrack.style.display = "block";
        ui.bgFill.style.width = "0%";
        ui.bgText.textContent = `Downloading ${label} in background (0%)`;

        prefetchModelInBackground(targetTier, {
            signal: abortCtrl.signal,
            onProgress: ({ progress }) => {
                if (abortCtrl.signal.aborted) return;
                const pct = Math.max(0, Math.min(100, Math.round((progress || 0) * 100)));
                ui.bgFill.style.width = `${pct}%`;
                ui.bgText.textContent = `Downloading ${label} in background (${pct}%)`;
            }
        })
            .then(async () => {
                if (abortCtrl.signal.aborted) return;
                bgAbortController = null;
                bgReadyToSwitch = true;
                await refreshTierDropdownLabels();
                ui.bgBanner.classList.add("wtc-bg-ready");
                ui.bgTrack.style.display = "none";
                ui.bgText.textContent = `${label} cached!`;
                ui.bgSwitchBtn.classList.remove("wtc-is-hidden");
                ui.bgCancelBtn.textContent = "Dismiss";
            })
            .catch((err) => {
                if (err?.name === "AbortError") {
                    return;
                }
                bgAbortController = null;
                hideBgBanner();
                showErrorCard(`Background download failed: ${err?.message || "Network error"}`);
            });
    }

    ui.consentBtn.addEventListener("click", () => {
        ensureModelLoaded(currentTier).catch(() => {});
    });

    ui.cancelBtn.addEventListener("click", () => {
        cancelActiveInit();
    });

    ui.retryBtn.addEventListener("click", () => {
        hideErrorCard();
        ensureModelLoaded(currentTier).catch(() => {});
    });

    ui.bgCancelBtn.addEventListener("click", () => {
        if (bgAbortController) {
            bgAbortController.abort();
            bgAbortController = null;
        }
        hideBgBanner();
        if (loadedTier) {
            ui.tierSelect.value = loadedTier;
        }
    });

    ui.bgSwitchBtn.addEventListener("click", () => {
        if (!bgReadyToSwitch || !bgTargetTier) return;
        const target = bgTargetTier;
        hideBgBanner();
        currentTier = target;
        ui.tierSelect.value = target;
        ensureModelLoaded(target).catch(() => {});
    });

    // 7. Drawer Open / Close + Escape Key + Smart Tier Switching
    let isOpen = false;
    async function setDrawerOpen(open) {
        isOpen = Boolean(open);
        ui.panel.classList.toggle("wtc-open", isOpen);
        ui.panel.setAttribute("aria-hidden", isOpen ? "false" : "true");
        ui.launcher.setAttribute("aria-expanded", isOpen ? "true" : "false");

        if (isOpen) {
            setTimeout(() => ui.input.focus(), 180);
            const statuses = await refreshTierDropdownLabels();

            if (!loadedTier && !activeInitPromise) {
                if (statuses?.[currentTier]?.isCached) {
                    ensureModelLoaded(currentTier).catch(() => {});
                } else {
                    showConsentCard(currentTier, statuses);
                }
            }
        }
    }

    ui.launcher.addEventListener("click", () => setDrawerOpen(!isOpen));
    ui.closeBtn.addEventListener("click", () => setDrawerOpen(false));

    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && isOpen) {
            setDrawerOpen(false);
        }
    });

    ui.tierSelect.addEventListener("change", async () => {
        const requestedTier = ui.tierSelect.value;
        const statuses = await refreshTierDropdownLabels();
        const isCached = Boolean(statuses?.[requestedTier]?.isCached);

        if (loadedTier === requestedTier) {
            return;
        }

        // Active engine already loaded -> keep it responsive if new tier is uncached
        if (loadedTier !== null) {
            if (isCached) {
                if (bgAbortController) {
                    bgAbortController.abort();
                    bgAbortController = null;
                }
                hideBgBanner();
                currentTier = requestedTier;
                ensureModelLoaded(requestedTier).catch(() => {});
            } else {
                ui.tierSelect.value = loadedTier;
                startBackgroundPrefetch(requestedTier);
            }
            return;
        }

        // Foreground init in progress -> cancel before switching
        if (activeInitPromise) {
            cancelActiveInit();
        }

        currentTier = requestedTier;
        if (isCached) {
            ensureModelLoaded(requestedTier).catch(() => {});
        } else {
            showConsentCard(requestedTier, statuses);
        }
    });

    // 8. Chat Messages, Starter Prompts, Stop Generation, & Clear Chat
    let isBusy = false;
    let generationStopped = false;
    let hasMessages = false;
    let lastUserQuestion = "";

    function renderStarterPrompts() {
        ui.messagesEl.innerHTML = "";
        const wrap = document.createElement("div");
        wrap.className = "wtc-starters";

        const heading = document.createElement("div");
        heading.className = "wtc-starters-title";
        heading.textContent = "Try asking:";
        wrap.appendChild(heading);

        for (const promptText of STARTER_PROMPTS) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "wtc-starter-btn";
            btn.textContent = promptText;
            btn.addEventListener("click", () => handleAsk(promptText));
            wrap.appendChild(btn);
        }

        ui.messagesEl.appendChild(wrap);
    }

    renderStarterPrompts();

    function scrollMessagesToBottom() {
        ui.messagesEl.scrollTop = ui.messagesEl.scrollHeight;
    }

    function appendUserBubble(text) {
        if (!hasMessages) {
            ui.messagesEl.innerHTML = "";
            hasMessages = true;
        }
        const div = document.createElement("div");
        div.className = "wtc-msg wtc-msg-user";
        div.textContent = text;
        ui.messagesEl.appendChild(div);
        scrollMessagesToBottom();
    }

    function createAssistantBubble() {
        if (!hasMessages) {
            ui.messagesEl.innerHTML = "";
            hasMessages = true;
        }
        const bubble = document.createElement("div");
        bubble.className = "wtc-msg wtc-msg-assistant";

        const stageEl = document.createElement("div");
        stageEl.className = "wtc-stage";

        const bodyEl = document.createElement("div");
        bodyEl.className = "wtc-msg-body";

        bubble.appendChild(stageEl);
        bubble.appendChild(bodyEl);
        ui.messagesEl.appendChild(bubble);
        scrollMessagesToBottom();

        return { bubble, stageEl, bodyEl };
    }

    function renderClarifyIntoBubble(bubbleParts, result, originalQuestion) {
        bubbleParts.stageEl.remove();
        bubbleParts.bodyEl.innerHTML = formatSafeMarkdown(result.clarification_question || "Which parameter would you like me to trace?");

        const options = Array.isArray(result.suggested_options) ? result.suggested_options : [];
        if (options.length > 0) {
            const chipGroup = document.createElement("div");
            chipGroup.className = "wtc-chips";

            for (const opt of options) {
                const chip = document.createElement("button");
                chip.type = "button";
                chip.className = "wtc-chip";
                chip.textContent = opt.label;
                chip.addEventListener("click", () => {
                    chipGroup.querySelectorAll("button").forEach((b) => {
                        b.disabled = true;
                    });
                    chip.classList.add("wtc-chip-selected");
                    appendUserBubble(opt.label);
                    handleAsk(originalQuestion, { selectedStepId: opt.step_id, skipUserBubble: true });
                });
                chipGroup.appendChild(chip);
            }

            bubbleParts.bubble.appendChild(chipGroup);
        }

        scrollMessagesToBottom();
    }

    /**
     * Deterministic pre-check so small-talk CHAT and fast-path CLARIFY answers return immediately
     * even before a model is downloaded or while WebLLM is initializing.
     */
    function tryFastDeterministicReply(questionText) {
        const smallTalk = matchSmallTalk(questionText);
        if (smallTalk) {
            return smallTalk;
        }

        const snapshot = collectPageState(rules);
        const evaluated = evaluateSnapshot(rules, snapshot);
        const compactIndex = buildCompactIndex(rules, evaluated);

        const match = matchStepsByQuery(questionText, rules, evaluated);
        if (match.mode === "DISAMBIGUATE") {
            return {
                action: "CLARIFY",
                clarification_question: "Multiple parameters match your question. Which one would you like me to trace?",
                suggested_options: match.options
            };
        }
        if (match.mode === "NONE") {
            const ambiguity = detectVagueMultiPhaseAmbiguity(questionText, rules, compactIndex);
            if (ambiguity.isAmbiguous) {
                return {
                    action: "CLARIFY",
                    clarification_question: ambiguity.clarification_question,
                    suggested_options: ambiguity.suggested_options
                };
            }
        }
        return null;
    }

    function setInputStreamingState(busy) {
        isBusy = busy;
        ui.input.disabled = busy;
        if (busy) {
            ui.sendBtn.textContent = "Stop";
            ui.sendBtn.classList.add("wtc-btn-stop");
            ui.sendBtn.disabled = false;
        } else {
            ui.sendBtn.textContent = "Send";
            ui.sendBtn.classList.remove("wtc-btn-stop");
            ui.sendBtn.disabled = false;
        }
    }

    async function handleAsk(questionText, { selectedStepId = null, skipUserBubble = false } = {}) {
        const trimmed = String(questionText || "").trim();
        if (!trimmed || isBusy) return;

        if (!skipUserBubble) {
            lastUserQuestion = trimmed;
            appendUserBubble(trimmed);
            ui.input.value = "";
        }

        generationStopped = false;
        setInputStreamingState(true);
        const bubbleParts = createAssistantBubble();

        try {
            // Instant deterministic small-talk CHAT or fast-path CLARIFY if no step was pre-selected
            if (!selectedStepId) {
                bubbleParts.stageEl.textContent = "Scanning live page parameters...";
                const fastReply = tryFastDeterministicReply(trimmed);
                if (fastReply) {
                    if (fastReply.action === "CHAT") {
                        bubbleParts.stageEl.remove();
                        bubbleParts.bodyEl.innerHTML = formatSafeMarkdown(fastReply.diagnosis || "");
                        scrollMessagesToBottom();
                        return;
                    }
                    renderClarifyIntoBubble(bubbleParts, fastReply, trimmed);
                    return;
                }
            }

            // Ensure model is loaded (downloads/boots only after consent or from cache)
            if (loadedTier !== currentTier || activeInitPromise) {
                bubbleParts.stageEl.textContent = "Waiting for local WebGPU model to finish loading...";
                await ensureModelLoaded(currentTier);
                if (loadedTier !== currentTier) {
                    bubbleParts.stageEl.remove();
                    bubbleParts.bodyEl.innerHTML = formatSafeMarkdown(
                        "Local AI model is not loaded yet. Click **Download & Start** above to initialize WebGPU."
                    );
                    return;
                }
            }

            let lastStreamText = "";
            const result = await controller.ask({
                userQuestion: trimmed,
                selectedStepId,
                onStage: (stage) => {
                    bubbleParts.stageEl.textContent = stage || "";
                    scrollMessagesToBottom();
                },
                onToken: (_delta, fullText) => {
                    lastStreamText = fullText;
                    bubbleParts.bodyEl.innerHTML = formatSafeMarkdown(fullText);
                    scrollMessagesToBottom();
                }
            });

            if (result.action === "CLARIFY") {
                renderClarifyIntoBubble(bubbleParts, result, trimmed);
                return;
            }

            if (result.action === "CHAT") {
                bubbleParts.stageEl.remove();
                bubbleParts.bodyEl.innerHTML = formatSafeMarkdown(result.diagnosis || lastStreamText || "");
                scrollMessagesToBottom();
                return;
            }

            bubbleParts.stageEl.remove();
            bubbleParts.bodyEl.innerHTML = formatSafeMarkdown(result.diagnosis || lastStreamText || "");

            if (!generationStopped && result.highlight_element_id) {
                highlightFaultyInput(result.highlight_element_id);

                const actions = document.createElement("div");
                actions.className = "wtc-actions";
                const jumpBtn = document.createElement("button");
                jumpBtn.type = "button";
                jumpBtn.className = "wtc-jump-btn";
                jumpBtn.textContent = "Jump to Input";
                jumpBtn.addEventListener("click", () => {
                    highlightFaultyInput(result.highlight_element_id);
                });
                actions.appendChild(jumpBtn);
                bubbleParts.bubble.appendChild(actions);
            }

            scrollMessagesToBottom();
        } catch (err) {
            bubbleParts.stageEl.remove();
            if (!generationStopped) {
                bubbleParts.bodyEl.innerHTML = formatSafeMarkdown(
                    `**Error:** ${err?.message || "Unable to complete analysis."}`
                );
            }
        } finally {
            setInputStreamingState(false);
            if (isOpen) ui.input.focus();
        }
    }

    ui.form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (isBusy) {
            generationStopped = true;
            ui.sendBtn.disabled = true;
            await stopGeneration();
            return;
        }
        handleAsk(ui.input.value);
    });

    ui.clearBtn.addEventListener("click", async () => {
        if (isBusy) {
            generationStopped = true;
            await stopGeneration();
        }
        hasMessages = false;
        lastUserQuestion = "";
        clearFaultHighlight();
        renderStarterPrompts();
    });

    return {
        open: () => setDrawerOpen(true),
        close: () => setDrawerOpen(false),
        refreshBadge: updateAnomalyBadge
    };
}
