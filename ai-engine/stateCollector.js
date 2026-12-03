/**
 * stateCollector.js
 * Pure vanilla ES module for runtime error telemetry, rule-graph auditing,
 * and live DOM state extraction for the Transformer Design Copilot.
 */

let telemetryInitialized = false;
let maxErrorLimit = 10;
const runtimeErrors = [];

/**
 * Checks whether an error originates from a browser extension.
 * @param {...string} parts
 * @returns {boolean}
 */
function isExtensionError(...parts) {
    return parts.some(part => {
        if (typeof part !== "string") return false;
        return part.includes("chrome-extension://") || part.includes("moz-extension://");
    });
}

/**
 * Appends a structured error entry to the rolling buffer.
 * @param {{ type: string, message: string, source: string, line: number|null, timestamp: string }} entry
 */
function pushRuntimeError(entry) {
    runtimeErrors.push(entry);
    while (runtimeErrors.length > maxErrorLimit) {
        runtimeErrors.shift();
    }
}

/**
 * Extracts source URL and line number from an Error stack trace if available.
 * @param {string} stack
 * @returns {{ source: string, line: number|null }}
 */
function parseStackLocation(stack) {
    if (typeof stack !== "string" || !stack) {
        return { source: "", line: null };
    }
    const match = stack.match(/(https?:\/\/[^\s)]+|file:\/\/\/[^\s)]+|chrome-extension:\/\/[^\s)]+|moz-extension:\/\/[^\s)]+):(\d+):\d+/);
    if (!match) {
        return { source: "", line: null };
    }
    return {
        source: match[1],
        line: Number.parseInt(match[2], 10)
    };
}

/**
 * Attaches passive global error and unhandledrejection listeners once (idempotent).
 * Stores up to `maxErrors` non-extension runtime errors in memory.
 * @param {number} [maxErrors=10]
 */
export function initErrorTelemetry(maxErrors = 10) {
    if (Number.isFinite(maxErrors) && maxErrors > 0) {
        maxErrorLimit = Math.floor(maxErrors);
        while (runtimeErrors.length > maxErrorLimit) {
            runtimeErrors.shift();
        }
    }

    if (telemetryInitialized || typeof window === "undefined") {
        return;
    }
    telemetryInitialized = true;

    window.addEventListener("error", (event) => {
        const source = event.filename || "";
        const message = event.message || (event.error && event.error.message) || "Unknown runtime error";
        const stack = (event.error && event.error.stack) || "";

        if (isExtensionError(source, message, stack)) {
            return;
        }

        pushRuntimeError({
            type: "error",
            message: String(message),
            source: String(source),
            line: typeof event.lineno === "number" ? event.lineno : null,
            timestamp: new Date().toISOString()
        });
    }, { passive: true });

    window.addEventListener("unhandledrejection", (event) => {
        const reason = event.reason;
        let message = "Unhandled promise rejection";
        let stack = "";

        if (reason instanceof Error) {
            message = reason.message || reason.name || message;
            stack = reason.stack || "";
        } else if (typeof reason === "string") {
            message = reason;
        } else if (reason !== undefined && reason !== null) {
            try {
                message = JSON.stringify(reason);
            } catch {
                message = String(reason);
            }
        }

        const loc = parseStackLocation(stack);
        if (isExtensionError(loc.source, message, stack)) {
            return;
        }

        pushRuntimeError({
            type: "unhandledrejection",
            message: String(message),
            source: loc.source,
            line: loc.line,
            timestamp: new Date().toISOString()
        });
    }, { passive: true });
}

/**
 * Returns a shallow copy of the captured runtime error log.
 * @returns {Array<{ type: string, message: string, source: string, line: number|null, timestamp: string }>}
 */
export function getRuntimeErrors() {
    return runtimeErrors.map(entry => ({ ...entry }));
}

/**
 * Resolves the DOM element for a rule step using `dom_element_id` or fallback `dom_selector`.
 * @param {object} step
 * @returns {Element|null}
 */
function findStepElement(step) {
    if (!step || typeof document === "undefined") return null;
    if (step.dom_element_id) {
        return document.getElementById(step.dom_element_id);
    }
    if (step.dom_selector) {
        return document.querySelector(step.dom_selector);
    }
    return null;
}

