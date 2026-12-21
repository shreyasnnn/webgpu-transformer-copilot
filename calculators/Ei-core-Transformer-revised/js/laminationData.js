// Workshop EI Lamination table with detailed dimensions in cm
const laminationTable = [
    { type: "17", centreLimb: 1.27, height: 3.81, eiHeight: 3.18, limbWidth: 0.635, iWidth: 0.635, windowHeight: 1.91, windowWidth: 0.635, holeDiameter: null, weightPerInch: 190, weightPerSquareStack: 95 },
    { type: "12A", centreLimb: 1.60, height: 4.80, eiHeight: 4.00, limbWidth: 0.80, iWidth: 0.80, windowHeight: 2.40, windowWidth: 0.80, holeDiameter: null, weightPerInch: 299, weightPerSquareStack: 189 },
    { type: "74", centreLimb: 1.75, height: 5.24, eiHeight: 4.37, limbWidth: 0.87, iWidth: 0.87, windowHeight: 2.62, windowWidth: 0.87, holeDiameter: null, weightPerInch: 355, weightPerSquareStack: 245 },
    { type: "23", centreLimb: 1.90, height: 5.71, eiHeight: 4.76, limbWidth: 0.95, iWidth: 0.95, windowHeight: 2.86, windowWidth: 0.95, holeDiameter: null, weightPerInch: 422, weightPerSquareStack: 316 },
    { type: "30", centreLimb: 2.00, height: 6.00, eiHeight: 5.00, limbWidth: 1.00, iWidth: 1.00, windowHeight: 3.00, windowWidth: 1.00, holeDiameter: 0.40, weightPerInch: 457, weightPerSquareStack: 360 },
    { type: "15", centreLimb: 2.54, height: 7.62, eiHeight: 6.35, limbWidth: 1.27, iWidth: 1.27, windowHeight: 3.81, windowWidth: 1.27, holeDiameter: 0.55, weightPerInch: 734, weightPerSquareStack: 734 },
    { type: "3", centreLimb: 3.20, height: 9.60, eiHeight: 8.00, limbWidth: 1.60, iWidth: 1.60, windowHeight: 4.80, windowWidth: 1.60, holeDiameter: 0.60, weightPerInch: 1172, weightPerSquareStack: 1477 },
    { type: "16", centreLimb: 3.81, height: 11.43, eiHeight: 9.54, limbWidth: 1.91, iWidth: 1.91, windowHeight: 5.71, windowWidth: 1.91, holeDiameter: 0.65, weightPerInch: 1670, weightPerSquareStack: 2505 },
    { type: "6", centreLimb: 3.81, height: 12.70, eiHeight: 11.43, limbWidth: 1.90, iWidth: 1.90, windowHeight: 7.62, windowWidth: 2.54, holeDiameter: 0.65, weightPerInch: 2039, weightPerSquareStack: 3059 },
    { type: "43", centreLimb: 5.08, height: 15.24, eiHeight: 12.70, limbWidth: 2.54, iWidth: 2.54, windowHeight: 7.62, windowWidth: 2.54, holeDiameter: 0.80, weightPerInch: 2983, weightPerSquareStack: 5966 },
    { type: "8", centreLimb: 5.08, height: 18.41, eiHeight: 17.15, limbWidth: 2.54, iWidth: 2.54, windowHeight: 12.07, windowWidth: 4.13, holeDiameter: 0.95, weightPerInch: 4145, weightPerSquareStack: 8290 },
    { type: "8B", centreLimb: 7.62, height: 23.50, eiHeight: 19.69, limbWidth: 3.81, iWidth: 3.81, windowHeight: 12.07, windowWidth: 4.13, holeDiameter: 1.10, weightPerInch: 6980, weightPerSquareStack: 20940 },
    { type: "100", centreLimb: 10.16, height: 35.60, eiHeight: 25.40, limbWidth: 5.08, iWidth: 5.08, windowHeight: 15.24, windowWidth: 7.62, holeDiameter: 1.10, weightPerInch: 12958, weightPerSquareStack: 51832 },
    { type: "SE 100 Lamp", centreLimb: 10.00, height: 30.00, eiHeight: 30.00, limbWidth: 5.00, iWidth: 5.00, windowHeight: 20.00, windowWidth: 5.00, holeDiameter: null, weightPerInch: null, weightPerSquareStack: null },
    { type: "SE 140 Eng", centreLimb: 14.00, height: 42.00, eiHeight: 35.00, limbWidth: 7.00, iWidth: 7.00, windowHeight: 21.00, windowWidth: 7.00, holeDiameter: null, weightPerInch: null, weightPerSquareStack: null },
];

// Structural array processor
laminationTable.forEach(item => {
    // Computed automatically from windowHeight × windowWidth
    item.windowArea = parseFloat((item.windowHeight * item.windowWidth).toFixed(3));

    // TONGUE WIDTH CONVENTION:
    // In workshop EI lamination standard, "Centre Limb" IS the tongue width.
    // The centre limb is the middle projection of the E-stamping that the coil is wound around.
    // Therefore: tongueWidth === centreLimb (both are the same physical dimension).
    // We expose it as 'tongueWidth' here to preserve the existing API used throughout app.js.
    item.tongueWidth = item.centreLimb; // centreLimb = tongue width for workshop EI standard
});

function getLaminationForArea(calculatedArea) {
    if (!calculatedArea || calculatedArea <= 0) return null;
    for (let i = 0; i < laminationTable.length; i++) {
        if (laminationTable[i].windowArea >= calculatedArea) {
            return laminationTable[i];
        }
    }
    return laminationTable[laminationTable.length - 1]; // Fallback to largest
}

function getLaminationData(type) {
    return laminationTable.find(item => item.type === type.toString()) || null;
}