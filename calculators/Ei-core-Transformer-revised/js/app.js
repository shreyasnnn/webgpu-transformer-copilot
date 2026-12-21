// Independent constants for EI Core Calculator
const baseConstants = [
    "vSecInput", "iSecInput", "freq", "fluxB", "vPri", "efficiency",
    "priAreaActual", "topClearance", "bottomClearance", "spaceFactor", "eiStackingFactor",
    "actualTwInput", "actualStackHeightInput", "currentDensity",
    "priSwgSelect", "priBareDiaActual", "priAreaActual", "topClearance", "bottomClearance",
    "priInsDiaInput", "actualPriTplInput", "paperThick", "bobbinThick", "tolerance",
    "secSwgSelect", "secInsDiaInput", "actualSecTplInput", "windowWidth", "yokeWidth",
    "steelDensity", "insulationGap", "mechanicalClearance",
    "coreAssemblyStackingFactor", "ironWeightPerInchOutput",
    "phase1LaminationSelect", "phase1BobbinSelect", "bufferFactor",
    "conductorMaterialSelect",
    "priWireTypeRound", "priWireTypeFlat", "priFlatBreadth", "priFlatHeight", "priFlatParallel",
    "secWireTypeRound", "secWireTypeFlat", "secFlatBreadth", "secFlatHeight", "secFlatParallel"
];

// Populate Phase 1 Lamination Dropdown
function populatePhase1LaminationDropdown() {
    const lamSelect = document.getElementById("phase1LaminationSelect");
    if (!lamSelect) return;

    lamSelect.innerHTML = '<option value="">-- Select Lamination --</option>';

    laminationTable.forEach(item => {
        let opt = document.createElement("option");
        opt.value = item.type;
        opt.textContent = `Type ${item.type} (TW: ${item.tongueWidth} cm)`;
        lamSelect.appendChild(opt);
    });
}

function populatePhase1BobbinDropdown(laminationType) {
    const bobbinSelect = document.getElementById("phase1BobbinSelect");
    if (!bobbinSelect) return;

    bobbinSelect.innerHTML = '<option value="">-- Select Bobbin --</option>';
    if (!laminationType) return;

    let bobbins = getBobbinsByType(laminationType);
    bobbins.forEach(item => {
        let opt = document.createElement("option");
        opt.value = item.size;
        opt.textContent = `${item.size} inch`;
        bobbinSelect.appendChild(opt);
    });
}

// Populate SWG Dropdowns dynamically
function populateSwgDropdowns() {
    const priSelect = document.getElementById("priSwgSelect");
    const secSelect = document.getElementById("secSwgSelect");
    if (!priSelect || !secSelect) return;

    priSelect.innerHTML = "";
    secSelect.innerHTML = "";

    // Add custom option first
    let optCustomPri = document.createElement("option");
    optCustomPri.value = "custom";
    optCustomPri.textContent = "Custom / Manual";
    priSelect.appendChild(optCustomPri);

    let optCustomSec = document.createElement("option");
    optCustomSec.value = "custom";
    optCustomSec.textContent = "Custom / Manual";
    secSelect.appendChild(optCustomSec);

    for (let i = 8; i <= 50; i++) {
        let optPri = document.createElement("option");
        optPri.value = i;
        optPri.textContent = `${i} SWG`;
        priSelect.appendChild(optPri);

        let optSec = document.createElement("option");
        optSec.value = i;
        optSec.textContent = `${i} SWG`;
        secSelect.appendChild(optSec);
    }
}

// Call population before event listeners
populatePhase1LaminationDropdown();
populateSwgDropdowns();

const p1LamSelect = document.getElementById("phase1LaminationSelect");
if (p1LamSelect) {
    p1LamSelect.addEventListener("change", function () {
        populatePhase1BobbinDropdown(this.value);
    });
}

const allInputs = Array.from(document.querySelectorAll("input, select"));

allInputs.forEach(input => {
    input.addEventListener("input", (e) => {
        if (e.isTrusted) {
            if (input.value.trim() === "" || input.value === "custom") {
                delete input.dataset.edited;
            } else {
                input.dataset.edited = "1";
            }

            // THE CASCADE RESET: Clear downstream dynamic fields
            let currentIndex = allInputs.indexOf(input);
            for (let i = currentIndex + 1; i < allInputs.length; i++) {
                let downstreamInput = allInputs[i];
                if (!baseConstants.includes(downstreamInput.id)) {
                    delete downstreamInput.dataset.edited;
                }
            }
        }
        calculate();
        save();
    });
    // For select element change events, also trigger calculate
    if (input.tagName === "SELECT") {
        input.addEventListener("change", () => {
            input.dataset.edited = "1";
            if (input.value === "custom") {
                delete input.dataset.edited;
            }
            calculate();
            save();
        });
    }
});

function g(id) {
    let el = document.getElementById(id);
    if (!el) return null;
    let valStr = (el.tagName === "INPUT" || el.tagName === "SELECT") ? el.value : el.innerText;
    if (valStr === undefined || valStr === null || valStr.trim() === "" || valStr.trim() === "--" || valStr === "custom") {
        return null;
    }
    let parsed = parseFloat(valStr);
    return isNaN(parsed) ? null : parsed;
}

function auto(id, val) {
    let e = document.getElementById(id);
    if (e && !e.dataset.edited && document.activeElement !== e) {
        e.value = (val !== null && val !== undefined && !isNaN(val)) ? val : "";
    }
}

function getStripSuggestions(area) {
    if (area == null || area <= 0) return "Waiting...";
    let roundedArea = Math.round(area);
    if (roundedArea === 0) return "Area too small";
    let suggestions = [];
    for (let i = 1; i <= Math.sqrt(roundedArea); i++) {
        if (roundedArea % i === 0) {
            let j = roundedArea / i;
            let breadth = Math.max(i, j);
            let height = Math.min(i, j);
            suggestions.push(`${breadth} × ${height} mm`);
        }
    }
    return suggestions.length > 0 ? suggestions.join(" | ") : "No exact integer combinations";
}

