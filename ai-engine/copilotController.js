/**
 * copilotController.js
 * Pure vanilla ES module orchestrating the Neuro-Symbolic Two-Stage Copilot Pipeline:
 * 1) Deterministic live state capture + bound flagging + compact triage index
 * 2) Turn 1 LLM ambiguity/triage gatekeeper (skipped when selectedStepId is provided)
 * 3) Deterministic backward DAG pruning (max 8 steps)
 * 4) Turn 2 streaming root-cause diagnosis grounded strictly in pruned context
 */

import { collectPageState } from "./stateCollector.js";
import { evaluateSnapshot, buildCompactIndex, traceUpstream } from "./dagEngine.js";
import { generateJSON, generateCompletion } from "./llmBridge.js";

const VALID_INTENTS = new Set(["troubleshoot", "optimize", "explain"]);
const ANOMALOUS_STATUSES = new Set(["HIGH", "LOW", "NAN_ERROR", "MISSING"]);
const MAX_FOCUSED_STEPS = 8;
const SEVERITY_PRIORITY = { CRITICAL: 0, WARNING: 1 };

const SMALL_TALK_THANKS_REGEX = /^(?:thanks(?:\s+a\s+lot|\s+so\s+much)?|thank\s+you(?:\s+so\s+much)?|thankyou|ty|thx|ok|okay|k|got\s+it|understood|makes\s+sense|cool|great|awesome|nice|perfect|sounds\s+good|alright)$/i;
const SMALL_TALK_GREETING_REGEX = /^(?:hi+|hello+|hey+|good\s+(?:morning|afternoon|evening)|howdy|greetings|bye|goodbye|see\s+ya)$/i;
const DIAGNOSTIC_SIGNAL_REGEX = /\b(wrong|weird|high|low|error|errors|issue|issues|problem|problems|fix|check|audit|diagnose|trace|anomaly|anomalies|value|values|result|results|spike|off|why|help|bad|broken|nan)\b/i;

const MATCH_FILLER_WORDS = new Set([
    "why", "is", "are", "was", "my", "the", "a", "an", "so", "high", "low",
    "wrong", "for", "of", "in", "on", "to", "how", "can", "i", "do", "we",
    "you", "reduce", "lower", "decrease", "minimize", "increase", "raise",
    "optimize", "bring", "down", "cut", "explain", "what", "formula",
    "meaning", "value", "values", "too", "very", "much", "this", "that",
    "get", "getting", "looking", "weird", "off", "bad", "with", "from",
    "and", "or", "it", "be", "have", "has", "does", "did", "step", "phase"
]);

const GENERIC_AMBIGUITY_STOPWORDS = new Set([
    "why", "high", "low", "wrong", "values", "value", "error", "errors",
    "issue", "issues", "problem", "problems", "answer", "answers", "result", "results",
    "looking", "getting", "help", "check", "weird", "transformer", "design",
    "calculation", "calculations", "calculator", "phase", "step",
    "something", "anything", "everything", "what", "where", "when", "how",
    "this", "that", "these", "those", "with", "from", "into", "the", "and",
    "for", "are", "not", "too", "very", "much", "many", "all", "out", "off",
    "bad", "odd", "fix", "explain", "tell", "show", "seems", "looks", "coming",
    "total", "used", "number", "actual", "selected", "entered", "calculated",
    "count", "estimation", "validation", "dimensions", "hardware"
]);

const EXTRA_DOMAIN_KEYWORDS = new Set([
    "mass", "weight", "copper", "aluminium", "aluminum", "cost", "price",
    "bobbin", "flux", "turns", "voltage", "current", "diameter", "window",
    "perimeter", "thickness", "loss", "losses", "core", "area", "clearance",
    "gap", "clamp", "clamps", "stack", "tongue", "frequency", "density",
    "layers", "layer", "wire", "strip", "swg", "lmt", "kva", "volts"
]);

// Fixed material/supply constants that should not be flagged as optimization knobs when NORMAL
const FIXED_CONSTANT_STEP_IDS = new Set([
    "P1_S7",  // conductorMaterial
    "P1_S8",  // rhoCu
    "P2_S3",  // frequency
    "P2_S6",  // stackingFactor
    "P3_S19", // limbsCount
    "P4_S8",  // rhoMS
    "P4_S20", // rhoBobbin
    "P6_S9",  // finalCoreSf
    "P6_S10"  // rhoSteel
]);

const TURN_1_JSON_SCHEMA = {
    type: "object",
    properties: {
        action: { type: "string", enum: ["CLARIFY", "DIAGNOSE"] },
        intent: { type: "string", enum: ["troubleshoot", "optimize", "explain"] },
        target_step_id: { type: ["string", "null"] },
        clarification_question: { type: ["string", "null"] },
        suggested_step_ids: { type: "array", items: { type: "string" } }
    },
    required: ["action", "intent", "target_step_id", "clarification_question", "suggested_step_ids"]
};

/**
 * Formats a human-readable clarification option label, e.g.:
 * `"P6: Total Core Mass (13777.54 kg - HIGH)"`
 *
 * @param {object} rules
 * @param {object} evaluated
 * @param {string} stepId
 * @returns {{ step_id: string, phase_id: string|null, label: string }}
 */
function formatSuggestedOption(rules, evaluated, stepId) {
    const rule = rules?.steps?.[stepId] || {};
    const evalStep = evaluated?.evaluatedSteps?.[stepId] || {};
    const phaseId = rule.phase_id ?? evalStep.phase_id ?? null;
    const stepName = rule.step_name ?? evalStep.step_name ?? stepId;
    const unit = rule.unit ?? evalStep.unit ?? "";
    const status = evalStep.status || "NORMAL";
    const value = evalStep.value;

    const prefix = phaseId ? `${phaseId}: ` : "";
    let detail;
    if (status === "MISSING" || value === null || value === undefined || value === "") {
        detail = status;
    } else {
        const unitSuffix = unit ? ` ${unit}` : "";
        detail = `${value}${unitSuffix} - ${status}`;
    }

    return {
        step_id: stepId,
        phase_id: phaseId,
        label: `${prefix}${stepName} (${detail})`
    };
}

/**
 * Formats a clarification option directly from a compact anomaly entry.
 */
