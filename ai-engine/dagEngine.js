/**
 * dagEngine.js
 * Pure vanilla ES module for deterministic bound evaluation, compact triage indexing,
 * and recursive upstream root-cause tracing across transformer calculation DAGs.
 */

const ANOMALY_STATUSES = new Set(["LOW", "HIGH", "MISSING", "NAN_ERROR"]);
const REAL_ANOMALY_STATUSES = new Set(["NAN_ERROR", "HIGH", "LOW"]);
const SEVERITY_RANK = { CRITICAL: 0, WARNING: 1 };
const PHASE7_PRICE_STEP_IDS = ["P7_S1", "P7_S2", "P7_S3", "P7_S4", "P7_S5"];

/**
 * Builds a deterministic step-ordering lookup from `rules.phases`.
 * @param {object} rules
 * @returns {Map<string, number>}
 */
function buildPhaseStepOrder(rules) {
    const order = new Map();
    const phases = Array.isArray(rules?.phases) ? rules.phases : [];
    let index = 0;

    for (const phase of phases) {
        const stepIds = Array.isArray(phase.step_ids) ? phase.step_ids : [];
        for (const stepId of stepIds) {
            if (!order.has(stepId)) {
                order.set(stepId, index++);
            }
        }
    }

    const steps = (rules?.steps && typeof rules.steps === "object") ? rules.steps : {};
    for (const stepId of Object.keys(steps)) {
        if (!order.has(stepId)) {
            order.set(stepId, index++);
        }
    }

    return order;
}

/**
 * Checks whether a rule step defines at least one numeric bound.
 * Steps with all-null bounds represent categorical/text fields (e.g. material, SWG label).
 * @param {object} bounds
 * @returns {boolean}
 */
function hasAnyNumericBound(bounds) {
    if (!bounds || typeof bounds !== "object") return false;
    return (
        bounds.min_allowed !== null && bounds.min_allowed !== undefined ||
        bounds.max_allowed !== null && bounds.max_allowed !== undefined ||
        bounds.typical_min !== null && bounds.typical_min !== undefined ||
        bounds.typical_max !== null && bounds.typical_max !== undefined
    );
}

/**
 * Evaluates every step in `snapshot.steps` against `rules.steps[stepId].bounds`.
 *
 * @param {object} rules
 * @param {object} snapshot
 * @returns {{
 *   evaluatedSteps: Record<string, object>,
 *   anomalies: Array<object>,
 *   runtime_errors: Array<object>
 * }}
 */