/**
 * Validates the rule graph against the current DOM and checks structural/DAG integrity.
 * @param {object} rules
 * @returns {{
 *   totalSteps: number,
 *   matchedDomCount: number,
 *   virtualStepCount: number,
 *   virtualSteps: Array<{ step_id: string, step_name: string }>,
 *   missingDomSteps: Array<{ step_id: string, dom_element_id: string|null, dom_selector: string|null }>,
 *   brokenUpstreamRefs: Array<{ step_id: string, missing_upstream_id: string }>,
 *   circularDependencies: Array<string[]>
 * }}
 */
export function auditRuleGraph(rules) {
    const steps = (rules && rules.steps && typeof rules.steps === "object") ? rules.steps : {};
    const stepIds = Object.keys(steps);

    let matchedDomCount = 0;
    const virtualSteps = [];
    const missingDomSteps = [];
    const brokenUpstreamRefs = [];

    for (const stepId of stepIds) {
        const step = steps[stepId];
        if (step.is_virtual === true) {
            virtualSteps.push({
                step_id: stepId,
                step_name: step.step_name || ""
            });
        } else {
            const el = findStepElement(step);
            if (el) {
                matchedDomCount += 1;
            } else {
                missingDomSteps.push({
                    step_id: stepId,
                    dom_element_id: step.dom_element_id ?? null,
                    dom_selector: step.dom_selector ?? null
                });
            }
        }

        const upstreams = Array.isArray(step.upstream_step_ids) ? step.upstream_step_ids : [];
        for (const upstreamId of upstreams) {
            if (!Object.prototype.hasOwnProperty.call(steps, upstreamId)) {
                brokenUpstreamRefs.push({
                    step_id: stepId,
                    missing_upstream_id: upstreamId
                });
            }
        }
    }

    // DFS cycle detection across valid upstream_step_ids edges
    const state = new Map(); // 0/undefined = unvisited, 1 = visiting, 2 = visited
    const stack = [];
    const circularDependencies = [];
    const seenCycleKeys = new Set();

    function dfs(nodeId) {
        const currentState = state.get(nodeId) || 0;
        if (currentState === 2) return;
        if (currentState === 1) {
            const cycleStart = stack.indexOf(nodeId);
            const cyclePath = [...stack.slice(cycleStart), nodeId];
            const key = cyclePath.join("->");
            if (!seenCycleKeys.has(key)) {
                seenCycleKeys.add(key);
                circularDependencies.push(cyclePath);
            }
            return;
        }

        state.set(nodeId, 1);
        stack.push(nodeId);

        const upstreams = Array.isArray(steps[nodeId].upstream_step_ids) ? steps[nodeId].upstream_step_ids : [];
        for (const upstreamId of upstreams) {
            if (Object.prototype.hasOwnProperty.call(steps, upstreamId)) {
                dfs(upstreamId);
            }
        }

        stack.pop();
        state.set(nodeId, 2);
    }

    for (const stepId of stepIds) {
        if (!state.has(stepId)) {
            dfs(stepId);
        }
    }

    return {
        totalSteps: stepIds.length,
        matchedDomCount,
        virtualStepCount: virtualSteps.length,
        virtualSteps,
        missingDomSteps,
        brokenUpstreamRefs,
        circularDependencies
    };
}

/**
 * Reads the raw UI value from an HTML/SVG element.
 * @param {Element} el
 * @returns {string|boolean}
 */
function readElementRawValue(el) {
    const tag = el.tagName ? el.tagName.toUpperCase() : "";

    if (tag === "INPUT") {
        const type = (el.type || "").toLowerCase();
        if (type === "checkbox") {
            return Boolean(el.checked);
        }
        if (type === "radio") {
            if (el.name && typeof document !== "undefined") {
                const checkedRadio = document.querySelector(
                    `input[type="radio"][name="${CSS.escape(el.name)}"]:checked`
                );
                return checkedRadio ? checkedRadio.value : "";
            }
            return el.checked ? el.value : "";
        }
        return el.value;
    }

    if (tag === "SELECT" || tag === "TEXTAREA") {
        return el.value;
    }

    return (el.textContent || "").replace(/\s+/g, " ").trim();
}