function formatOptionFromCompactAnomaly(anomaly) {
    const prefix = anomaly.phase_id ? `${anomaly.phase_id}: ` : "";
    const val = anomaly.value;
    let detail;
    if (anomaly.status === "MISSING" || val === null || val === undefined || val === "") {
        detail = anomaly.status;
    } else {
        const unitSuffix = anomaly.unit ? ` ${anomaly.unit}` : "";
        detail = `${val}${unitSuffix} - ${anomaly.status}`;
    }
    return {
        step_id: anomaly.step_id,
        phase_id: anomaly.phase_id ?? null,
        label: `${prefix}${anomaly.step_name} (${detail})`
    };
}

/**
 * Builds the set of meaningful domain keywords from `rules.steps` and `rules.phases`.
 */
function extractRuleKeywords(rules) {
    const keywords = new Set(EXTRA_DOMAIN_KEYWORDS);
    const collectTokens = (text) => {
        const matches = String(text || "").toLowerCase().match(/[a-z]{3,}/g) || [];
        for (const tok of matches) {
            if (!GENERIC_AMBIGUITY_STOPWORDS.has(tok)) {
                keywords.add(tok);
            }
        }
    };

    for (const phase of rules?.phases || []) {
        collectTokens(phase.title);
    }
    for (const step of Object.values(rules?.steps || {})) {
        collectTokens(step.step_name);
    }
    return keywords;
}

/**
 * Deterministic pre-LLM Ambiguity Gatekeeper.
 * Detects vague multi-phase troubleshooting queries (e.g. "why are my values so wrong?")
 * when `compactIndex.anomalies` spans >= 2 distinct phases and no specific phase/parameter
 * was named, returning clickable phase-representative choices without invoking Turn 1 LLM.
 *
 * @param {string} userQuestion
 * @param {object} rules
 * @param {object} compactIndex
 * @returns {{
 *   isAmbiguous: boolean,
 *   clarification_question?: string,
 *   suggested_options?: Array<{ step_id: string, phase_id: string|null, label: string }>
 * }}
 */
export function detectVagueMultiPhaseAmbiguity(userQuestion, rules, compactIndex) {
    if (!DIAGNOSTIC_SIGNAL_REGEX.test(String(userQuestion || ""))) {
        return { isAmbiguous: false };
    }

    const anomalies = Array.isArray(compactIndex?.anomalies) ? compactIndex.anomalies : [];
    if (anomalies.length < 2) {
        return { isAmbiguous: false };
    }

    const normalized = String(userQuestion || "").toLowerCase();

    // (a) Check explicit phase reference (e.g. "phase 6", "p6")
    if (/\b(phase\s*\d+|p\d+)\b/i.test(normalized)) {
        return { isAmbiguous: false };
    }

    // (b) Extract meaningful words (len >= 3, excluding generic stopwords) and check rule/domain keywords
    const ruleKeywords = extractRuleKeywords(rules);
    const questionTokens = normalized.match(/[a-z0-9]{3,}/g) || [];
    const meaningfulTokens = questionTokens.filter((tok) => !GENERIC_AMBIGUITY_STOPWORDS.has(tok));

    const mentionsParameter = meaningfulTokens.some((tok) => {
        if (ruleKeywords.has(tok)) return true;
        if (tok.endsWith("s") && tok.length > 3 && ruleKeywords.has(tok.slice(0, -1))) return true;
        if (tok.endsWith("es") && tok.length > 4 && ruleKeywords.has(tok.slice(0, -2))) return true;
        return false;
    });

    if (mentionsParameter) {
        return { isAmbiguous: false };
    }

    // Group anomalies by phase_id
    const anomaliesByPhase = new Map();
    for (const anomaly of anomalies) {
        if (!anomaly.phase_id) continue;
        if (!anomaliesByPhase.has(anomaly.phase_id)) {
            anomaliesByPhase.set(anomaly.phase_id, []);
        }
        anomaliesByPhase.get(anomaly.phase_id).push(anomaly);
    }

    if (anomaliesByPhase.size < 2) {
        return { isAmbiguous: false };
    }

    // Build phase metadata lookup (phase_number and title)
    const phaseMeta = new Map();
    for (const p of rules?.phases || []) {
        phaseMeta.set(p.phase_id, p);
    }
    const stepOrder = new Map();
    let idx = 0;
    for (const p of rules?.phases || []) {
        for (const sid of p.step_ids || []) {
            stepOrder.set(sid, idx++);
        }
    }

    // Pick the highest-impact anomaly per distinct anomalous phase:
    // prefer CRITICAL over WARNING, then later-step calculated symptom (or root input) within the phase
    const phaseCandidates = [];
    for (const [phaseId, list] of anomaliesByPhase.entries()) {
        const sorted = list.slice().sort((a, b) => {
            const sevA = SEVERITY_PRIORITY[a.severity] ?? 99;
            const sevB = SEVERITY_PRIORITY[b.severity] ?? 99;
            if (sevA !== sevB) return sevA - sevB;

            const roleA = rules?.steps?.[a.step_id]?.role === "calculated" ? 0 : 1;
            const roleB = rules?.steps?.[b.step_id]?.role === "calculated" ? 0 : 1;
            if (roleA !== roleB) return roleA - roleB;

            return (stepOrder.get(b.step_id) ?? -1) - (stepOrder.get(a.step_id) ?? -1);
        });

        const best = sorted[0];
        const phaseNum = phaseMeta.get(phaseId)?.phase_number ?? 0;
        phaseCandidates.push({ phaseId, phaseNum, anomaly: best });
    }

    // Order distinct phases by CRITICAL severity first, then later phases first (P6, P5, ...), max 4 chips
    phaseCandidates.sort((a, b) => {
        const sevA = SEVERITY_PRIORITY[a.anomaly.severity] ?? 99;
        const sevB = SEVERITY_PRIORITY[b.anomaly.severity] ?? 99;
        if (sevA !== sevB) return sevA - sevB;
        return b.phaseNum - a.phaseNum;
    });

    const selectedCandidates = phaseCandidates.slice(0, 4);
    const phaseListText = selectedCandidates
        .map(({ phaseId }) => {
            const title = phaseMeta.get(phaseId)?.title;
            return title ? `${phaseId} (${title.replace(/^Phase\s*\d+:\s*/i, "")})` : phaseId;
        })
        .join(", ");

    return {
        isAmbiguous: true,
        clarification_question: `I noticed out-of-range values across multiple phases (${phaseListText}). Which parameter would you like me to trace first?`,
        suggested_options: selectedCandidates.map(({ anomaly }) => formatOptionFromCompactAnomaly(anomaly))
    };
}

