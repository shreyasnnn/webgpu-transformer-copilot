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

    const diagrams = Array.isArray(rules?.diagrams) ? rules.diagrams : [];
    const missingDiagramDom = [];
    const brokenDiagramStepRefs = [];
    let matchedDiagramCount = 0;

    for (const diagram of diagrams) {
        const diagramId = diagram?.diagram_id || "unknown_diagram";
        let diagramDomOk = true;

        if (diagram?.container_dom_id) {
            const containerEl = typeof document !== "undefined"
                ? document.getElementById(diagram.container_dom_id)
                : null;
            if (!containerEl) {
                diagramDomOk = false;
                missingDiagramDom.push({
                    diagram_id: diagramId,
                    field: "container_dom_id",
                    dom_element_id: diagram.container_dom_id
                });
            }
        }

        if (diagram?.render_dom_id) {
            const renderEl = typeof document !== "undefined"
                ? document.getElementById(diagram.render_dom_id)
                : null;
            if (!renderEl) {
                diagramDomOk = false;
                missingDiagramDom.push({
                    diagram_id: diagramId,
                    field: "render_dom_id",
                    dom_element_id: diagram.render_dom_id
                });
            }
        }

        const reqStepIds = Array.isArray(diagram?.visibility?.required_step_ids)
            ? diagram.visibility.required_step_ids
            : [];
        for (const reqId of reqStepIds) {
            if (!Object.prototype.hasOwnProperty.call(steps, reqId)) {
                brokenDiagramStepRefs.push({
                    diagram_id: diagramId,
                    field: "visibility.required_step_ids",
                    missing_step_id: reqId
                });
            }
        }

        const metrics = Array.isArray(diagram?.metrics) ? diagram.metrics : [];
        for (const metric of metrics) {
            if (metric?.dom_element_id) {
                const metricEl = typeof document !== "undefined"
                    ? document.getElementById(metric.dom_element_id)
                    : null;
                if (!metricEl) {
                    diagramDomOk = false;
                    missingDiagramDom.push({
                        diagram_id: diagramId,
                        field: `metrics.${metric.metric_id || metric.label || "metric"}`,
                        dom_element_id: metric.dom_element_id
                    });
                }
            }
            if (metric?.step_id && !Object.prototype.hasOwnProperty.call(steps, metric.step_id)) {
                brokenDiagramStepRefs.push({
                    diagram_id: diagramId,
                    field: `metrics.${metric.metric_id || metric.label || "metric"}.step_id`,
                    missing_step_id: metric.step_id
                });
            }
        }

        if (diagramDomOk) {
            matchedDiagramCount += 1;
        }
    }

    return {
        totalSteps: stepIds.length,
        matchedDomCount,
        virtualStepCount: virtualSteps.length,
        virtualSteps,
        missingDomSteps,
        brokenUpstreamRefs,
        circularDependencies,
        diagramAudit: {
            totalDiagrams: diagrams.length,
            matchedDiagramCount,
            missingDiagramDom,
            brokenDiagramStepRefs
        }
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
 * Checks whether a diagram container element is visible in the live DOM.
 * @param {Element|null} el
 * @returns {boolean}
 */
function isDiagramElementVisible(el) {
    if (!el) return false;
    if (el.disabled === true) return false;
    if (el.offsetParent === null) return false;
    if (el.style && (el.style.display === "none" || el.style.visibility === "hidden")) {
        return false;
    }

    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        try {
            const style = window.getComputedStyle(el);
            if (style && (style.display === "none" || style.visibility === "hidden")) {
                return false;
            }
        } catch {
            // Ignore getComputedStyle failures on non-standard nodes
        }
    }

    return true;
}

/**
 * Checks whether a diagram render target (`<svg>`, `<canvas>`, or wrapper container)
 * currently contains rendered graphics.
 * @param {Element|null} renderEl
 * @returns {boolean}
 */
