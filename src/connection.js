const baileys = require('@whiskeysockets/baileys');
const makeWASocket = baileys.default;
const useMultiFileAuthState = baileys.useMultiFileAuthState;
const DisconnectReason = baileys.DisconnectReason;
const fetchLatestBaileysVersion = baileys.fetchLatestBaileysVersion;
const fetchLatestWaWebVersion = baileys.fetchLatestWaWebVersion;
const Browsers = baileys.Browsers;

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

// ── Graceful Shutdown (registered ONCE at startup, not on every reconnect) ───
// Re-registering these inside connectToWhatsApp causes them to accumulate on
// every reconnect, eventually triggering multiple process.exit(0) calls which
// PM2 interprets as crashes and restarts the bot in a tight loop.
let _latestSaveCreds = null; // always points to the most recent saveCreds fn
const gracefulShutdown = async (signal) => {
  console.log(`⚠️  Received ${signal} — saving credentials before exit...`);
  try {
    if (_latestSaveCreds) await _latestSaveCreds();
    console.log('✅ Credentials saved. Exiting.');
  } catch (e) {
    console.error('Failed to save credentials on shutdown:', e.message);
  }
  process.exit(0);
};
process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.once('SIGINT',  () => gracefulShutdown('SIGINT'));

// ── WhatsApp Web version ─────────────────────────────────────────────────────
// WhatsApp closes the socket with code 405 when the client announces a build
// it considers too old. fetchLatestBaileysVersion() reads the number from
// Baileys' GitHub repo, which lags behind the real WhatsApp Web build, so ask
// web.whatsapp.com first and only fall back to the Baileys number.
const FALLBACK_WA_VERSION = [2, 3000, 1056670190];

const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms)),
]);

async function resolveWaVersion() {
  try {
    const live = await withTimeout(fetchLatestWaWebVersion(), 10_000, 'fetchLatestWaWebVersion');
    if (live?.isLatest && !live.error) return { version: live.version, source: 'web.whatsapp.com' };
    console.warn(`⚠️  WhatsApp Web version lookup failed: ${live?.error?.message || 'no version found'}`);
  } catch (err) {
    console.warn(`⚠️  WhatsApp Web version lookup failed: ${err.message}`);
  }
  try {
    const repo = await withTimeout(fetchLatestBaileysVersion(), 10_000, 'fetchLatestBaileysVersion');
    if (repo?.isLatest) {
      // Never announce something older than the known-good fallback
      const newer = repo.version[2] > FALLBACK_WA_VERSION[2] ? repo.version : FALLBACK_WA_VERSION;
      return { version: newer, source: 'Baileys repo / fallback' };
    }
  } catch (err) {
    console.warn(`⚠️  ${err.message}`);
  }
  return { version: FALLBACK_WA_VERSION, source: 'fallback' };
}

async function connectToWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_FOLDER);

  // Keep the global saveCreds pointer up-to-date so gracefulShutdown always
  // uses the credentials from the most recent connection attempt.
  _latestSaveCreds = saveCreds;

  const { version, source } = await resolveWaVersion();
  console.log(`Using WA v${version.join('.')} (from ${source})`);

  const sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false, // Set to false since we handle it manually now
    auth: state,
    // Use the official Browsers preset — custom strings get flagged by WhatsApp as suspicious
    browser: Browsers.ubuntu('Chrome'),
    // Send a keep-alive ping every 15s to detect silent drops before WA kills the session
    keepAliveIntervalMs: 15_000,
    // Don't sync full message history — reduces auth data size and partial-write risk
    syncFullHistory: false,
  });

  // Share the live socket reference — MUST be called on every reconnect so the
  // scheduler always holds the active socket, not a stale/closed one.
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