/**
 * Checks whether >= 2 anomalies across the calculator share a single unique upstream root cause.
 * If exactly 1 anomalous root cause explains every flagged symptom, collapses the cascade so
 * the copilot skips Turn 1 CLARIFY and diagnoses the root cause directly.
 *
 * @param {object} rules
 * @param {object} evaluated
 * @param {Array<object>} anomalies
 * @returns {{ collapsed: boolean, rootStepId?: string, targetStepId?: string }}
 */
export function resolveSingleSharedRootCause(rules, evaluated, anomalies) {
    if (!Array.isArray(anomalies) || anomalies.length < 2) {
        return { collapsed: false };
    }

    const isZeroCollapseOnPositiveStep = (item) => {
        const minAllowed = rules?.steps?.[item.step_id]?.bounds?.min_allowed;
        const val = item.numeric !== undefined ? item.numeric : item.value;
        return minAllowed !== null && minAllowed !== undefined && minAllowed > 0 && val === 0;
    };

    // Tier 1: Crash / Zero cascades (NAN_ERROR or value === 0 where min_allowed > 0)
    const tier1Faults = anomalies.filter(
        (item) => item.status === "NAN_ERROR" || isZeroCollapseOnPositiveStep(item)
    );

    // Tier 2: Other CRITICAL faults if no Tier-1 faults exist
    const criticalFaults = anomalies.filter((item) => item.severity === "CRITICAL");

    const pool = tier1Faults.length > 0
        ? tier1Faults
        : (criticalFaults.length > 0 ? criticalFaults : anomalies);

    const rootCauseIds = new Set();

    for (const item of pool) {
        const trace = traceUpstream(rules, evaluated, item.step_id, 16);
        const anomalousRoots = (trace.likelyRootCauses || []).filter((node) =>
            ANOMALOUS_STATUSES.has(node.status)
        );

        if (anomalousRoots.length > 0) {
            for (const root of anomalousRoots) {
                rootCauseIds.add(root.step_id);
            }
        } else if (rules?.steps?.[item.step_id]?.role === "input") {
            rootCauseIds.add(item.step_id);
        }
    }

    if (rootCauseIds.size !== 1) {
        return { collapsed: false };
    }

    const [rootStepId] = rootCauseIds;

    const phaseNumberById = new Map();
    const stepOrder = new Map();
    let idx = 0;
    for (const phase of rules?.phases || []) {
        phaseNumberById.set(phase.phase_id, phase.phase_number ?? 0);
        for (const sid of phase.step_ids || []) {
            stepOrder.set(sid, idx++);
        }
    }

    // Pick highest-impact symptom from pool: NAN_ERROR > zero-collapse > CRITICAL > latest-phase calculated step
    const rankedSymptoms = pool.slice().sort((a, b) => {
        const nanA = a.status === "NAN_ERROR" ? 0 : 1;
        const nanB = b.status === "NAN_ERROR" ? 0 : 1;
        if (nanA !== nanB) return nanA - nanB;

        const zeroA = isZeroCollapseOnPositiveStep(a) ? 0 : 1;
        const zeroB = isZeroCollapseOnPositiveStep(b) ? 0 : 1;
        if (zeroA !== zeroB) return zeroA - zeroB;

        const sevA = SEVERITY_PRIORITY[a.severity] ?? 99;
        const sevB = SEVERITY_PRIORITY[b.severity] ?? 99;
        if (sevA !== sevB) return sevA - sevB;

        const calcA = rules?.steps?.[a.step_id]?.role === "calculated" ? 0 : 1;
        const calcB = rules?.steps?.[b.step_id]?.role === "calculated" ? 0 : 1;
        if (calcA !== calcB) return calcA - calcB;

        const phaseA = phaseNumberById.get(a.phase_id) ?? 0;
        const phaseB = phaseNumberById.get(b.phase_id) ?? 0;
        if (phaseB !== phaseA) return phaseB - phaseA;

        return (stepOrder.get(b.step_id) ?? -1) - (stepOrder.get(a.step_id) ?? -1);
    });

    return {
        collapsed: true,
        rootStepId,
        targetStepId: rankedSymptoms[0]?.step_id || rootStepId
    };
}

/**
 * Projects a traced node into the compact Turn-2 payload schema.
 * @param {object} node
 * @returns {object}
 */
function toCompactStep(node) {
    return {
        step_id: node.step_id,
        phase_id: node.phase_id,
        step_name: node.step_name,
        role: node.role,
        value: node.value,
        unit: node.unit,
        status: node.status,
        bounds: node.bounds,
        formula_expression: node.formula_expression,
        common_pitfalls: node.common_pitfalls
    };
}

/**
 * Collects step IDs lying on causal paths from `targetStep` back to `rootIds`.
 * @param {Map<string, object>} nodeById
 * @param {string} targetStepId
 * @param {Set<string>} rootIds
 * @returns {Set<string>}
 */
function findConnectingStepIds(nodeById, targetStepId, rootIds) {
    const memo = new Map();

    function reachesRoot(stepId, visiting = new Set()) {
        if (rootIds.has(stepId)) return true;
        if (memo.has(stepId)) return memo.get(stepId);
        if (visiting.has(stepId)) return false;

        const node = nodeById.get(stepId);
        if (!node) {
            memo.set(stepId, false);
            return false;
        }

        visiting.add(stepId);
        let hits = false;
        for (const upId of node.upstream_step_ids || []) {
            if (reachesRoot(upId, visiting)) {
                hits = true;
            }
        }
        visiting.delete(stepId);
        memo.set(stepId, hits);
        return hits;
    }

    const connecting = new Set();
    for (const stepId of nodeById.keys()) {
        if (stepId !== targetStepId && reachesRoot(stepId)) {
            connecting.add(stepId);
        }
    }
    return connecting;
}