/**
 * Checks whether a DOM element is disabled or visually hidden.
 * Note: SVG elements do not define `offsetParent` (`undefined`), so only strict `null` is treated as hidden.
 * @param {Element} el
 * @returns {boolean}
 */
function isElementHiddenOrDisabled(el) {
    if (!el) return false;
    if (el.disabled === true) return true;
    if (el.offsetParent === null) return true;

    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        try {
            const style = window.getComputedStyle(el);
            if (style && (style.display === "none" || style.visibility === "hidden")) {
                return true;
            }
        } catch {
            // Ignore getComputedStyle failures on non-standard nodes
        }
    }

    return false;
}

/**
 * Parses raw string/boolean values into `{ raw, numeric, isMissing, isNaN }`.
 * Strips commas, leading currency/label prefixes (e.g. `₹`, `Grand Total: ₹`, `a = `),
 * and trailing engineering units when extracting numeric values.
 * @param {string|boolean|null} raw
 * @returns {{ raw: string|boolean|null, numeric: number|null, isMissing: boolean, isNaN: boolean }}
 */
function parseStepValue(raw) {
    if (raw === null || raw === undefined) {
        return { raw: null, numeric: null, isMissing: true, isNaN: false };
    }

    if (typeof raw === "boolean") {
        return { raw, numeric: null, isMissing: false, isNaN: false };
    }

    const trimmed = String(raw).replace(/\s+/g, " ").trim();
    if (
        trimmed === "" ||
        trimmed === "-" ||
        trimmed === "--" ||
        /^waiting\.{0,3}$/i.test(trimmed) ||
        /^[a-zA-Z_]+\s*=\s*--$/i.test(trimmed)
    ) {
        return { raw: trimmed, numeric: null, isMissing: true, isNaN: false };
    }

    const noCommas = trimmed.replace(/,/g, "");

    // Match plain numbers (with optional trailing unit), currency-prefixed numbers,
    // "Grand Total: ₹123.45", or SVG blueprint labels like "a = 102".
    const patterns = [
        /^(?:Grand Total:\s*)?[₹$€£]?\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*[a-zA-Z°%₹$€£/²³.\-]+)?$/,
        /^[a-zA-Z_]+\s*=\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/
    ];

    for (const pattern of patterns) {
        const match = noCommas.match(pattern);
        if (match) {
            const parsed = Number.parseFloat(match[1]);
            if (Number.isFinite(parsed)) {
                return { raw: trimmed, numeric: parsed, isMissing: false, isNaN: false };
            }
        }
    }

    return { raw: trimmed, numeric: null, isMissing: false, isNaN: true };
}

/**
 * Captures the live state of every step defined in `rules.steps` plus recent runtime errors.
 * @param {object} rules
 * @returns {{
 *   topology_id: string|null,
 *   timestamp: string,
 *   steps: Record<string, { raw: string|boolean|null, numeric: number|null, isMissing: boolean, isNaN: boolean, isHidden: boolean }>,
 *   runtime_errors: Array<{ type: string, message: string, source: string, line: number|null, timestamp: string }>
 * }}
 */
export function collectPageState(rules) {
    const ruleSteps = (rules && rules.steps && typeof rules.steps === "object") ? rules.steps : {};
    const stepStates = {};

    for (const [stepId, step] of Object.entries(ruleSteps)) {
        const el = findStepElement(step);
        if (!el) {
            stepStates[stepId] = { raw: null, numeric: null, isMissing: true, isNaN: false, isHidden: false };
            continue;
        }
        const isHidden = isElementHiddenOrDisabled(el);
        const raw = readElementRawValue(el);
        stepStates[stepId] = {
            ...parseStepValue(raw),
            isHidden
        };
    }

    return {
        topology_id: (rules && rules.topology_id) ? rules.topology_id : null,
        timestamp: new Date().toISOString(),
        steps: stepStates,
        runtime_errors: getRuntimeErrors()
    };
}
