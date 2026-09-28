const { getAllProducts, addProduct, updateProductRange, deleteProduct } = require('../db/products');
const { getSetting, updateSetting } = require('../db/settings');
const { getAllSupervisors, addSupervisor, removeSupervisor } = require('../db/supervisors');
const { addDriver, updateDriver, deleteDriver, getAllDrivers, addVehicle, updateVehicle, deleteVehicle, getAllActiveVehicles } = require('../db/vehicles');
const { getAllInsuranceStatus, upsertInsurance } = require('../db/insurance');
const { getVehicleServiceStatus, logServiceCompleted, recordServiceMileage } = require('../db/service');
const { getAllRoutes, addRoute, updateRoute } = require('../db/routes');
const { getSession, setSession, clearSession } = require('../sessions/sessionManager');
const { getRecentExpenses, getExpensesByDateRange } = require('../db/expenses');
const { getJobCardsByDateRange } = require('../db/jobCards');
const { runMonthlyViabilityReport } = require('../scheduler');
const { generateExpenseImageReport } = require('../reports/expenseImageGenerator');
const { generateJobCardImageReport, parsePrice } = require('../reports/jobCardImageGenerator');

const NUMBER_EMOJIS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟', '1️⃣1️⃣', '1️⃣2️⃣', '1️⃣3️⃣', '1️⃣4️⃣', '1️⃣5️⃣'];

const ADMIN_MENU_TEXT =
    `👑 *Admin Settings Menu*\n\n` +
    `1️⃣ Production\n` +
    `2️⃣ Transport\n` +
    `0️⃣ Exit Admin Mode\n\n` +
    `_Reply with a number. Type *back* at any step to return here._`;

const ADMIN_PRODUCTION_MENU_TEXT =
    `🍞 *Production Menu*\n\n` +
    `1️⃣ Add a Supervisor\n` +
    `2️⃣ Remove a Supervisor\n` +
    `3️⃣ Add a new Product\n` +
    `4️⃣ Change accepted weights for a Product\n` +
    `5️⃣ Delete a Product\n` +
    `6️⃣ Change Iced/Creamed subtracted weight\n\n` +
    `_Reply with a number. Type *back* at any step to return to the main menu._`;

const ADMIN_TRANSPORT_MENU_TEXT =
    `🚚 *Transport Menu*\n\n` +
    `1️⃣ Add a Driver\n` +
    `2️⃣ Delete a Driver\n` +
    `3️⃣ Add a Vehicle\n` +
    `4️⃣ Delete a Vehicle\n` +
    `5️⃣ Insurance Management\n` +
    `6️⃣ Service Management\n` +
    `7️⃣ Edit Route\n` +
    `8️⃣ Edit Driver\n` +
    `9️⃣ Edit Vehicle\n` +
    `🔟 Expenses\n` +
    `1️⃣1️⃣ Job Cards\n\n` +
    `_Reply with a number. Type *back* at any step to return to the main menu._`;

async function startAdminMenu(sock, jid, senderNumber) {
    setSession(jid, { step: 'ADMIN_MENU', senderNumber });
    await sock.sendMessage(jid, { text: ADMIN_MENU_TEXT });
}

/** Re-show the menu and reset session step to ADMIN_MENU. */
async function backToMenu(sock, jid, session, reply, prefix = '') {
    setSession(jid, { step: 'ADMIN_MENU', senderNumber: session.senderNumber });
    await reply(`${prefix}${ADMIN_MENU_TEXT}`);
}

/**
 * Handle admin interactive flows.
 * @returns {Promise<boolean>} Return true if handled, false if not an active admin session.
 */