function hasRenderedDiagramGraphics(renderEl) {
    if (!renderEl) return false;
    const tag = renderEl.tagName ? renderEl.tagName.toUpperCase() : "";

    if (tag === "SVG") {
        const childCount = typeof renderEl.childElementCount === "number"
            ? renderEl.childElementCount
            : (renderEl.children ? renderEl.children.length : 0);
        return childCount > 0;
    }

    if (tag === "CANVAS") {
        return Number(renderEl.width) > 0 && Number(renderEl.height) > 0;
    }

    if (typeof renderEl.querySelector === "function") {
        const svg = renderEl.querySelector("svg");
        if (svg) {
            const svgChildren = typeof svg.childElementCount === "number"
                ? svg.childElementCount
                : (svg.children ? svg.children.length : 0);
            return svgChildren > 0;
        }
        const canvas = renderEl.querySelector("canvas");
        if (canvas) {
            return Number(canvas.width) > 0 && Number(canvas.height) > 0;
        }
    }

    if (typeof renderEl.innerHTML === "string") {
        const html = renderEl.innerHTML;
        if (/<svg\b/i.test(html)) {
            return /<(path|rect|circle|line|text|polygon|polyline|g)\b/i.test(html);
        }
        if (/<canvas\b/i.test(html)) {
            return true;
        }
    }

    return false;
}

/**
 * Extracts text snippets from rendered SVG `<text>` nodes if available.
 * @param {Element|null} renderEl
 * @returns {string[]}
 */
function collectRenderSvgTexts(renderEl) {
    if (!renderEl) return [];
    if (typeof renderEl.querySelectorAll === "function") {
        try {
            return Array.from(renderEl.querySelectorAll("text"))
                .map((node) => (node.textContent || "").replace(/\s+/g, " ").trim())
                .filter(Boolean);
        } catch {
            return [];
        }
    }
    if (typeof renderEl.innerHTML === "string") {
        return [...renderEl.innerHTML.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)]
            .map((m) => String(m[1] || "").replace(/\s+/g, " ").trim())
            .filter(Boolean);
    }
    return [];
}

const OVERFLOW_STATUS_TEXT_REGEX = /\b(interference|will not fit|exceeds|overflow|fail|failed|unsafe)\b/i;

/**
 * Captures live DOM visibility, rendered graphics status, missing prerequisites,
 * resolved annotations, clearance/chart metrics, and overall status for every diagram in `rules.diagrams`.
 * Returns `[]` cleanly when `rules.diagrams` is absent or empty.
 *
 * @param {object} rules
 * @param {object} [stepSnapshot={}]
 * @returns {Array<object>}
 */