/**
 * Prunes the backward dependency trace of `targetStepId` to at most 8 compact steps,
 * strictly prioritizing confirmed fault paths before normal inputs.
 *
 * @param {object} rules
 * @param {object} evaluated
 * @param {string} targetStepId
 * @param {"troubleshoot" | "optimize" | "explain"} [intent="troubleshoot"]
 * @returns {{
 *   targetStep: object|null,
 *   likelyRootCauses: Array<object>,
 *   anomalousRootCauses: Array<object>,
 *   hasConfirmedFault: boolean,
 *   steps: Array<object>,
 *   trace: { targetStep: object|null, chain: Array<object>, likelyRootCauses: Array<object> }
 * }}
 */
export function buildFocusedContext(rules, evaluated, targetStepId, intent = "troubleshoot") {
    const trace = traceUpstream(rules, evaluated, targetStepId, 16);
    if (!trace.targetStep) {
        return {
            targetStep: null,
            likelyRootCauses: [],
            anomalousRootCauses: [],
            hasConfirmedFault: false,
            steps: [],
            trace
        };
    }

    const nodeById = new Map();
    nodeById.set(trace.targetStep.step_id, trace.targetStep);
    for (const node of trace.chain) {
        nodeById.set(node.step_id, node);
    }

    const anomalousRootCauses = (trace.likelyRootCauses || []).filter((n) =>
        ANOMALOUS_STATUSES.has(n.status)
    );
    const normalRootInputs = (trace.likelyRootCauses || []).filter(
        (n) => !ANOMALOUS_STATUSES.has(n.status)
    );
    const hasConfirmedFault =
        anomalousRootCauses.length > 0 ||
        ANOMALOUS_STATUSES.has(trace.targetStep.status);

    const selected = new Map();
    const addStep = (node, force = false) => {
        if (!node || selected.has(node.step_id)) return;
        if (!force && selected.size >= MAX_FOCUSED_STEPS) return;
        selected.set(node.step_id, toCompactStep(node));
    };

    // 1. Always keep targetStep first (never dropped by cap)
    addStep(trace.targetStep, true);

    if (hasConfirmedFault) {
        // NEVER let the 8-step cap drop any anomalousRootCauses
        for (const rootNode of anomalousRootCauses) {
            addStep(rootNode, true);
        }

        const rootIds = new Set(anomalousRootCauses.map((n) => n.step_id));
        const connectingIds = rootIds.size > 0
            ? findConnectingStepIds(nodeById, trace.targetStep.step_id, rootIds)
            : new Set();

        // Fill remaining slots ONLY with flagged intermediate cascade steps (no unrelated NORMAL clutter)
        const anomalousIntermediates = trace.chain.filter(
            (n) => ANOMALOUS_STATUSES.has(n.status) && (rootIds.size === 0 || connectingIds.has(n.step_id))
        );
        for (const node of anomalousIntermediates) {
            addStep(node, false);
        }

        for (const node of trace.chain) {
            if (selected.size >= MAX_FOCUSED_STEPS) break;
            if (ANOMALOUS_STATUSES.has(node.status)) {
                addStep(node, false);
            }
        }
    } else {
        // All-Normal / Optimization mode: prioritize direct upstreams & adjustable geometric/design inputs
        const directIds = new Set(trace.targetStep.upstream_step_ids || []);
        for (const node of trace.chain) {
            if (selected.size >= MAX_FOCUSED_STEPS) break;
            if (node.status === "INACTIVE") continue;
            if (node.status === "VIRTUAL" && !directIds.has(node.step_id)) continue;
            if (directIds.has(node.step_id) && !FIXED_CONSTANT_STEP_IDS.has(node.step_id)) {
                addStep(node);
            }
        }
        for (const node of normalRootInputs) {
            if (selected.size >= MAX_FOCUSED_STEPS) break;
            if (node.status === "INACTIVE" || node.status === "VIRTUAL") continue;
            if (!FIXED_CONSTANT_STEP_IDS.has(node.step_id)) {
                addStep(node);
            }
        }
        for (const node of trace.chain) {
            if (selected.size >= MAX_FOCUSED_STEPS) break;
            if (node.status === "INACTIVE" || node.status === "VIRTUAL") continue;
            if (node.role === "input" && !FIXED_CONSTANT_STEP_IDS.has(node.step_id)) {
                addStep(node);
            }
        }
        // Only include direct fixed constants if there are still open slots
        for (const node of trace.chain) {
            if (selected.size >= MAX_FOCUSED_STEPS) break;
            if (node.status === "INACTIVE" || node.status === "VIRTUAL") continue;
            if (directIds.has(node.step_id)) {
                addStep(node);
            }
        }
    }

    return {
        targetStep: toCompactStep(trace.targetStep),
        likelyRootCauses: trace.likelyRootCauses,
        anomalousRootCauses,
        hasConfirmedFault,
        steps: Array.from(selected.values()),
        trace
    };
}

/**
 * Lightweight small-talk / greeting / acknowledgement guard (zero LLM cost).
 * Returns a `{ action: "CHAT", ... }` result for standalone conversational messages, or `null`.
 *
 * @param {string} userQuestion
 * @returns {{ action: "CHAT", diagnosis: string, highlight_element_id: null, suggested_options: [] } | null}
 */
export function matchSmallTalk(userQuestion) {
    const cleaned = String(userQuestion || "")
        .trim()
        .toLowerCase()
        .replace(/[.!?,]+$/g, "")
        .trim();

    if (!cleaned) return null;

    if (SMALL_TALK_THANKS_REGEX.test(cleaned)) {
        return {
            action: "CHAT",
            diagnosis: "You're welcome! Feel free to ask if you want me to trace another phase or help optimize a parameter.",
            highlight_element_id: null,
            suggested_options: []
        };
    }

    if (SMALL_TALK_GREETING_REGEX.test(cleaned)) {
        return {
            action: "CHAT",
            diagnosis: "Hi! I'm your local WebGPU Transformer Design Copilot. Ask me about any phase, unexpected value, or how to optimize a parameter.",
            highlight_element_id: null,
            suggested_options: []
        };
    }

    return null;
}

/**
 * Normalizes text for deterministic phrase and keyword matching.
 * Lowercases, strips punctuation, and collapses whitespace.
 * @param {string} text
 * @returns {string}
 */
