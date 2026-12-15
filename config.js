const path = require('path');

// =========================================================================
// DATABASE PATHS
// =========================================================================
const USER_DB     = path.join(__dirname, 'database', 'users.json');
const EMAILS_DB   = path.join(__dirname, 'database', 'emails.json');
const HISTORY_DB  = path.join(__dirname, 'database', 'history.json');
const MT_DB       = path.join(__dirname, 'database', 'mt.json');
const KEYS_DB     = path.join(__dirname, 'database', 'keys.json');

// =========================================================================
// TELEGRAM CHANNEL LOG
// =========================================================================
const LOG_CHANNEL_ID = "-1004436100405";

module.exports = {
    USER_DB,
    EMAILS_DB,
    HISTORY_DB,
    MT_DB,
    KEYS_DB,
    LOG_CHANNEL_ID
};