function calculate() {
    // --- MATERIAL SELECTION & PRICE INIT ---
    let matEl = document.getElementById("conductorMaterialSelect");
    let material = matEl ? matEl.value : "copper";
    let conductorDensity = (material === "aluminium") ? 2.703e-3 : 8.89e-3;
    let materialName = (material === "aluminium") ? "Aluminium" : "Copper";

    // --- NEW PHASE 1: WORKSHOP PROCEDURE ---
    let vSec = g("vSecInput");
    let iSec = g("iSecInput");
    let vaRating = (vSec !== null && iSec !== null) ? (vSec * iSec) : null;
    auto("vaRatingOutput", vaRating !== null ? parseFloat(vaRating.toFixed(2)) : null);
    let calcVaEl = document.getElementById("calcVaRating");
    if (calcVaEl) calcVaEl.innerHTML = (vaRating !== null) ? `${vSec} × ${iSec} = ${vaRating.toFixed(2)} VA` : "";

    let p1LamEl = document.getElementById("phase1LaminationSelect");
    let p1LamType = (p1LamEl && p1LamEl.value !== "") ? p1LamEl.value : null;
    let p1LaminationData = p1LamType ? getLaminationData(p1LamType) : null;
    let p1TongueWidth = p1LaminationData ? p1LaminationData.tongueWidth : null;
    auto("p1TongueWidth", p1TongueWidth);

    let p1BobbinSize = g("phase1BobbinSelect"); // in inches
    let p1StackHeight = (p1BobbinSize !== null) ? (p1BobbinSize * 25.4) : null; // in mm
    auto("p1StackHeightOutput", p1StackHeight !== null ? parseFloat(p1StackHeight.toFixed(2)) : null);
    let calcStackEl = document.getElementById("calcStackHeight");
    if (calcStackEl) calcStackEl.innerHTML = (p1StackHeight !== null) ? `${p1BobbinSize} inch × 25.4 = ${p1StackHeight.toFixed(2)} mm` : "";

    // BRIDGE DATA TO DOWNSTREAM
    let bridgedTw = (p1TongueWidth !== null) ? p1TongueWidth : null;
    let bridgedStackCm = (p1StackHeight !== null) ? (p1StackHeight / 10) : null;

    let actualTwEl = document.getElementById("actualTwInput");
    if (actualTwEl && bridgedTw !== null) {
        actualTwEl.value = bridgedTw;
        actualTwEl.dataset.edited = "1";
    }

    let actualStackEl = document.getElementById("actualStackHeightInput");
    if (actualStackEl && bridgedStackCm !== null) {
        actualStackEl.value = bridgedStackCm;
        actualStackEl.dataset.edited = "1";
    }

    // --- PHASE 2: CORE & WINDING CALCULATIONS ---
    // Step 6: Core Area
    let coreArea = (bridgedTw !== null && bridgedStackCm !== null) ? (bridgedTw * bridgedStackCm) : null;
    auto("coreAreaOutput", coreArea !== null ? parseFloat(coreArea.toFixed(2)) : null);
    let coreAreaOut = g("coreAreaOutput");
    document.getElementById("calc1").innerHTML = (coreArea !== null) ? `${bridgedTw} × ${bridgedStackCm.toFixed(2)} = ${coreArea.toFixed(2)} cm²` : "";

    // Step 7: Turns Per Volt (TPV)
    let f = g("freq");
    let b = g("fluxB");
    let tpv = (f !== null && coreAreaOut !== null && b !== null && coreAreaOut > 0) ? (1 / (4.44e-4 * f * coreAreaOut * b)) : null;
    auto("tpvOutput", tpv !== null ? parseFloat(tpv.toFixed(2)) : null);
    let tpvOut = g("tpvOutput");
    document.getElementById("calc2").innerHTML = (tpv !== null) ? `1 / (4.44e-4 × ${f} × ${coreAreaOut} × ${b}) = ${tpv.toFixed(2)}` : "";

    // Step 8: Primary Current
    let vPri = g("vPri");
    let iPri = (vaRating !== null && vPri !== null && vPri > 0) ? (vaRating / vPri) : null;
    auto("iPriOutput", iPri !== null ? parseFloat(iPri.toFixed(3)) : null);
    let iPriOut = g("iPriOutput");
    document.getElementById("calc3").innerHTML = (vaRating !== null && vPri !== null) ? `${vaRating.toFixed(2)} ÷ ${vPri} = ${iPri !== null ? iPri.toFixed(3) : 0} A` : "";

    // Step 9: Primary Winding Turns
    let priTurns = (tpvOut !== null && vPri !== null) ? Math.round(tpvOut * vPri) : null;
    auto("priTurnsOutput", priTurns);
    let priTurnsOut = g("priTurnsOutput");
    document.getElementById("calc4").innerHTML = (priTurnsOut !== null) ? `${tpvOut} × ${vPri} = ${priTurnsOut} Turns` : "";

    // Step 10: Secondary Turns
    let bf = g("bufferFactor");
    let secTurns = (tpvOut !== null && vSec !== null && bf !== null) ? Math.round(tpvOut * vSec * bf) : null;
    auto("secTurnsOutput", secTurns);
    let secTurnsOut = g("secTurnsOutput");
    let calc6El = document.getElementById("calc6");
    if (calc6El) calc6El.innerHTML = (secTurnsOut !== null) ? `${tpvOut.toFixed(2)} × ${vSec} × ${bf} = ${secTurnsOut} Turns` : "";

    // --- Wire Gauge (SWG) Suggestions & Auto-Population (Run Early for Reactivity) ---
    // Primary SWG
    let suggestedPriSwg = (iPriOut !== null) ? getSWGForCurrent(iPriOut) : null;
    if (suggestedPriSwg !== null) {
        let suggestBadge = document.getElementById("priSwgSuggest");
        let sugData = getSWGData(suggestedPriSwg);
        if (suggestBadge && sugData) {
            suggestBadge.innerText = `${suggestedPriSwg} SWG (Max Capacity: ${sugData.current} A)`;
        }
        let swgSelectEl = document.getElementById("priSwgSelect");
        if (swgSelectEl && !swgSelectEl.dataset.edited) {
            swgSelectEl.value = suggestedPriSwg.toString();
        }
    }

    let selectedPriSwg = g("priSwgSelect");
    let priSwgData = selectedPriSwg !== null ? getSWGData(selectedPriSwg) : null;
    let priBareDiaActEl = document.getElementById("priBareDiaActual");
    let priAreaActEl = document.getElementById("priAreaActual");
    let priInsDiaEl = document.getElementById("priInsDiaInput");

    if (priSwgData) {
        if (priBareDiaActEl && !priBareDiaActEl.dataset.edited) priBareDiaActEl.value = priSwgData.bareDia;
        if (priAreaActEl && !priAreaActEl.dataset.edited) priAreaActEl.value = priSwgData.area;
        if (priInsDiaEl && !priInsDiaEl.dataset.edited) priInsDiaEl.value = priSwgData.insulatedDia;
    }

    let priBareDiaActual = g("priBareDiaActual");
    let priAreaActual = g("priAreaActual");
    let priInsDia = g("priInsDiaInput");

    // Secondary SWG
    let suggestedSecSwg = (iSec !== null) ? getSWGForCurrent(iSec) : null;
    if (suggestedSecSwg !== null) {
        let suggestBadge = document.getElementById("secSwgSuggest");
        let sugData = getSWGData(suggestedSecSwg);
        if (suggestBadge && sugData) {
            suggestBadge.innerText = `${suggestedSecSwg} SWG (Max Capacity: ${sugData.current} A)`;
        }
        let swgSelectEl = document.getElementById("secSwgSelect");
        if (swgSelectEl && !swgSelectEl.dataset.edited) {
            swgSelectEl.value = suggestedSecSwg.toString();
        }
    }

    let selectedSecSwg = g("secSwgSelect");
    let secSwgData = selectedSecSwg !== null ? getSWGData(selectedSecSwg) : null;
    let secInsDiaEl = document.getElementById("secInsDiaInput");
    let secBareDiaActEl = document.getElementById("secBareDiaActual");
    let secAreaActEl = document.getElementById("secAreaActual");

    if (secSwgData) {
        if (secInsDiaEl && !secInsDiaEl.dataset.edited) secInsDiaEl.value = secSwgData.insulatedDia;
        if (secBareDiaActEl && !secBareDiaActEl.dataset.edited) secBareDiaActEl.value = secSwgData.bareDia;
        if (secAreaActEl && !secAreaActEl.dataset.edited) secAreaActEl.value = secSwgData.area;
    }

    let secInsDia = g("secInsDiaInput");
    let secBareDiaActual = g("secBareDiaActual");
    let secAreaActual = g("secAreaActual");

    // --- INTEGRATING PHASE 1 SELECTIONS TO DOWNSTREAM PHASES ---
    let selectedLamination = p1LaminationData;
    let actTw = bridgedTw; // in cm
    let actStackHeight = bridgedStackCm; // in cm

    let topClr = g("topClearance");
    let bottomClr = g("bottomClearance");
    let centerLimb = selectedLamination ? (selectedLamination.windowHeight * 10) : ((actStackHeight !== null && topClr !== null && bottomClr !== null) ? ((actStackHeight * 10) + topClr + bottomClr) : null);
    let centerLimbOut = centerLimb;

    // --- PHASE 3: PRIMARY WINDING DESIGN ---
    // Step 11: Primary Conductor Area
    let cDens = g("currentDensity");
    let priArea = (iPriOut !== null && cDens !== null) ? (iPriOut / cDens) : null;
    auto("priAreaOutput", priArea !== null ? parseFloat(priArea.toFixed(3)) : null);
    let priAreaOut = g("priAreaOutput");
    document.getElementById("calc11").innerHTML = (iPriOut !== null && cDens !== null) ? `${iPriOut.toFixed(3)} ÷ ${cDens.toFixed(2)} = ${priAreaOut !== null ? priAreaOut.toFixed(3) : 0} mm²` : "";

    // Step 12: Primary Wire Diameter
    let priBareDia = (priAreaOut !== null) ? Math.sqrt((4 * priAreaOut) / Math.PI) : null;
    auto("priBareDiaOutput", priBareDia !== null ? parseFloat(priBareDia.toFixed(3)) : null);
    let priBareDiaOut = g("priBareDiaOutput");
    document.getElementById("calc12").innerHTML = (priAreaOut !== null) ? `√((4 × ${priAreaOut.toFixed(3)}) ÷ π) = ${priBareDiaOut !== null ? priBareDiaOut.toFixed(3) : 0} mm` : "";

    // Step 13: Primary SWG Selection
    let calcAreaPri = (priBareDiaActual !== null) ? ((Math.PI * Math.pow(priBareDiaActual, 2)) / 4) : null;
    let actualPriAreaEl = document.getElementById("priAreaActual");
    if (actualPriAreaEl && !actualPriAreaEl.dataset.edited && calcAreaPri !== null) {
        actualPriAreaEl.value = parseFloat(calcAreaPri.toFixed(3));
    }
    priAreaActual = g("priAreaActual");

    document.getElementById("calc13").innerHTML = (selectedPriSwg !== null && priSwgData) ? `Selected SWG ${selectedPriSwg} | Bare Dia = ${priBareDiaActual} mm | Area = ${priAreaActual} mm²` : "";
    let calc13bEl = document.getElementById("calc13b");
    if (calc13bEl) calc13bEl.innerHTML = (priBareDiaActual !== null) ? `(π × ${priBareDiaActual}²) / 4 = ${calcAreaPri !== null ? calcAreaPri.toFixed(3) : 0} mm²` : "";

    // Flat Wire UI Logic (Primary)
    let priWireType = "round";
    let priFlatBreadth = null;
    let priFlatHeight = null;
    let priFlatArea = null;
    let priFlatParallel = 1;
    let priEffectiveHeight = null;
    let priEffectiveArea = null;
    
    let priSwgNum = parseInt(selectedPriSwg);
    let priFlatSection = document.getElementById("priFlatWireSection");
    let priFlatInputs = document.getElementById("priFlatWireInputs");
    let priFlatSuggestions = document.getElementById("priFlatWireSuggestions");
    
    if (priFlatSection && priFlatInputs) {
        if (!isNaN(priSwgNum) && priSwgNum <= 13) {
            priFlatSection.style.display = "block";
            if (priFlatSuggestions) priFlatSuggestions.innerText = getStripSuggestions(priAreaOut);
            
            let priTypeFlatRadio = document.getElementById("priWireTypeFlat");
            if (priTypeFlatRadio && priTypeFlatRadio.checked) {
                priWireType = "flat";
            }
            
            priFlatInputs.style.display = (priWireType === "flat") ? "block" : "none";
            
            if (priWireType === "flat") {
                priFlatBreadth = g("priFlatBreadth");
                priFlatHeight = g("priFlatHeight");
                let pfP = g("priFlatParallel");
                priFlatParallel = (pfP !== null && pfP >= 1) ? pfP : 1;

                if (priFlatBreadth !== null && priFlatHeight !== null) {
                    priFlatArea = priFlatBreadth * priFlatHeight;
                    priEffectiveHeight = priFlatHeight * priFlatParallel;
                    priEffectiveArea = priFlatBreadth * priEffectiveHeight;
                }
                
                let calcAreaEl = document.getElementById("calcPriFlatArea");
                if (calcAreaEl) {
                    if (priFlatArea !== null) {
                        let html = `Entered Area = ${priFlatBreadth} × ${priFlatHeight} = ${priFlatArea.toFixed(2)} mm²<br>` +
                                   `Effective Height = ${priFlatHeight} × ${priFlatParallel} = ${priEffectiveHeight.toFixed(2)} mm<br>` +
                                   `Effective Area = ${priFlatBreadth} × ${priEffectiveHeight.toFixed(2)} = ${priEffectiveArea.toFixed(2)} mm²`;
                        if (priFlatBreadth < priFlatHeight) {
                            html += `<br><span style="color:#d32f2f; font-weight:bold;">Validation: Breadth should be &ge; Height</span>`;
                        }
                        calcAreaEl.innerHTML = html;
                    } else {
                        calcAreaEl.innerHTML = "";
                    }
                }
                
                let warningEl = document.getElementById("priFlatAreaWarning");
                if (warningEl) {
                    warningEl.style.display = (priEffectiveArea !== null && priAreaOut !== null && Math.abs(priEffectiveArea - priAreaOut) > 0.05) ? "block" : "none";
                }
            }
        } else {
            priFlatSection.style.display = "none";
            let priTypeRoundRadio = document.getElementById("priWireTypeRound");
            if (priTypeRoundRadio) priTypeRoundRadio.checked = true;
        }
    }

    // Step 14: Primary Turns Per Layer
    let b1 = g("b1Clearance") || 0;
    let b2 = g("b2Clearance") || 0;
    let bobbinFlange = selectedLamination ? selectedLamination.limbWidth : 2.0;

    let limbLength = (centerLimb !== null) ? (centerLimb - (2 * bobbinFlange) - b1 - b2 - 1) : null;
    let calc14aEl = document.getElementById("calc14a");
    if (calc14aEl) calc14aEl.innerHTML = (centerLimb !== null) ? `${centerLimb} - (2 × ${bobbinFlange}) - ${b1} - ${b2} - 1 = ${limbLength.toFixed(1)} mm` : "";

    let tplPriTheoretical = null;
    if (limbLength !== null) {
        if (priWireType === "flat") {
            if (priFlatBreadth !== null && priFlatBreadth > 0) {
                tplPriTheoretical = limbLength / priFlatBreadth;
            }
        } else {
            if (priInsDia !== null && priInsDia > 0) {
                tplPriTheoretical = limbLength / priInsDia;
            }
        }
    }

    auto("priTplOutput", tplPriTheoretical !== null ? parseFloat(tplPriTheoretical.toFixed(2)) : null);
    let priTplOut = g("priTplOutput");

    let actualPriTplEl = document.getElementById("actualPriTplInput");
    if (actualPriTplEl && !actualPriTplEl.dataset.edited && tplPriTheoretical !== null) {
        let pracTpl = Math.floor(tplPriTheoretical);
        actualPriTplEl.value = pracTpl > 0 ? pracTpl : 1;
    }
    let tplPriActual = g("actualPriTplInput");
    document.getElementById("calc14").innerHTML = (tplPriTheoretical !== null) ? `Available Limb Length (${limbLength.toFixed(1)} mm) ÷ ${priWireType === 'flat' ? 'Breadth (' + priFlatBreadth + ' mm)' : 'd_ins (' + priInsDia + ' mm)'} = ${tplPriTheoretical.toFixed(2)} Turns` : "";

    // Step 15: Primary Number of Layers
    let priLayers = (priTurnsOut !== null && tplPriActual !== null && tplPriActual > 0) ? Math.ceil(priTurnsOut / tplPriActual) : null;
    auto("priLayersOutput", priLayers);
    let priLayersOut = g("priLayersOutput");
    document.getElementById("calc15").innerHTML = (priTurnsOut !== null && tplPriActual !== null) ? `${priTurnsOut} ÷ ${tplPriActual} = ${priLayersOut} Layers` : "";

    // Step 16: Primary Radial Thickness
    let paperThick = g("paperThick") !== null ? g("paperThick") : 0.05;
    let priRadial = null;
    if (priLayersOut !== null && paperThick !== null) {
        if (priWireType === "flat" && priEffectiveHeight !== null) {
            priRadial = (priEffectiveHeight * priLayersOut) + (4 * paperThick);
        } else if (priWireType === "round" && priInsDia !== null) {
            priRadial = (priInsDia * priLayersOut) + (4 * paperThick);
        }
    }
    auto("priRadialOutput", priRadial !== null ? parseFloat(priRadial.toFixed(2)) : null);
    let priRadialOut = g("priRadialOutput");
    document.getElementById("calc16").innerHTML = (priRadial !== null) ? `(${priWireType === 'flat' ? priEffectiveHeight : priInsDia} × ${priLayersOut}) + (4 × ${paperThick}) = ${priRadialOut} mm` : "";

    // Step 17: Primary Coil Dimensions
    let bobThick = g("bobbinThick");
    let tongueW = (actTw !== null) ? (actTw * 10) : null;
    let stackH = (actStackHeight !== null) ? (actStackHeight * 10) : null;

    let coreInnerW = (tongueW !== null && bobThick !== null) ? (tongueW + (2 * bobThick)) : null;
    let coreInnerL = (stackH !== null && bobThick !== null) ? (stackH + (2 * bobThick)) : null;
    auto("coreInnerWidthOutput", coreInnerW !== null ? parseFloat(coreInnerW.toFixed(1)) : null);
    auto("coreInnerLengthOutput", coreInnerL !== null ? parseFloat(coreInnerL.toFixed(1)) : null);
    let coreInnerWOut = g("coreInnerWidthOutput");
    let coreInnerLOut = g("coreInnerLengthOutput");

    let priOuterW = (coreInnerWOut !== null && priRadialOut !== null) ? (coreInnerWOut + (2 * priRadialOut)) : null;
    let priOuterL = (coreInnerLOut !== null && priRadialOut !== null) ? (coreInnerLOut + (2 * priRadialOut)) : null;
    auto("priOuterWidthOutput", priOuterW !== null ? parseFloat(priOuterW.toFixed(1)) : null);
    auto("priOuterLengthOutput", priOuterL !== null ? parseFloat(priOuterL.toFixed(1)) : null);
    let priOuterWOut = g("priOuterWidthOutput");
    let priOuterLOut = g("priOuterLengthOutput");

    document.getElementById("calc17").innerHTML = (coreInnerWOut !== null && priOuterWOut !== null) ? `Inner W: ${coreInnerWOut} mm, L: ${coreInnerLOut} mm | Outer W: ${priOuterWOut} mm, L: ${priOuterLOut} mm` : "";

    // Step 18: Primary Mean Length Per Turn (LMT)
    let priLmt = (coreInnerWOut !== null && priOuterWOut !== null && coreInnerLOut !== null && priOuterLOut !== null) ?
        ((coreInnerWOut + priOuterWOut + coreInnerLOut + priOuterLOut) / 1000) : null;
    auto("priLmtOutput", priLmt !== null ? parseFloat(priLmt.toFixed(3)) : null);
    let priLmtOut = g("priLmtOutput");
    document.getElementById("calc18").innerHTML = (coreInnerWOut !== null) ? `(${coreInnerWOut} + ${priOuterWOut} + ${coreInnerLOut} + ${priOuterLOut}) ÷ 1000 = ${priLmtOut} m` : "";

    // Step 19: Primary Wire Length
    let tol = g("tolerance");
    let priLength = (priLmtOut !== null && priTurnsOut !== null && tol !== null) ? (priLmtOut * priTurnsOut * tol) : null;
    auto("priLengthOutput", priLength !== null ? parseFloat(priLength.toFixed(1)) : null);
    let priLengthOut = g("priLengthOutput");
    document.getElementById("calc19").innerHTML = (priLmtOut !== null) ? `${priLmtOut} × ${priTurnsOut} × ${tol} = ${priLengthOut} m` : "";

    // Step 20: Primary Conductor Weight
    let priWt = (priLengthOut !== null && priAreaActual !== null) ? (priLengthOut * priAreaActual * conductorDensity) : null;
    auto("priWeightOutput", priWt !== null ? parseFloat(priWt.toFixed(2)) : null);
    let priWtOut = g("priWeightOutput");
    document.getElementById("calc20").innerHTML = (priLengthOut !== null && priAreaActual !== null) ? `${priLengthOut} × ${priAreaActual} × ${conductorDensity} = ${priWtOut !== null ? priWtOut.toFixed(3) : 0} kg` : "";

    // --- PHASE 4: SECONDARY WINDING DESIGN ---
    // Step 21: Secondary Conductor Area
    let secArea = (iSec !== null && cDens !== null) ? (iSec / cDens) : null;
    auto("secAreaOutput", secArea !== null ? parseFloat(secArea.toFixed(3)) : null);
    let secAreaOut = g("secAreaOutput");
    document.getElementById("calc21").innerHTML = (iSec !== null && cDens !== null) ? `${iSec} ÷ ${cDens.toFixed(2)} = ${secAreaOut} mm²` : "";

    // Step 22: Secondary Bare Diameter
    let secBareDia = (secAreaOut !== null) ? Math.sqrt((4 * secAreaOut) / Math.PI) : null;
    auto("secBareDiaOutput", secBareDia !== null ? parseFloat(secBareDia.toFixed(3)) : null);
    let secBareDiaOut = g("secBareDiaOutput");
    document.getElementById("calc22").innerHTML = (secAreaOut !== null) ? `√((4 × ${secAreaOut.toFixed(3)}) ÷ π) = ${secBareDiaOut} mm` : "";

    // Step 23: Secondary SWG Selection
    secBareDiaActual = secSwgData ? secSwgData.bareDia : null;
    let calcAreaSec = (secBareDiaActual !== null) ? ((Math.PI * Math.pow(secBareDiaActual, 2)) / 4) : null;
    let actualSecAreaEl = document.getElementById("secAreaActual");
    if (actualSecAreaEl && !actualSecAreaEl.dataset.edited && calcAreaSec !== null) {
        actualSecAreaEl.value = parseFloat(calcAreaSec.toFixed(3));
    }
    secAreaActual = g("secAreaActual");

    document.getElementById("calc23").innerHTML = (selectedSecSwg !== null && secSwgData) ? `Selected SWG ${selectedSecSwg} | Bare Dia = ${secSwgData.bareDia} mm | Area = ${secAreaActual} mm²` : "";
    let calc23bEl = document.getElementById("calc23b");
    if (calc23bEl) calc23bEl.innerHTML = (secBareDiaActual !== null) ? `(π × ${secBareDiaActual}²) / 4 = ${calcAreaSec !== null ? calcAreaSec.toFixed(3) : 0} mm²` : "";

    // Flat Wire UI Logic (Secondary)
    let secWireType = "round";
    let secFlatBreadth = null;
    let secFlatHeight = null;
    let secFlatArea = null;
    let secFlatParallel = 1;
    let secEffectiveHeight = null;
    let secEffectiveArea = null;
    
    let secSwgNum = parseInt(selectedSecSwg);
    let secFlatSection = document.getElementById("secFlatWireSection");
    let secFlatInputs = document.getElementById("secFlatWireInputs");
    let secFlatSuggestions = document.getElementById("secFlatWireSuggestions");
    
    if (secFlatSection && secFlatInputs) {
        if (!isNaN(secSwgNum) && secSwgNum <= 13) {
            secFlatSection.style.display = "block";
            if (secFlatSuggestions) secFlatSuggestions.innerText = getStripSuggestions(secAreaOut);
            
            let secTypeFlatRadio = document.getElementById("secWireTypeFlat");
            if (secTypeFlatRadio && secTypeFlatRadio.checked) {
                secWireType = "flat";
            }
            
            secFlatInputs.style.display = (secWireType === "flat") ? "block" : "none";
            
            if (secWireType === "flat") {
                secFlatBreadth = g("secFlatBreadth");
                secFlatHeight = g("secFlatHeight");
                let sfP = g("secFlatParallel");
                secFlatParallel = (sfP !== null && sfP >= 1) ? sfP : 1;

                if (secFlatBreadth !== null && secFlatHeight !== null) {
                    secFlatArea = secFlatBreadth * secFlatHeight;
                    secEffectiveHeight = secFlatHeight * secFlatParallel;
                    secEffectiveArea = secFlatBreadth * secEffectiveHeight;
                }
                
                let calcAreaEl = document.getElementById("calcSecFlatArea");
                if (calcAreaEl) {
                    if (secFlatArea !== null) {
                        let html = `Entered Area = ${secFlatBreadth} × ${secFlatHeight} = ${secFlatArea.toFixed(2)} mm²<br>` +
                                   `Effective Height = ${secFlatHeight} × ${secFlatParallel} = ${secEffectiveHeight.toFixed(2)} mm<br>` +
                                   `Effective Area = ${secFlatBreadth} × ${secEffectiveHeight.toFixed(2)} = ${secEffectiveArea.toFixed(2)} mm²`;
                        if (secFlatBreadth < secFlatHeight) {
                            html += `<br><span style="color:#d32f2f; font-weight:bold;">Validation: Breadth should be &ge; Height</span>`;
                        }
                        calcAreaEl.innerHTML = html;
                    } else {
                        calcAreaEl.innerHTML = "";
                    }
                }
                
                let warningEl = document.getElementById("secFlatAreaWarning");
                if (warningEl) {
                    warningEl.style.display = (secEffectiveArea !== null && secAreaOut !== null && Math.abs(secEffectiveArea - secAreaOut) > 0.05) ? "block" : "none";
                }
            }
        } else {
            secFlatSection.style.display = "none";
            let secTypeRoundRadio = document.getElementById("secWireTypeRound");
            if (secTypeRoundRadio) secTypeRoundRadio.checked = true;
        }
    }

    // Step 24: Secondary Turns Per Layer
    let calc24aEl = document.getElementById("calc24a");
    if (calc24aEl) calc24aEl.innerHTML = (centerLimb !== null) ? `${centerLimb} - (2 × ${bobbinFlange}) - ${b1} - ${b2} - 1 = ${limbLength.toFixed(1)} mm` : "";

    let tplSecTheoretical = null;
    if (limbLength !== null) {
        if (secWireType === "flat") {
            if (secFlatBreadth !== null && secFlatBreadth > 0) {
                tplSecTheoretical = limbLength / secFlatBreadth;
            }
        } else {
            if (secInsDia !== null && secInsDia > 0) {
                tplSecTheoretical = limbLength / secInsDia;
            }
        }
    }

    auto("secTplOutput", tplSecTheoretical !== null ? parseFloat(tplSecTheoretical.toFixed(2)) : null);
    let secTplOut = g("secTplOutput");

    let actualSecTplEl = document.getElementById("actualSecTplInput");
    if (actualSecTplEl && !actualSecTplEl.dataset.edited && tplSecTheoretical !== null) {
        actualSecTplEl.value = Math.floor(tplSecTheoretical);
    }
    let tplSecActual = g("actualSecTplInput");
    document.getElementById("calc24").innerHTML = (tplSecTheoretical !== null) ? `Available Limb Length (${limbLength.toFixed(1)} mm) ÷ ${secWireType === 'flat' ? 'Breadth (' + secFlatBreadth + ' mm)' : 'd_ins (' + secInsDia + ' mm)'} = ${tplSecTheoretical.toFixed(2)} Turns` : "";

    // Step 25: Secondary Number of Layers
    let secLayers = (secTurnsOut !== null && tplSecActual !== null && tplSecActual > 0) ? Math.ceil(secTurnsOut / tplSecActual) : null;
    auto("secLayersOutput", secLayers);
    let secLayersOut = g("secLayersOutput");
    document.getElementById("calc25").innerHTML = (secTurnsOut !== null && tplSecActual !== null) ? `${secTurnsOut} ÷ ${tplSecActual} = ${secLayersOut} Layers` : "";

    // Step 26: Secondary Radial Thickness
    let secPaperThick = g("secPaperThick") !== null ? g("secPaperThick") : (g("paperThick") !== null ? g("paperThick") : 0.05);
    let secRadial = null;
    if (secLayersOut !== null && secPaperThick !== null) {
        if (secWireType === "flat" && secEffectiveHeight !== null) {
            secRadial = (secEffectiveHeight * secLayersOut) + (4 * secPaperThick);
        } else if (secWireType === "round" && secInsDia !== null) {
            secRadial = (secInsDia * secLayersOut) + (4 * secPaperThick);
        }
    }
    auto("secRadialOutput", secRadial !== null ? parseFloat(secRadial.toFixed(2)) : null);
    let secRadialOut = g("secRadialOutput");
    document.getElementById("calc26").innerHTML = (secRadial !== null) ? `(${secWireType === 'flat' ? secEffectiveHeight : secInsDia} × ${secLayersOut}) + (4 × ${secPaperThick}) = ${secRadialOut} mm` : "";

    // Step 27: Secondary Coil Dimensions
    let secInnerW = priOuterWOut;
    let secInnerL = priOuterLOut;
    auto("secInnerWidthOutput", secInnerW !== null ? parseFloat(secInnerW.toFixed(1)) : null);
    auto("secInnerLengthOutput", secInnerL !== null ? parseFloat(secInnerL.toFixed(1)) : null);

    let secOuterW = (secInnerW !== null && secRadialOut !== null) ? (secInnerW + (2 * secRadialOut)) : null;
    let secOuterL = (secInnerL !== null && secRadialOut !== null) ? (secInnerL + (2 * secRadialOut)) : null;
    auto("secOuterWidthOutput", secOuterW !== null ? parseFloat(secOuterW.toFixed(1)) : null);
    auto("secOuterLengthOutput", secOuterL !== null ? parseFloat(secOuterL.toFixed(1)) : null);
    let secOuterWOut = g("secOuterWidthOutput");
    let secOuterLOut = g("secOuterLengthOutput");
    document.getElementById("calc27").innerHTML = (secInnerW !== null && secOuterWOut !== null) ? `Inner W: ${secInnerW} mm, L: ${secInnerL} mm | Outer W: ${secOuterWOut} mm, L: ${secOuterLOut} mm` : "";

    // Step 28: Secondary Mean Length Per Turn
    let secLmt = (secInnerW !== null && secOuterWOut !== null && secInnerL !== null && secOuterLOut !== null) ?
        ((secInnerW + secOuterWOut + secInnerL + secOuterLOut) / 1000) : null;
    auto("secLmtOutput", secLmt !== null ? parseFloat(secLmt.toFixed(3)) : null);
    let secLmtOut = g("secLmtOutput");
    document.getElementById("calc28").innerHTML = (secInnerW !== null && secOuterWOut !== null) ? `(${secInnerW} + ${secOuterWOut} + ${secInnerL} + ${secOuterLOut}) ÷ 1000 = ${secLmtOut} m` : "";

    // Step 29: Secondary Wire Length
    let secLength = (secLmtOut !== null && secTurnsOut !== null && tol !== null) ? (secLmtOut * secTurnsOut * tol) : null;
    auto("secLengthOutput", secLength !== null ? parseFloat(secLength.toFixed(1)) : null);
    let secLengthOut = g("secLengthOutput");
    document.getElementById("calc29").innerHTML = (secLmtOut !== null && secTurnsOut !== null) ? `${secLmtOut} × ${secTurnsOut} × ${tol} = ${secLengthOut} m` : "";

    // Step 30: Secondary Conductor Weight
    let secWt = (secLengthOut !== null && secAreaActual !== null) ? (secLengthOut * secAreaActual * conductorDensity) : null;
    auto("secWeightOutput", secWt !== null ? parseFloat(secWt.toFixed(2)) : null);
    let secWtOut = g("secWeightOutput");
    document.getElementById("calc30").innerHTML = (secLengthOut !== null && secAreaActual !== null) ? `${secLengthOut} × ${secAreaActual} × ${conductorDensity} = ${secWtOut !== null ? secWtOut.toFixed(3) : 0} kg` : "";

    // --- PHASE 5: FINAL CORE ASSEMBLY & MECHANICAL DESIGN ---
    let lamSelectVal = selectedLamination ? selectedLamination.type : "custom";
    let activeTw = selectedLamination ? selectedLamination.centreLimb : actTw;
    let activeWa = selectedLamination ? selectedLamination.windowArea : 0;

    // Step 33: Calculate Structural Perimeter
    let activeTwMm = activeTw !== null ? activeTw * 10 : null; // Convert to mm
    let d_dim = selectedLamination ? (selectedLamination.limbWidth * 10) : (activeTwMm !== null ? Math.round(activeTwMm / 2) : null);
    let lf_dim = selectedLamination ? (selectedLamination.windowHeight * 10) : (activeTwMm !== null ? parseFloat((activeTwMm * 1.5).toFixed(1)) : null);
    let ag_dim = selectedLamination ? (selectedLamination.windowWidth * 10) : (activeTwMm !== null ? Math.round(activeTwMm / 2) : null);

    let perimeter = (d_dim !== null && lf_dim !== null && ag_dim !== null)
        ? (2 * d_dim + 2 * lf_dim + 4 * ag_dim)
        : null;
    auto("framePerimeterOutput", perimeter);
    let perimeterOut = g("framePerimeterOutput");

    document.getElementById("calc33").innerHTML = (d_dim !== null)
        ? `Perimeter = 2D + 2L(F) + 4A(G) = 2(${d_dim}) + 2(${lf_dim}) + 4(${ag_dim}) = ${perimeterOut !== null ? perimeterOut.toFixed(1) : 0} mm`
        : "";

    // Step 34: Calculate Core Cross-Section
    let actStackHeightMm = actStackHeight !== null ? actStackHeight * 10 : null; // Convert to mm
    let coreAssemblySF = g("coreAssemblyStackingFactor");

    let assembledCoreCrossSection = (activeTwMm !== null && actStackHeightMm !== null && coreAssemblySF !== null)
        ? (activeTwMm * actStackHeightMm * coreAssemblySF)
        : null;
    auto("assembledCoreCrossSectionOutput", assembledCoreCrossSection !== null ? Math.round(assembledCoreCrossSection) : null);
    let assembledCoreCrossSectionOut = g("assembledCoreCrossSectionOutput");

    document.getElementById("calc34").innerHTML = (activeTwMm !== null && actStackHeightMm !== null && coreAssemblySF !== null)
        ? `${activeTwMm.toFixed(1)} mm × ${actStackHeightMm.toFixed(1)} mm × ${coreAssemblySF.toFixed(2)} = ${assembledCoreCrossSectionOut} mm²`
        : "";

    // Step 35: Calculate Total Iron Core Weight
    let steelDensity = g("steelDensity");
    let ironWeight = (perimeterOut !== null && assembledCoreCrossSectionOut !== null && steelDensity !== null)
        ? (perimeterOut * assembledCoreCrossSectionOut * steelDensity * 1e-6)
        : null;
    auto("ironWeightOutput", ironWeight !== null ? parseFloat(ironWeight.toFixed(2)) : null);
    let ironWeightOut = g("ironWeightOutput");

    document.getElementById("calc35").innerHTML = (perimeterOut !== null && assembledCoreCrossSectionOut !== null && steelDensity !== null)
        ? `${perimeterOut.toFixed(1)} mm × ${assembledCoreCrossSectionOut} mm² × ${steelDensity} × 10⁻⁶ = ${ironWeightOut !== null ? ironWeightOut.toFixed(2) : 0} kg`
        : "";

    // Step 36: Optional Iron Weight Per Inch
    let stackHInches = (actStackHeight !== null) ? (actStackHeight / 2.54) : null;
    let wtPerInch = selectedLamination ? (selectedLamination.weightPerInch / 1000) : ((ironWeightOut !== null && stackHInches !== null && stackHInches > 0)
        ? (ironWeightOut / stackHInches)
        : null);
    auto("ironWeightPerInchOutput", wtPerInch !== null ? parseFloat(wtPerInch.toFixed(2)) : null);
    let wtPerInchOut = g("ironWeightPerInchOutput");

    document.getElementById("calc36").innerHTML = selectedLamination
        ? `Workshop Table: ${selectedLamination.weightPerInch} gm/inch = ${(selectedLamination.weightPerInch / 1000).toFixed(2)} kg/inch`
        : ((ironWeightOut !== null && stackHInches !== null && stackHInches > 0)
            ? `${ironWeightOut.toFixed(2)} kg ÷ ${stackHInches.toFixed(2)} in = ${wtPerInchOut !== null ? wtPerInchOut.toFixed(2) : 0} kg/inch`
            : "");

    // Coil Fit & Frame Dimensions (Step 36B)
    let winW = selectedLamination ? (selectedLamination.windowWidth * 10) : g("windowWidth");

    // Auto fill yoke width to tongue width / 2 (in mm) if not edited
    let yokeWInputEl = document.getElementById("yokeWidth");
    let standardYokeW = selectedLamination ? (selectedLamination.iWidth * 10) : (activeTwMm !== null ? activeTwMm / 2 : null);
    if (yokeWInputEl && !yokeWInputEl.dataset.edited && standardYokeW !== null) {
        yokeWInputEl.value = parseFloat(standardYokeW.toFixed(1));
    }
    let yokeW = g("yokeWidth");

    let frameWidth = (activeTwMm !== null && winW !== null) ? ((2 * activeTwMm) + winW) : null;
    let frameHeight = (yokeW !== null && centerLimbOut !== null) ? ((2 * yokeW) + (2 * centerLimbOut)) : null;
    auto("frameWidthOutput", frameWidth);
    auto("frameHeightOutput", frameHeight);
    let frameWOut = g("frameWidthOutput");
    let frameHOut = g("frameHeightOutput");

    let insulationGap = g("insulationGap");
    let mechClearance = g("mechanicalClearance");
    let reqWindowW = (priRadialOut !== null && secRadialOut !== null && insulationGap !== null && mechClearance !== null)
        ? (priRadialOut + secRadialOut + insulationGap + mechClearance)
        : null;

    if (reqWindowW !== null && winW !== null) {
        let acceptable = winW > reqWindowW;
        let statusText = acceptable ? "<span style='color:green;font-weight:bold;'>Winding Acceptable ✔</span>" : "<span style='color:red;font-weight:bold;'>Winding Interference ✘</span>";
        let baseText = `Required Width: ${priRadialOut.toFixed(1)} + ${secRadialOut.toFixed(1)} + ${insulationGap} + ${mechClearance} = ${reqWindowW.toFixed(1)} mm <br> Available Width: ${winW} mm <br> Status: ${statusText} <br> Frame Width: 2(${activeTwMm !== null ? activeTwMm.toFixed(1) : 0}) + ${winW} = ${frameWidth !== null ? frameWidth.toFixed(1) : 0} mm | Frame Height: 2(${yokeW !== null ? yokeW.toFixed(1) : 0}) + 2(${centerLimbOut}) = ${frameHeight !== null ? frameHeight.toFixed(1) : 0} mm`;

        let availableRadial = winW; // (window gap, e.g. 19.1 mm)
        let occupiedRadial = reqWindowW;
        let remWidth = availableRadial - occupiedRadial;
        let widthUtil = (occupiedRadial / availableRadial) * 100;

        let tplPriActual = g("actualPriTplInput");
        let priInsDia = g("priInsDiaInput");
        let tplSecActual = g("actualSecTplInput");
        let secInsDia = g("secInsDiaInput");

        let priTplWidth = (priWireType === "flat" && priFlatBreadth !== null) ? priFlatBreadth : priInsDia;
        let secTplWidth = (secWireType === "flat" && secFlatBreadth !== null) ? secFlatBreadth : secInsDia;
        
        let priHeight = (tplPriActual !== null && priTplWidth !== null) ? (tplPriActual * priTplWidth) : 0;
        let secHeight = (tplSecActual !== null && secTplWidth !== null) ? (tplSecActual * secTplWidth) : 0;
        let occupiedHeight = Math.max(priHeight, secHeight);

        let availableCoilHeight = selectedLamination ? (selectedLamination.windowHeight * 10) : (activeTwMm !== null ? parseFloat((activeTwMm * 1.5).toFixed(1)) : 0);

        let remHeight = availableCoilHeight - occupiedHeight;
        let heightUtil = (occupiedHeight / availableCoilHeight) * 100;

        let fitStatus = (remWidth < 0) ? "<span style='color:red;'>❌ Winding Will Not Fit</span>" : (remHeight < 0 ? "<span style='color:red;'>❌ Coil Height Exceeds Window</span>" : "<span style='color:green;'>✅ Winding Fits Safely</span>");

        renderLaminationDiagram(selectedLamination, {
            activeTwMm,
            availableRadial,
            occupiedRadial,
            availableCoilHeight,
            occupiedHeight,
            remWidth,
            remHeight,
            widthUtil,
            heightUtil,
            fitStatus
        });

        document.getElementById("calc36b").innerHTML = baseText;
    } else {
        ["_p1", "_modal"].forEach(suffix => {
            let el = document.getElementById("laminationSvgContainer" + suffix);
            if (el) el.innerHTML = '<div style="color: #aaa; font-weight: bold; text-align: center; padding-top: 50px;">Waiting for calculation...</div>';
        });
    }

    auto("frameWidthOutput", frameWidth);
    auto("frameHeightOutput", frameHeight);

    // Step 37: Final Design Summary
    let summarySections = document.getElementById("summarySections");
    if (summarySections) {
        let vPri = g("vPri");
        let vSec = g("vSecInput");
        let iSec = g("iSecInput");
        let ratingVal = (vSec !== null && iSec !== null) ? (vSec * iSec).toFixed(1) + " VA" : "Waiting...";

        let lamSelectEl = document.getElementById("phase1LaminationSelect");
        let lamSelectVal = lamSelectEl ? lamSelectEl.value : null;
        let typeStr = (lamSelectVal === "custom" || !lamSelectVal) ? "Custom" : `Type ${lamSelectVal}`;

        let bobbinEl = document.getElementById("phase1BobbinSelect");
        let bobbinStr = (bobbinEl && bobbinEl.selectedIndex > 0) ? bobbinEl.options[bobbinEl.selectedIndex].text : null;

        let nPriVal = priTurnsOut !== null ? priTurnsOut : "-";
        let priSwgVal = selectedPriSwg === "custom" ? "Custom" : (selectedPriSwg ? selectedPriSwg : "-");
        let priWtVal = priWtOut !== null ? priWtOut.toFixed(3) + " kg" : "-";

        let nSecVal = secTurnsOut !== null ? secTurnsOut : "-";
        let secSwgVal = selectedSecSwg === "custom" ? "Custom" : (selectedSecSwg ? selectedSecSwg : "-");
        let secWtVal = secWtOut !== null ? secWtOut.toFixed(3) + " kg" : "-";

        let ironWtVal = ironWeightOut !== null ? ironWeightOut.toFixed(3) + " kg" : "Waiting...";

        let priSummary = "";
        if (priWireType === "flat") {
            priSummary = `Wire Type: Flat Wire<br>Breadth: ${priFlatBreadth} mm, Height: ${priFlatHeight} mm, Parallel Conductors: ${priFlatParallel}<br>Effective Height: ${priEffectiveHeight ? priEffectiveHeight.toFixed(2) : '-'} mm<br>Entered Area: ${priFlatArea ? priFlatArea.toFixed(2) : '-'} mm², Effective Area: ${priEffectiveArea ? priEffectiveArea.toFixed(2) : '-'} mm²<br>Turns: ${nPriVal}<br>Weight: ${priWtVal}<br><span style="font-size:0.85em; color:#777;">Equivalent Round Wire: ${priSwgVal} SWG, ${priBareDiaOut !== null ? priBareDiaOut.toFixed(3) : '-'} mm</span>`;
        } else {
            priSummary = `Wire Type: Round Wire<br>SWG: ${priSwgVal}, Diameter: ${priBareDiaOut !== null ? priBareDiaOut.toFixed(3) : '-'} mm, Area: ${priAreaOut ? priAreaOut.toFixed(2) : '-'} mm²<br>Turns: ${nPriVal}<br>Weight: ${priWtVal}`;
        }

        let secSummary = "";
        if (secWireType === "flat") {
            secSummary = `Wire Type: Flat Wire<br>Breadth: ${secFlatBreadth} mm, Height: ${secFlatHeight} mm, Parallel Conductors: ${secFlatParallel}<br>Effective Height: ${secEffectiveHeight ? secEffectiveHeight.toFixed(2) : '-'} mm<br>Entered Area: ${secFlatArea ? secFlatArea.toFixed(2) : '-'} mm², Effective Area: ${secEffectiveArea ? secEffectiveArea.toFixed(2) : '-'} mm²<br>Turns: ${nSecVal}<br>Weight: ${secWtVal}<br><span style="font-size:0.85em; color:#777;">Equivalent Round Wire: ${secSwgVal} SWG, ${secBareDiaOut !== null ? secBareDiaOut.toFixed(3) : '-'} mm</span>`;
        } else {
            secSummary = `Wire Type: Round Wire<br>SWG: ${secSwgVal}, Diameter: ${secBareDiaOut !== null ? secBareDiaOut.toFixed(3) : '-'} mm, Area: ${secAreaOut ? secAreaOut.toFixed(2) : '-'} mm²<br>Turns: ${nSecVal}<br>Weight: ${secWtVal}`;
        }

        let makeTable = (title, num, rows) => {
            let trs = rows.map(r => `
                <tr style="border-bottom: 1px solid #ddd;">
                    <td style="padding: 10px; border: 1px solid #ddd; font-weight: bold; color: #555; width: 40%;">${r[0]}</td>
                    <td style="padding: 10px; border: 1px solid #ddd; font-weight: bold; color: #2196f3;">${r[1]}</td>
                </tr>
            `).join("");
            return `
            <div class="summary-section" style="margin-bottom: 20px;">
                <h3 style="color: #2196f3; margin-bottom: 10px;">${num}. ${title}</h3>
                <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
                    <tbody>${trs}</tbody>
                </table>
            </div>`;
        };

        let html = "";
        html += makeTable("Transformer Information", 1, [
            ["Total VA", ratingVal],
            ["Primary Voltage", vPri !== null ? vPri + " V" : "Waiting..."],
            ["Secondary Voltage", vSec !== null ? vSec + " V" : "Waiting..."],
            ["Secondary Current", iSec !== null ? iSec + " A" : "Waiting..."]
        ]);

        html += makeTable("Winding Summary", 2, [
            ["Conductor Material", materialName],
            ["Primary Winding", priSummary],
            ["Secondary Winding", secSummary]
        ]);

        html += makeTable("Core Summary", 3, [
            ["Lamination Type", typeStr],
            ["Core Material", "CRGO Steel"],
            ["Total Core Weight", ironWtVal]
        ]);

        if (bobbinStr) {
            html += makeTable("Bobbin Summary", 4, [
                ["Bobbin Size", bobbinStr]
            ]);
        }
        
        summarySections.innerHTML = html;
    }

    updateCostEstimation();
}