export function evaluateSnapshot(rules, snapshot) {
    const ruleSteps = (rules?.steps && typeof rules.steps === "object") ? rules.steps : {};
    const snapshotSteps = (snapshot?.steps && typeof snapshot.steps === "object") ? snapshot.steps : {};
    const stepOrder = buildPhaseStepOrder(rules);

    const evaluatedSteps = {};
    const anomalies = [];

    const phase7InputIds = Object.keys(ruleSteps).filter(
        (id) => ruleSteps[id]?.phase_id === "P7" && ruleSteps[id]?.role === "input"
    );
    const phase7PriceIds = phase7InputIds.length > 0 ? phase7InputIds : PHASE7_PRICE_STEP_IDS;
    const noPhase7PricesEntered = phase7PriceIds.every((pid) => {
        const pState = snapshotSteps[pid];
        if (!pState || pState.isMissing === true) return true;
        if (pState.numeric === 0) return true;
        const rawStr = typeof pState.raw === "string" ? pState.raw.trim() : "";
        return rawStr === "" || rawStr === "-";
    });

    const allStepIds = new Set([...Object.keys(ruleSteps), ...Object.keys(snapshotSteps)]);

    for (const stepId of allStepIds) {
        const rule = ruleSteps[stepId] || {};
        const stepState = snapshotSteps[stepId] || {
            raw: null,
            numeric: null,
            isMissing: true,
            isNaN: false,
            isHidden: false
        };

        const bounds = rule.bounds || {
            min_allowed: null,
            max_allowed: null,
            typical_min: null,
            typical_max: null
        };

        const numeric = (typeof stepState.numeric === "number" && Number.isFinite(stepState.numeric))
            ? stepState.numeric
            : null;
        const raw = stepState.raw ?? null;
        const value = numeric !== null ? numeric : raw;
        const isHidden = Boolean(stepState.isHidden);
        const expectsNumeric = hasAnyNumericBound(bounds);
        const explicitNaNString = typeof raw === "string" && raw.trim().toLowerCase() === "nan";

        const isZeroOrEmpty =
            stepState.isMissing === true ||
            numeric === 0 ||
            raw === null ||
            raw === undefined ||
            (typeof raw === "string" && (raw.trim() === "" || raw.trim() === "-"));

        const unfilledPhase7Calculated =
            noPhase7PricesEntered &&
            rule.phase_id === "P7" &&
            rule.role === "calculated" &&
            isZeroOrEmpty;

        const isZeroViolation =
            !isHidden &&
            numeric === 0 &&
            bounds.min_allowed !== null &&
            bounds.min_allowed !== undefined &&
            bounds.min_allowed > 0;

        let status = "NORMAL";
        let severity = null;
        let reason = null;

        if (rule.is_virtual === true) {
            status = "VIRTUAL";
        } else if (isHidden || unfilledPhase7Calculated) {
            status = "INACTIVE";
            if (unfilledPhase7Calculated) {
                reason = "Phase 7 unit prices are not entered yet";
            }
        } else if (stepState.isNaN === true && (expectsNumeric || explicitNaNString)) {
            status = "NAN_ERROR";
            severity = "CRITICAL";
            reason = `Non-numeric or NaN value (${String(raw)})`;
        } else if (isZeroViolation) {
            status = "LOW";
            severity = "CRITICAL";
            reason = `Zero value below min_allowed (${bounds.min_allowed})`;
        } else if (stepState.isMissing === true) {
            status = "MISSING";
            severity = "WARNING";
            reason = "Value is empty or waiting for upstream input";
        } else if (numeric !== null) {
            if (bounds.min_allowed !== null && bounds.min_allowed !== undefined && numeric < bounds.min_allowed) {
                status = "LOW";
                severity = "CRITICAL";
                reason = `Below min_allowed (${bounds.min_allowed})`;
            } else if (bounds.max_allowed !== null && bounds.max_allowed !== undefined && numeric > bounds.max_allowed) {
                status = "HIGH";
                severity = "CRITICAL";
                reason = `Above max_allowed (${bounds.max_allowed})`;
            } else if (bounds.typical_min !== null && bounds.typical_min !== undefined && numeric < bounds.typical_min) {
                status = "LOW";
                severity = "WARNING";
                reason = `Below typical_min (${bounds.typical_min})`;
            } else if (bounds.typical_max !== null && bounds.typical_max !== undefined && numeric > bounds.typical_max) {
                status = "HIGH";
                severity = "WARNING";
                reason = `Above typical_max (${bounds.typical_max})`;
            }
        }

        const evaluated = {
            step_id: stepId,
            phase_id: rule.phase_id ?? null,
            step_name: rule.step_name ?? stepId,
            role: rule.role ?? null,
            unit: rule.unit ?? "",
            raw,
            numeric,
            value,
            isMissing: Boolean(stepState.isMissing),
            isNaN: Boolean(stepState.isNaN),
            isHidden,
            status,
            severity,
            reason
        };

        evaluatedSteps[stepId] = evaluated;

        if (status !== "NORMAL" && status !== "VIRTUAL" && status !== "INACTIVE") {
            anomalies.push(evaluated);
        }
    }

    anomalies.sort((a, b) => {
        const orderA = stepOrder.has(a.step_id) ? stepOrder.get(a.step_id) : Number.MAX_SAFE_INTEGER;
        const orderB = stepOrder.has(b.step_id) ? stepOrder.get(b.step_id) : Number.MAX_SAFE_INTEGER;
        return orderA - orderB;
    });

    return {
        evaluatedSteps,
        anomalies,
        runtime_errors: Array.isArray(snapshot?.runtime_errors) ? snapshot.runtime_errors : []
    };
}

/**
 * Builds a compact, token-efficient summary object for Turn 1 AI triage.
 * Splits real calculation anomalies (`NAN_ERROR`, `HIGH`, `LOW`, sorted `CRITICAL` first)
 * from active `MISSING` inputs, and excludes formulas, `NORMAL`, `VIRTUAL`, and `INACTIVE` steps.
 *
 * @param {object} rules
 * @param {{ evaluatedSteps: Record<string, object>, anomalies: Array<object>, runtime_errors?: Array<object> }} evaluatedResult
 * @returns {{
 *   topology_id: string|null,
 *   phases: Array<{ phase_id: string, title: string, step_count: number, anomaly_count: number, missing_count: number }>,
 *   anomalies: Array<{ step_id: string, phase_id: string|null, step_name: string, value: any, unit: string, status: string, severity: string|null }>,
 *   missing_inputs: Array<{ step_id: string, phase_id: string|null, step_name: string, role: string|null, unit: string }>,
 *   runtime_errors: Array<object>
 * }}
 */