function normalizeMatchText(text) {
    return String(text || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

/**
 * Infers user intent from phrasing (`"optimize"`, `"explain"`, or `"troubleshoot"`).
 * @param {string} userQuestion
 * @returns {"optimize" | "explain" | "troubleshoot"}
 */
export function inferIntent(userQuestion) {
    const q = String(userQuestion || "");
    if (/\b(reduce|lower|decrease|minimize|increase|raise|optimize|bring down|cut down)\b/i.test(q)) {
        return "optimize";
    }
    if (/\b(what is|how is|explain|formula|meaning)\b/i.test(q)) {
        return "explain";
    }
    return "troubleshoot";
}

/**
 * Deterministically scores and matches `userQuestion` against active steps in `rules.steps`.
 * Returns `"DIRECT"` on a clear winner, `"DISAMBIGUATE"` on close ties, or `"NONE"` with `topMatches`.
 *
 * @param {string} userQuestion
 * @param {object} rules
 * @param {object} evaluated
 * @returns {{
 *   mode: "DIRECT" | "DISAMBIGUATE" | "NONE",
 *   targetStepId?: string,
 *   options?: Array<{ step_id: string, phase_id: string|null, label: string }>,
 *   topMatches: Array<{ step_id: string, phase_id: string|null, step_name: string, role: string|null, value: any, unit: string, status: string, score: number }>
 * }}
 */
export function matchStepsByQuery(userQuestion, rules, evaluated) {
    const normalizedQuery = normalizeMatchText(userQuestion);
    if (!normalizedQuery) {
        return { mode: "NONE", topMatches: [] };
    }

    const intent = inferIntent(userQuestion);
    const queryWords = normalizedQuery
        .split(/\s+/)
        .filter((w) => w.length >= 2 && !MATCH_FILLER_WORDS.has(w));
    const queryWordSet = new Set(queryWords);

    const hasTokenMatch = (token) => {
        if (queryWordSet.has(token)) return true;
        if (token.endsWith("s") && token.length > 3 && queryWordSet.has(token.slice(0, -1))) return true;
        if (queryWordSet.has(`${token}s`)) return true;
        return false;
    };

    const ruleSteps = rules?.steps || {};
    const evalSteps = evaluated?.evaluatedSteps || {};
    const paddedQuery = ` ${normalizedQuery} `;

    const scored = [];

    for (const [stepId, rule] of Object.entries(ruleSteps)) {
        const evalStep = evalSteps[stepId];
        if (evalStep?.status === "INACTIVE") continue;

        const rawName = String(rule.step_name || "");
        const fullPhrase = normalizeMatchText(rawName);
        const noParensPhrase = normalizeMatchText(rawName.replace(/\([^)]*\)/g, " "));

        let score = 0;
        let exactPhraseHit = false;

        if (fullPhrase.length >= 4 && paddedQuery.includes(` ${fullPhrase} `)) {
            score += 100;
            exactPhraseHit = true;
        } else if (noParensPhrase.length >= 4 && paddedQuery.includes(` ${noParensPhrase} `)) {
            score += 100;
            exactPhraseHit = true;
        }

        const stepWords = noParensPhrase
            .split(/\s+/)
            .filter((w) => w.length >= 2 && !MATCH_FILLER_WORDS.has(w));

        let matchedCount = 0;
        for (const word of stepWords) {
            if (hasTokenMatch(word)) {
                matchedCount += 1;
                score += 10;
            }
        }

        if (stepWords.length > 0 && matchedCount === stepWords.length) {
            score += 15;
        }

        const status = evalStep?.status || "NORMAL";
        if (score > 0 && intent === "troubleshoot" && ANOMALOUS_STATUSES.has(status)) {
            score += 3;
        }

        if (score > 0) {
            scored.push({
                step_id: stepId,
                phase_id: rule.phase_id ?? null,
                step_name: rawName,
                role: rule.role ?? null,
                value: evalStep?.value ?? null,
                unit: rule.unit ?? "",
                status,
                score,
                exactPhraseHit
            });
        }
    }

    scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (a.exactPhraseHit !== b.exactPhraseHit) return a.exactPhraseHit ? -1 : 1;
        return a.step_id.localeCompare(b.step_id);
    });

    const topMatches = scored.slice(0, 8).map(({ exactPhraseHit: _e, ...rest }) => rest);

    if (scored.length === 0) {
        return { mode: "NONE", topMatches };
    }

    const top = scored[0];
    const second = scored[1] || null;
    const margin = second ? top.score - second.score : top.score;

    if (top.exactPhraseHit && (!second || !second.exactPhraseHit || margin >= 8)) {
        return {
            mode: "DIRECT",
            targetStepId: top.step_id,
            topMatches
        };
    }

    if (top.score >= 20 && (!second || margin >= 8)) {
        return {
            mode: "DIRECT",
            targetStepId: top.step_id,
            topMatches
        };
    }

    if (top.score >= 20 && second && margin < 8) {
        const tied = scored
            .filter((item) => top.score - item.score < 8)
            .slice(0, 3);
        return {
            mode: "DISAMBIGUATE",
            options: tied.map((item) => formatSuggestedOption(rules, evaluated, item.step_id)),
            topMatches
        };
    }

    return { mode: "NONE", topMatches };
}

/**
 * Sanitizes a step ID returned by Turn 1 LLM against `rules.steps`.
 * Handles exact IDs, embedded IDs like `"P6_S13 (Total Core Mass)"`, and exact/partial step_name strings.
 *
 * @param {string|null|undefined} rawId
 * @param {object} rules
 * @returns {string|null}
 */
export function normalizeStepId(rawId, rules) {
    if (typeof rawId !== "string" || !rawId.trim()) return null;
    const ruleSteps = rules?.steps || {};
    const trimmed = rawId.trim();

    if (Object.prototype.hasOwnProperty.call(ruleSteps, trimmed)) {
        return trimmed;
    }

    // Extract embedded step ID pattern such as P6_S13
    const idMatch = trimmed.match(/\b(P\d+_S\d+)\b/i);
    if (idMatch) {
        const candidateId = idMatch[1].toUpperCase();
        if (Object.prototype.hasOwnProperty.call(ruleSteps, candidateId)) {
            return candidateId;
        }
    }

    // Exact or partial step_name fallback lookup
    const normRaw = normalizeMatchText(trimmed);
    if (!normRaw) return null;

    let partialCandidate = null;
    for (const [stepId, rule] of Object.entries(ruleSteps)) {
        const normName = normalizeMatchText(rule.step_name || "");
        const normNoParens = normalizeMatchText(String(rule.step_name || "").replace(/\([^)]*\)/g, " "));
        if (normName === normRaw || (normNoParens && normNoParens === normRaw)) {
            return stepId;
        }
        if (!partialCandidate && normRaw.length >= 4 && (normName.includes(normRaw) || normRaw.includes(normName))) {
            partialCandidate = stepId;
        }
    }

    return partialCandidate;
}