// Render dynamic lamination profile SVG
function renderLaminationDiagram(selectedLamination, fitData) {
    let suffixes = ["_p1", "_modal"];

    suffixes.forEach(suffix => {
        let container = document.getElementById("laminationSvgContainer" + suffix);
        let analysisContainer = document.getElementById("clearanceAnalysisContainer" + suffix);
        if (!container) return;

        if (!selectedLamination || !fitData) {
            container.innerHTML = `<div style="text-align:center;padding-top:80px;color:#aaa;font-weight:bold;">Waiting for calculation...</div>`;
            if (analysisContainer) analysisContainer.style.display = 'none';
            return;
        }

        // Populate Analysis Table
        if (analysisContainer) {
            analysisContainer.style.display = 'block';
            document.getElementById("ca_availW" + suffix).innerText = fitData.availableRadial.toFixed(2) + " mm";
            document.getElementById("ca_occW" + suffix).innerText = fitData.occupiedRadial.toFixed(2) + " mm";
            let remWEl = document.getElementById("ca_remW" + suffix);
            let remWLabel = document.getElementById("ca_remW_label" + suffix);
            remWEl.innerText = fitData.remWidth.toFixed(2) + " mm";
            remWEl.style.color = fitData.remWidth < 0 ? "red" : "green";
            remWLabel.style.color = fitData.remWidth < 0 ? "red" : "green";
            document.getElementById("ca_utilW" + suffix).innerText = fitData.widthUtil.toFixed(1) + " %";

            document.getElementById("ca_availH" + suffix).innerText = fitData.availableCoilHeight.toFixed(2) + " mm";
            document.getElementById("ca_occH" + suffix).innerText = fitData.occupiedHeight.toFixed(2) + " mm";
            let remHEl = document.getElementById("ca_remH" + suffix);
            let remHLabel = document.getElementById("ca_remH_label" + suffix);
            remHEl.innerText = fitData.remHeight.toFixed(2) + " mm";
            remHEl.style.color = fitData.remHeight < 0 ? "red" : "green";
            remHLabel.style.color = fitData.remHeight < 0 ? "red" : "green";
            document.getElementById("ca_utilH" + suffix).innerText = fitData.heightUtil.toFixed(1) + " %";

            let statusBox = document.getElementById("ca_statusBox" + suffix);
            let statusIcon = document.getElementById("ca_statusIcon" + suffix);
            let statusText = document.getElementById("ca_statusText" + suffix);

            if (fitData.remWidth < 0 || fitData.remHeight < 0) {
                statusBox.style.borderColor = "red";
                statusBox.style.backgroundColor = "#ffebee";
                statusIcon.innerText = "❌";
                statusIcon.style.color = "red";
                statusText.innerText = "Interference";
                statusText.style.color = "red";
            } else {
                statusBox.style.borderColor = "green";
                statusBox.style.backgroundColor = "#e8f5e9";
                statusIcon.innerText = "✔";
                statusIcon.style.color = "green";
                statusText.innerText = "Winding Fits Safely";
                statusText.style.color = "green";
            }
        }

        // Values in mm
        let dVal = (selectedLamination.limbWidth * 10).toFixed(1);
        let fVal = (selectedLamination.windowHeight * 10).toFixed(1);
        let hVal = (selectedLamination.height * 10).toFixed(1);
        let aVal = (selectedLamination.centreLimb * 10).toFixed(1);
        let gVal = (selectedLamination.windowWidth * 10).toFixed(1);
        let iVal = (selectedLamination.iWidth * 10).toFixed(1);
        let stackH = g("p1StackHeightOutput");
        if (stackH !== null) stackH = stackH / 10;
        let stackInches = (stackH !== null) ? (stackH / 2.54).toFixed(2) : "0.00";
        let typeText = `Type ${selectedLamination.type}`;

        // SVG markup
        let svgHtml = `
    <svg viewBox="0 0 500 350" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg" style="background:#fff;">
        <!-- Definitions for markers -->
        <defs>
            <marker id="arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#d32f2f"/>
            </marker>
        </defs>
        
        <!-- Legend at the top -->
        <rect x="70" y="5" width="360" height="25" fill="#f8f9fa" stroke="#cfd8dc" rx="4" />
        <rect x="90" y="12" width="12" height="12" fill="#ff9800" opacity="0.9" />
        <text x="110" y="22" font-size="11" font-weight="bold" fill="#333">Occupied Winding Area</text>
        <rect x="270" y="12" width="12" height="12" fill="#8bc34a" opacity="0.6" />
        <text x="290" y="22" font-size="11" font-weight="bold" fill="#333">Remaining Free Space</text>
        
        <!-- Header Text -->
        <text x="250" y="45" text-anchor="middle" font-size="13" font-weight="bold" fill="#1976d2">
            ${typeText} Profile (Stack: ${stackH !== null ? stackH.toFixed(2) : 0} cm / ${stackInches}")
        </text>
        
        <!-- E-Core Path -->
        <!-- Center is 190. A(tongue) is mapped to 40px, D(legs) to 20px, Gap to 20px. Length F to 120px -->
        <!-- Top leg: 70 to 90. Gap: 90 to 110. Tongue: 110 to 150. Gap: 150 to 170. Bottom leg: 170 to 190 -->
        <!-- Actually, let's use fixed proportional coordinates for a clean diagram -->
        <!-- Total height 240px from y=70 to y=310 -->
        <path d="M 50 70 L 210 70 L 210 110 L 90 110 L 90 150 L 210 150 L 210 230 L 90 230 L 90 270 L 210 270 L 210 310 L 50 310 Z" 
              fill="#cfd8dc" stroke="#37474f" stroke-width="2" />
              
        <!-- I-Core Path -->
        <rect x="330" y="70" width="40" height="240" fill="#b0bec5" stroke="#37474f" stroke-width="2" />
        
        <!-- Winding Fit Visualization -->
        ${(function () {
                let scaleRadial = 40 / fitData.availableRadial;
                let scaleLength = 120 / fitData.availableCoilHeight;

                let occRadialSvg = Math.min(fitData.occupiedRadial * scaleRadial, 40);
                let occLengthSvg = Math.min(fitData.occupiedHeight * scaleLength, 120);

                let xStart = 90 + (120 - occLengthSvg) / 2;
                let topOccY = 150 - occRadialSvg;
                let topRemH = 40 - occRadialSvg;
                let botOccY = 230;
                let botRemH = 40 - occRadialSvg;

                let fitSvgHtml = `
                <rect x="${xStart}" y="${topOccY}" width="${occLengthSvg}" height="${occRadialSvg}" fill="#ff9800" opacity="0.9" />
                <rect x="90" y="110" width="120" height="${topRemH > 0 ? topRemH : 0}" fill="#8bc34a" opacity="0.6" />
                <rect x="${xStart}" y="${botOccY}" width="${occLengthSvg}" height="${occRadialSvg}" fill="#ff9800" opacity="0.9" />
                <rect x="90" y="${230 + occRadialSvg}" width="120" height="${botRemH > 0 ? botRemH : 0}" fill="#8bc34a" opacity="0.6" />
            `;

                if (occRadialSvg > 12) {
                    fitSvgHtml += `<text x="150" y="${topOccY + occRadialSvg / 2 + 3}" text-anchor="middle" font-size="10" font-weight="bold" fill="#fff">W: ${fitData.occupiedRadial.toFixed(1)}</text>`;
                    fitSvgHtml += `<text x="150" y="${botOccY + occRadialSvg / 2 + 3}" text-anchor="middle" font-size="10" font-weight="bold" fill="#fff">W: ${fitData.occupiedRadial.toFixed(1)}</text>`;
                }
                return fitSvgHtml;
            })()}
        
        <!-- Dimension Lines & Annotations -->
        <!-- Total Height (Left side of E) -->
        <line x1="25" y1="70" x2="25" y2="310" stroke="#d32f2f" stroke-width="1.2" marker-start="url(#arrow)" marker-end="url(#arrow)" />
        <text x="15" y="190" text-anchor="middle" font-size="10" font-weight="bold" fill="#d32f2f" transform="rotate(-90 15 190)">
            Height: ${hVal} mm
        </text>
        
        <!-- Top Spine Width E -->
        <line x1="50" y1="60" x2="90" y2="60" stroke="#d32f2f" stroke-width="1.2" marker-start="url(#arrow)" marker-end="url(#arrow)" />
        <text x="70" y="53" text-anchor="middle" font-size="10" font-weight="bold" fill="#d32f2f">E: ${dVal}</text>
        
        <!-- Window Length F -->
        <line x1="90" y1="60" x2="210" y2="60" stroke="#d32f2f" stroke-width="1.2" marker-start="url(#arrow)" marker-end="url(#arrow)" />
        <text x="150" y="53" text-anchor="middle" font-size="10" font-weight="bold" fill="#d32f2f">F: ${fVal}</text>
        
        <!-- I-Core Width -->
        <line x1="330" y1="60" x2="370" y2="60" stroke="#d32f2f" stroke-width="1.2" marker-start="url(#arrow)" marker-end="url(#arrow)" />
        <text x="350" y="53" text-anchor="middle" font-size="10" font-weight="bold" fill="#d32f2f">${iVal}</text>
        
        <!-- Tongue Width A -->
        <line x1="240" y1="150" x2="240" y2="230" stroke="#d32f2f" stroke-width="1.2" marker-start="url(#arrow)" marker-end="url(#arrow)" />
        <text x="246" y="194" text-anchor="start" font-size="10" font-weight="bold" fill="#d32f2f">A: ${aVal}</text>
        
        <!-- Window Width G -->
        <line x1="240" y1="230" x2="240" y2="270" stroke="#d32f2f" stroke-width="1.2" marker-start="url(#arrow)" marker-end="url(#arrow)" />
        <text x="246" y="254" text-anchor="start" font-size="10" font-weight="bold" fill="#d32f2f">G: ${gVal}</text>
        
        <!-- Leg Width D -->
        <line x1="240" y1="270" x2="240" y2="310" stroke="#d32f2f" stroke-width="1.2" marker-start="url(#arrow)" marker-end="url(#arrow)" />
        <text x="246" y="294" text-anchor="start" font-size="10" font-weight="bold" fill="#d32f2f">D: ${dVal}</text>
        
        <!-- I-Core Height -->
        <line x1="390" y1="70" x2="390" y2="310" stroke="#d32f2f" stroke-width="1.2" marker-start="url(#arrow)" marker-end="url(#arrow)" />
        <text x="402" y="190" text-anchor="middle" font-size="10" font-weight="bold" fill="#d32f2f" transform="rotate(90 402 190)">
            Height: ${hVal} mm
        </text>
    </svg>
    `;

        container.innerHTML = svgHtml;
    });
}