export function buildCompactIndex(rules, evaluatedResult) {
    const phases = Array.isArray(rules?.phases) ? rules.phases : [];
    const flagged = Array.isArray(evaluatedResult?.anomalies) ? evaluatedResult.anomalies : [];
    const stepOrder = buildPhaseStepOrder(rules);

    const realAnomalies = flagged
        .filter((item) => REAL_ANOMALY_STATUSES.has(item.status))
        .slice()
        .sort((a, b) => {
            const sevA = SEVERITY_RANK[a.severity] ?? 99;
            const sevB = SEVERITY_RANK[b.severity] ?? 99;
            if (sevA !== sevB) return sevA - sevB;
            const orderA = stepOrder.has(a.step_id) ? stepOrder.get(a.step_id) : Number.MAX_SAFE_INTEGER;
            const orderB = stepOrder.has(b.step_id) ? stepOrder.get(b.step_id) : Number.MAX_SAFE_INTEGER;
            return orderA - orderB;
        });

    const missingInputs = flagged.filter(
        (item) => item.status === "MISSING" && !item.isHidden
    );

    const anomalyCountsByPhase = new Map();
    for (const anomaly of realAnomalies) {
        if (!anomaly.phase_id) continue;
        anomalyCountsByPhase.set(
            anomaly.phase_id,
            (anomalyCountsByPhase.get(anomaly.phase_id) || 0) + 1
        );
    }

    const missingCountsByPhase = new Map();
    for (const missing of missingInputs) {
        if (!missing.phase_id) continue;
        missingCountsByPhase.set(
            missing.phase_id,
            (missingCountsByPhase.get(missing.phase_id) || 0) + 1
        );
    }

    const compactPhases = phases.map((phase) => ({
        phase_id: phase.phase_id,
        title: phase.title,
        step_count: Array.isArray(phase.step_ids) ? phase.step_ids.length : 0,
        anomaly_count: anomalyCountsByPhase.get(phase.phase_id) || 0,
        missing_count: missingCountsByPhase.get(phase.phase_id) || 0
    }));

    const compactAnomalies = realAnomalies.map((item) => ({
        step_id: item.step_id,
        phase_id: item.phase_id,
        step_name: item.step_name,
        value: item.value,
        unit: item.unit,
        status: item.status,
        severity: item.severity
    }));

    const compactMissingInputs = missingInputs.map((item) => ({
        step_id: item.step_id,
        phase_id: item.phase_id,
        step_name: item.step_name,
        role: item.role,
        unit: item.unit
    }));

    return {
        topology_id: rules?.topology_id ?? null,
        phases: compactPhases,
        anomalies: compactAnomalies,
        missing_inputs: compactMissingInputs,
        runtime_errors: Array.isArray(evaluatedResult?.runtime_errors) ? evaluatedResult.runtime_errors : []
    };
}

/**
 * Merges a rule card with its evaluated live state for trace output.
 * @param {string} stepId
 * @param {object} rule
 * @param {object|undefined} evaluated
 * @param {number} depth
 * @returns {object}
 */
function buildTraceNode(stepId, rule, evaluated, depth) {
    return {
        step_id: stepId,
        phase_id: rule.phase_id ?? evaluated?.phase_id ?? null,
        step_name: rule.step_name ?? evaluated?.step_name ?? stepId,
        role: rule.role ?? evaluated?.role ?? null,
        is_virtual: Boolean(rule.is_virtual),
        unit: rule.unit ?? evaluated?.unit ?? "",
        formula_expression: rule.formula_expression ?? null,
        bounds: rule.bounds ?? null,
        upstream_step_ids: Array.isArray(rule.upstream_step_ids) ? [...rule.upstream_step_ids] : [],
        common_pitfalls: Array.isArray(rule.common_pitfalls) ? [...rule.common_pitfalls] : [],
        raw: evaluated ? evaluated.raw : null,
        numeric: evaluated ? evaluated.numeric : null,
        value: evaluated ? evaluated.value : null,
        status: evaluated ? evaluated.status : "MISSING",
        severity: evaluated ? evaluated.severity : "WARNING",
        reason: evaluated ? evaluated.reason : null,
        depth
    };
}

