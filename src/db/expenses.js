const supabase = require('./supabase');
const { fetchAllRows } = require('./fetchAll');
const { normaliseRegistration, normaliseBranch } = require('../vehicle/expenseParser');

/**
 * Give every expense row its canonical branch name ('Harare' | 'Mutare' | 'Bulawayo').
 * Uses the stored value ("MH", "harare", "MM (To release at MH)" → its first word),
 * falling back to the vehicle's registered branch when the row has none.
 * Rows that still can't be resolved keep their original value.
 */
async function withResolvedBranches(rows) {
    const resolve = b => normaliseBranch(b) || normaliseBranch(String(b || '').trim().split(/\s+/)[0]);

    let vehicleBranch = null;
    if (rows.some(r => !resolve(r.branch))) {
        const { data, error } = await supabase.from('vehicles').select('registration, branch');
        if (error) throw error;
        vehicleBranch = new Map((data || []).map(v => [normaliseRegistration(v.registration), normaliseBranch(v.branch)]));
    }

    return rows.map(r => {
        const resolved = resolve(r.branch)
            || (vehicleBranch && vehicleBranch.get(normaliseRegistration(r.vehicle_registration)))
            || r.branch;
        return resolved === r.branch ? r : { ...r, branch: resolved };
    });
}

// Zimbabwe (CAT) is UTC+2 all year — no daylight saving.
const HARARE_OFFSET = '+02:00';

/** "2026-04-01" → the instant that day starts in Harare. */
function harareDayStart(dateStr) {
    return new Date(`${dateStr}T00:00:00${HARARE_OFFSET}`).toISOString();
}

/** First instant of a Harare calendar month (month is 1-12; 13 rolls into next year). */
function harareMonthStart(month, year) {
    const y = year + Math.floor((month - 1) / 12);
    const m = ((month - 1) % 12) + 1;
    return harareDayStart(`${y}-${String(m).padStart(2, '0')}-01`);
}

/**
 * Find a vehicle by registration, ignoring case, spaces and hyphens,
 * so "aes 6291" matches "AES6291". Returns the DB row or null.
 */
async function findVehicleByRegistration(registration) {
    const wanted = normaliseRegistration(registration);
    const { data, error } = await supabase.from('vehicles').select('*');
    if (error) throw error;
    return (data || []).find(v => normaliseRegistration(v.registration) === wanted) || null;
}

/**
 * Update the expense created by a WhatsApp message (used when the message is edited).
 * Returns { status: 'updated', row } | { status: 'not_found' } | { status: 'blocked' }.
 */
async function updateVehicleExpenseByMessageId(messageId, fields) {
    const { data, error } = await supabase
        .from('vehicle_expenses')
        .update(fields)
        .eq('message_id', messageId)
        .select('*');
    if (error) throw error;
    if (data && data.length > 0) return { status: 'updated', row: data[0] };
    return (await expenseExistsForMessage(messageId)) ? { status: 'blocked' } : { status: 'not_found' };
}

async function expenseExistsForMessage(messageId) {
    const { data, error } = await supabase
        .from('vehicle_expenses')
        .select('id')
        .eq('message_id', messageId)
        .limit(1);
    if (error) throw error;
    return Boolean(data && data.length);
}

async function saveVehicleExpense({ vehicle_registration, amount, currency, description, branch, source_message, reporter_jid, message_id }) {
    try {
        const { data, error } = await supabase
            .from('vehicle_expenses')
            .insert([{
                vehicle_registration,
                amount,
                currency: currency || 'USD',
                description,
                branch,
                expense_date: new Date().toISOString(),
                source_message,
                reporter_jid,
                message_id
            }])
            .select('id')
            .single();

        if (error) {
            console.error('Error saving vehicle expense:', error);
            throw error;
        }
        console.log(`Vehicle expense saved with id: ${data.id}`);
        return data.id;
    } catch (err) {
        console.error('Error in saveVehicleExpense:', err);
        throw err;
    }
}

/**
 * Fetches total expenses for a specific month grouped by vehicle.
 * @param {number} month - 1-12
 * @param {number} year - e.g. 2026
 */
async function getMonthlyExpenses(month, year) {
    // Month boundaries in Harare time, regardless of the server's timezone
    const startDate = harareMonthStart(month, year);
    const endDate = harareMonthStart(month + 1, year);

    try {
        const { data, error } = await supabase
            .from('vehicle_expenses')
            .select('vehicle_registration, amount')
            .gte('expense_date', startDate)
            .lt('expense_date', endDate);

        if (error) throw error;

        // Aggregate by vehicle
        const totals = {};
        for (const row of data) {
            const reg = row.vehicle_registration;
            if (!totals[reg]) totals[reg] = 0;
            totals[reg] += Number(row.amount);
        }

        return totals;
    } catch (err) {
        console.error('Error in getMonthlyExpenses:', err);
        throw err;
    }
}