function save() {
    let data = [...document.querySelectorAll("input, select")].map(i => [i.id, i.value, i.dataset.edited || ""]);
    localStorage.setItem("eicore_v1", JSON.stringify(data));
}

function load() {
    let d = localStorage.getItem("eicore_v1");
    if (!d) return;
    JSON.parse(d).forEach(r => {
        let e = document.getElementById(r[0]);
        if (e && r[1] !== "") {
            e.value = r[1];
            if (r[2]) e.dataset.edited = r[2];
        }
    });
}

function clearAll() {
    localStorage.clear();
    document.querySelectorAll("input, select").forEach(input => {
        if (baseConstants.includes(input.id) || ["secPaperThick", "b1Clearance", "b2Clearance"].includes(input.id)) {
            const defaults = {
                "freq": "50", "fluxB": "1.0", "efficiency": "0.87", "spaceFactor": "1.30",
                "eiStackingFactor": "0.90", "currentDensity": "2.5", "topClearance": "10",
                "bottomClearance": "3", "paperThick": "0.05", "secPaperThick": "0.05", "bobbinThick": "2.0",
                "tolerance": "1.01", "windowWidth": "60", "steelDensity": "7.65",
                "insulationGap": "3", "mechanicalClearance": "2", "coreAssemblyStackingFactor": "0.98",
                "bufferFactor": "1.03", "b1Clearance": "0", "b2Clearance": "0",
                "priFlatParallel": "1", "secFlatParallel": "1"
            };
            input.value = defaults[input.id] || "";
        } else {
            input.value = "";
        }
        delete input.dataset.edited;
    });
    calculate();
}