export function collectDiagramStates(rules, stepSnapshot = {}) {
    if (!Array.isArray(rules?.diagrams) || rules.diagrams.length === 0) {
        return [];
    }

    const stepsMap = (stepSnapshot && stepSnapshot.steps && typeof stepSnapshot.steps === "object")
        ? stepSnapshot.steps
        : (stepSnapshot && typeof stepSnapshot === "object" ? stepSnapshot : {});
    const ruleSteps = (rules?.steps && typeof rules.steps === "object") ? rules.steps : {};
    const hasDom = typeof document !== "undefined";

    return rules.diagrams.map((diagram) => {
        const containerEl = (hasDom && diagram.container_dom_id)
            ? document.getElementById(diagram.container_dom_id)
            : null;
        const containerVisible = isDiagramElementVisible(containerEl);

        const renderEl = (hasDom && diagram.render_dom_id)
            ? document.getElementById(diagram.render_dom_id)
            : null;
        const hasRenderTarget = Boolean(diagram.render_dom_id);
        const hasGraphics = hasRenderTarget ? hasRenderedDiagramGraphics(renderEl) : containerVisible;
        const isVisible = hasRenderTarget ? (containerVisible && hasGraphics) : containerVisible;

        const requiredIds = Array.isArray(diagram?.visibility?.required_step_ids)
            ? diagram.visibility.required_step_ids
            : [];
        const missingRequiredSteps = [];

        for (const reqId of requiredIds) {
            const st = stepsMap[reqId];
            const rule = ruleSteps[reqId] || {};
            const isMissingVal = !st || st.isMissing === true || st.isNaN === true || st.isHidden === true;
            const isZeroOrNegative = st && typeof st.numeric === "number" && Number.isFinite(st.numeric) && st.numeric <= 0;

            if (isMissingVal || isZeroOrNegative) {
                missingRequiredSteps.push({
                    step_id: reqId,
                    phase_id: rule.phase_id ?? null,
                    step_name: rule.step_name ?? reqId,
                    dom_element_id: rule.dom_element_id ?? null,
                    raw: st?.raw ?? null,
                    numeric: st?.numeric ?? null,
                    reason: !st || st.isMissing
                        ? "Missing or empty"
                        : (st.isNaN ? "Invalid number (NaN)" : (st.isHidden ? "Inactive/hidden" : `Value <= 0 (${st.numeric})`))
                });
            }
        }

        const svgTexts = hasGraphics ? collectRenderSvgTexts(renderEl) : [];

        const rawAnnotations = Array.isArray(diagram.annotations) ? diagram.annotations : [];
        const annotations = rawAnnotations.map((ann) => {
            let parsed = { raw: null, numeric: null, isMissing: true, isNaN: false };
            let sourceStepId = ann.step_id ?? null;

            if (sourceStepId && stepsMap[sourceStepId]) {
                const st = stepsMap[sourceStepId];
                parsed = {
                    raw: st.raw ?? null,
                    numeric: st.numeric ?? null,
                    isMissing: Boolean(st.isMissing),
                    isNaN: Boolean(st.isNaN)
                };
            } else if (hasDom && ann.dom_element_id) {
                const el = document.getElementById(ann.dom_element_id);
                if (el) {
                    parsed = parseStepValue(readElementRawValue(el));
                }
            }

            if (parsed.isMissing && ann.svg_text_pattern && svgTexts.length > 0) {
                try {
                    const regex = new RegExp(ann.svg_text_pattern, "i");
                    for (const textLine of svgTexts) {
                        const m = textLine.match(regex);
                        if (m) {
                            const valStr = m[1] !== undefined ? m[1] : m[0];
                            parsed = parseStepValue(valStr);
                            break;
                        }
                    }
                } catch {
                    // Ignore invalid regex patterns in metadata
                }
            }

            let value = parsed.numeric !== null ? parsed.numeric : parsed.raw;
            if (typeof parsed.numeric === "number" && Number.isFinite(parsed.numeric) && typeof ann.multiplier === "number") {
                value = Number((parsed.numeric * ann.multiplier).toFixed(3));
            }

            return {
                label: ann.label ?? "",
                meaning: ann.meaning ?? "",
                step_id: sourceStepId,
                dom_element_id: ann.dom_element_id ?? null,
                unit: ann.unit ?? (sourceStepId ? (ruleSteps[sourceStepId]?.unit ?? "") : ""),
                raw: parsed.raw,
                numeric: typeof value === "number" ? value : parsed.numeric,
                value,
                isMissing: parsed.isMissing
            };
        });

        const rawMetrics = Array.isArray(diagram.metrics) ? diagram.metrics : [];
        const metrics = rawMetrics.map((metric) => {
            let parsed = { raw: null, numeric: null, isMissing: true, isNaN: false };
            let isHidden = false;

            if (hasDom && metric.dom_element_id) {
                const el = document.getElementById(metric.dom_element_id);
                if (el) {
                    isHidden = !isDiagramElementVisible(el);
                    parsed = parseStepValue(readElementRawValue(el));
                }
            }

            if (parsed.isMissing && metric.step_id && stepsMap[metric.step_id]) {
                const st = stepsMap[metric.step_id];
                parsed = {
                    raw: st.raw ?? null,
                    numeric: st.numeric ?? null,
                    isMissing: Boolean(st.isMissing),
                    isNaN: Boolean(st.isNaN)
                };
                isHidden = Boolean(st.isHidden);
            }

            let status = "OK";
            if (!isVisible || isHidden || parsed.isMissing) {
                status = "MISSING";
            } else if (parsed.isNaN) {
                status = "NAN_ERROR";
            } else if (typeof parsed.numeric === "number" && Number.isFinite(parsed.numeric)) {
                const n = parsed.numeric;
                const failAbove = metric.fail_above !== null && metric.fail_above !== undefined ? metric.fail_above : null;
                const failBelow = metric.fail_below !== null && metric.fail_below !== undefined ? metric.fail_below : null;
                const warnAbove = metric.warn_above !== null && metric.warn_above !== undefined ? metric.warn_above : null;
                const warnBelow = metric.warn_below !== null && metric.warn_below !== undefined ? metric.warn_below : null;

                if ((failAbove !== null && n > failAbove) || (failBelow !== null && n < failBelow)) {
                    status = "OVERFLOW";
                } else if ((warnAbove !== null && n > warnAbove) || (warnBelow !== null && n < warnBelow)) {
                    status = "TIGHT";
                }
            }

            return {
                metric_id: metric.metric_id ?? null,
                label: metric.label ?? "",
                group: metric.group ?? null,
                step_id: metric.step_id ?? null,
                dom_element_id: metric.dom_element_id ?? null,
                unit: metric.unit ?? "",
                formula_expression: metric.formula_expression ?? null,
                upstream_step_ids: Array.isArray(metric.upstream_step_ids)
                    ? [...metric.upstream_step_ids]
                    : (metric.step_id && Array.isArray(ruleSteps[metric.step_id]?.upstream_step_ids)
                        ? [...ruleSteps[metric.step_id].upstream_step_ids]
                        : []),
                warn_above: metric.warn_above ?? null,
                fail_above: metric.fail_above ?? null,
                warn_below: metric.warn_below ?? null,
                fail_below: metric.fail_below ?? null,
                raw: parsed.raw,
                numeric: parsed.numeric,
                value: parsed.numeric !== null ? parsed.numeric : parsed.raw,
                status
            };
        });

        let overallStatusText = null;
        if (diagram.overall_status) {
            if (hasDom && diagram.overall_status.dom_element_id) {
                const statusEl = document.getElementById(diagram.overall_status.dom_element_id);
                if (statusEl) {
                    const text = readElementRawValue(statusEl);
                    overallStatusText = typeof text === "string" ? text : String(text);
                }
            }
            if (!overallStatusText && diagram.overall_status.step_id && stepsMap[diagram.overall_status.step_id]) {
                const rawSt = stepsMap[diagram.overall_status.step_id].raw;
                overallStatusText = rawSt !== null && rawSt !== undefined ? String(rawSt) : null;
            }
        }

        const hasOverflowMetric = metrics.some((m) => m.status === "OVERFLOW");
        const hasTightMetric = metrics.some((m) => m.status === "TIGHT");
        const hasOverflowStatusText = typeof overallStatusText === "string" && OVERFLOW_STATUS_TEXT_REGEX.test(overallStatusText);

        let diagramStatus = "VISIBLE_OK";
        if (!isVisible && missingRequiredSteps.length > 0) {
            diagramStatus = "HIDDEN_MISSING_INPUTS";
        } else if (!isVisible) {
            diagramStatus = "HIDDEN_NO_DATA";
        } else if (hasOverflowMetric || hasOverflowStatusText) {
            diagramStatus = "VISIBLE_OVERFLOW";
        } else if (hasTightMetric) {
            diagramStatus = "VISIBLE_TIGHT";
        }

        return {
            diagram_id: diagram.diagram_id,
            title: diagram.title ?? diagram.diagram_id,
            phase_id: diagram.phase_id ?? null,
            container_dom_id: diagram.container_dom_id ?? null,
            render_dom_id: diagram.render_dom_id ?? null,
            container_visible: containerVisible,
            has_rendered_graphics: hasGraphics,
            is_visible: isVisible,
            diagram_status: diagramStatus,
            visibility: diagram.visibility ?? null,
            missing_required_steps: missingRequiredSteps,
            legend: Array.isArray(diagram.legend) ? diagram.legend : [],
            annotations,
            metrics,
            overall_status: {
                dom_element_id: diagram.overall_status?.dom_element_id ?? null,
                step_id: diagram.overall_status?.step_id ?? null,
                text: overallStatusText
            }
        };
    });
}

/**
 * Captures the live state of every step defined in `rules.steps`, diagram states,
 * and recent runtime errors.
 * @param {object} rules
 * @returns {{
 *   topology_id: string|null,
 *   timestamp: string,
 *   steps: Record<string, { raw: string|boolean|null, numeric: number|null, isMissing: boolean, isNaN: boolean, isHidden: boolean }>,
 *   diagrams: Array<object>,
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

    const diagrams = collectDiagramStates(rules, stepStates);

    return {
        topology_id: (rules && rules.topology_id) ? rules.topology_id : null,
        timestamp: new Date().toISOString(),
        steps: stepStates,
        diagrams,
        runtime_errors: getRuntimeErrors()
    };
}
