# WebGPU Transformer Design Copilot

An offline-capable, privacy-first **Engineering Design Assistant** embedded directly into multi-phase industrial transformer calculation web apps.

## Problem Statement
Industrial transformer design spans **4–5 tightly coupled phases and 50–80+ sequential steps** (Core Design → Winding Geometry → Clearances → Losses → Costing). While web calculators automate the arithmetic, engineers still face three bottlenecks:
1. **Unexplained Output Spikes:** When final copper weight or cost comes out high, tracing which early input caused the cascade across phases is tedious.
2. **Optimization Trade-offs:** Difficulty identifying which upstream parameter to adjust to reduce losses or dimensions without violating flux/thermal limits.
3. **Silent Input Errors:** Unit mismatches or out-of-range constants trigger `NaN` cascades or unrealistic geometry without explanation.

## Solution Architecture
Instead of sending proprietary workshop formulas to cloud APIs or requiring users to install local Python/Ollama servers, this system uses a **Neuro-Symbolic In-Browser Architecture**:
* **Symbolic Layer (Deterministic Rule Graph):** Extracts formulas, engineering min/max bounds, and cross-phase dependencies into structured JSON schemas to flag anomalies deterministically.
* **Live State Telemetry:** Captures active DOM input/output states and runtime errors without brittle screenshots.
* **Neural Layer (WebLLM + WebGPU):** Runs a quantized 3B–4B Small Language Model directly inside the browser tab via a background Web Worker using `@mlc-ai/web-llm`—ensuring **100% data privacy, zero server cost, and offline execution**.

## Project Structure
* `calculators/dry-type-2-limb/` — Multi-phase calculation engine and UI for the Dry-Type 2-Limb Split-Bobbin Transformer.
* `README.md` — System architecture, problem statement, and Agile sprint roadmap.

> **Upcoming Modules (Sprint 2 & 3):** `rules/` (Phase/Step JSON rule cards & dependency DAGs) and `ai-engine/` (DOM state collector & `@mlc-ai/web-llm` WebGPU worker).

## Agile Sprint Roadmap
- [x] **Sprint 1:** Core multi-phase calculation engine for Dry-Type 2-Limb Split-Bobbin Transformer & repository architecture.
- [x] **Sprint 2:** Extract Phase/Step formulas into JSON dependency schemas and build deterministic bound-flagging engine.
- [x] **Sprint 3:** Integrate WebLLM (`@mlc-ai/web-llm`) WebGPU background worker with two-stage clarification and input highlighting.
- [ ] **Sprint 4:** Onboard 2 additional transformer topologies under the shared JSON + WebGPU copilot engine.