load();
calculate();

// -------------------------------------------------------------
// Print Manufacturing Report
// Regenerates the report, waits for DOM to settle, then prints.
// This prevents blank-PDF issues caused by stale report content.
// -------------------------------------------------------------
function printManufacturingReport() {

    try {

        calculate();

        const report = document.getElementById("manufacturingReport");

        if (!report) {
            alert("Manufacturing report container not found.");
            return;
        }

        if (report.innerHTML.trim() === "") {
            alert("Report generation failed.");
            return;
        }

        setTimeout(() => {
            window.print();
        }, 400);

    } catch (err) {

        console.error(err);
        alert("Printing failed.\n\n" + err.message);

    }

}

// -------------------------------------------------------------
// Manufacturing Report Generator
// -------------------------------------------------------------
function generateManufacturingReport() {
    let reportContainer = document.getElementById("manufacturingReport");
    if (!reportContainer) return;

    let now = new Date();
    let dateString = now.toLocaleDateString() + " " + now.toLocaleTimeString();

    let summarySections = document.getElementById("summarySections");
    let summaryHtml = summarySections ? summarySections.innerHTML.replace(/id="[^"]*"/g, "") : "";

    let svgContainer = document.getElementById("laminationSvgContainer_modal");
    let clonedSvg = svgContainer ? svgContainer.innerHTML.replace(/id="[^"]*"/g, "") : "";

    let materialCostSection = document.getElementById("materialCostSection");
    let materialCostHtml = materialCostSection ? materialCostSection.innerHTML.replace(/id="[^"]*"/g, "") : "";

    let html = `
        <div class="report-header">
            <h1>Transformer Engineering & Manufacturing Report</h1>
            <p>Generated by SNSK Design System | ${dateString}</p>
        </div>
        
        <div class="report-section">
            ${summaryHtml}
        </div>
        
        <div class="report-section" style="page-break-before: always; margin-top: 30px;">
            <h3 style="color: #2196f3; margin-bottom: 10px;">6. SVG Drawing</h3>
            <div class="report-svg-wrapper">
                ${clonedSvg}
            </div>
        </div>
        
        <div class="report-section" style="margin-top: 30px;">
            ${materialCostHtml}
        </div>
    `;

    reportContainer.innerHTML = html;
}

