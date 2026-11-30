/**
 * Maps common branch name variants → canonical DB name.
 * Case-insensitive — applied to the trimmed lowercase value.
 */
const BRANCH_NORMALISE = {
    'harare': 'Harare', 'hre': 'Harare', 'mh': 'Harare',
    'mutare': 'Mutare',  'mtr': 'Mutare',  'mm': 'Mutare',
    'bulawayo': 'Bulawayo', 'byo': 'Bulawayo', 'mb': 'Bulawayo', 'bul': 'Bulawayo',
};

/** Accepted labels for each field (lowercase, without the colon). */
const FIELD_ALIASES = {
    vehicle_registration: ['vehicle', 'vehicle reg', 'vehicle registration', 'reg', 'registration', 'reg no', 'number plate'],
    amount:               ['amount', 'cost', 'total', 'price'],
    description:          ['description', 'desc', 'details', 'reason'],
    branch:               ['branch'],
};
const KEY_TO_FIELD = Object.fromEntries(
    Object.entries(FIELD_ALIASES).flatMap(([field, keys]) => keys.map(k => [k, field]))
);

/** Currency markers that mean US dollars. */
const USD_TOKENS = /\b(usd|us\$|us)\b|\$/gi;
/** Any other currency marker we recognise — rejected so it can't be saved as USD. */
const OTHER_CURRENCY = /\b(zwg|zig|zwl|rtgs|zar|rand|bond)\b|\bR(?=\s*\d)/i;

/**
 * True when the message is meant as an expense: first line is the "Expense"
 * heading and at least one later line has a "Label: value" field.
 * Ordinary chat that merely starts with the word (e.g. "Expenses this week are high")
 * is not treated as an expense attempt.
 */
function isExpenseMessage(rawMessage) {
    const lines = rawMessage.trim().split('\n');
    if (!/^expenses?\b/i.test(lines[0].trim())) return false;
    return lines.slice(1).some(l => {
        const idx = l.indexOf(':');
        return idx > 0 && KEY_TO_FIELD[l.substring(0, idx).trim().toLowerCase()];
    });
}

/**
 * Parse an amount string into a number of US dollars.
 * Handles "$1,250.50", "1 250.50", "1.250,50", "12,50", "50 USD".
 * Returns { amount } or { error }.
 */
function parseAmount(raw) {
    if (OTHER_CURRENCY.test(raw)) {
        return { error: `❌ '${raw}' is not in US dollars. Please convert the amount to USD before logging it.` };
    }
    const num = raw.replace(USD_TOKENS, '').replace(/\s+/g, '');
    if (!/^\d[\d.,]*$/.test(num)) {
        return { error: `❌ Invalid format. 'Amount: ${raw}' is not a valid number.` };
    }

    let normalised;
    const lastDot = num.lastIndexOf('.');
    const lastComma = num.lastIndexOf(',');
    if (lastDot !== -1 && lastComma !== -1) {
        // Both present: whichever comes last is the decimal separator
        normalised = lastComma > lastDot
            ? num.replace(/\./g, '').replace(',', '.')
            : num.replace(/,/g, '');
    } else if (lastComma !== -1) {
        // Commas only: "1,250" / "1,250,000" are thousands; "12,50" is a decimal comma
        normalised = /^\d{1,3}(,\d{3})+$/.test(num) ? num.replace(/,/g, '') : num.replace(',', '.');
    } else if (lastDot !== -1) {
        // Dots only: "1.250.000" is thousands; a single dot is a decimal point
        normalised = /^\d{1,3}(\.\d{3}){2,}$/.test(num) ? num.replace(/\./g, '') : num;
    } else {
        normalised = num;
    }

    if (!/^\d+(\.\d+)?$/.test(normalised)) {
        return { error: `❌ Invalid format. 'Amount: ${raw}' is not a valid number.` };
    }
    const amount = Math.round(parseFloat(normalised) * 100) / 100;
    if (!(amount > 0)) {
        return { error: `❌ Invalid format. 'Amount: ${raw}' must be more than zero.` };
    }
    return { amount };
}

/**
 * Parses a strict-format expense message.
 * Expected Format:
 * Expense
 * Vehicle: [Registration]
 * Branch: [Location]
 * Amount: [Number in USD]
 * Description: [Text — may continue on following lines]
 *
 * @param {string} rawMessage The message from WhatsApp
 * @returns {{success: boolean, data?: {vehicle_registration: string, branch: string, amount: number, currency: string, description: string}, error?: string}}
 */
function parseExpenseMessage(rawMessage) {
    const trimmed = rawMessage.trim();
    if (!/^expenses?\b/i.test(trimmed)) {
        return { success: false, error: "❌ Invalid format. The message must start with the heading 'Expense'." };
    }

    const lines = trimmed.split('\n').slice(1);
    const data = {};
    let lastField = null;

    for (const line of lines) {
        const colonIndex = line.indexOf(':');
        const key = colonIndex === -1 ? null : line.substring(0, colonIndex).trim().toLowerCase();
        const field = key ? KEY_TO_FIELD[key] : null;

        if (field) {
            data[field] = line.substring(colonIndex + 1).trim();
            lastField = field;
        } else if (lastField === 'description' && line.trim()) {
            // Unlabelled lines after Description: are part of the description
            data.description = [data.description, line.trim()].filter(Boolean).join(' ');
        }
    }

    // Validation
    if (!data.vehicle_registration) {
        return { success: false, error: "❌ Invalid format. 'Vehicle:' line is missing or empty." };
    }

    if (data.vehicle_registration.length > 15) {
        return { success: false, error: `❌ Invalid format. '${data.vehicle_registration}' looks too long for a registration. Please use the exact vehicle reg.` };
    }

    if (!data.amount) {
        return { success: false, error: "❌ Invalid format. 'Amount:' line is missing or empty." };
    }

    const amountResult = parseAmount(data.amount);
    if (amountResult.error) {
        return { success: false, error: amountResult.error };
    }

    if (!data.description) {
        return { success: false, error: "❌ Invalid format. 'Description:' line is missing or empty." };
    }

    if (!data.branch) {
        return { success: false, error: "❌ Invalid format. 'Branch:' line is missing or empty. Use: Harare, Mutare, or Bulawayo." };
    }

    // Normalise branch to canonical full name
    const normalisedBranch = BRANCH_NORMALISE[data.branch.trim().toLowerCase()];
    if (!normalisedBranch) {
        return { success: false, error: `❌ Unknown branch: *${data.branch}*. Please use one of: Harare, Mutare, Bulawayo.` };
    }

    return {
        success: true,
        data: {
            vehicle_registration: data.vehicle_registration,
            amount: amountResult.amount,
            currency: 'USD',
            description: data.description,
            branch: normalisedBranch
        }
    };
}

/** Uppercase and strip spaces/hyphens so "aes 6291" and "AES-6291" compare equal. */
function normaliseRegistration(reg) {
    return String(reg || '').toUpperCase().replace(/[\s-]/g, '');
}

/** Canonical branch name for any known variant, or null. */
function normaliseBranch(branch) {
    return BRANCH_NORMALISE[String(branch || '').trim().toLowerCase()] || null;
}

module.exports = { parseExpenseMessage, isExpenseMessage, parseAmount, normaliseRegistration, normaliseBranch };
