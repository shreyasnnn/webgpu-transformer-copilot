// Bobbin table with detailed sizes (in²)
const bobbinTable = [
    { type: "3", size: 1.25 },
    { type: "3", size: 1.50 },
    { type: "3", size: 1.75 },
    { type: "3", size: 2.00 },
    { type: "3", size: 2.25 },
    { type: "3", size: 2.50 },
    { type: "3", size: 2.75 },
    { type: "3", size: 3.00 },
    { type: "3", size: 3.25 },
    { type: "3", size: 3.50 },
    { type: "3", size: 3.75 },
    { type: "3", size: 4.00 },
    { type: "3", size: 4.50 },
    { type: "3", size: 4.75 },

    { type: "16", size: 1.50 },
    { type: "16", size: 1.75 },
    { type: "16", size: 2.00 },
    { type: "16", size: 2.25 },
    { type: "16", size: 2.50 },
    { type: "16", size: 2.75 },
    { type: "16", size: 3.00 },
    { type: "16", size: 3.50 },
    { type: "16", size: 4.00 },
    { type: "16", size: 4.50 },
    { type: "16", size: 5.00 },

    { type: "6", size: 1.50 },
    { type: "6", size: 1.75 },
    { type: "6", size: 2.00 },
    { type: "6", size: 2.25 },
    { type: "6", size: 2.50 },
    { type: "6", size: 2.75 },
    { type: "6", size: 3.00 },
    { type: "6", size: 3.50 },
    { type: "6", size: 4.00 },
    { type: "6", size: 4.50 },
    { type: "6", size: 5.00 },

    { type: "43", size: 1.00 },
    { type: "43", size: 1.25 },
    { type: "43", size: 1.50 },
    { type: "43", size: 2.00 },
    { type: "43", size: 2.25 },
    { type: "43", size: 2.50 },
    { type: "43", size: 2.75 },
    { type: "43", size: 3.00 },
    { type: "43", size: 3.50 },
    { type: "43", size: 4.00 },
    { type: "43", size: 4.50 },
    { type: "43", size: 5.00 },

    { type: "8", size: 1.50 },
    { type: "8", size: 2.00 },
    { type: "8", size: 2.25 },
    { type: "8", size: 2.50 },
    { type: "8", size: 2.75 },
    { type: "8", size: 3.00 },
    { type: "8", size: 3.25 },
    { type: "8", size: 3.50 },
    { type: "8", size: 3.75 },
    { type: "8", size: 4.00 },
    { type: "8", size: 4.50 },
    { type: "8", size: 5.00 },

    { type: "8B", size: 2.00 },
    { type: "8B", size: 3.00 },
    { type: "8B", size: 3.50 },
    { type: "8B", size: 4.00 },
    { type: "8B", size: 4.50 },
    { type: "8B", size: 5.00 },
    { type: "8B", size: 5.50 },
    { type: "8B", size: 6.00 },
    { type: "8B", size: 7.00 },
    { type: "8B", size: 8.00 },

    // Additional EI Lamination Bobbins

    { type: "17", size: 0.625 },
    { type: "17", size: 0.750 },
    { type: "17", size: 1.000 },

    { type: "12A", size: 0.625 },
    { type: "12A", size: 0.750 },
    { type: "12A", size: 1.000 },

    { type: "74", size: 0.750 },
    { type: "74", size: 1.000 },

    { type: "23", size: 0.750 },
    { type: "23", size: 1.000 },
    { type: "23", size: 1.250 },
    { type: "23", size: 1.500 },

    { type: "30", size: 0.750 },
    { type: "30", size: 1.063 },
    { type: "30", size: 1.181 },
    { type: "30", size: 1.339 },
    { type: "30", size: 1.575 },

    { type: "31", size: 1.000 },
    { type: "31", size: 1.250 },
    { type: "31", size: 1.500 },
    { type: "31", size: 1.890 },

    { type: "15", size: 0.750 },
    { type: "15", size: 1.000 },
    { type: "15", size: 1.250 },
    { type: "15", size: 1.500 },
    { type: "15", size: 1.750 },
    { type: "15", size: 2.000 },
    { type: "15", size: 2.250 },
    { type: "15", size: 3.000 },

    // SE 100 Lamp
    { type: "SE 100 Lamp", size: 2.00 },
    { type: "SE 100 Lamp", size: 3.00 },
    { type: "SE 100 Lamp", size: 3.50 },
    { type: "SE 100 Lamp", size: 4.00 },
    { type: "SE 100 Lamp", size: 4.50 },
    { type: "SE 100 Lamp", size: 5.00 },
    { type: "SE 100 Lamp", size: 5.50 },
    { type: "SE 100 Lamp", size: 6.00 },
    { type: "SE 100 Lamp", size: 7.00 },
    { type: "SE 100 Lamp", size: 8.00 },

    // SE 140 Eng
    { type: "SE 140 Eng", size: 2.00 },
    { type: "SE 140 Eng", size: 3.00 },
    { type: "SE 140 Eng", size: 3.50 },
    { type: "SE 140 Eng", size: 4.00 },
    { type: "SE 140 Eng", size: 4.50 },
    { type: "SE 140 Eng", size: 5.00 },
    { type: "SE 140 Eng", size: 5.50 },
    { type: "SE 140 Eng", size: 6.00 },
    { type: "SE 140 Eng", size: 7.00 },
    { type: "SE 140 Eng", size: 8.00 },
];

function getBobbinData(type, size) {
    if (!type || !size) return null;
    return bobbinTable.find(item => item.type === type.toString() && item.size === parseFloat(size)) || null;
}

// function getBobbinsByType(type) {
//     if (!type) return [];
//     return bobbinTable.filter(item => item.type === ("T" + type.toString()));
// }

function getBobbinsByType(type) {
    if (!type) return [];
    return bobbinTable.filter(item => item.type === type.toString());
}