// -------------------------------------------------------------
// Live Material Cost Estimation
function updateCostEstimation() {
    let matEl = document.getElementById("conductorMaterialSelect");
    let material = matEl ? matEl.value : "copper";
    
    let priWt = g("priWeightOutput") || 0;
    let secWt = g("secWeightOutput") || 0;
    let ironWt = g("ironWeightOutput") || 0;

    let summaryModal = document.getElementById("summaryModal");
    let getModalEl = (id) => summaryModal ? summaryModal.querySelector("#" + id) : document.getElementById(id);

    let cPriceEl = getModalEl("modalConductorPrice");
    let iPriceEl = getModalEl("modalIronPrice");
    let bPriceEl = getModalEl("modalBobbinPrice");
    let lPriceEl = getModalEl("modalLamPrice");

    if (!cPriceEl || !iPriceEl) return;

    let cPriceLabel = getModalEl("modalConductorPriceLabel");
    if (cPriceLabel) {
        cPriceLabel.innerText = (material === "aluminium") ? "Aluminium Price (₹/kg)" : "Copper Price (₹/kg)";
    }

    let cPrice = parseFloat(cPriceEl.value) || 0;
    let iPrice = parseFloat(iPriceEl.value) || 0;
    let bPrice = bPriceEl ? parseFloat(bPriceEl.value) || 0 : 0;
    let lPrice = lPriceEl ? parseFloat(lPriceEl.value) || 0 : 0;

    let bobbinWt = g("bobbinWeightOutput") || 0;
    let lamWt = g("laminationWeightOutput") || 0;

    if (bPriceEl) {
        bPriceEl.disabled = bobbinWt <= 0;
        bPriceEl.title = bobbinWt <= 0 ? "Bobbin weight calculation not supported yet" : "";
        bPriceEl.style.backgroundColor = bobbinWt <= 0 ? "#f5f5f5" : "";
    }
    if (lPriceEl) {
        lPriceEl.disabled = lamWt <= 0;
        lPriceEl.title = lamWt <= 0 ? "Lamination weight calculation not supported yet" : "";
        lPriceEl.style.backgroundColor = lamWt <= 0 ? "#f5f5f5" : "";
    }

    let tbody = getModalEl("costBreakdownBody");
    let tfoot = getModalEl("costBreakdownFoot");
    
    if (!tbody || !tfoot) return;

    let trs = "";
    let grandTotal = 0;
    
    let totalCopperWt = 0;
    let totalAlWt = 0;

    let addRow = (desc, mat, wt, price, unit = "kg", priceUnit = "₹/kg") => {
        if (wt <= 0 && price <= 0) return; // Only skip if both weight and price are 0
        let sub = wt * price;
        grandTotal += sub;
        
        let wtStr = unit === "kg" ? wt.toFixed(3) : wt;
        
        trs += `
        <tr style="border-bottom: 1px solid #ddd;">
            <td style="padding: 10px; border: 1px solid #ddd;">${desc}</td>
            <td style="padding: 10px; border: 1px solid #ddd;">${mat}</td>
            <td style="padding: 10px; border: 1px solid #ddd;">${wtStr} ${unit}</td>
            <td style="padding: 10px; border: 1px solid #ddd;">₹${price.toFixed(2)}</td>
            <td style="padding: 10px; border: 1px solid #ddd;">₹${sub.toFixed(2)}</td>
        </tr>`;
    };

    if (material === "copper") {
        totalCopperWt += priWt + secWt;
        addRow("Primary Winding", "Copper", priWt, cPrice);
        addRow("Secondary Winding", "Copper", secWt, cPrice);
    } else {
        totalAlWt += priWt + secWt;
        addRow("Primary Winding", "Aluminium", priWt, cPrice);
        addRow("Secondary Winding", "Aluminium", secWt, cPrice);
    }
    
    addRow("Transformer Core", "CRGO Steel", ironWt, iPrice);
    
    if (bPrice > 0 && bobbinWt > 0) {
        let bobbinEl = document.getElementById("phase1BobbinSelect");
        let bobbinStr = (bobbinEl && bobbinEl.selectedIndex > 0) ? bobbinEl.options[bobbinEl.selectedIndex].text : "Bobbin";
        addRow(bobbinStr, "Plastic/Nylon", bobbinWt, bPrice, "kg", "₹/kg");
    }
    
    if (lPrice > 0 && lamWt > 0) {
        addRow("Lamination (Addl. Cost)", "CRGO Steel", lamWt, lPrice);
    }
    
    tbody.innerHTML = trs;

    let footHtml = "";
    
    if (totalCopperWt > 0 || cPrice > 0) {
        footHtml += `<tr><td colspan="4" style="padding: 10px; border: 1px solid #ddd; text-align: right; font-weight: bold;">Total Copper Cost (${totalCopperWt.toFixed(3)} kg)</td><td style="padding: 10px; border: 1px solid #ddd; font-weight: bold;">₹${(totalCopperWt * cPrice).toFixed(2)}</td></tr>`;
    }
    if (totalAlWt > 0 || cPrice > 0) {
        footHtml += `<tr><td colspan="4" style="padding: 10px; border: 1px solid #ddd; text-align: right; font-weight: bold;">Total Aluminium Cost (${totalAlWt.toFixed(3)} kg)</td><td style="padding: 10px; border: 1px solid #ddd; font-weight: bold;">₹${(totalAlWt * cPrice).toFixed(2)}</td></tr>`;
    }
    if (ironWt > 0 || iPrice > 0) {
        footHtml += `<tr><td colspan="4" style="padding: 10px; border: 1px solid #ddd; text-align: right; font-weight: bold;">Total Core Cost (${ironWt.toFixed(3)} kg)</td><td style="padding: 10px; border: 1px solid #ddd; font-weight: bold;">₹${(ironWt * iPrice).toFixed(2)}</td></tr>`;
    }
    
    if (bPrice > 0 && bobbinWt > 0) {
        footHtml += `<tr><td colspan="4" style="padding: 10px; border: 1px solid #ddd; text-align: right; font-weight: bold;">Total Bobbin Cost (${bobbinWt.toFixed(3)} kg)</td><td style="padding: 10px; border: 1px solid #ddd; font-weight: bold;">₹${(bobbinWt * bPrice).toFixed(2)}</td></tr>`;
    }
    
    if (lPrice > 0 && lamWt > 0) {
        footHtml += `<tr><td colspan="4" style="padding: 10px; border: 1px solid #ddd; text-align: right; font-weight: bold;">Total Lamination Cost (${lamWt.toFixed(3)} kg)</td><td style="padding: 10px; border: 1px solid #ddd; font-weight: bold;">₹${(lamWt * lPrice).toFixed(2)}</td></tr>`;
    }

    if (grandTotal > 0 || trs !== "") {
        footHtml += `
        <tr style="background-color: #e8f5e9;">
            <td colspan="4" style="padding: 12px; border: 1px solid #ddd; text-align: right; font-weight: bold; font-size: 16px; color: #2e7d32;">GRAND TOTAL</td>
            <td style="padding: 12px; border: 1px solid #ddd; font-weight: bold; font-size: 16px; color: #2e7d32;">₹${grandTotal.toFixed(2)}</td>
        </tr>`;
    } else {
        footHtml += `<tr><td colspan="5" style="padding: 10px; border: 1px solid #ddd; text-align: center; color: #777;">Weights are 0. Calculate transformer to see final cost estimation.</td></tr>`;
    }

    tfoot.innerHTML = footHtml;

    if (typeof generateManufacturingReport === "function") {
        generateManufacturingReport();
    }
}

['modalConductorPrice', 'modalIronPrice', 'modalBobbinPrice', 'modalLamPrice'].forEach(id => {
    let el = document.getElementById(id);
    if (el) el.addEventListener("input", updateCostEstimation);
});