/**
 * Validates and normalizes Turn 1 LLM triage JSON against `rules.steps` and `compactIndex`.
 */
function validateTriageDecision(rawDecision, rules, compactIndex) {
    const ruleSteps = rules?.steps || {};
    const hasStep = (id) => typeof id === "string" && Object.prototype.hasOwnProperty.call(ruleSteps, id);

    let action = rawDecision?.action === "DIAGNOSE" ? "DIAGNOSE" : "CLARIFY";
    const intent = VALID_INTENTS.has(rawDecision?.intent) ? rawDecision.intent : "troubleshoot";
    let targetStepId = normalizeStepId(rawDecision?.target_step_id, rules);

    const rawSuggested = Array.isArray(rawDecision?.suggested_step_ids) ? rawDecision.suggested_step_ids : [];
    let suggestedStepIds = [];
    const seen = new Set();
    for (const rawSid of rawSuggested) {
        const sid = normalizeStepId(rawSid, rules);
        if (sid && !seen.has(sid)) {
            seen.add(sid);
            suggestedStepIds.push(sid);
        }
    }

    const top3AnomalyIds = (compactIndex?.anomalies || [])
        .slice(0, 3)
        .map((a) => a.step_id)
        .filter((sid) => hasStep(sid));

    if (action === "DIAGNOSE" && !targetStepId) {
        action = "CLARIFY";
        if (top3AnomalyIds.length > 0) {
            suggestedStepIds = top3AnomalyIds;
        }
    }

    if (action === "CLARIFY" && suggestedStepIds.length === 0 && top3AnomalyIds.length > 0) {
        suggestedStepIds = top3AnomalyIds;
    }

    const clarificationQuestion =
        typeof rawDecision?.clarification_question === "string" && rawDecision.clarification_question.trim()
            ? rawDecision.clarification_question.trim()
            : "Which parameter or anomaly would you like me to investigate?";

    return {
        action,
        intent,
        target_step_id: targetStepId,
        clarification_question: clarificationQuestion,
        suggested_step_ids: suggestedStepIds
    };
}

/**
 * Resolves the UI element ID to highlight deterministically:
 * - In Fault Mode (`hasConfirmedFault === true`): first `anomalousRootCauses` element with a DOM ID,
 *   falling back to `targetStep` only if `targetStep` itself is flagged.
 * - In All-Normal Mode: returns `null` (never highlights normal inputs or constants).
 */
function resolveHighlightElementId(rules, targetStepId, focused) {
    if (!focused?.hasConfirmedFault) {
        return null;
    }
    const ruleSteps = rules?.steps || {};
    for (const rootNode of focused.anomalousRootCauses || []) {
        const domId = ruleSteps[rootNode.step_id]?.dom_element_id ?? null;
        if (domId) return domId;
    }
    if (ANOMALOUS_STATUSES.has(focused.targetStep?.status)) {
        return ruleSteps[targetStepId]?.dom_element_id ?? null;
    }
    return null;
}

/**
 * Formats a clean, plain-English engineering bullet line for a step without exposing
 * raw JSON keys or JavaScript expressions.
 */
function formatReadableStepBullet(step, rules, { includePitfall = false, includeDeps = true } = {}) {
    const rule = rules?.steps?.[step.step_id] || {};
    const phaseLabel = step.phase_id || "Step";
    const roleLabel = step.role === "input" ? "User Input" : "Calculated";
    const unitSuffix = step.unit ? ` ${step.unit}` : "";

    const valueText =
        step.status === "MISSING" || step.value === null || step.value === undefined || step.value === ""
            ? "Not entered"
            : `${step.value}${unitSuffix}`;

    let rangeText = "";
    const b = step.bounds;
    if (b && b.typical_min !== null && b.typical_min !== undefined && b.typical_max !== null && b.typical_max !== undefined) {
        rangeText = ` | Typical Range: ${b.typical_min} to ${b.typical_max}${unitSuffix}`;
    } else if (b && b.min_allowed !== null && b.min_allowed !== undefined && b.max_allowed !== null && b.max_allowed !== undefined) {
        rangeText = ` | Allowed Range: ${b.min_allowed} to ${b.max_allowed}${unitSuffix}`;
    }

    let depsText = "";
    if (includeDeps) {
        const upstreamNames = (rule.upstream_step_ids || [])
            .map((upId) => rules?.steps?.[upId]?.step_name)
            .filter(Boolean);
        depsText = upstreamNames.length > 0 ? ` | Driven by: ${upstreamNames.join(", ")}` : "";
    }

    let pitfallText = "";
    if (includePitfall) {
        const rawPitfall = Array.isArray(step.common_pitfalls) && step.common_pitfalls.length > 0
            ? String(step.common_pitfalls[0])
                .replace(/\b(parseFloat|Math\.\w+|app\.js|costModule\.js|swgData\.js|\.toFixed\(\d+\))\b/g, "")
                .replace(/\s+/g, " ")
                .trim()
            : "";
        pitfallText = rawPitfall ? ` | Pitfall: ${rawPitfall}` : "";
    }

    return `- [${phaseLabel} | ${roleLabel}] ${step.step_name}: ${valueText} | Status: ${step.status}${rangeText}${depsText}${pitfallText}`;
}

/**
 * Builds clean plain-text Turn-2 system & user messages for Fault Mode or All-Normal Mode.
 */
