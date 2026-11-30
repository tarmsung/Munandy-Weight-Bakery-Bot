/**
 * expenseHandler.js
 * Logging expenses posted in the expense group, and keeping them in sync
 * when the original WhatsApp message is edited.
 */

const { parseExpenseMessage, normaliseBranch } = require('./expenseParser');
const {
    saveVehicleExpense,
    findVehicleByRegistration,
    updateVehicleExpenseByMessageId,
    expenseExistsForMessage
} = require('../db/expenses');

/**
 * Parse the text and check the vehicle exists.
 * Returns { error } or { record, branchNote }.
 */
async function buildExpense(text) {
    const parsed = parseExpenseMessage(text);
    if (!parsed.success) return { error: parsed.error };

    const data = parsed.data;
    const vehicle = await findVehicleByRegistration(data.vehicle_registration);
    if (!vehicle) {
        return {
            error: `❌ Vehicle Registration *${data.vehicle_registration}* was not found in our database. Please check for typos or ensure the vehicle is registered.`
        };
    }

    // Flag (but respect) a branch that differs from the vehicle's registered branch
    const vehicleBranch = normaliseBranch(vehicle.branch);
    const branchNote = vehicleBranch && vehicleBranch !== data.branch
        ? `\n⚠️ Note: ${vehicle.registration} is registered to *${vehicleBranch}*, but this was logged under *${data.branch}*. Edit your message if that's wrong.`
        : '';

    return {
        record: {
            vehicle_registration: vehicle.registration, // canonical DB spelling
            amount: data.amount,
            currency: data.currency,
            description: data.description,
            branch: data.branch
        },
        branchNote
    };
}

function confirmation(prefix, record, branchNote) {
    return `${prefix} *${record.vehicle_registration}* ($${record.amount.toFixed(2)}) — ${record.branch}\nDescription: ${record.description}${branchNote}`;
}

/**
 * A new "Expense ..." message in the expense group.
 */
async function handleNewExpense(sock, msg, text, sender) {
    const jid = msg.key.remoteJid;
    let built;
    try {
        built = await buildExpense(text);
    } catch (err) {
        console.error('[EXPENSE] Lookup failed:', err.message);
        await sock.sendMessage(jid, { text: `❌ Failed to save expense to database.` }, { quoted: msg });
        return;
    }
    if (built.error) {
        await sock.sendMessage(jid, { text: built.error }, { quoted: msg });
        return;
    }

    try {
        await saveVehicleExpense({
            ...built.record,
            source_message: text,
            reporter_jid: sender,
            message_id: msg.key.id
        });
        await sock.sendMessage(jid, { text: confirmation('✅ Logged expense for', built.record, built.branchNote) }, { quoted: msg });
    } catch (err) {
        console.error('[EXPENSE] Save failed:', err.message);
        await sock.sendMessage(jid, { text: `❌ Failed to save expense to database.` }, { quoted: msg });
    }
}

/**
 * The sender edited a message in the expense group. If it created an expense,
 * re-parse the new text and update the stored expense to match.
 */
async function handleEditedExpense(sock, jid, messageId, newText) {
    try {
        await applyEdit(sock, jid, messageId, newText);
    } catch (err) {
        console.error('[EXPENSE] Failed to apply edit:', err.message);
    }
}

async function applyEdit(sock, jid, messageId, newText) {
    const built = await buildExpense(newText);

    if (built.error) {
        // Only complain if this edit belongs to an expense we actually logged
        if (await expenseExistsForMessage(messageId)) {
            await sock.sendMessage(jid, { text: `${built.error}\n\nThe edit was not applied — the previously logged expense is unchanged.` });
        }
        return;
    }

    const result = await updateVehicleExpenseByMessageId(messageId, {
        ...built.record,
        source_message: newText
    });

    if (result.status === 'updated') {
        await sock.sendMessage(jid, { text: confirmation('✏️ Expense updated for', built.record, built.branchNote) });
    } else if (result.status === 'blocked') {
        console.error(`[EXPENSE] Update for message ${messageId} was refused by the database. Check the UPDATE policy on vehicle_expenses (see expense_policies_migration.sql).`);
        await sock.sendMessage(jid, { text: `❌ Couldn't apply your edit — the database refused the update. Please tell an administrator.` });
    }
    // 'not_found': the original message wasn't a logged expense — e.g. a format error
    // that has now been fixed by editing. Log it as a new expense would need the sender,
    // so ask them to repost instead.
    else {
        await sock.sendMessage(jid, { text: `ℹ️ Edited messages can only update an expense that was already logged. Please send the corrected expense as a new message.` });
    }
}

module.exports = { handleNewExpense, handleEditedExpense };