/**
 * Fetches total distance for a specific month grouped by vehicle from route_reports.
 * @param {number} month - 1-12
 * @param {number} year  - e.g. 2026
 */
async function getMonthlyDistances(month, year) {
    const startDate = harareMonthStart(month, year);
    const endDate = harareMonthStart(month + 1, year);

    try {
        const { data, error } = await supabase
            .from('route_reports')
            .select('vehicle_routes')
            .gte('submitted_at', startDate)
            .lt('submitted_at', endDate);

        if (error) throw error;

        // Aggregate by vehicle
        const totals = {};
        for (const report of data) {
            const routesArray = report.vehicle_routes || [];
            for (const vehicle of routesArray) {
                const reg = vehicle.registration;
                const distance = Number(vehicle.reported_distance_km) || 0;
                
                if (!totals[reg]) totals[reg] = 0;
                totals[reg] += distance;
            }
        }

        return totals;
    } catch (err) {
        console.error('Error in getMonthlyDistances:', err);
        throw err;
    }
}

/**
 * Fetches the most recent vehicle expenses.
 * @param {number} limit - Number of records to fetch
 */
async function getRecentExpenses(limit = 10) {
    try {
        const { data, error } = await supabase
            .from('vehicle_expenses')
            .select('*')
            .order('expense_date', { ascending: false })
            .limit(limit);

        if (error) throw error;
        return data;
    } catch (err) {
        console.error('Error in getRecentExpenses:', err);
        throw err;
    }
}

/**
 * Fetches expenses within a specific date range.
 * @param {string} startDateStr - e.g. 2026-04-01
 * @param {string} endDateStr - e.g. 2026-04-30
 * @param {string} branch - (Optional) Filter by branch
 */
async function getExpensesByDateRange(startDateStr, endDateStr, branch = null) {
    // Whole Harare days: from the start of the start date up to (not including)
    // the start of the day after the end date
    const startIso = harareDayStart(startDateStr);
    const endExclusive = new Date(new Date(harareDayStart(endDateStr)).getTime() + 24 * 60 * 60 * 1000).toISOString();

    try {
        // Branch is filtered in code, not SQL: older rows store shortcodes ("MH"),
        // free text ("MM (To release at MH)") or nothing at all, so an exact
        // .eq('branch', 'Harare') silently drops them.
        // Paged: a plain select stops at 1000 rows without any error
        const data = await fetchAllRows(() => supabase
            .from('vehicle_expenses')
            .select('*')
            .gte('expense_date', startIso)
            .lt('expense_date', endExclusive)
            .order('expense_date', { ascending: true })
            .order('id', { ascending: true }));

        const rows = await withResolvedBranches(data);
        if (branch && branch !== 'all') {
            const wanted = normaliseBranch(branch) || branch;
            return rows.filter(r => r.branch === wanted);
        }
        return rows;
    } catch (err) {
        console.error('Error in getExpensesByDateRange:', err);
        throw err;
    }
}

/**
 * Deletes a vehicle expense by its associated WhatsApp message ID.
 * @param {string} messageId 
 * @returns The deleted record if successful, null if no expense came from that message.
 *          Returns { blocked: true, ...row } when the expense exists but the database
 *          refused the delete (e.g. no DELETE row-level-security policy for the bot's key).
 */
async function deleteVehicleExpenseByMessageId(messageId) {
    try {
        // Not .single(): it errors on 0 or 2+ rows *after* the delete has run
        const { data, error } = await supabase
            .from('vehicle_expenses')
            .delete()
            .eq('message_id', messageId)
            .select('*');

        if (error) throw error;
        if (data && data.length > 0) return data[0];

        // Nothing deleted — find out whether that's because nothing matched or because RLS blocked it
        const { data: remaining, error: selErr } = await supabase
            .from('vehicle_expenses')
            .select('*')
            .eq('message_id', messageId)
            .limit(1);
        if (selErr) throw selErr;
        if (remaining && remaining.length > 0) {
            console.error(`[EXPENSE] Delete of expense ${remaining[0].id} was refused by the database. Check the DELETE policy on vehicle_expenses (see expense_policies_migration.sql).`);
            return { blocked: true, ...remaining[0] };
        }
        return null;
    } catch (err) {
        console.error('Error in deleteVehicleExpenseByMessageId:', err);
        throw err;
    }
}

module.exports = {
    saveVehicleExpense,
    getMonthlyExpenses,
    getMonthlyDistances,
    getRecentExpenses,
    getExpensesByDateRange,
    deleteVehicleExpenseByMessageId,
    updateVehicleExpenseByMessageId,
    expenseExistsForMessage,
    findVehicleByRegistration
};