/**
 * Walks backward recursively from `targetStepId` along `upstream_step_ids` up to `maxDepth`,
 * collecting connected ancestor rule cards, live values/statuses, and likely root causes.
 *
 * @param {object} rules
 * @param {{ evaluatedSteps: Record<string, object> }} evaluatedResult
 * @param {string} targetStepId
 * @param {number} [maxDepth=6]
 * @returns {{
 *   targetStep: object|null,
 *   chain: Array<object>,
 *   likelyRootCauses: Array<object>
 * }}
 */
export function traceUpstream(rules, evaluatedResult, targetStepId, maxDepth = 16) {
    const ruleSteps = (rules?.steps && typeof rules.steps === "object") ? rules.steps : {};
    const evaluatedSteps = (evaluatedResult?.evaluatedSteps && typeof evaluatedResult.evaluatedSteps === "object")
        ? evaluatedResult.evaluatedSteps
        : {};

    if (!targetStepId || !Object.prototype.hasOwnProperty.call(ruleSteps, targetStepId)) {
        return {
            targetStep: null,
            chain: [],
            likelyRootCauses: []
        };
    }

    const depthLimit = (Number.isFinite(maxDepth) && maxDepth >= 0) ? Math.floor(maxDepth) : 16;
    const targetNode = buildTraceNode(targetStepId, ruleSteps[targetStepId], evaluatedSteps[targetStepId], 0);

    // BFS traversal backward through upstream_step_ids with visited set to avoid duplicates
    const visited = new Set([targetStepId]);
    const nodeById = new Map([[targetStepId, targetNode]]);
    const chain = [];
    const queue = [{ stepId: targetStepId, depth: 0 }];

    while (queue.length > 0) {
        const { stepId, depth } = queue.shift();
        if (depth >= depthLimit) continue;

        const rule = ruleSteps[stepId];
        const upstreams = Array.isArray(rule?.upstream_step_ids) ? rule.upstream_step_ids : [];

        for (const upstreamId of upstreams) {
            if (!Object.prototype.hasOwnProperty.call(ruleSteps, upstreamId)) continue;
            if (visited.has(upstreamId)) continue;

            visited.add(upstreamId);
            const node = buildTraceNode(
                upstreamId,
                ruleSteps[upstreamId],
                evaluatedSteps[upstreamId],
                depth + 1
            );
            nodeById.set(upstreamId, node);
            chain.push(node);
            queue.push({ stepId: upstreamId, depth: depth + 1 });
        }
    }

    // Identify anomalous nodes in the traced chain
    const anomalousInChain = chain.filter((node) => ANOMALY_STATUSES.has(node.status));
    let likelyRootCauses = [];

    if (anomalousInChain.length > 0) {
        // Earliest (deepest upstream) anomalous steps whose own traced upstream dependencies are not anomalous
        likelyRootCauses = anomalousInChain.filter((node) => {
            const tracedUpstreams = node.upstream_step_ids
                .map((upId) => nodeById.get(upId))
                .filter(Boolean);
            return !tracedUpstreams.some((upNode) => ANOMALY_STATUSES.has(upNode.status));
        });

        // Sort deepest upstream first, prioritizing role === "input"
        likelyRootCauses.sort((a, b) => {
            if (b.depth !== a.depth) return b.depth - a.depth;
            if (a.role === "input" && b.role !== "input") return -1;
            if (b.role === "input" && a.role !== "input") return 1;
            return 0;
        });
    } else {
        // All ancestors are NORMAL/VIRTUAL: find the closest controlling user inputs
        // (direct upstream inputs first, or nearest inputs behind calculated intermediates)
        const inputVisit = new Set([targetStepId]);
        const inputQueue = [...targetNode.upstream_step_ids];
        const controllingInputs = [];

        while (inputQueue.length > 0) {
            const upId = inputQueue.shift();
            if (inputVisit.has(upId)) continue;
            inputVisit.add(upId);

            const node = nodeById.get(upId);
            if (!node) continue;

            if (node.role === "input") {
                controllingInputs.push(node);
            } else {
                for (const nextUpId of node.upstream_step_ids) {
                    if (!inputVisit.has(nextUpId)) {
                        inputQueue.push(nextUpId);
                    }
                }
            }
        }

        controllingInputs.sort((a, b) => a.depth - b.depth);
        likelyRootCauses = controllingInputs;

        // If target itself is an input with no upstream inputs, return targetNode
        if (likelyRootCauses.length === 0 && targetNode.role === "input") {
            likelyRootCauses = [targetNode];
        }
    }

    return {
        targetStep: targetNode,
        chain,
        likelyRootCauses
    };
}
