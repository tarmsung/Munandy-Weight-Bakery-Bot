const baileys = require('@whiskeysockets/baileys');
const makeWASocket = baileys.default;
const useMultiFileAuthState = baileys.useMultiFileAuthState;
const DisconnectReason = baileys.DisconnectReason;
const fetchLatestBaileysVersion = baileys.fetchLatestBaileysVersion;

const { Boom } = require('@hapi/boom');
const pino = require('pino');
const path = require('path');
const { handleMessage } = require('./handlers/messageHandler');
const { setSocket } = require('./state');
const qrcode = require('qrcode-terminal');
const { deleteVehicleExpenseByMessageId, expenseExistsForMessage } = require('./db/expenses');
const { handleEditedExpense } = require('./vehicle/expenseHandler');
const { isExpenseMessage } = require('./vehicle/expenseParser');
const { deleteJobCardByMessageId } = require('./db/jobCards');
const { deleteInspectionReportByMessageId } = require('./db/vehicles');
const { deleteRouteReportByMessageId } = require('./db/routes');

const AUTH_FOLDER = path.join(__dirname, '..', 'auth_info_baileys');

// Persisted across reconnect calls so exponential backoff actually grows
let reconnectAttempt = 0;

async function connectToWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_FOLDER);

  // Wrap version fetch in a timeout — a network hang here stalls the whole reconnect loop
  let version, isLatest;
  try {
    const versionResult = await Promise.race([
      fetchLatestBaileysVersion(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('fetchLatestBaileysVersion timed out')), 10_000)),
    ]);
    version = versionResult.version;
    isLatest = versionResult.isLatest;
  } catch (err) {
    console.warn(`⚠️  ${err.message} — using fallback version [2, 3000, 1023696]`);
    version = [2, 3000, 1023696];
    isLatest = false;
  }

  console.log(`Using WA v${version.join('.')}, isLatest: ${isLatest}`);

  const sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false, // Set to false since we handle it manually now
    auth: state,
    browser: ['Munandy Weight Bot', 'Chrome', '1.0.0'],
    // Send a keep-alive ping every 15s to detect silent drops before WA kills the session
    keepAliveIntervalMs: 15_000,
  });

  // Share the live socket reference — updated on every reconnect so scheduler always has the live socket
  setSocket(sock);

  sock.ev.on('creds.update', saveCreds);


  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('📱 Scan the QR code below to link your WhatsApp:');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      const code = new Boom(lastDisconnect?.error)?.output?.statusCode;
      const shouldReconnect = code !== DisconnectReason.loggedOut;
      console.log(`Connection closed (code: ${code}). Reconnecting: ${shouldReconnect}`);

      if (shouldReconnect) {
        // Exponential backoff: 5s → 10s → 20s → capped at 30s
        // Using setTimeout (non-recursive) so the current call stack exits cleanly — no stack overflow
        const delay = Math.min(5000 * Math.pow(2, reconnectAttempt), 30_000);
        reconnectAttempt++;
        console.log(`⏳ Reconnect attempt #${reconnectAttempt} in ${delay / 1000}s...`);
        setTimeout(connectToWhatsApp, delay);
      } else {
        console.log('Logged out. Delete auth_info_baileys/ and restart to re-scan QR.');
      }
    } else if (connection === 'connecting') {
      console.log('🔄 Connecting to WhatsApp...');
    } else if (connection === 'open') {
      reconnectAttempt = 0; // Reset backoff counter on successful connection
      console.log('✅ Bot connected to WhatsApp!');
    }
  });

  // Edited messages in the expense group: keep the logged expense in sync.
  // Baileys reports edits here (not in messages.upsert) with the new content
  // under update.message.editedMessage.message and key.id = the original message.
  sock.ev.on('messages.update', async (updates) => {
    const expenseGroupJid = process.env.EXPENSE_GROUP_JID;
    if (!expenseGroupJid) return;
    for (const { key, update } of updates) {
      const edited = update?.message?.editedMessage?.message;
      if (!edited || key?.remoteJid !== expenseGroupJid || key?.fromMe) continue;
      const newText = (
        edited.conversation ||
        edited.extendedTextMessage?.text ||
        edited.imageMessage?.caption ||
        ''
      ).trim();
      if (!newText) continue;
      try {
        if (!isExpenseMessage(newText)) {
          // An expense message edited into plain chat: tell them it's still logged
          if (await expenseExistsForMessage(key.id)) {
            await sock.sendMessage(expenseGroupJid, { text: `ℹ️ An edited message no longer looks like an expense, so the logged expense was left unchanged. Delete the message to remove the expense.` });
          }
          continue;
        }
        await handleEditedExpense(sock, expenseGroupJid, key.id, newText);
      } catch (err) {
        console.error('Error handling edited expense message:', err.message);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      if (!msg.message) continue;

      // Handle message deletion (REVOKE)
      if (msg.message.protocolMessage && msg.message.protocolMessage.type === 0) { // 0 is REVOKE
          const deletedMessageId = msg.message.protocolMessage.key.id;
          try {
              const deletedExpense = await deleteVehicleExpenseByMessageId(deletedMessageId);
              if (deletedExpense) {
                  const expenseGroupJid = process.env.EXPENSE_GROUP_JID;
                  if (expenseGroupJid) {
                      const text = deletedExpense.blocked
                          ? `⚠️ *Expense NOT Deleted*\nThe message for *${deletedExpense.vehicle_registration}* ($${deletedExpense.amount}) was removed, but the database refused to delete the expense. It still counts in reports — please tell an administrator.`
                          : `🗑️ *Expense Deleted*\nThe expense for *${deletedExpense.vehicle_registration}* ($${deletedExpense.amount}) was deleted because the original message was removed.`;
                      await sock.sendMessage(expenseGroupJid, { text });
                  }
                  continue;
              }

              const deletedJobCard = await deleteJobCardByMessageId(deletedMessageId);
              if (deletedJobCard) {
                  const jobCardGroupJid = process.env.JOB_CARD_GROUP_JID;
                  if (jobCardGroupJid) {
                      await sock.sendMessage(jobCardGroupJid, {
                          text: `🗑️ *Job Card Deleted*\nThe Job Card for *${deletedJobCard.vehicle_registration}* was deleted because the original message was removed.`
                      });
                  }
                  continue;
              }

              const deletedInspection = await deleteInspectionReportByMessageId(deletedMessageId);
              if (deletedInspection) {
                  const notifyGroupJid = process.env.NOTIFY_GROUP_JID;
                  if (notifyGroupJid) {
                      await sock.sendMessage(notifyGroupJid, {
                          text: `🗑️ *Inspection Report Deleted*\nThe inspection report for *${deletedInspection.vehicle_registration}* was deleted because the report message was removed.`
                      });
                  }
                  continue;
              }

              const deletedRoute = await deleteRouteReportByMessageId(deletedMessageId);
              if (deletedRoute) {
                  const notifyGroupJid = process.env.NOTIFY_GROUP_JID;
                  if (notifyGroupJid) {
                      await sock.sendMessage(notifyGroupJid, {
                          text: `🗑️ *Route Report Deleted*\nA route report was deleted because the report message was removed.`
                      });
                  }
                  continue;
              }
          } catch (err) {
              console.error('Error handling message revocation:', err.message);
          }
          continue;
      }
      try {
        await handleMessage(sock, msg);
      } catch (err) {
        console.error('Error handling message:', err.message);
      }
    }
  });

  return sock;
}

module.exports = { connectToWhatsApp };