async function handleAdminStep(sock, msg, text, jid) {
    const session = getSession(jid);
    if (!session || !session.step.startsWith('ADMIN_')) return false;

    const reply = (message) => sock.sendMessage(jid, { text: message }, { quoted: msg });
    const input = text.trim();
    console.log(`[DEBUG] handleAdminStep: step=${session.step}, input="${input}"`);

    // ── Global back / cancel ──────────────────────────────────────────────────
    const lowerInput = input.toLowerCase();
    const isCancel = ['cancel', 'menu', '0'].includes(lowerInput);
    const isBack = lowerInput === 'back';

    if ((isCancel || isBack) && session.step !== 'ADMIN_MENU') {
        if (isCancel || !session.parentMenu || session.step === 'ADMIN_MENU_PRODUCTION' || session.step === 'ADMIN_MENU_TRANSPORT') {
            await backToMenu(sock, jid, session, reply, '↩️ Back to main menu.\n\n');
        } else if (session.parentMenu === 'PRODUCTION') {
            setSession(jid, { ...session, step: 'ADMIN_MENU_PRODUCTION' });
            await reply(`↩️ Back to Production menu.\n\n${ADMIN_PRODUCTION_MENU_TEXT}`);
        } else if (session.parentMenu === 'TRANSPORT') {
            setSession(jid, { ...session, step: 'ADMIN_MENU_TRANSPORT' });
            await reply(`↩️ Back to Transport menu.\n\n${ADMIN_TRANSPORT_MENU_TEXT}`);
        }
        return true;
    }

    try {
        switch (session.step) {
            case 'ADMIN_MENU': {
                const choice = parseInt(input, 10);
                if (choice === 1) {
                    setSession(jid, { ...session, step: 'ADMIN_MENU_PRODUCTION', parentMenu: 'PRODUCTION' });
                    await reply(ADMIN_PRODUCTION_MENU_TEXT);
                } else if (choice === 2) {
                    setSession(jid, { ...session, step: 'ADMIN_MENU_TRANSPORT', parentMenu: 'TRANSPORT' });
                    await reply(ADMIN_TRANSPORT_MENU_TEXT);
                } else if (choice === 0) {
                    clearSession(jid);
                    await reply(`👋 Exited Admin Mode.`);
                } else {
                    await reply(`❌ Invalid choice. Please reply with 1, 2, or 0.`);
                }
                return true;
            }

            case 'ADMIN_MENU_PRODUCTION': {
                const choice = parseInt(input, 10);
                if (choice === 1) {
                    setSession(jid, { ...session, step: 'ADMIN_ADD_SUPERVISOR_BRANCH' });
                    await reply(
                        `🏢 *Select Branch for New Supervisor*\n\n` +
                        `1️⃣ Harare\n` +
                        `2️⃣ Mutare\n` +
                        `3️⃣ Bulawayo\n\n` +
                        `_Reply with a number or type *back* to return._`
                    );
                } else if (choice === 2) {
                    setSession(jid, { ...session, step: 'ADMIN_REMOVE_SUPERVISOR_BRANCH' });
                    await reply(
                        `🏢 *Select Branch to Remove Supervisor From*\n\n` +
                        `1️⃣ Harare\n` +
                        `2️⃣ Mutare\n` +
                        `3️⃣ Bulawayo\n\n` +
                        `_Reply with a number or type *back* to return._`
                    );
                } else if (choice === 3) {
                    setSession(jid, { ...session, step: 'ADMIN_ADD_PRODUCT_NAME' });
                    await reply(
                        `🍞 *Add New Product*\n\nWhat is the name of the new product? (e.g. "Burger Buns (6)")\n\n` +
                        `_Type *back* to return to the menu._`
                    );
                } else if (choice === 4) {
                    const products = await getAllProducts();
                    setSession(jid, { ...session, step: 'ADMIN_SELECT_PRODUCT_UPDATE', list: products });
                    let msg = `⚖️ *Update Product Weights*\n\n`;
                    products.forEach((p, idx) => {
                        msg += `${NUMBER_EMOJIS[idx] || (idx + 1 + '.')} ${p.product_name} (${p.min_weight}g–${p.max_weight}g)\n`;
                    });
                    msg += `\n_Reply with the number of the product to update, or type *back*._`;
                    await reply(msg);
                } else if (choice === 5) {
                    const products = await getAllProducts();
                    if (products.length === 0) {
                        await backToMenu(sock, jid, session, reply, `❌ No products in the system.\n\n`);
                        return true;
                    }
                    setSession(jid, { ...session, step: 'ADMIN_DELETE_PRODUCT', list: products });
                    let msg = `🗑️ *Delete Product*\n\n`;
                    products.forEach((p, idx) => {
                        msg += `${NUMBER_EMOJIS[idx] || (idx + 1 + '.')} ${p.product_name}\n`;
                    });
                    msg += `\n_Reply with the number of the product to completely delete, or type *back*._\n\n⚠️ *Warning:* This cannot be undone!`;
                    await reply(msg);
                } else if (choice === 6) {
                    const creamedVal = await getSetting('finish_deduction_weight', '20');
                    const icedVal = await getSetting('iced_deduction_weight', '40');
                    setSession(jid, { ...session, step: 'ADMIN_EDIT_DEDUCTION_SUBMENU' });
                    await reply(
                        `🍰 *Change Subtracted Weight*\n\n` +
                        `1️⃣ Creamed  (currently *${creamedVal}g*)\n` +
                        `2️⃣ Iced  (currently *${icedVal}g*)\n\n` +
                        `Reply with *1* or *2*, or type *back*.*`
                    );
                } else {
                    await reply(`❌ Invalid choice. Please reply with 1–6.`);
                }
                return true;
            }

            case 'ADMIN_MENU_TRANSPORT': {
                const choice = parseInt(input, 10);
                if (choice === 1) {
                    setSession(jid, { ...session, step: 'ADMIN_ADD_DRIVER_ID' });
                    await reply(
                        `🚚 *Add New Driver*\n\nWhat is the Driver's ID number? (e.g. "617859")\n\n` +
                        `_Type *back* to return to the menu._`
                    );
                } else if (choice === 2) {
                    const drivers = await getAllDrivers();
                    if (drivers.length === 0) {
                        await backToMenu(sock, jid, session, reply, `❌ No drivers in the system.\n\n`);
                        return true;
                    }
                    setSession(jid, { ...session, step: 'ADMIN_DELETE_DRIVER_SELECT', list: drivers });
                    let msg = `🗑️ *Delete Driver*\n\n`;
                    drivers.forEach((d, idx) => {
                        msg += `${NUMBER_EMOJIS[idx] || (idx + 1 + '.')} ${d.name} (${d.id})\n`;
                    });
                    msg += `\n_Reply with the number of the driver to remove, or type *back*._`;
                    await reply(msg);
                } else if (choice === 3) {
                    setSession(jid, { ...session, step: 'ADMIN_ADD_VEHICLE_REG' });
                    await reply(
                        `🚐 *Add New Vehicle*\n\nWhat is the vehicle's registration number? (e.g. "AES6291")\n\n` +
                        `_Type *back* to return to the menu._`
                    );
                } else if (choice === 4) {
                    const vehicles = await getAllActiveVehicles();
                    if (vehicles.length === 0) {
                        await backToMenu(sock, jid, session, reply, `❌ No active vehicles in the system.\n\n`);
                        return true;
                    }
                    setSession(jid, { ...session, step: 'ADMIN_DELETE_VEHICLE_SELECT', list: vehicles });
                    let msg = `🗑️ *Delete Vehicle*\n\n`;
                    vehicles.forEach((v, idx) => {
                        const name = v.nickname ? `${v.make} ${v.model} (${v.nickname})` : `${v.make} ${v.model}`;
                        msg += `${NUMBER_EMOJIS[idx] || (idx + 1 + '.')} ${name} [${v.registration}]\n`;
                    });
                    msg += `\n_Reply with the number of the vehicle to remove, or type *back*._`;
                    await reply(msg);
                } else if (choice === 5) {
                    // Insurance Management
                    setSession(jid, { ...session, step: 'ADMIN_INSURANCE_MENU' });
                    await reply(
                        `🛡️ *Insurance Management*\n\n` +
                        `1️⃣ View Insurance Status\n` +
                        `2️⃣ Renew Insurance\n\n` +
                        `_Reply with a number or type *back*._`
                    );
                } else if (choice === 6) {
                    // Service Management
                    setSession(jid, { ...session, step: 'ADMIN_SERVICE_MENU' });
                    await reply(
                        `🔧 *Service Management*\n\n` +
                        `1️⃣ View service status\n` +
                        `2️⃣ Log a completed service\n` +
                        `3️⃣ Current mileage\n\n` +
                        `_Reply with a number or type *back*._`
                    );
                } else if (choice === 7) {
                    setSession(jid, { ...session, step: 'ADMIN_EDIT_ROUTE_MENU' });
                    await reply(
                        `🛣️ *Edit Route*\n\n` +
                        `1️⃣ Edit existing route\n` +
                        `2️⃣ Add new route\n\n` +
                        `_Reply with a number or type *back*._`
                    );
                } else if (choice === 8) {
                    setSession(jid, { ...session, step: 'ADMIN_EDIT_DRIVER_MENU' });
                    await reply(
                        `👨‍✈️ *Edit Driver*\n\n` +
                        `1️⃣ Edit driver branch\n` +
                        `2️⃣ Edit driver ID\n\n` +
                        `_Reply with a number or type *back*._`
                    );
                } else if (choice === 9) {
                    const vehicles = await getAllActiveVehicles();
                    if (vehicles.length === 0) {
                        await backToMenu(sock, jid, session, reply, `❌ No active vehicles in the system.\n\n`);
                        return true;
                    }
                    setSession(jid, { ...session, step: 'ADMIN_EDIT_VEHICLE_SELECT', list: vehicles });
                    let msg = `🚐 *Edit Vehicle - Select Vehicle*\n\n`;
                    vehicles.forEach((v, idx) => {
                        const name = v.nickname ? `${v.make} ${v.model} (${v.nickname})` : `${v.make} ${v.model}`;
                        msg += `${NUMBER_EMOJIS[idx] || (idx + 1 + '.')} ${name} [${v.registration}] - ${v.branch}\n`;
                    });
                    msg += `\n_Reply with the number of the vehicle to edit, or type *back*._`;
                    await reply(msg);
                } else if (choice === 10) {
                    setSession(jid, { ...session, step: 'ADMIN_EXPENSE_BRANCH_SELECTION' });
                    await reply(
                        `💰 *Custom Expense Report*\n\n` +
                        `Select the branch you want to view expenses for:\n\n` +
                        `1️⃣ Choose Branch\n` +
                        `2️⃣ All\n\n` +
                        `_Reply with a number or type *back* to return._`
                    );
                } else if (choice === 11) {
                    setSession(jid, { ...session, step: 'ADMIN_JC_BRANCH_SELECTION' });
                    await reply(
                        `🧾 *Job Cards Report*\n\n` +
                        `Select the branch you want to view job cards for:\n\n` +
                        `1️⃣ Choose Branch\n` +
                        `2️⃣ All\n\n` +
                        `_Reply with a number or type *back* to return._`
                    );
                } else {
                    await reply(`❌ Invalid choice. Please reply with 1–11.`);
                }
                return true;
            }

            // --- Expense Management ---
            case 'ADMIN_EXPENSE_BRANCH_SELECTION': {
                const choice = parseInt(input, 10);
                if (choice === 1) {
                    setSession(jid, { ...session, step: 'ADMIN_EXPENSE_BRANCH_PICK' });
                    await reply(
                        `🏢 *Select Branch*\n\n` +
                        `1️⃣ Harare\n` +
                        `2️⃣ Mutare\n` +
                        `3️⃣ Bulawayo\n\n` +
                        `_Reply with a number or type *back* to return._`
                    );
                } else if (choice === 2) {
                    setSession(jid, { ...session, step: 'ADMIN_EXPENSE_START_DATE', expenseBranch: 'all' });
                    await reply(
                        `💰 *Custom Expense Report - All Branches*\n\n` +
                        `Please enter the *Start Date* for the report in the format *dd/mm/yyyy* (e.g. 01/04/2026).\n\n` +
                        `_Type *back* to return._`
                    );
                } else {
                    await reply(`❌ Invalid choice. Please reply with 1 or 2.`);
                }
                return true;
            }

            case 'ADMIN_EXPENSE_BRANCH_PICK': {
                const branches = { 1: 'Harare', 2: 'Mutare', 3: 'Bulawayo' };
                const choice = parseInt(input, 10);
                const branch = branches[choice];
                if (!branch) {
                    await reply(`❌ Invalid choice. Reply with 1, 2, or 3.\n\n_Type *back* to return._`);
                    return true;
                }
                setSession(jid, { ...session, step: 'ADMIN_EXPENSE_START_DATE', expenseBranch: branch });
                await reply(
                    `💰 *Custom Expense Report - ${branch}*\n\n` +
                    `Please enter the *Start Date* for the report in the format *dd/mm/yyyy* (e.g. 01/04/2026).\n\n` +
                    `_Type *back* to return._`
                );
                return true;
            }

            case 'ADMIN_EXPENSE_START_DATE': {
                // Validate dd/mm/yyyy
                const dateRegex = /^(\d{2})\/(\d{2})\/(\d{4})$/;
                const match = input.match(dateRegex);
                if (!match) {
                    await reply(`❌ Invalid format. Please enter the date exactly like *dd/mm/yyyy* (e.g. 01/04/2026).\n\n_Type *back* to return._`);
                    return true;
                }
                // Construct ISO compatible start string (YYYY-MM-DD)
                const startStr = `${match[3]}-${match[2]}-${match[1]}`;
                if (isNaN(Date.parse(startStr))) {
                    await reply(`❌ Invalid date. Please try again.\n\n_Type *back* to return._`);
                    return true;
                }
                setSession(jid, { ...session, step: 'ADMIN_EXPENSE_END_DATE', tempStartDateStr: startStr, tempStartDateDisplay: input });
                await reply(`Start Date: *${input}*\n\nPlease enter the *End Date* in the format *dd/mm/yyyy* (e.g. 30/04/2026):`);
                return true;
            }

            case 'ADMIN_EXPENSE_END_DATE': {
                const dateRegex = /^(\d{2})\/(\d{2})\/(\d{4})$/;
                const match = input.match(dateRegex);
                if (!match) {
                    await reply(`❌ Invalid format. Please enter the date exactly like *dd/mm/yyyy*.\n\n_Type *back* to return._`);
                    return true;
                }
                const endStr = `${match[3]}-${match[2]}-${match[1]}`;
                if (isNaN(Date.parse(endStr))) {
                    await reply(`❌ Invalid date. Please try again.\n\n_Type *back* to return._`);
                    return true;
                }
                
                // Compare dates
                if (new Date(endStr) < new Date(session.tempStartDateStr)) {
                     await reply(`❌ End Date cannot be before Start Date. Please enter a valid End Date.\n\n_Type *back* to return._`);
                     return true;
                }

                const branch = session.expenseBranch || 'all';
                const branchDisplay = branch === 'all' ? 'All Branches' : branch;

                // Branch is already stored as a full name ('Harare', 'Mutare', 'Bulawayo')
                const dbBranch = branch; // pass through as-is ('all' or full name)

                await reply(`⏳ *Fetching ${branchDisplay} expenses for ${session.tempStartDateDisplay} to ${input}...* Please wait.`);

                try {
                    const expenses = await getExpensesByDateRange(session.tempStartDateStr, endStr, dbBranch);
                    
                    if (!expenses || expenses.length === 0) {
                        await backToMenu(sock, jid, session, reply, `📭 No expenses were found for *${branchDisplay}* between *${session.tempStartDateDisplay}* and *${input}*.\n\n`);
                        return true;
                    }

                    // Calculate total
                    const totalAmount = expenses.reduce((sum, exp) => sum + Number(exp.amount), 0);
                    
                    // Generate Image
                    const imageBuffer = await generateExpenseImageReport(
                        expenses,
                        session.tempStartDateDisplay,
                        input,
                        totalAmount,
                        branchDisplay
                    );

                    // Send Image
                    await sock.sendMessage(jid, {
                        image: imageBuffer,
                        caption: `💰 *Vehicle Expense Report - ${branchDisplay}*\nFrom: ${session.tempStartDateDisplay}\nTo: ${input}\n\nTotal Expenses: *$${totalAmount.toFixed(2)}*\n\n_Returning to main menu..._`
                    });

                    // Reset session back to menu silently
                    setSession(jid, { step: 'ADMIN_MENU', senderNumber: session.senderNumber });

                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to generate report:*\n${err.message}\n\n`);
                }
                return true;
            }

            // --- Job Cards Report ---
            case 'ADMIN_JC_BRANCH_SELECTION': {
                const choice = parseInt(input, 10);
                if (choice === 1) {
                    setSession(jid, { ...session, step: 'ADMIN_JC_BRANCH_PICK' });
                    await reply(
                        `🏢 *Select Branch*\n\n` +
                        `1️⃣ Harare\n` +
                        `2️⃣ Mutare\n` +
                        `3️⃣ Bulawayo\n\n` +
                        `_Reply with a number or type *back* to return._`
                    );
                } else if (choice === 2) {
                    setSession(jid, { ...session, step: 'ADMIN_JC_START_DATE', jcBranch: 'all' });
                    await reply(
                        `🧾 *Job Cards Report - All Branches*\n\n` +
                        `Please enter the *Start Date* for the report in the format *dd/mm/yyyy* (e.g. 01/04/2026).\n\n` +
                        `_Type *back* to return._`
                    );
                } else {
                    await reply(`❌ Invalid choice. Please reply with 1 or 2.`);
                }
                return true;
            }

            case 'ADMIN_JC_BRANCH_PICK': {
                const branches = { 1: 'Harare', 2: 'Mutare', 3: 'Bulawayo' };
                const choice = parseInt(input, 10);
                const branch = branches[choice];
                if (!branch) {
                    await reply(`❌ Invalid choice. Reply with 1, 2, or 3.\n\n_Type *back* to return._`);
                    return true;
                }
                setSession(jid, { ...session, step: 'ADMIN_JC_START_DATE', jcBranch: branch });
                await reply(
                    `🧾 *Job Cards Report - ${branch}*\n\n` +
                    `Please enter the *Start Date* for the report in the format *dd/mm/yyyy* (e.g. 01/04/2026).\n\n` +
                    `_Type *back* to return._`
                );
                return true;
            }

            case 'ADMIN_JC_START_DATE': {
                // Validate dd/mm/yyyy
                const dateRegex = /^(\d{2})\/(\d{2})\/(\d{4})$/;
                const match = input.match(dateRegex);
                if (!match) {
                    await reply(`❌ Invalid format. Please enter the date exactly like *dd/mm/yyyy* (e.g. 01/04/2026).\n\n_Type *back* to return._`);
                    return true;
                }
                // Construct ISO compatible start string (YYYY-MM-DD)
                const startStr = `${match[3]}-${match[2]}-${match[1]}`;
                if (isNaN(Date.parse(startStr))) {
                    await reply(`❌ Invalid date. Please try again.\n\n_Type *back* to return._`);
                    return true;
                }
                setSession(jid, { ...session, step: 'ADMIN_JC_END_DATE', tempStartDateStr: startStr, tempStartDateDisplay: input });
                await reply(`Start Date: *${input}*\n\nPlease enter the *End Date* in the format *dd/mm/yyyy* (e.g. 30/04/2026):`);
                return true;
            }

            case 'ADMIN_JC_END_DATE': {
                const dateRegex = /^(\d{2})\/(\d{2})\/(\d{4})$/;
                const match = input.match(dateRegex);
                if (!match) {
                    await reply(`❌ Invalid format. Please enter the date exactly like *dd/mm/yyyy*.\n\n_Type *back* to return._`);
                    return true;
                }
                const endStr = `${match[3]}-${match[2]}-${match[1]}`;
                if (isNaN(Date.parse(endStr))) {
                    await reply(`❌ Invalid date. Please try again.\n\n_Type *back* to return._`);
                    return true;
                }
                
                // Compare dates
                if (new Date(endStr) < new Date(session.tempStartDateStr)) {
                     await reply(`❌ End Date cannot be before Start Date. Please enter a valid End Date.\n\n_Type *back* to return._`);
                     return true;
                }

                const branch = session.jcBranch || 'all';
                const branchDisplay = branch === 'all' ? 'All Branches' : branch;

                // Job cards filter by vehicle branch, which stores full names ('Harare', 'Mutare', 'Bulawayo')
                const dbBranch = branch === 'all' ? 'all' : branch;

                await reply(`⏳ *Fetching ${branchDisplay} job cards for ${session.tempStartDateDisplay} to ${input}...* Please wait.`);

                try {
                    const jobCards = await getJobCardsByDateRange(session.tempStartDateStr, endStr, dbBranch);
                    
                    if (!jobCards || jobCards.length === 0) {
                        await backToMenu(sock, jid, session, reply, `📭 No job cards were found for *${branchDisplay}* between *${session.tempStartDateDisplay}* and *${input}*.\n\n`);
                        return true;
                    }

                    // Calculate total
                    const totalAmount = jobCards.reduce((sum, jc) => sum + parsePrice(jc.price), 0);
                    
                    // Generate Image
                    const imageBuffer = await generateJobCardImageReport(
                        jobCards,
                        session.tempStartDateDisplay,
                        input,
                        totalAmount,
                        branchDisplay
                    );

                    // Send Image
                    await sock.sendMessage(jid, {
                        image: imageBuffer,
                        caption: `🧾 *Job Cards Report - ${branchDisplay}*\nFrom: ${session.tempStartDateDisplay}\nTo: ${input}\n\nTotal Cost: *$${totalAmount.toFixed(2)}*\n\n_Returning to main menu..._`
                    });

                    // Reset session back to menu silently
                    setSession(jid, { step: 'ADMIN_MENU', senderNumber: session.senderNumber });

                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to generate job cards report:*\n${err.message}\n\n`);
                }
                return true;
            }

            // --- Supervisor Management ---
            case 'ADMIN_ADD_SUPERVISOR_BRANCH': {
                const branches = { 1: 'Harare', 2: 'Mutare', 3: 'Bulawayo' };
                const choice = parseInt(input, 10);
                const branch = branches[choice];
                if (!branch) {
                    await reply(`❌ Invalid choice. Reply with 1, 2, or 3.\n\n_Type *back* to return._`);
                    return true;
                }
                setSession(jid, { ...session, step: 'ADMIN_ADD_SUPERVISOR_PHONE', branch });
                await reply(
                    `➕ *Add Supervisor - ${branch}*\n\n` +
                    `Enter the new supervisor's full WhatsApp number including country code, but no '+' sign (e.g. 263712345678).\n\n` +
                    `_Type *back* to return to the menu._`
                );
                return true;
            }

            case 'ADMIN_ADD_SUPERVISOR_PHONE': {
                const num = input.replace(/\D/g, '');
                if (num.length < 10) {
                    await reply(`❌ Invalid number. Enter exactly like: 263712345678\n\n_Type *back* to return to the menu._`);
                    return true;
                }
                await addSupervisor(num, session.branch);
                await backToMenu(sock, jid, session, reply, `✅ Supervisor +${num} has been added to *${session.branch}*.\n\n`);
                return true;
            }

            case 'ADMIN_REMOVE_SUPERVISOR_BRANCH': {
                const branches = { 1: 'Harare', 2: 'Mutare', 3: 'Bulawayo' };
                const choice = parseInt(input, 10);
                const branch = branches[choice];
                if (!branch) {
                    await reply(`❌ Invalid choice. Reply with 1, 2, or 3.\n\n_Type *back* to return._`);
                    return true;
                }

                const supervisors = await getAllSupervisors(branch);
                if (supervisors.length === 0) {
                    await backToMenu(sock, jid, session, reply, `❌ No supervisors are currently in the *${branch}* system.\n\n`);
                    return true;
                }
                setSession(jid, { ...session, step: 'ADMIN_REMOVE_SUPERVISOR_SELECT', list: supervisors, branch });
                let msg = `➖ *Remove Supervisor - ${branch}*\n\n`;
                supervisors.forEach((s, idx) => {
                    msg += `${NUMBER_EMOJIS[idx] || (idx + 1 + '.')} +${s.phone_number}\n`;
                });
                msg += `\n_Reply with the number to remove, or type *back* to return._`;
                await reply(msg);
                return true;
            }

            case 'ADMIN_REMOVE_SUPERVISOR_SELECT': {
                const idx = parseInt(input, 10) - 1;
                if (isNaN(idx) || idx < 0 || idx >= session.list.length) {
                    await reply(`❌ Invalid choice. Enter a number from the list, or type *back*._`);
                    return true;
                }
                const num = session.list[idx].phone_number;
                await removeSupervisor(num);
                await backToMenu(sock, jid, session, reply, `✅ Supervisor +${num} removed from *${session.branch}*.\n\n`);
                return true;
            }

            // --- Product Management ---
            case 'ADMIN_ADD_PRODUCT_NAME': {
                setSession(jid, { ...session, step: 'ADMIN_ADD_PRODUCT_MIN', tempName: input });
                await reply(
                    `Product Name: *${input}*\n\n` +
                    `Now, what is the *MINIMUM* accepted weight in grams? (e.g. 155)\n\n` +
                    `_Type *back* to return to the menu._`
                );
                return true;
            }
            case 'ADMIN_ADD_PRODUCT_MIN': {
                const min = parseFloat(input);
                if (isNaN(min) || min <= 0) {
                    await reply(`❌ Enter a valid number.\n\n_Type *back* to return to the menu._`);
                    return true;
                }
                setSession(jid, { ...session, step: 'ADMIN_ADD_PRODUCT_MAX', tempMin: min });
                await reply(
                    `Minimum: *${min}g*\n\n` +
                    `Now, what is the *MAXIMUM* accepted weight in grams? (e.g. 165)\n\n` +
                    `_Type *back* to return to the menu._`
                );
                return true;
            }
            case 'ADMIN_ADD_PRODUCT_MAX': {
                const max = parseFloat(input);
                if (isNaN(max) || max < session.tempMin) {
                    await reply(`❌ Enter a valid maximum weight (must be ≥ ${session.tempMin}g).\n\n_Type *back* to return to the menu._`);
                    return true;
                }
                await addProduct(session.tempName, session.tempMin, max);
                await backToMenu(sock, jid, session, reply, `✅ *Product Added!*\n${session.tempName}: ${session.tempMin}g – ${max}g\n\n`);
                return true;
            }

            // --- Product Weight Updating ---
            case 'ADMIN_SELECT_PRODUCT_UPDATE': {
                const idx = parseInt(input, 10) - 1;
                if (isNaN(idx) || idx < 0 || idx >= session.list.length) {
                    await reply(`❌ Invalid choice. Enter a number from the list, or type *back*._`);
                    return true;
                }
                const selected = session.list[idx];
                setSession(jid, { ...session, step: 'ADMIN_UPDATE_PRODUCT_MIN', selectedProduct: selected });
                await reply(
                    `Updating *${selected.product_name}* (Current: ${selected.min_weight}g–${selected.max_weight}g).\n\n` +
                    `Enter the new *MINIMUM* weight limit:\n\n` +
                    `_Type *back* to return to the menu._`
                );
                return true;
            }
            case 'ADMIN_UPDATE_PRODUCT_MIN': {
                const min = parseFloat(input);
                if (isNaN(min) || min <= 0) {
                    await reply(`❌ Enter a valid number.\n\n_Type *back* to return to the menu._`);
                    return true;
                }
                setSession(jid, { ...session, step: 'ADMIN_UPDATE_PRODUCT_MAX', tempMin: min });
                await reply(
                    `New Minimum: *${min}g*\n\n` +
                    `Enter the new *MAXIMUM* weight limit:\n\n` +
                    `_Type *back* to return to the menu._`
                );
                return true;
            }
            case 'ADMIN_UPDATE_PRODUCT_MAX': {
                const max = parseFloat(input);
                if (isNaN(max) || max < session.tempMin) {
                    await reply(`❌ Enter a valid maximum weight (must be ≥ ${session.tempMin}g).\n\n_Type *back* to return to the menu._`);
                    return true;
                }
                const selected = session.selectedProduct;
                await updateProductRange(selected.id, session.tempMin, max);
                await backToMenu(sock, jid, session, reply,
                    `✅ *Product Updated!*\n${selected.product_name}: ${session.tempMin}g – ${max}g\n\n`
                );
                return true;
            }

            case 'ADMIN_DELETE_PRODUCT': {
                const idx = parseInt(input, 10) - 1;
                if (isNaN(idx) || idx < 0 || idx >= session.list.length) {
                    await reply(`❌ Invalid choice. Enter a number from the list, or type *back*._`);
                    return true;
                }
                const selected = session.list[idx];
                try {
                    await deleteProduct(selected.id);
                    await backToMenu(sock, jid, session, reply, `✅ *Product Deleted!*\n${selected.product_name} was removed successfully.\n\n`);
                } catch (err) {
                    // This can happen if foreign key constraints fail on weight_records
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to delete!*\nThe product cannot be deleted because it already has weight records linked to it.\n\n`);
                }
                return true;
            }

            case 'ADMIN_EDIT_DEDUCTION_SUBMENU': {
                if (input === '1') {
                    const currentVal = await getSetting('finish_deduction_weight', '20');
                    setSession(jid, { ...session, step: 'ADMIN_EDIT_CREAMED_WEIGHT' });
                    await reply(
                        `🍰 *Creamed Deduction*\n\n` +
                        `Current: *${currentVal}g*\n\n` +
                        `Enter the new weight in grams to subtract for Creamed products:\n\n` +
                        `_Type *back* to return._`
                    );
                } else if (input === '2') {
                    const currentVal = await getSetting('iced_deduction_weight', '40');
                    setSession(jid, { ...session, step: 'ADMIN_EDIT_ICED_WEIGHT' });
                    await reply(
                        `🧊 *Iced Deduction*\n\n` +
                        `Current: *${currentVal}g*\n\n` +
                        `Enter the new weight in grams to subtract for Iced products:\n\n` +
                        `_Type *back* to return._`
                    );
                } else {
                    await reply(`❌ Please reply *1* for Creamed or *2* for Iced.\n\n_Type *back* to return to the menu._`);
                }
                return true;
            }

            case 'ADMIN_EDIT_CREAMED_WEIGHT': {
                const newDeduction = parseFloat(input);
                if (isNaN(newDeduction) || newDeduction < 0) {
                    await reply(`❌ Enter a valid positive number.\n\n_Type *back* to return to the menu._`);
                    return true;
                }
                try {
                    await updateSetting('finish_deduction_weight', newDeduction.toString());
                    await backToMenu(sock, jid, session, reply, `✅ *Creamed Deduction Updated!*\nCreamed products will now subtract *${newDeduction}g*.\n\n`);
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to update setting:*\n${err.message}\n\n`);
                }
                return true;
            }

            case 'ADMIN_EDIT_ICED_WEIGHT': {
                const newDeduction = parseFloat(input);
                if (isNaN(newDeduction) || newDeduction < 0) {
                    await reply(`❌ Enter a valid positive number.\n\n_Type *back* to return to the menu._`);
                    return true;
                }
                try {
                    await updateSetting('iced_deduction_weight', newDeduction.toString());
                    await backToMenu(sock, jid, session, reply, `✅ *Iced Deduction Updated!*\nIced products will now subtract *${newDeduction}g*.\n\n`);
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to update setting:*\n${err.message}\n\n`);
                }
                return true;
            }

            // --- Driver Management ---
            case 'ADMIN_ADD_DRIVER_ID': {
                setSession(jid, { ...session, step: 'ADMIN_ADD_DRIVER_NAME', tempId: input });
                await reply(
                    `Driver ID: *${input}*\n\n` +
                    `Now, what is the *NAME* of the driver?\n\n` +
                    `_Type *back* to return to the menu._`
                );
                return true;
            }
            case 'ADMIN_ADD_DRIVER_NAME': {
                setSession(jid, { ...session, step: 'ADMIN_ADD_DRIVER_BRANCH', tempName: input });
                await reply(
                    `Driver Name: *${input}*\n\n` +
                    `Finally, select the *BRANCH* for this driver:\n\n` +
                    `1️⃣ Harare\n` +
                    `2️⃣ Mutare\n` +
                    `3️⃣ Bulawayo\n\n` +
                    `_Reply with a number or type *back*._`
                );
                return true;
            }
            case 'ADMIN_ADD_DRIVER_BRANCH': {
                const branches = { 1: 'Harare', 2: 'Mutare', 3: 'Bulawayo' };
                const choice = parseInt(input, 10);
                const branch = branches[choice];
                if (!branch) {
                    await reply(`❌ Invalid choice. Reply with 1, 2, or 3.\n\n_Type *back* to return._`);
                    return true;
                }
                try {
                    await addDriver(session.tempId, session.tempName, branch);
                    await backToMenu(sock, jid, session, reply, `✅ *Driver Added!*\n${session.tempName} (${session.tempId}) - ${branch}\n\n`);
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to add driver:*\n${err.message}\n\n`);
                }
                return true;
            }
            case 'ADMIN_DELETE_DRIVER_SELECT': {
                const idx = parseInt(input, 10) - 1;
                if (isNaN(idx) || idx < 0 || idx >= session.list.length) {
                    await reply(`❌ Invalid choice. Enter a number from the list, or type *back*._`);
                    return true;
                }
                const selected = session.list[idx];
                try {
                    await deleteDriver(selected.id);
                    await backToMenu(sock, jid, session, reply, `✅ *Driver Deleted!*\nDriver ${selected.name} (${selected.id}) was removed.\n\n`);
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to delete driver:*\n${err.message}\n\n`);
                }
                return true;
            }

            // --- Vehicle Management ---
            case 'ADMIN_ADD_VEHICLE_REG': {
                setSession(jid, { ...session, step: 'ADMIN_ADD_VEHICLE_MAKE', tempReg: input.toUpperCase() });
                await reply(
                    `Registration: *${input.toUpperCase()}*\n\n` +
                    `What is the vehicle's *MAKE*? (e.g. "Mercedes Benz")\n\n` +
                    `_Type *back* to return to the menu._`
                );
                return true;
            }
            case 'ADMIN_ADD_VEHICLE_MAKE': {
                setSession(jid, { ...session, step: 'ADMIN_ADD_VEHICLE_MODEL', tempMake: input });
                await reply(
                    `Make: *${input}*\n\n` +
                    `What is the vehicle's *MODEL*? (e.g. "Sprinter")\n\n` +
                    `_Type *back* to return to the menu._`
                );
                return true;
            }
            case 'ADMIN_ADD_VEHICLE_MODEL': {
                setSession(jid, { ...session, step: 'ADMIN_ADD_VEHICLE_NICKNAME', tempModel: input });
                await reply(
                    `Model: *${input}*\n\n` +
                    `Enter a *NICKNAME* for this vehicle (or type "none"): (e.g. "Yellow Container")\n\n` +
                    `_Type *back* to return to the menu._`
                );
                return true;
            }
            case 'ADMIN_ADD_VEHICLE_NICKNAME': {
                const nickname = input.toLowerCase() === 'none' ? '' : input;
                setSession(jid, { ...session, step: 'ADMIN_ADD_VEHICLE_BRANCH', tempNickname: nickname });
                await reply(
                    `Nickname: *${nickname || '(None)'}*\n\n` +
                    `Finally, select the *BRANCH* for this vehicle:\n\n` +
                    `1️⃣ Harare\n` +
                    `2️⃣ Mutare\n` +
                    `3️⃣ Bulawayo\n\n` +
                    `_Reply with a number or type *back*._`
                );
                return true;
            }
            case 'ADMIN_ADD_VEHICLE_BRANCH': {
                const branches = { 1: 'Harare', 2: 'Mutare', 3: 'Bulawayo' };
                const choice = parseInt(input, 10);
                const branch = branches[choice];
                if (!branch) {
                    await reply(`❌ Invalid choice. Reply with 1, 2, or 3.\n\n_Type *back* to return._`);
                    return true;
                }
                try {
                    await addVehicle({
                        registration: session.tempReg,
                        make: session.tempMake,
                        model: session.tempModel,
                        nickname: session.tempNickname,
                        branch: branch
                    });
                    await backToMenu(sock, jid, session, reply, `✅ *Vehicle Added!*\n${session.tempMake} ${session.tempModel} (${session.tempReg}) - ${branch}\n\n`);
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to add vehicle:*\n${err.message}\n\n`);
                }
                return true;
            }
            case 'ADMIN_DELETE_VEHICLE_SELECT': {
                const idx = parseInt(input, 10) - 1;
                if (isNaN(idx) || idx < 0 || idx >= session.list.length) {
                    await reply(`❌ Invalid choice. Enter a number from the list, or type *back*._`);
                    return true;
                }
                const selected = session.list[idx];
                try {
                    await deleteVehicle(selected.registration);
                    await backToMenu(sock, jid, session, reply, `✅ *Vehicle Deleted!*\nVehicle ${selected.registration} was removed.\n\n`);
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to delete vehicle:*\n${err.message}\n\n`);
                }
                return true;
            }

            // --- Insurance Management ---
            case 'ADMIN_INSURANCE_MENU': {
                const choice = parseInt(input, 10);
                if (choice === 1) {
                    // View all vehicle insurance status
                    const allInsurance = await getAllInsuranceStatus();
                    const today = new Date().toISOString().split('T')[0];
                    let msg = `🛡️ *Vehicle Insurance Status*\n\n`;
                    allInsurance.forEach(v => {
                        const ins = v.vehicle_insurance && v.vehicle_insurance.length > 0 ? v.vehicle_insurance[0] : null;
                        const name = `${v.make} ${v.nickname || v.registration}`;
                        if (!ins) {
                            msg += `🔴 *${name}* [${v.registration}]\n   _No insurance on record_\n`;
                        } else {
                            const dueDate = ins.insurance_due;
                            const isExpired = dueDate < today;
                            const emoji = isExpired ? '🔴' : '🟢';
                            const status = isExpired ? 'EXPIRED' : 'Active';
                            msg += `${emoji} *${name}* [${v.registration}]\n   Policy: ${ins.policy_number || 'N/A'} | Expires: ${dueDate} (${status})\n`;
                        }
                    });
                    await reply(msg);
                    await backToMenu(sock, jid, session, reply, `\n`);
                } else if (choice === 2) {
                    // Renew insurance – pick a vehicle
                    const vehicles = await getAllActiveVehicles();
                    if (vehicles.length === 0) {
                        await backToMenu(sock, jid, session, reply, `❌ No active vehicles found.\n\n`);
                        return true;
                    }
                    setSession(jid, { ...session, step: 'ADMIN_RENEW_INSURANCE_SELECT', list: vehicles });
                    let msg = `🛡️ *Renew Insurance — Select Vehicle*\n\n`;
                    vehicles.forEach((v, idx) => {
                        const name = v.nickname ? `${v.make} ${v.nickname}` : `${v.make} ${v.model}`;
                        msg += `${NUMBER_EMOJIS[idx] || (idx + 1 + '.')} ${name} [${v.registration}]\n`;
                    });
                    msg += `\n_Reply with the number of the vehicle, or type *back*._`;
                    await reply(msg);
                } else {
                    await reply(`❌ Invalid choice. Reply with 1 or 2, or type *back*._`);
                }
                return true;
            }

            case 'ADMIN_RENEW_INSURANCE_SELECT': {
                const idx = parseInt(input, 10) - 1;
                if (isNaN(idx) || idx < 0 || idx >= session.list.length) {
                    await reply(`❌ Invalid choice. Enter a number from the list, or type *back*._`);
                    return true;
                }
                const selected = session.list[idx];
                setSession(jid, { ...session, step: 'ADMIN_RENEW_INSURANCE_EXPIRY', selectedVehicle: selected });
                await reply(
                    `🛡️ *Renew Insurance — ${selected.make} ${selected.nickname || selected.registration}*\n\n` +
                    `Enter the new *EXPIRY DATE* for the insurance:\n` +
                    `Format: YYYY-MM-DD (e.g. 2026-12-31)\n\n` +
                    `_Type *back* to return._`
                );
                return true;
            }

            case 'ADMIN_RENEW_INSURANCE_EXPIRY': {
                // Validate YYYY-MM-DD
                const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
                if (!dateRegex.test(input) || isNaN(Date.parse(input))) {
                    await reply(`❌ Invalid date format. Please use YYYY-MM-DD (e.g. 2026-12-31).\n\n_Type *back* to return._`);
                    return true;
                }
                setSession(jid, { ...session, step: 'ADMIN_RENEW_INSURANCE_POLICY', tempExpiry: input });
                await reply(
                    `Expiry Date: *${input}*\n\n` +
                    `Enter the *POLICY NUMBER* (or type "none" to skip):\n\n` +
                    `_Type *back* to return._`
                );
                return true;
            }

            case 'ADMIN_RENEW_INSURANCE_POLICY': {
                const policy = input.toLowerCase() === 'none' ? null : input;
                const v = session.selectedVehicle;
                try {
                    await upsertInsurance(v.registration, session.tempExpiry, policy);
                    await backToMenu(sock, jid, session, reply,
                        `✅ *Insurance Updated!*\n` +
                        `*${v.make} ${v.nickname || v.registration}* [${v.registration}]\n` +
                        `Expires: ${session.tempExpiry}\n` +
                        `Policy: ${policy || 'N/A'}\n\n`
                    );
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to update insurance:*\n${err.message}\n\n`);
                }
                return true;
            }

            // --- Service Management ---
            case 'ADMIN_SERVICE_MENU': {
                const choice = parseInt(input, 10);
                if (choice === 1) {
                    // View all vehicle service status
                    const allService = await getVehicleServiceStatus();
                    const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
                    let msg = `🔧 *Vehicle Service Status — ${today}*\n\n`;
                    allService.forEach((v, idx) => {
                        const name = v.nickname ? `${v.nickname} (${v.registration}) — ${v.make}` : `${v.registration} — ${v.make}`;
                        const kmSince = Math.round(v.km_since_service).toLocaleString();
                        let statusLine;
                        if (v.status === 'OVERDUE') {
                            const over = Math.round(v.km_since_service - 5000);
                            statusLine = `   Status: 🔴 OVERDUE by ${over.toLocaleString()} km`;
                        } else if (v.status === 'DUE_SOON') {
                            statusLine = `   Status: ⚠️ DUE SOON — ${Math.round(v.km_left).toLocaleString()} km remaining`;
                        } else {
                            statusLine = `   Status: ✅ OK — ${Math.round(v.km_left).toLocaleString()} km remaining`;
                        }
                        msg += `${idx + 1}. *${name}*\n   Km since service: ${kmSince} km\n${statusLine}\n\n`;
                    });
                    // Store the list in session so admin can reply with a number to log a service
                    setSession(jid, { ...session, step: 'ADMIN_LOG_SERVICE_SELECT', list: allService });
                    msg += `_Reply with a vehicle number to log a service, or *back* to return._`;
                    await reply(msg);
                } else if (choice === 2) {
                    // Directly go to log service — fetch list
                    const vehicles2 = await getVehicleServiceStatus();
                    if (vehicles2.length === 0) {
                        await backToMenu(sock, jid, session, reply, `❌ No active vehicles found.\n\n`);
                        return true;
                    }
                    setSession(jid, { ...session, step: 'ADMIN_LOG_SERVICE_SELECT', list: vehicles2 });
                    let msg2 = `🔧 *Log Completed Service — Select Vehicle*\n\n`;
                    vehicles2.forEach((v, idx) => {
                        const name = v.nickname ? `${v.make} ${v.nickname}` : `${v.make} ${v.registration}`;
                        msg2 += `${NUMBER_EMOJIS[idx] || (idx + 1 + '.')} ${name} [${v.registration}]\n`;
                    });
                    msg2 += `\n_Reply with the number of the vehicle, or type *back*._`;
                    await reply(msg2);
                } else if (choice === 3) {
                    // Current mileage list
                    const vehicles3 = await getAllActiveVehicles();
                    if (vehicles3.length === 0) {
                        await backToMenu(sock, jid, session, reply, `❌ No active vehicles found.\n\n`);
                        return true;
                    }
                    const today3 = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
                    let msg3 = `🛣️ *Current Vehicle Mileage — ${today3}*\n\n`;
                    vehicles3.forEach((v, idx) => {
                        const name = v.nickname ? `${v.nickname} (${v.registration})` : `${v.make} ${v.registration}`;
                        const mileage = v.current_mileage > 0 ? `${v.current_mileage.toLocaleString()} km` : `*(Odometer Dead or Not Recorded)*`;
                        msg3 += `${idx + 1}. *${name}*\n   Current Reading: ${mileage}\n\n`;
                    });
                    await backToMenu(sock, jid, session, reply, msg3);
                } else {
                    await reply(`❌ Invalid choice. Reply with 1, 2 or 3, or type *back*._`);
                }
                return true;
            }

            case 'ADMIN_LOG_SERVICE_SELECT': {
                const idx = parseInt(input, 10) - 1;
                if (isNaN(idx) || idx < 0 || idx >= session.list.length) {
                    await reply(`❌ Invalid choice. Enter a number from the list above, or type *back*._`);
                    return true;
                }
                const selected = session.list[idx];
                const name = selected.nickname ? `${selected.make} ${selected.nickname}` : `${selected.make} ${selected.registration}`;
                const kmSince  = Math.round(selected.km_since_service);
                const dueAtKm  = Math.round(selected.service_due_at_km || 5000);
                const kmLeft   = Math.max(dueAtKm - kmSince, 0);
                const kmLine = kmLeft > 0
                    ? `Km remaining until service due: *${kmLeft.toLocaleString()} km*`
                    : `Km remaining: *none* — vehicle is overdue`;
                setSession(jid, { ...session, step: 'ADMIN_LOG_SERVICE_CONFIRM', selectedVehicle: selected });
                await reply(
                    `🔧 *Log Service — ${name}* [${selected.registration}]\n\n` +
                    `Km since last service: *${kmSince.toLocaleString()} km*\n` +
                    `${kmLine}\n\n` +
                    `Reply *yes* to confirm or *back* to cancel.`
                );
                return true;
            }

            case 'ADMIN_LOG_SERVICE_CONFIRM': {
                if (input.toLowerCase() === 'yes' || input.toLowerCase() === 'y') {
                    const v = session.selectedVehicle;
                    try {
                        await logServiceCompleted(v.registration);
                        
                        // Proceed to ask for odometer
                        setSession(jid, { ...session, step: 'ADMIN_LOG_SERVICE_MILEAGE' });
                        await reply(`✅ Service has been marked as completed.\n\nPlease enter the current mileage/odometer reading.\n_(Enter 0 if the odometer is dead)_\n\n_Type *back* to return to the menu._`);
                    } catch (err) {
                        await backToMenu(sock, jid, session, reply, `❌ *Failed to log service:*\n${err.message}\n\n`);
                    }
                } else {
                    await backToMenu(sock, jid, session, reply, `↩️ Service log cancelled.\n\n`);
                }
                return true;
            }

            case 'ADMIN_LOG_SERVICE_MILEAGE': {
                const mileage = parseInt(input, 10);
                if (isNaN(mileage) || mileage < 0) {
                    await reply(`❌ Invalid input. Please enter a valid odometer reading (number) or 0 if dead.\n\n_Type *back* to return._`);
                    return true;
                }
                
                const v = session.selectedVehicle;
                try {
                    await recordServiceMileage(v.registration, mileage);
                    
                    const name = v.nickname ? `${v.make} ${v.nickname}` : `${v.make} ${v.registration}`;
                    const mileageNote = mileage === 0 ? "*(Odometer Dead)*" : `at ${mileage.toLocaleString()} km`;
                    await backToMenu(sock, jid, session, reply,
                        `✅ *Service Mileage Recorded!*\n*${name}* [${v.registration}]\nKm counter has been reset to 0.\n📅 *Next service due at:* 5,000 km\nReading: ${mileageNote}\n\n`
                    );
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to save mileage:*\n${err.message}\n\n`);
                }
                return true;
            }

            // --- Edit Route Management ---
            case 'ADMIN_EDIT_ROUTE_MENU': {
                const choice = parseInt(input, 10);
                if (choice === 1) {
                    setSession(jid, { ...session, step: 'ADMIN_EDIT_ROUTE_EXISTING_ID' });
                    await reply(`🛣️ *Edit Existing Route*\n\nEnter the Route ID you want to edit: (e.g. 54)\n\n_Type *back* to return._`);
                } else if (choice === 2) {
                    setSession(jid, { ...session, step: 'ADMIN_ADD_ROUTE_ID' });
                    await reply(`🛣️ *Add New Route*\n\nEnter the new Route ID: (e.g. 55)\n\n_Type *back* to return._`);
                } else {
                    await reply(`❌ Invalid choice. Reply with 1 or 2, or type *back*._`);
                }
                return true;
            }

            // ... Existing route edit
            case 'ADMIN_EDIT_ROUTE_EXISTING_ID': {
                const routeId = parseInt(input, 10);
                if (isNaN(routeId)) {
                    await reply(`❌ Invalid Route ID. Please enter a valid number.\n\n_Type *back* to return._`);
                    return true;
                }
                const allRoutes = await getAllRoutes();
                const route = allRoutes.find(r => r.id === routeId || parseInt(r.id, 10) === routeId);
                if (!route) {
                    await reply(`❌ Route ID *${routeId}* not found.\n\n_Type *back* to return._`);
                    return true;
                }
                setSession(jid, { ...session, step: 'ADMIN_EDIT_ROUTE_NAME', targetRoute: route });
                await reply(
                    `Editing Route: *${route.name}* (ID: ${route.id})\nCurrent Distance: ${route.distance_km || 'None'} km\n\n` +
                    `Enter the new *Route Name* (or type *keep* to leave as is):\n\n_Type *back* to return._`
                );
                return true;
            }
            case 'ADMIN_EDIT_ROUTE_NAME': {
                if (input.toLowerCase() !== 'keep') {
                    session.targetRoute.newName = input;
                }
                setSession(jid, { ...session, step: 'ADMIN_EDIT_ROUTE_KM' });
                await reply(
                    `*Route Name setup.* (or kept)\n\n` +
                    `Enter the new *Distance in km* (or type *keep* to leave as is):\n\n_Type *back* to return._`
                );
                return true;
            }
            case 'ADMIN_EDIT_ROUTE_KM': {
                const updates = {};
                if (session.targetRoute.newName) updates.name = session.targetRoute.newName;

                if (input.toLowerCase() !== 'keep') {
                    const km = parseFloat(input);
                    if (isNaN(km) || km < 0) {
                        await reply(`❌ Invalid distance. Please enter a valid number or type *keep*.\n\n_Type *back* to return._`);
                        return true;
                    }
                    updates.distance_km = km;
                }

                if (Object.keys(updates).length === 0) {
                    await backToMenu(sock, jid, session, reply, `ℹ️ No changes were made to Route *${session.targetRoute.id}*.\n\n`);
                    return true;
                }

                try {
                    await updateRoute(session.targetRoute.id, updates);
                    await backToMenu(sock, jid, session, reply, `✅ *Route Updated Successfully!*\nID: ${session.targetRoute.id}\nChanges applied successfully.\n\n`);
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to update route:*\n${err.message}\n\n`);
                }
                return true;
            }

            // ... Add new route
            case 'ADMIN_ADD_ROUTE_ID': {
                const routeId = parseInt(input, 10);
                if (isNaN(routeId)) {
                    await reply(`❌ Invalid Route ID. Please enter a valid number.\n\n_Type *back* to return._`);
                    return true;
                }
                setSession(jid, { ...session, step: 'ADMIN_ADD_ROUTE_NAME', tempRouteId: routeId });
                await reply(`Adding Route ID: *${routeId}*\n\nEnter the new *Route Name*:\n\n_Type *back* to return._`);
                return true;
            }
            case 'ADMIN_ADD_ROUTE_NAME': {
                setSession(jid, { ...session, step: 'ADMIN_ADD_ROUTE_BRANCH', tempRouteName: input });
                await reply(
                    `Route Name: *${input}*\n\n` +
                    `Select the *Branch* for this route:\n` +
                    `1️⃣ Harare\n` +
                    `2️⃣ Mutare\n` +
                    `3️⃣ Bulawayo\n\n` +
                    `_Reply with a number or type *back*._`
                );
                return true;
            }
            case 'ADMIN_ADD_ROUTE_BRANCH': {
                const branches = { 1: 'Harare', 2: 'Mutare', 3: 'Bulawayo' };
                const choice = parseInt(input, 10);
                const branch = branches[choice];
                if (!branch) {
                    await reply(`❌ Invalid choice. Reply with 1, 2, or 3.\n\n_Type *back* to return._`);
                    return true;
                }
                setSession(jid, { ...session, step: 'ADMIN_ADD_ROUTE_KM', tempRouteBranch: branch });
                await reply(
                    `Branch: *${branch}*\n\n` +
                    `Enter the *Distance in km* (e.g. 150):\n\n_Type *back* to return._`
                );
                return true;
            }
            case 'ADMIN_ADD_ROUTE_KM': {
                const km = parseFloat(input);
                if (isNaN(km) || km < 0) {
                    await reply(`❌ Invalid distance. Please enter a valid number.\n\n_Type *back* to return._`);
                    return true;
                }
                try {
                    await addRoute(session.tempRouteId, session.tempRouteName, session.tempRouteBranch, km);
                    await backToMenu(sock, jid, session, reply,
                        `✅ *New Route Added!*\nID: ${session.tempRouteId}\nName: ${session.tempRouteName}\nBranch: ${session.tempRouteBranch}\nDistance: ${km} km\n\n`
                    );
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to add route:*\n${err.message}\n\n`);
                }
                return true;
            }

            // --- Edit Driver Management ---
            case 'ADMIN_EDIT_DRIVER_MENU': {
                const choice = parseInt(input, 10);
                if (choice === 1 || choice === 2) {
                    const drivers = await getAllDrivers();
                    if (drivers.length === 0) {
                        await backToMenu(sock, jid, session, reply, `❌ No drivers in the system.\n\n`);
                        return true;
                    }
                    setSession(jid, { ...session, step: choice === 1 ? 'ADMIN_EDIT_DRIVER_BRANCH_SELECT' : 'ADMIN_EDIT_DRIVER_ID_SELECT', list: drivers });
                    const titleText = choice === 1 ? "Edit Driver Branch" : "Edit Driver ID";
                    let msg = `👨‍✈️ *${titleText} - Select Driver*\n\n`;
                    drivers.forEach((d, idx) => {
                        msg += `${NUMBER_EMOJIS[idx] || (idx + 1 + '.')} ${d.name} (${d.id}) - ${d.branch}\n`;
                    });
                    msg += `\n_Reply with the number of the driver, or type *back*._`;
                    await reply(msg);
                } else {
                    await reply(`❌ Invalid choice. Reply with 1 or 2, or type *back*._`);
                }
                return true;
            }

            // ... Edit driver branch
            case 'ADMIN_EDIT_DRIVER_BRANCH_SELECT': {
                const idx = parseInt(input, 10) - 1;
                if (isNaN(idx) || idx < 0 || idx >= session.list.length) {
                    await reply(`❌ Invalid choice. Enter a number from the list, or type *back*._`);
                    return true;
                }
                const selected = session.list[idx];
                setSession(jid, { ...session, step: 'ADMIN_EDIT_DRIVER_BRANCH_NEW', targetDriver: selected });
                await reply(
                    `Editing Driver: *${selected.name}* (${selected.id})\n` +
                    `Current Branch: ${selected.branch}\n\n` +
                    `Select the *New Branch*:\n` +
                    `1️⃣ Harare\n` +
                    `2️⃣ Mutare\n` +
                    `3️⃣ Bulawayo\n\n` +
                    `_Reply with a number or type *back*._`
                );
                return true;
            }
            case 'ADMIN_EDIT_DRIVER_BRANCH_NEW': {
                const branches = { 1: 'Harare', 2: 'Mutare', 3: 'Bulawayo' };
                const choice = parseInt(input, 10);
                const branch = branches[choice];
                if (!branch) {
                    await reply(`❌ Invalid choice. Reply with 1, 2, or 3.\n\n_Type *back* to return._`);
                    return true;
                }
                try {
                    await updateDriver(session.targetDriver.id, { branch: branch });
                    await backToMenu(sock, jid, session, reply, `✅ *Driver Updated!*\n${session.targetDriver.name}'s branch changed to ${branch}.\n\n`);
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to update driver:*\n${err.message}\n\n`);
                }
                return true;
            }

            // ... Edit driver ID
            case 'ADMIN_EDIT_DRIVER_ID_SELECT': {
                const idx = parseInt(input, 10) - 1;
                if (isNaN(idx) || idx < 0 || idx >= session.list.length) {
                    await reply(`❌ Invalid choice. Enter a number from the list, or type *back*._`);
                    return true;
                }
                const selected = session.list[idx];
                setSession(jid, { ...session, step: 'ADMIN_EDIT_DRIVER_ID_NEW', targetDriver: selected });
                await reply(
                    `Editing Driver: *${selected.name}*\n` +
                    `Current ID: ${selected.id}\n\n` +
                    `Enter the *New Driver ID*:\n\n_Type *back* to return._`
                );
                return true;
            }
            case 'ADMIN_EDIT_DRIVER_ID_NEW': {
                const newId = input.trim();
                if (!newId || newId.length < 2) {
                    await reply(`❌ Invalid driver ID. Please enter a valid ID.\n\n_Type *back* to return._`);
                    return true;
                }
                try {
                    await updateDriver(session.targetDriver.id, { id: newId });
                    await backToMenu(sock, jid, session, reply, `✅ *Driver Updated!*\n${session.targetDriver.name}'s ID changed from ${session.targetDriver.id} to ${newId}.\n\n`);
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to update driver ID:*\n${err.message}\n\n`);
                }
                return true;
            }

            // --- Edit Vehicle Management ---
            case 'ADMIN_EDIT_VEHICLE_SELECT': {
                const idx = parseInt(input, 10) - 1;
                if (isNaN(idx) || idx < 0 || idx >= session.list.length) {
                    await reply(`❌ Invalid choice. Enter a number from the list, or type *back*._`);
                    return true;
                }
                const selected = session.list[idx];
                setSession(jid, { ...session, step: 'ADMIN_EDIT_VEHICLE_BRANCH_NEW', targetVehicle: selected });
                await reply(
                    `Editing Vehicle: *${selected.make} ${selected.model}* [${selected.registration}]\n` +
                    `Current Branch: ${selected.branch}\n\n` +
                    `Select the *New Branch*:\n` +
                    `1️⃣ Harare\n` +
                    `2️⃣ Mutare\n` +
                    `3️⃣ Bulawayo\n\n` +
                    `_Reply with a number or type *back*._`
                );
                return true;
            }
            case 'ADMIN_EDIT_VEHICLE_BRANCH_NEW': {
                const branches = { 1: 'Harare', 2: 'Mutare', 3: 'Bulawayo' };
                const choice = parseInt(input, 10);
                const branch = branches[choice];
                if (!branch) {
                    await reply(`❌ Invalid choice. Reply with 1, 2, or 3.\n\n_Type *back* to return._`);
                    return true;
                }
                try {
                    await updateVehicle(session.targetVehicle.registration, { branch: branch });
                    const name = session.targetVehicle.nickname 
                        ? `${session.targetVehicle.make} ${session.targetVehicle.nickname}` 
                        : `${session.targetVehicle.make} ${session.targetVehicle.registration}`;
                    await backToMenu(sock, jid, session, reply, `✅ *Vehicle Updated!*\n${name}'s branch changed from ${session.targetVehicle.branch} to ${branch}.\n\n`);
                } catch (err) {
                    await backToMenu(sock, jid, session, reply, `❌ *Failed to update vehicle:*\n${err.message}\n\n`);
                }
                return true;
            }

            default:
                clearSession(jid);
                return false;
        }
    } catch (err) {
        console.error('Admin Handle Error:', err);
        await backToMenu(sock, jid, session, reply, `❌ Error: ${err.message}\n\n`);
        return true;
    }
}

module.exports = { startAdminMenu, handleAdminStep };