function buildTurn2Messages({ userQuestion, rules, focused, runtimeErrors }) {
    const errorLines = (runtimeErrors || []).map(
        (e) => `- ${e.message}${e.source ? ` (${e.source}${e.line ? `:${e.line}` : ""})` : ""}`
    );

    if (focused.hasConfirmedFault) {
        const systemPrompt =
            "You are a senior transformer design engineer. Strictly use ONLY the values and ranges provided below—never invent ranges or causes not listed under CONFIRMED FAULTY INPUT(S). " +
            "NEVER tell the user to 'adjust the typical range'—always tell them to adjust the input value so it falls within the typical range.\n" +
            "Reply in 3 short bullets (under 140 words total):\n" +
            "1. **Root Cause:** Explicitly name EVERY input listed under CONFIRMED FAULTY INPUT(S) with its exact current value vs. typical range. NEVER blame TARGET SYMPTOM's own range or invent causes not listed under CONFIRMED FAULTY INPUT(S).\n" +
            "2. **Why It Cascaded:** Briefly trace how those faulty input(s) propagated through CASCADE PATH to TARGET SYMPTOM.\n" +
            "3. **Recommended Fix:** Give the exact adjustment and safe range for EVERY input listed under CONFIRMED FAULTY INPUT(S).";

        const rootCauseIds = new Set(focused.anomalousRootCauses.map((n) => n.step_id));
        const faultyInputs = focused.anomalousRootCauses.length > 0
            ? focused.anomalousRootCauses.map((n) => toCompactStep(n))
            : [focused.targetStep];

        const cascadeSteps = focused.steps.filter(
            (s) =>
                s.step_id !== focused.targetStep.step_id &&
                !rootCauseIds.has(s.step_id) &&
                ANOMALOUS_STATUSES.has(s.status)
        );

        const targetLine = formatReadableStepBullet(focused.targetStep, rules, {
            includePitfall: false,
            includeDeps: false
        });
        const faultyLines = faultyInputs
            .map((s) => formatReadableStepBullet(s, rules, { includePitfall: true, includeDeps: false }))
            .join("\n");

        const sections = [
            `Engineer Question: ${userQuestion.trim()}`,
            `TARGET SYMPTOM:\n${targetLine}`,
            `CONFIRMED FAULTY INPUT(S):\n${faultyLines}`
        ];

        if (cascadeSteps.length > 0) {
            const cascadeLines = cascadeSteps
                .map((s) => formatReadableStepBullet(s, rules, { includePitfall: false, includeDeps: true }))
                .join("\n");
            sections.push(`CASCADE PATH:\n${cascadeLines}`);
        }
        if (errorLines.length > 0) {
            sections.push(`CAPTURED BROWSER ERRORS:\n${errorLines.join("\n")}`);
        }

        return [
            { role: "system", content: systemPrompt },
            { role: "user", content: sections.join("\n\n") }
        ];
    }

    // All-Normal / Optimization Mode
    const targetBullet = formatReadableStepBullet(focused.targetStep, rules, {
        includePitfall: false,
        includeDeps: true
    });
    const systemPrompt =
        "You are a senior transformer design engineer. Inform the engineer clearly that ALL current parameters for this step are within normal bounds (no calculation fault detected). " +
        "Then suggest 2–3 adjustable geometric or design inputs from the provided upstream inputs (never suggest changing fixed material constants like steel density) if they still want to reduce or optimize the output. " +
        "Strictly use ONLY the values and ranges listed below, and keep your reply under 120 words.";

    const adjustableInputs = focused.steps.filter(
        (s) => s.role === "input" && !FIXED_CONSTANT_STEP_IDS.has(s.step_id)
    );
    const otherSteps = focused.steps.filter(
        (s) => s.step_id !== focused.targetStep.step_id &&
            !(s.role === "input" && !FIXED_CONSTANT_STEP_IDS.has(s.step_id)) &&
            !FIXED_CONSTANT_STEP_IDS.has(s.step_id)
    );

    const sections = [
        `Engineer Question: ${userQuestion.trim()}`,
        `Target Step (All Bounds Normal):\n${targetBullet}`,
        adjustableInputs.length > 0
            ? `Adjustable Upstream Design Inputs:\n${adjustableInputs.map((s) => formatReadableStepBullet(s, rules, { includePitfall: true, includeDeps: false })).join("\n")}`
            : `Upstream Steps:\n${focused.steps.filter((s) => s.step_id !== focused.targetStep.step_id).map((s) => formatReadableStepBullet(s, rules, { includePitfall: false, includeDeps: true })).join("\n")}`
    ];

    if (otherSteps.length > 0) {
        sections.push(`Intermediate Design Steps:\n${otherSteps.map((s) => formatReadableStepBullet(s, rules, { includePitfall: false, includeDeps: true })).join("\n")}`);
    }

    return [
        { role: "system", content: systemPrompt },
        { role: "user", content: sections.join("\n\n") }
    ];
}

/**
 * Creates a Neuro-Symbolic Copilot Controller bound to a transformer topology rule graph.
 *
 * @param {{ rules: object }} config
 * @returns {{ ask: (params: { userQuestion: string, selectedStepId?: string|null, onToken?: Function|null, onStage?: Function|null }) => Promise<object> }}
 */
export function createCopilotController({ rules }) {
    if (!rules || typeof rules !== "object" || !rules.steps) {
        throw new Error("createCopilotController requires a valid { rules } object.");
    }

    return {
        async ask({ userQuestion, selectedStepId = null, onToken = null, onStage = null } = {}) {
            if (typeof userQuestion !== "string" || !userQuestion.trim()) {
                throw new Error("ask() requires a non-empty userQuestion.");
            }

            // 1. Live State Capture
            onStage?.("Scanning live page parameters...");
            const snapshot = collectPageState(rules);
            const evaluated = evaluateSnapshot(rules, snapshot);
            const compactIndex = buildCompactIndex(rules, evaluated);

            // 2. Turn 1 — Triage & Ambiguity Gatekeeper
            let targetStepId = null;
            let intent = "troubleshoot";

            const hasValidSelectedStep =
                typeof selectedStepId === "string" &&
                Object.prototype.hasOwnProperty.call(rules.steps, selectedStepId);

            if (hasValidSelectedStep) {
                // Fast path: user already selected a specific step
                targetStepId = selectedStepId;
                intent = inferIntent(userQuestion);
            } else {
                // 2a. Small-talk / greetings / acknowledgements guard (zero GPU wait)
                const smallTalkReply = matchSmallTalk(userQuestion);
                if (smallTalkReply) {
                    return smallTalkReply;
                }

                // 2b. Deterministic step-name / token-overlap matcher before ambiguity gatekeeper & Turn 1 LLM
                const queryMatch = matchStepsByQuery(userQuestion, rules, evaluated);

                if (queryMatch.mode === "DIRECT") {
                    targetStepId = queryMatch.targetStepId;
                    intent = inferIntent(userQuestion);
                } else if (queryMatch.mode === "DISAMBIGUATE") {
                    return {
                        action: "CLARIFY",
                        clarification_question: "Multiple parameters match your question. Which one would you like me to trace?",
                        suggested_options: queryMatch.options,
                        diagnosis: null,
                        highlight_element_id: null
                    };
                } else {
                    const ambiguity = detectVagueMultiPhaseAmbiguity(userQuestion, rules, compactIndex);
                    if (ambiguity.isAmbiguous) {
                        const collapsedResult = resolveSingleSharedRootCause(rules, evaluated, compactIndex.anomalies);
                        if (collapsedResult.collapsed) {
                            console.debug("[Copilot] Collapsed multi-phase cascade to single root cause:", collapsedResult.rootStepId);
                            targetStepId = collapsedResult.targetStepId;
                            intent = "troubleshoot";
                        } else {
                            return {
                                action: "CLARIFY",
                                clarification_question: ambiguity.clarification_question,
                                suggested_options: ambiguity.suggested_options,
                                diagnosis: null,
                                highlight_element_id: null
                            };
                        }
                    }

                    // 2c. General conversational / conceptual questions without step match or audit signal
                    if (targetStepId === null) {
                        if (!DIAGNOSTIC_SIGNAL_REGEX.test(userQuestion)) {
                            onStage?.("Answering...");
                            const chatMessages = [
                                {
                                    role: "system",
                                    content:
                                        "You are the local WebGPU Dry-Type 2-Limb Split-Bobbin Transformer Design Copilot. " +
                                        "You can inspect live calculator inputs/outputs across 7 phases, trace root causes of out-of-range values, and suggest design optimizations. " +
                                        "Answer the user's general question concisely in plain conversational text without dumping anomaly checklists."
                                },
                                {
                                    role: "user",
                                    content: userQuestion.trim()
                                }
                            ];

                            const diagnosis = await generateCompletion({
                                messages: chatMessages,
                                stream: true,
                                jsonMode: false,
                                temperature: 0.3,
                                maxTokens: 250,
                                onToken
                            });

                            return {
                                action: "CHAT",
                                diagnosis,
                                highlight_element_id: null,
                                suggested_options: []
                            };
                        }

                        onStage?.("Analyzing doubt...");

                        const triagePayload = {
                            userQuestion: userQuestion.trim(),
                            inferred_intent: inferIntent(userQuestion),
                            phases: compactIndex.phases,
                            anomalies: compactIndex.anomalies.slice(0, 10),
                            candidate_steps: queryMatch.topMatches.slice(0, 8),
                            runtime_errors: compactIndex.runtime_errors
                        };

                        const triageMessages = [
                            {
                                role: "system",
                                content:
                                    "You are Stage-1 Triage for a Dry-Type 2-Limb Split-Bobbin Transformer design copilot. " +
                                    "Inspect ONLY the userQuestion, phases summary, anomalies, candidate_steps, and runtime_errors. " +
                                    "Return STRICT JSON with keys: " +
                                    '{"action":"CLARIFY"|"DIAGNOSE","intent":"troubleshoot"|"optimize"|"explain","target_step_id":string|null,"clarification_question":string|null,"suggested_step_ids":string[]}. ' +
                                    "Choose DIAGNOSE only if the question clearly identifies a single step_id from anomalies or candidate_steps. " +
                                    "Choose CLARIFY if the question is ambiguous, broad, or could refer to multiple steps, providing up to 3 relevant step_ids in suggested_step_ids. " +
                                    "Use exact step_id strings (e.g. P6_S13). NEVER invent step_ids not present in the payload."
                            },
                            {
                                role: "user",
                                content: JSON.stringify(triagePayload)
                            }
                        ];

                        let triageResult = null;
                        try {
                            triageResult = await generateJSON({
                                messages: triageMessages,
                                jsonSchema: TURN_1_JSON_SCHEMA,
                                stream: false,
                                temperature: 0.1,
                                maxTokens: 256
                            });
                        } catch {
                            triageResult = {
                                action: "CLARIFY",
                                intent: inferIntent(userQuestion),
                                target_step_id: null,
                                clarification_question: "Which anomaly or parameter would you like me to inspect?",
                                suggested_step_ids: compactIndex.anomalies.slice(0, 3).map((a) => a.step_id)
                            };
                        }

                        console.debug("[Copilot Turn 1 Raw]", triageResult);

                        const decision = validateTriageDecision(triageResult, rules, compactIndex);

                        if (decision.action === "CLARIFY") {
                            const suggested_options = decision.suggested_step_ids.map((sid) =>
                                formatSuggestedOption(rules, evaluated, sid)
                            );
                            return {
                                action: "CLARIFY",
                                clarification_question: decision.clarification_question,
                                suggested_options,
                                diagnosis: null,
                                highlight_element_id: null
                            };
                        }

                        targetStepId = decision.target_step_id;
                        intent = decision.intent;
                    }
                }
            }

            // 3. Context Pruner
            const focused = buildFocusedContext(rules, evaluated, targetStepId, intent);

            // 4. Turn 2 — Focused Root-Cause Explanation (Fault Mode vs. All-Normal Mode)
            onStage?.("Tracing root cause...");

            const diagnosisMessages = buildTurn2Messages({
                userQuestion,
                rules,
                focused,
                runtimeErrors: compactIndex.runtime_errors
            });

            const diagnosis = await generateCompletion({
                messages: diagnosisMessages,
                stream: true,
                jsonMode: false,
                temperature: 0.2,
                maxTokens: 550,
                onToken
            });

            const highlight_element_id = resolveHighlightElementId(
                rules,
                targetStepId,
                focused
            );
            const root_cause_step_id = focused.hasConfirmedFault
                ? (focused.anomalousRootCauses[0]?.step_id ?? targetStepId)
                : null;

            return {
                action: "DIAGNOSE",
                intent,
                target_step_id: targetStepId,
                root_cause_step_id,
                highlight_element_id,
                traced_steps_count: focused.steps.length,
                diagnosis
            };
        }
    };
}
