const P = require('pino');
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const {
  USER_DB,
  EMAILS_DB,
  HISTORY_DB,
  MT_DB,
  KEYS_DB,
  LOG_CHANNEL_ID
} = require('../config');
const {
  logToChannel,
  maskId,
  formatExpiredDate,
  formatCurrency
} = require('../helpers/logger');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  isJidBroadcast
} = require('@whiskeysockets/baileys');

// =========================================================================
// CONFIGURATION & GLOBAL STATE
// =========================================================================
const OWNER_ID = "6761165616";
const TARGET_GROUP_ID = "-1003680482274";
const GROUP_LINK = "https://t.me/+E7EhYqah4tZhZjY9";
const userCooldowns = new Map();
const COOLDOWN_TIME = 60 * 1000;

// =========================================================================
// HELPER FUNCTIONS (CORE SYSTEM & DATABASE)
// =========================================================================
function writeDb(file, data) {
  try {
    if (!file) {
      console.error("❌ Error WriteDB: Path file undefined atau kosong!");
      return false;
    }
    
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    
    fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
    return true;
  } catch (e) {
    console.error(`❌ Error WriteDB pada file [${file}]:`, e.message);
    return false;
  }
}


function readDb(file) {
  try {
    if (!file) return [];
    
    if (!fs.existsSync(file)) {
      const dir = path.dirname(file);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      
      const defaultData = file.endsWith('users.json') ? "{}" : "[]";
      fs.writeFileSync(file, defaultData, "utf8");
      return file.endsWith('users.json') ? {} : [];
    }
    
    const data = fs.readFileSync(file, "utf8");
    return data.trim() ? JSON.parse(data) : (file.endsWith('users.json') ? {} : []);
  } catch (e) {
    console.error("❌ Error ReadDB:", e.message);
    return file.endsWith('users.json') ? {} : [];
  }
}


function getUser(userId) {
  const rawData = readDb(USER_DB);
  const users = (Array.isArray(rawData) || !rawData) ? {} : rawData;

  const defaultUser = {
    id: userId.toString(),
    username: 'N/A',
    role: isOwner(userId) ? 'owner' : 'free',
    premium_expired: 0,
    is_banned: 0,
    email: null,
    last_fix: 0,
    fix_limit: 15,
    referral_points: 0,
    referred_by: null,
    referred_users: []
  };

  return users[userId] ? { ...defaultUser, ...users[userId] } : defaultUser;
}

function saveUser(user) {
  const rawData = readDb(USER_DB);
  const users = (Array.isArray(rawData) || !rawData) ? {} : rawData;
  
  users[user.id] = user;
  writeDb(USER_DB, users);
}

function isOwner(userId) {
    return userId.toString() === OWNER_ID;
}

function isAdmin(userId) {
    if (isOwner(userId)) return true;
    const user = getUser(userId);
    return user.role === 'admin';
}

function isPremium(userId) {
    if (isOwner(userId) || isAdmin(userId)) return true;
    const user = getUser(userId);
    return user.role === 'premium';
}

/**
 * checkPremiumExpired(userId)
 * Mengecek apakah premium user sudah expired.
 * Jika sudah lewat, langsung ubah role = free dan premium_expired = 0.
 * Mengembalikan user yang sudah diupdate (atau belum jika belum expired).
 */
function checkPremiumExpired(userId) {
    const user = getUser(userId);
    
    // Hanya cek untuk role premium
    if (user.role !== 'premium') return user;
    
    // Jika premium_expired masih 0 atau belum lewat, kembalikan user apa adanya
    if (!user.premium_expired || user.premium_expired === 0) return user;
    
    const now = Date.now();
    if (now >= user.premium_expired) {
        // Premium sudah expired, ubah ke free
        user.role = 'free';
        user.premium_expired = 0;
        user.fix_limit = 15; // Reset limit ke default free
        saveUser(user);
    }
    
    return user;
}

/**
 * isAllowed(ctx, userId)
 * Pengecekan berlapis untuk akses fitur bot.
 * Mengembalikan boolean true/false.
 */
async function isAllowed(ctx, userId) {
    // Cek premium expired otomatis setiap user menggunakan bot
    checkPremiumExpired(userId);
    
    const user = getUser(userId);
    
    // 1. Cek Blokir (Banned) - Berlaku untuk siapa saja
    if (user.is_banned === 1) {
        try { 
            await ctx.reply('❌ **Akses Ditolak!** Akun Anda telah diblokir/banned dari sistem oleh Owner.'); 
        } catch(e){}
        return false;
    }

    // Owner bypass sistem grup & status premium
    if (isOwner(userId)) return true;

    // 2. Cek Wajib Join Grup / Channel - Berlaku untuk semua user (Free & Premium)
    try {
        const member = await ctx.telegram.getChatMember(TARGET_GROUP_ID, parseInt(userId));
        const allowedStatuses = ['creator', 'administrator', 'member'];
        
        if (!allowedStatuses.includes(member.status)) {
            throw new Error('Not member');
        }
    } catch (error) {
        try {
            await ctx.reply(
                '⚠️ **Wajib Join Grup!**\n\nAnda harus bergabung ke grup/channel resmi kami terlebih dahulu untuk bisa menggunakan layanan bot ini.\n\n' +
                `🔗 Silakan join di sini: [KLIK DI SINI UNTUK JOIN](${GROUP_LINK})`,
                { parse_mode: 'Markdown', disable_web_page_preview: true }
            );
        } catch(e){}
        return false;
    }

    return true;
}


function checkCooldown(userId) {
  if (isAdmin(userId) || isPremium(userId)) return { allowed: true, remaining: 0 };
  
  const now = Date.now();
  const lastUsed = userCooldowns.get(userId);
  
  if (lastUsed) {
    const timePassed = now - lastUsed;
    if (timePassed < COOLDOWN_TIME) {
      const remaining = Math.ceil((COOLDOWN_TIME - timePassed) / 1000);
      return { allowed: false, remaining };
    }
  }
  
  userCooldowns.set(userId, now);
  return { allowed: true, remaining: 0 };
}

function isRepeNumber(number) {
  const s = number.toString().replace(/\D/g, '');
  if (!s) return false;
  return /^(\d)\1+$/.test(s);
}

function getVerificationPercentage(number) {
  const numStr = number.toString();
  if (isRepeNumber(number)) return 99;
  if (/(\d)\1{3,}/.test(numStr)) return 95;
  if (/(\d)\1{2,}/.test(numStr)) return 90;
  
  const digits = numStr.split('').map(Number);
  let sequentialUp = true;
  let sequentialDown = true;
  
  for (let i = 1; i < digits.length; i++) {
    if (digits[i] !== digits[i-1] + 1) sequentialUp = false;
    if (digits[i] !== digits[i-1] - 1) sequentialDown = false;
  }
  
  if (sequentialUp || sequentialDown) return 85;
  
  if (numStr.length >= 6) {
    if (numStr.length % 2 === 0) {
      const half = numStr.length / 2;
      if (numStr.slice(0, half) === numStr.slice(half)) return 80;
    }
    if (/(\d)\1(\d)\2(\d)\3/.test(numStr)) return 75;
  }
  
  if (numStr.length >= 12) return 70;
  if (numStr.length >= 10) return 60;
  if (numStr.length >= 8) return 50;
  
  return 40;
}

function getJamPercentage(bio, setAt, metaBusiness) {
  let basePercentage = 50;
  if (bio && bio.length > 0) {
    if (bio.length > 100) basePercentage -= 20;
    else if (bio.length > 50) basePercentage -= 15;
    else if (bio.length > 20) basePercentage -= 10;
    else basePercentage -= 5;
  } else {
    basePercentage += 15;
  }
  
  if (setAt) {
    const now = new Date();
    const bioDate = new Date(setAt);
    const diffTime = Math.abs(now - bioDate);
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    
    if (diffDays < 30) basePercentage -= 20;
    else if (diffDays < 90) basePercentage -= 10;
    else if (diffDays > 365) basePercentage += 15;
    else if (diffDays > 730) basePercentage += 25;
  } else {
    basePercentage += 10;
  }
  
  if (metaBusiness) basePercentage -= 25;
  basePercentage = Math.max(10, Math.min(90, basePercentage));
  return Math.round(basePercentage / 10) * 10;
}

function createProgressBar(current, total, length = 20) {
  const percentage = current / total;
  const filledLength = Math.round(length * percentage);
  const emptyLength = length - filledLength;
  return `[${'█'.repeat(filledLength)}${'░'.repeat(emptyLength)}]`;
}

function createBioResultFile(results, totalNumbers, sourceType = 'Input Manual') {
  const timestamp = Date.now();
  const filename = `hasil_cekbio_${timestamp}.txt`;
  let fileContent = "";
  
  const withBio = results.filter(r => r.registered && r.bio && r.bio !== "Tidak ada bio" && r.bio !== "Private / Tidak Terbaca");
  const businessNoBio = results.filter(r => r.registered && (!r.bio || r.bio === "Tidak ada bio" || r.bio === "Private / Tidak Terbaca") && r.metaBusiness);
  const personalNoBio = results.filter(r => r.registered && (!r.bio || r.bio === "Tidak ada bio" || r.bio === "Private / Tidak Terbaca") && !r.metaBusiness);
  const notRegistered = results.filter(r => !r.registered);
  
  if (withBio.length > 0) {
    fileContent += `Nomor dengan bio:\n`;
    const groupedByYear = {};
    withBio.forEach(result => {
      const year = result.setAt ? new Date(result.setAt).getFullYear() : 'Tidak Diketahui';
      if (!groupedByYear[year]) groupedByYear[year] = [];
      groupedByYear[year].push(result);
    });
    
    const sortedYears = Object.keys(groupedByYear).sort((a, b) => {
      if (a === 'Tidak Diketahui') return 1;
      if (b === 'Tidak Diketahui') return -1;
      return parseInt(a) - parseInt(b);
    });
    
    sortedYears.forEach(year => {
      fileContent += `Tahun: ${year}\n`;
      groupedByYear[year].forEach(result => {
        // Memastikan nomor dengan bio juga diawali dengan + jika belum ada
        const formattedNumber = result.number.startsWith('+') ? result.number : `+${result.number}`;
        fileContent += `${formattedNumber}\n${result.bio}\n`;
      });
      fileContent += `\n`;
    });
  }
  
  fileContent += `Nomor tanpa bio / Private:\nBusiness:\n`;
  if (businessNoBio.length > 0) {
    businessNoBio.forEach((result) => { 
      const label = result.bio === "Private / Tidak Terbaca" ? " [Bio Private]" : "";
      const formattedNumber = result.number.startsWith('+') ? result.number : `+${result.number}`;
      fileContent += `${formattedNumber}${label}\n`; 
    });
  } else {
    fileContent += `-\n`;
  }

  fileContent += `\nAkun personal:\n`;
  if (personalNoBio.length > 0) {
    personalNoBio.forEach((result) => { 
      const label = result.bio === "Private / Tidak Terbaca" ? " [Bio Private]" : "";
      const formattedNumber = result.number.startsWith('+') ? result.number : `+${result.number}`;
      fileContent += `${formattedNumber}${label}\n`; 
    });
  } else {
    fileContent += `-\n`;
  }

  fileContent += `\nTidak terdaftar:\n`;
  if (notRegistered.length > 0) {
    notRegistered.forEach((result) => { 
      const formattedNumber = result.number.startsWith('+') ? result.number : `+${result.number}`;
      fileContent += `${formattedNumber}\n`; 
    });
  } else {
    fileContent += `-\n`;
  }

  fs.writeFileSync(filename, fileContent.trim(), 'utf8');
  return filename;
}


function getActiveMt() {
  const templates = readDb(MT_DB);
  if (!Array.isArray(templates) || templates.length === 0) return null;
  const active = templates.find(t => t && t.active === true);
  if (active) return active;
  return templates[templates.length - 1] || null;
}

function setupTransporter() {
  const emails = readDb(EMAILS_DB);
  if (!Array.isArray(emails) || emails.length === 0) {
    throw new Error('Belum ada akun SMTP terdaftar. Tambahkan via menu +SMTP (addmail).');
  }
  const usable = emails.filter(e => e && e.email && e.app_pass && Number(e.limit) > 0);
  if (usable.length === 0) {
    throw new Error('Semua akun SMTP sudah habis limitnya. Silakan tambah/segarkan email lewat menu SMTP.');
  }

  // Pilih email secara acak (random) dari database
  const randomIndex = Math.floor(Math.random() * usable.length);
  const account = usable[randomIndex];

  const idx = emails.findIndex(e => e.id === account.id);
  if (idx !== -1) {
    emails[idx].limit = Number(emails[idx].limit) - 1;
    writeDb(EMAILS_DB, emails);
  }

  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: account.email, pass: account.app_pass }
  });

  if (!transporter.options) transporter.options = {};
  if (!transporter.options.auth) {
    transporter.options.auth = { user: account.email, pass: account.app_pass };
  }
  return transporter;
}

function saveHistory(historyData) {
  try {
    const history = readDb(HISTORY_DB);
    const list = Array.isArray(history) ? history : [];
    const record = {
      id: list.length > 0 ? Math.max(...list.map(h => h.id || 0)) + 1 : 1,
      timestamp: new Date().toLocaleString('id-ID'),
      created_at: Date.now(),
      ...historyData
    };
    list.push(record);
    writeDb(HISTORY_DB, list);
    return record;
  } catch (e) {
    console.error('❌ Error saveHistory:', e.message);
    return null;
  }
}

// =========================================================================
// BAILEYS WHATSAPP ENGINE CONNECTION
// =========================================================================
async function startWhatsApp(ctx, phoneNumber) {
    const userId = (ctx && typeof ctx === 'object' && ctx.from) 
        ? ctx.from.id.toString() 
        : ctx.toString();
        
    const sessionPath = path.join('sessions', userId);

    if (!fs.existsSync('sessions')) fs.mkdirSync('sessions');
    if (!fs.existsSync(sessionPath)) fs.mkdirSync(sessionPath, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        printQRInTerminal: false,
        logger: P({ level: 'fatal' }), 
        browser: ["Ubuntu", "Chrome", "110.0.5563.128"],
        syncFullHistory: false,
        markOnlineOnConnect: false,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 0,
        keepAliveIntervalMs: 10000,
        shouldIgnoreJid: (jid) => isJidBroadcast(jid),
    });

    activeSessions[userId] = sock;
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;

        if (connection === 'open') {
            console.log(`[${userId}] Connected!`);
            if (!sock.isAlreadyNotified) {
                try {
                    const textNotif = '✅ *WhatsApp Terhubung!*\nMode Multi-User Aktif.';
                    if (ctx && typeof ctx === 'object' && ctx.reply) {
                        await ctx.reply(textNotif, { parse_mode: 'Markdown' }).catch(() => {});
                    } else {
                        await bot.telegram.sendMessage(userId, textNotif, { parse_mode: 'Markdown' }).catch(() => {});
                    }
                    sock.isAlreadyNotified = true;
                    
                    // 📱 Notifikasi channel: User berhasil menghubungkan WhatsApp
                    const user = getUser(userId);
                    await logToChannel(global.bot, 
                        `🔗 <b>WhatsApp Terhubung</b>\n\n` +
                        `👤 User: <b>${user.username || 'N/A'}</b>\n` +
                        `🔖 <code>${maskId(userId)}</code>`
                    );
                } catch (e) {
                    console.log("Gagal kirim notif telegram:", e.message);
                }
            }
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode || lastDisconnect?.error?.attrs?.code;
            sock.isAlreadyNotified = false;

            if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
                delete activeSessions[userId];
                const logoutMsg = '❌ Sesi Terputus (Logout/Banned). Silakan /pair ulang.';
                if (ctx && typeof ctx === 'object' && ctx.reply) {
                    await ctx.reply(logoutMsg).catch(() => {});
                } else {
                    await bot.telegram.sendMessage(userId, logoutMsg).catch(() => {});
                }

                setTimeout(() => {
                    if (fs.existsSync(sessionPath)) {
                        try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch (e) {}
                    }
                }, 2000);
            } else {
                if (activeSessions[userId]) {
                    setTimeout(() => startWhatsApp(ctx, phoneNumber), 5000);
                }
            }
        }
    });

    if (phoneNumber && !sock.authState.creds.registered) {
        setTimeout(async () => {
            try {
                if (activeSessions[userId] && !sock.authState.creds.registered) {
                    const code = await sock.requestPairingCode(phoneNumber);
                    const pairMsg = `🔓 KODE PAIRING: \`${code}\``;
                    if (ctx && typeof ctx === 'object' && ctx.reply) {
                        await ctx.reply(pairMsg, { parse_mode: 'Markdown' }).catch(() => {});
                    } else {
                        await bot.telegram.sendMessage(userId, pairMsg, { parse_mode: 'Markdown' }).catch(() => {});
                    }
                }
            } catch (e) { 
                console.log("Pairing Error:", e.message); 
            }
        }, 15000);
    }
}

function loadExistingSessions() {
    if (!fs.existsSync('sessions')) return;
    const sessionFolders = fs.readdirSync('sessions');
    sessionFolders.forEach(userId => {
        console.log(`🔄 Auto-loading session: ${userId}`);
        startWhatsApp(userId, null); 
    });
}
loadExistingSessions();

// Dummy parsing placeholder
async function downloadTelegramFile(fileId, fileName) { return Buffer.alloc(0); }
async function processFile(buffer, fileName) { return []; }
function getFileSourceType(fileName) { return "File"; }
async function checkMetaBusiness(jid, sock) { return { isBusiness: false }; }

// ==========================================
// 1. CEK BIO FILE
// ==========================================
async function handleCekbio(ctx, inputText) {
  const chatId = ctx.chat.id;
  const userId = ctx.from.id.toString();
  
  if (!(await isAllowed(ctx, userId))) return;

  const cooldown = checkCooldown(userId);
  if (!cooldown.allowed) {
    return ctx.reply(`⏰ Kamu harus menunggu ${cooldown.remaining} detik sebelum bisa menggunakan fitur ini lagi.`);
  }

  const sock = activeSessions[userId];
  if (!sock || !sock.user) return ctx.reply('❌ WhatsApp belum terhubung.');

  const numbers = inputText.trim().split(/[\s,\n]+/).filter(num => num.length > 0);
  if (numbers.length === 0) return ctx.reply('❌ Format salah! Kirim nomor tujuan.', { parse_mode: 'Markdown' });

  const validNumbers = numbers.slice(0, 300).map(num => {
    let cleanNum = num.replace(/\D/g, '');
    if (cleanNum.startsWith('0')) cleanNum = '62' + cleanNum.substring(1);
    else if (cleanNum.startsWith('8')) cleanNum = '62' + cleanNum;
    return cleanNum;
  }).filter(num => num.length >= 10 && num.length <= 15);

  if (validNumbers.length === 0) return ctx.reply('❌ Tidak ada nomor yang valid.');

  try {
    await ctx.telegram.sendChatAction(chatId, 'typing');
    let progressMessage = await ctx.reply(`⏳ Memulai pengecekan 0/${validNumbers.length} nomor...`);
    let results = [];
    let processedCount = 0;

    const updateProgress = async (current, total, currentNumber = '') => {
      const progressBar = createProgressBar(current, total);
      try { await ctx.telegram.editMessageText(chatId, progressMessage.message_id, null, `⏳ ${progressBar} ${current}/${total}\n📱 Proses: ${currentNumber}`); } catch (e) {}
    };

    const batchSize = 100;
    for (let i = 0; i < validNumbers.length; i += batchSize) {
      const batch = validNumbers.slice(i, i + batchSize);
      
      const batchPromises = batch.map(async (num) => {
        try {
          const jid = num + "@s.whatsapp.net";
          const waCheck = await sock.onWhatsApp(jid);
          if (!waCheck || waCheck.length === 0 || !waCheck[0].exists) {
            return { number: num, registered: false, bio: null, setAt: null, metaBusiness: false };
          }

          const correctJid = waCheck[0].jid; 

          let bioData = ""; 
          let setAt = null; 
          let metaBusiness = false;

          try {
            await new Promise(resolve => setTimeout(resolve, 500));
            const statusResult = await sock.fetchStatus(correctJid);
            
            if (statusResult) {
              if (typeof statusResult === 'object') {
                bioData = statusResult.status || "";
                setAt = statusResult.setAt ? new Date(statusResult.setAt) : null;
              } else if (typeof statusResult === 'string') {
                bioData = statusResult;
              }
            }
            
            if (!bioData || bioData.trim().length === 0) {
              bioData = "Tidak ada bio";
            }
          } catch (e) {
            bioData = "Private / Tidak Terbaca"; 
            setAt = null;
          }

          try {
            const businessJid = correctJid.replace('@s.whatsapp.net', '@c.us');
            const businessCheck = await sock.getBusinessProfile(businessJid);
            
            if (businessCheck && Object.keys(businessCheck).length > 0) {
              metaBusiness = true;
            }
          } catch (e) {
            metaBusiness = false; 
          }

          return { number: num, registered: true, bio: bioData, setAt: setAt, metaBusiness: metaBusiness };
        } catch (error) {
          return { number: num, registered: false, bio: null, setAt: null, metaBusiness: false };
        }
      });

      results.push(...(await Promise.all(batchPromises)));
      processedCount += batch.length;
      await updateProgress(processedCount, validNumbers.length, batch[0]);
      if (i + batchSize < validNumbers.length) await new Promise(resolve => setTimeout(resolve, 1000));
    }

    await ctx.telegram.editMessageText(chatId, progressMessage.message_id, null, '📊 Menyusun hasil...');
    const filename = createBioResultFile(results, validNumbers.length);
    
    await ctx.replyWithDocument({ source: filename }, {
        caption: `📋 *HASIL CEK BIO WHATSAPP*\n\n📊 Total: ${validNumbers.length}\n✅ Terdaftar: ${results.filter(r => r.registered).length}`,
        parse_mode: 'Markdown'
    });

    const user = getUser(userId);
    await logToChannel(global.bot, 
        `📱 <b>Cek Nomor WhatsApp</b>\n\n` +
        `👤 User: <b>${user.username || 'N/A'}</b>\n` +
        `🔖 <code>${maskId(userId)}</code>\n` +
        `📊 Total: ${validNumbers.length} nomor\n` +
        `✅ Terdaftar: ${results.filter(r => r.registered).length}`
    );

    setTimeout(() => { try { fs.unlinkSync(filename); } catch (e) {} }, 5000);
    try { await ctx.telegram.deleteMessage(chatId, progressMessage.message_id); } catch (e) {}
  } catch (error) {
    ctx.reply('❌ Terjadi kesalahan sistem.');
    await logToChannel(global.bot, 
        `❌ <b>Error Cek Nomor</b>\n\n` +
        `👤 User: <code>${maskId(userId)}</code>\n` +
        `⚠️ ${error.message || 'Unknown error'}`
    );
  }
}

// ==========================================
// 2. CEK BIO NOMOR
// ==========================================
async function handleCekBioFile(ctx) {
  const chatId = ctx.chat?.id;
  const userId = ctx.from?.id.toString(); 
  
  if (!userId || !chatId) return;

  if (!isAllowed(userId)) {
    return ctx.reply('❌ Kamu belum verifikasi! Join grup via tombol di /start untuk menggunakan bot.');
  }

  const cooldown = checkCooldown(userId);
  if (!cooldown.allowed) {
    return ctx.reply(`⏰ Kamu harus menunggu ${cooldown.remaining} detik sebelum bisa menggunakan fitur ini lagi.`);
  }

  const sock = activeSessions[userId];
  if (!sock || !sock.user) {
    return ctx.reply('❌ WhatsApp belum terhubung. Gunakan /pair untuk menghubungkan akun Anda.');
  }

  const messageObj = ctx.message || (ctx.callbackQuery ? ctx.callbackQuery.message : null);

  if (!messageObj || !messageObj.reply_to_message) {
    return ctx.reply(
      '❌ Format salah!\n\n' +
      '✅ Gunakan: Reply file TXT/CSV/XLSX dengan klik tombol atau menggunakan command\n' +
      '📝 Contoh: Kirim file berisi nomor, lalu reply file tersebut\n\n' +
      '💡 *Note:* Mendukung format TXT, CSV, dan XLSX\n' +
      '💡 *Fitur:* Tidak ada batasan jumlah nomor',
      { parse_mode: 'Markdown' }
    );
  }

  const repliedMessage = messageObj.reply_to_message;

  if (!repliedMessage.document) {
    return ctx.reply('❌ Harap reply ke file TXT/CSV/XLSX yang berisi daftar nomor.');
  }

  const fileName = repliedMessage.document.file_name || '';
  const supportedFormats = ['txt', 'csv', 'xlsx'];
  const fileExtension = fileName.toLowerCase().split('.').pop();

  if (!supportedFormats.includes(fileExtension)) {
    return ctx.reply('❌ Format file tidak didukung. Gunakan file TXT, CSV, atau XLSX.');
  }

  try {
    await ctx.telegram.sendChatAction(chatId, 'typing');
    
    const fileBuffer = await downloadTelegramFile(repliedMessage.document.file_id, fileName);
    const numbers = await processFile(fileBuffer, fileName);
    
    if (numbers.length === 0) {
      return ctx.reply('❌ File tidak berisi nomor yang valid.');
    }

    const validNumbers = numbers.map(num => {
      let cleanNum = num.replace(/\D/g, '');
      if (cleanNum.startsWith('0')) {
        cleanNum = '62' + cleanNum.substring(1);
      } else if (cleanNum.startsWith('8')) {
        cleanNum = '62' + cleanNum;
      }
      return cleanNum;
    }).filter(num => num.length >= 10 && num.length <= 15);

    if (validNumbers.length === 0) {
      return ctx.reply('❌ Tidak ada nomor yang valid dalam file.');
    }

    if (validNumbers.length > 1000) {
      await ctx.reply(`⚠️ Peringatan: Anda akan memproses ${validNumbers.length} nomor. Proses mungkin memakan waktu lama.`);
    }

    let progressMessage = await ctx.reply(`⏳ Memulai pengecekan 0/${validNumbers.length} nomor...`);
    let results = [];
    let processedCount = 0;

    const fileSourceType = getFileSourceType(fileName);

    const updateProgress = async (current, total, currentNumber = '') => {
      const progressBar = createProgressBar(current, total);
      const message = `⏳ ${progressBar} ${current.toString().padStart(5)}/${total}\n📱 Sedang memproses: ${currentNumber || '...'}\n📁 Sumber: ${fileSourceType}`;
      
      try {
        await ctx.telegram.editMessageText(
          chatId,
          progressMessage.message_id,
          null,
          message
        );
      } catch (error) {
        // Ignore edit errors
      }
    };

    const batchSize = 100;
    
    for (let i = 0; i < validNumbers.length; i += batchSize) {
      const batch = validNumbers.slice(i, i + batchSize);
      const batchPromises = batch.map(async (num) => {
        try {
          const jid = num + "@s.whatsapp.net";
          
          const [waCheck] = await sock.onWhatsApp(jid);
          
          if (!waCheck || !waCheck.exists) {
            return {
              number: num,
              registered: false,
              bio: null,
              setAt: null,
              metaBusiness: false
            };
          }

          let bioData = null;
          let setAt = null;
          let metaBusiness = false;
          
          try {
            await new Promise(resolve => setTimeout(resolve, 500));
            
            const statusResult = await sock.fetchStatus(jid);
            if (statusResult && statusResult[0] && statusResult[0].status) {
              bioData = statusResult[0].status.status || "";
              setAt = statusResult[0].status.setAt ? new Date(statusResult[0].status.setAt) : null;
            }
          } catch (bioError) {
            bioData = "";
          }

          try {
            const businessCheck = await checkMetaBusiness(jid, sock);
            metaBusiness = businessCheck.isBusiness;
          } catch (businessError) {
            metaBusiness = false;
          }

          const jamPercentage = getJamPercentage(bioData, setAt, metaBusiness);

          return {
            number: num,
            registered: true,
            bio: bioData,
            setAt: setAt,
            metaBusiness: metaBusiness,
            jamPercentage: jamPercentage
          };
          
        } catch (error) {
          return {
            number: num,
            registered: false,
            bio: null,
            setAt: null,
            metaBusiness: false,
            error: true
          };
        }
      });

      const batchResults = await Promise.all(batchPromises);
      results.push(...batchResults);
      processedCount += batch.length;
      
      await updateProgress(processedCount, validNumbers.length, batch[0]);
      
      if (i + batchSize < validNumbers.length) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    await ctx.telegram.editMessageText(
      chatId,
      progressMessage.message_id,
      null,
      '📊 Menyusun hasil...'
    );

    const filename = createBioResultFile(results, validNumbers.length, fileSourceType);
    
    await ctx.replyWithDocument(
      { source: filename },
      {
        caption: `📋 *HASIL CEK BIO WHATSAPP DARI ${fileSourceType.toUpperCase()}*\n\n` +
                `📊 Total: ${validNumbers.length} nomor\n` +
                `✅ Terdaftar: ${results.filter(r => r.registered).length}\n` +
                `❌ Tidak terdaftar: ${results.filter(r => !r.registered).length}\n` +
                `📝 Dengan bio: ${results.filter(r => r.registered && r.bio && r.bio.length > 0).length}\n` +
                `🏪 Meta Business: ${results.filter(r => r.metaBusiness).length}\n\n` +
                `📁 File: ${fileName}\n` +
                `🕐 ${new Date().toLocaleString('id-ID')}`,
        parse_mode: 'Markdown'
      }
    );

    const user = getUser(userId);
    await logToChannel(global.bot, 
        `📂 <b>Cek Bio Via File</b>\n\n` +
        `👤 User: <b>${user.username || 'N/A'}</b>\n` +
        `🔖 <code>${maskId(userId)}</code>\n` +
        `📁 File: ${fileName}\n` +
        `📊 Total: ${validNumbers.length} nomor`
    );

    setTimeout(() => {
      try {
        fs.unlinkSync(filename);
      } catch (e) {
        console.log('Gagal menghapus file temporary:', e.message);
      }
    }, 5000);

    try {
      await ctx.telegram.deleteMessage(chatId, progressMessage.message_id);
    } catch (e) {}
    
    if (ctx.callbackQuery) {
      try { await ctx.answerCbQuery(); } catch (e) {}
    }
    
  } catch (error) {
    console.error('Error dalam command cekbiofile:', error);
    ctx.reply(`❌ Terjadi kesalahan sistem: ${error.message}. Pastikan file berisi nomor yang valid dan coba lagi.`);
    
    await logToChannel(global.bot, 
        `❌ <b>Error Cek Bio File</b>\n\n` +
        `👤 User: <code>${maskId(userId)}</code>\n` +
        `⚠️ ${error.message || 'Unknown error'}`
    );
  }
}

// ==========================================
// 3. PAIR WA SESSION
// ==========================================
async function handlePair(ctx, phoneNumber) {
    const userId = ctx.from?.id.toString();
    if (!userId) return;

    if (!phoneNumber) return ctx.reply('❌ Format salah! Contoh: 628xxx');

    if (activeSessions[userId]) {
        const existingSock = activeSessions[userId];
        if (existingSock?.user || existingSock?.authState?.creds?.registered) {
            return ctx.reply('⚠️ Kamu sudah terhubung ke WhatsApp. Gunakan logout jika ingin mengganti nomor.');
        }
    }

    try {
        await ctx.reply('⏳ *Sedang menginisialisasi sesi dan meminta kode pairing...*\nMohon tunggu sekitar 15 detik.', { parse_mode: 'Markdown' });
        await startWhatsApp(ctx, phoneNumber.replace(/[^0-9]/g, ''));
    } catch (error) {
        await ctx.reply('❌ Terjadi kesalahan saat memulai sesi.');
        await logToChannel(global.bot, 
            `❌ <b>Error Pair WA</b>\n\n` +
            `👤 User: <code>${maskId(userId)}</code>\n` +
            `⚠️ ${error.message || 'Unknown error'}`
        );
    }
}

// ==========================================
// 4. LOGOUT WA SESSION
// ==========================================
async function handleLogout(ctx) {
    const userId = ctx.from.id.toString();
    const sessionPath = `./auth/session_${userId}`;
    let userData = getUser(userId);

    try {
        const sock = activeSessions[userId];

        if (!sock && !fs.existsSync(sessionPath)) {
            const sentMsg = await ctx.reply('❌ Kamu tidak memiliki sesi aktif atau data login yang tersimpan.');
            userData.last_menu_message_id = sentMsg.message_id;
            saveUser(userData);
            return;
        }

        const processMsg = await ctx.reply('⏳ Sedang menghapus sesi dan memutus koneksi...');

        if (sock) {
            try { await sock.logout(); sock.end(); } catch (err) {}
        }

        if (activeSessions[userId]) delete activeSessions[userId];

        if (fs.existsSync(sessionPath)) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch (fsErr) {}
        }

        try { await ctx.telegram.deleteMessage(ctx.chat.id, processMsg.message_id); } catch (e) {}

        const successMsg = await ctx.reply('✅ *Sesi WhatsApp Berhasil Dihapus!*\n\nData login kamu telah dibersihkan.', { parse_mode: 'Markdown' });
        userData.last_menu_message_id = successMsg.message_id;
        saveUser(userData);
        
        await logToChannel(global.bot, 
            `🚪 <b>Logout WhatsApp</b>\n\n` +
            `👤 User: <b>${userData.username || 'N/A'}</b>\n` +
            `🔖 <code>${maskId(userId)}</code>`
        );
    } catch (error) {
        const errorMsg = await ctx.reply('❌ Gagal menghapus sesi secara bersih.');
        userData.last_menu_message_id = errorMsg.message_id;
        saveUser(userData);
        
        await logToChannel(global.bot, 
            `❌ <b>Error Logout WA</b>\n\n` +
            `👤 User: <code>${maskId(userId)}</code>\n` +
            `⚠️ ${error.message || 'Unknown error'}`
        );
    }
}

// ==========================================
// 5. BANDING NOMOR (FIX) - REFACTORED
// ==========================================
async function handleFix(ctx, inputNumber) {
  const userId = ctx.from.id;
  const username = ctx.from.username || ctx.from.first_name || 'User';
  
  if (!(await isAllowed(ctx, userId))) return;

  const cooldown = checkCooldown(userId);
  if (!cooldown.allowed) return ctx.reply(`⏰ Kamu harus menunggu ${cooldown.remaining} detik.`);

  if (!inputNumber) return ctx.reply('❌ Format salah! Contoh: 628123456789');

  let number = inputNumber.replace(/[^0-9+]/g, '');
  if (number.startsWith('0')) number = '62' + number.substring(1);
  else if (number.startsWith('8')) number = '62' + number;

  if (number.length < 10 || number.length > 15) return ctx.reply('❌ Format nomor tidak valid.');

  const user = getUser(userId);
  const userIsPremium = isPremium(userId);
  const userIsAdmin = isAdmin(userId);

  // Cek limit: user free hanya 15x, premium/admin tidak terbatas
  if (!userIsAdmin && !userIsPremium && user.fix_limit <= 0) {
    return ctx.reply(`❌ **Limit /fix** Anda sudah habis.\n\n💎 Upgrade ke **Premium** untuk mendapat limit tidak terbatas!`, { parse_mode: 'Markdown' });
  }

  const activeTemplate = getActiveMt();
  if (!activeTemplate) return ctx.reply('❌ Tidak ada template banding yang aktif.');

  try {
    const transporter = setupTransporter();
    const body = activeTemplate.body.replace(/{nomor}/g, number);
    
    await transporter.sendMail({
      from: transporter.options.auth.user,
      to: activeTemplate.to_email,
      subject: activeTemplate.subject,
      text: body
    });
    
    // Hanya kurangi limit untuk user free (bukan admin/premium)
    if (!userIsAdmin && !userIsPremium) {
      user.fix_limit -= 1;
      user.last_fix = Date.now();
      saveUser(user);
    }

    saveHistory({
      user_id: userId,
      username: username,
      command: `/fix ${number}`,
      number_fixed: number.replace('+', ''),
      email_used: transporter.options.auth.user,
      details: `Berhasil mengirim banding MT ID ${activeTemplate.id}`
    });

    // Tampilkan info limit sesuai role
    const limitInfo = (userIsAdmin || userIsPremium) ? 'Premium ♾️' : `${user.fix_limit}x`;
    await ctx.reply(`✅ Nomor ${number} Berhasil!\n*Limit tersisa:* ${limitInfo}`, { parse_mode: 'Markdown' });

    // Notifikasi channel untuk banding berhasil
    await logToChannel(global.bot, 
        `✅ <b>Banding Berhasil</b>\n\n` +
        `👤 User: <code>${maskId(userId)}</code>\n` +
        `📱 Nomor: ${number}\n` +
        `📧 Email: ${transporter.options.auth.user}\n` +
        `📊 Limit: ${limitInfo}`
    );
  } catch (error) {
    await ctx.reply(`❌ Gagal mengirim banding: ${error.message}`);
    saveHistory({
      user_id: userId,
      username: username,
      command: `/fix ${number}`,
      number_fixed: number.replace('+', ''),
      email_used: 'Gagal',
      details: `Gagal: ${error.message}`
    });
    
    await logToChannel(global.bot, 
        `❌ <b>Error Banding Nomor</b>\n\n` +
        `👤 User: <code>${maskId(userId)}</code>\n` +
        `📱 Nomor: ${number}\n` +
        `⚠️ ${error.message || 'Unknown error'}`
    );
  }
}

// =========================================================================
// FITUR PANEL OWNER: MANAGEMENT KEY PREMIUM & BLOKIR USER (BAN)
// =========================================================================

/**
 * generateKey()
 * Menghasilkan kode key premium acak (format: XXXX-XXXX-XXXX).
 */
function generateKey() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let key = '';
  for (let i = 0; i < 12; i++) {
    if (i > 0 && i % 4 === 0) key += '-';
    key += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return key;
}

/**
 * handleAddKey(ctx, inputText)
 * Admin membuat key premium yang bisa di-redeem oleh user.
 * Format input: JUMLAH_HARI (contoh: 1 untuk 1 hari, 30 untuk 30 hari)
 * Bot akan generate kode key secara otomatis dan menyimpannya ke database.
 * Admin tidak perlu memasukkan ID user secara manual.
 */
async function handleAddKey(ctx, inputText) {
  const userId = ctx.from.id;
  if (!isAdmin(userId)) {
    const msg = await ctx.reply('❌ Hanya admin/owner yang bisa membuat key premium.');
    setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
    return;
  }
  
  if (!inputText) {
    const msg = await ctx.reply(
      '❌ Format salah!\n\n' +
      '📝 Format: `JUMLAH_HARI`\n' +
      '📌 Contoh: `1` (1 hari), `30` (30 hari)\n\n' +
      '💡 Key akan digenerate otomatis oleh bot.\n' +
      '💡 Berikan kode key ke user untuk di-redeem.',
      { parse_mode: 'Markdown' }
    );
    setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 5000);
    return;
  }

  let days = parseInt(inputText.trim());

  if (isNaN(days) || days <= 0) {
    const msg = await ctx.reply('❌ Jumlah hari tidak valid. Masukkan angka positif (contoh: 1, 30).');
    setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
    return;
  }

  try {
    const keys = readDb(KEYS_DB);
    const list = Array.isArray(keys) ? keys : [];
    
    const keyCode = generateKey();
    
    const newKey = {
      id: list.length > 0 ? Math.max(...list.map(k => k.id || 0)) + 1 : 1,
      key: keyCode,
      days: days,
      used: false,
      used_by: null,
      used_at: null,
      created_by: userId.toString(),
      created_at: Date.now()
    };

    list.push(newKey);
    writeDb(KEYS_DB, list);

    const msg = await ctx.reply(
      `🔑 **Key Premium Berhasil Dibuat!**\n\n` +
      `🗝️ Kode: \`${keyCode}\`\n` +
      `⏳ Durasi: ${days} Hari\n` +
      `📊 Status: Belum Digunakan\n\n` +
      `💡 Berikan kode ini ke user untuk di-redeem via menu 🎫 Redeem Key.`,
      { parse_mode: 'Markdown' }
    );
    
    // 🔑 Notifikasi channel: Key premium baru dibuat
    await logToChannel(global.bot, 
        `🔑 <b>Key Premium Dibuat</b>\n\n` +
        `🗝️ Kode: <code>${keyCode}</code>\n` +
        `⏳ Durasi: ${days} Hari\n` +
        `👤 Dibuat oleh: <code>${maskId(userId)}</code>`
    );
    
    // ⏳ AUTO CLEAR: 3 Detik hapus respons + perintah pemicu
    setTimeout(() => {
      ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(() => {});
      ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(() => {});
    }, 3000);
  } catch (e) {
    console.error('Error handleAddKey:', e.message);
    const msg = await ctx.reply(`❌ Gagal membuat key premium: ${e.message}`);
    setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
  }
}

/**
 * handleRedeemKey(ctx, inputText)
 * User menukarkan kode key premium untuk menjadi premium.
 * Key yang sudah digunakan tidak bisa dipakai lagi.
 */
async function handleRedeemKey(ctx, inputText) {
  const userId = ctx.from.id;
  const username = ctx.from.username || ctx.from.first_name || 'User';
  
  if (!(await isAllowed(ctx, userId))) return;

  if (!inputText) {
    return ctx.reply('❌ Format salah! Masukkan kode key premium Anda.\n\n📝 Contoh: `XXXX-XXXX-XXXX`', { parse_mode: 'Markdown' });
  }

  const keyCode = inputText.trim().toUpperCase();
  
  try {
    const keys = readDb(KEYS_DB);
    const list = Array.isArray(keys) ? keys : [];
    
    const keyData = list.find(k => k.key === keyCode);
    
    if (!keyData) {
      return ctx.reply('❌ Kode key tidak valid. Pastikan kode yang Anda masukkan benar.');
    }
    
    if (keyData.used) {
      return ctx.reply('❌ Kode key ini sudah digunakan sebelumnya. Setiap kode hanya bisa digunakan sekali.');
    }
    
    // Aktifkan premium untuk user
    const now = Date.now();
    const user = getUser(userId);
    const days = keyData.days;
    
    // Hitung premium_expired
    // Jika user masih premium dan punya sisa waktu, perpanjang dari tanggal expired sebelumnya
    let newExpired;
    if (user.role === 'premium' && user.premium_expired && user.premium_expired > now) {
      newExpired = user.premium_expired + (days * 86400000);
    } else {
      newExpired = now + (days * 86400000);
    }

    user.role = 'premium';
    user.premium_expired = newExpired;
    saveUser(user);
    
    // Tandai key sebagai sudah digunakan
    const keyIdx = list.findIndex(k => k.key === keyCode);
    list[keyIdx].used = true;
    list[keyIdx].used_by = userId.toString();
    list[keyIdx].used_at = Date.now();
    writeDb(KEYS_DB, list);

    const expiredDateStr = formatExpiredDate(newExpired);

    await ctx.reply(
      `💎 **Premium Berhasil Diaktifkan!**\n\n` +
      `⏳ Durasi: ${days} Hari\n` +
      `📅 Expired: ${expiredDateStr}\n\n` +
      `✨ Selamat! Anda sekarang adalah user Premium dengan limit /fix tidak terbatas.`,
      { parse_mode: 'Markdown' }
    );
    
    // 💎 Notifikasi channel: User berhasil redeem key
    await logToChannel(global.bot, 
        `💎 <b>Key Premium Diredeem</b>\n\n` +
        `👤 User: <b>${username}</b>\n` +
        `🔖 <code>${maskId(userId)}</code>\n` +
        `🗝️ Key: <code>${keyCode}</code>\n` +
        `⏳ Durasi: ${days} Hari\n` +
        `📅 Expired: ${expiredDateStr}`
    );
    
  } catch (e) {
    console.error('Error handleRedeemKey:', e.message);
    await ctx.reply('❌ Terjadi kesalahan saat menukarkan key. Silakan coba lagi.');
  }
}

/**
 * handleDeletePremium(ctx, targetId)
 * Owner menghapus premium user, mengembalikan ke role free.
 */
async function handleDeletePremium(ctx, targetId) {
  const userId = ctx.from.id;
  if (!isOwner(userId)) {
    const msg = await ctx.reply('❌ Hanya owner yang bisa menghapus premium user.');
    setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
    return;
  }
  
  if (!targetId) {
    const msg = await ctx.reply('❌ Masukkan ID Telegram user yang ingin dihapus premiumnya.');
    setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
    return;
  }

  targetId = targetId.trim();
  const user = getUser(targetId);

  if (user.role !== 'premium') {
    const msg = await ctx.reply(`ℹ️ User dengan ID \`${targetId}\` bukan premium.`, { parse_mode: 'Markdown' });
    setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
    return;
  }

  user.role = 'free';
  user.premium_expired = 0;
  user.fix_limit = 15;
  saveUser(user);

  const maskedId = maskId(targetId);
  const msg = await ctx.reply(
    `✅ **Premium Dihapus!**\n\n` +
    `👤 User: ${user.username || 'N/A'}\n` +
    `🔖 \`${maskedId}\`\n\n` +
    `Role sekarang: **free**`,
    { parse_mode: 'Markdown' }
  );
  
  // Notifikasi channel: Premium dihapus
  await logToChannel(global.bot, 
      `🗑️ <b>Premium Dihapus</b>\n\n` +
      `👤 User: <b>${user.username || 'N/A'}</b>\n` +
      `🔖 <code>${maskedId}</code>\n\n` +
      `Role sekarang: free`
  );
  
  // ⏳ AUTO CLEAR: 3 Detik hapus respons + perintah pemicu
  setTimeout(() => {
    ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(() => {});
    ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(() => {});
  }, 3000);
}

async function handleBlockUser(ctx, targetId) {
    const userId = ctx.from.id;
    if (!isOwner(userId)) {
        const msg = await ctx.reply('❌ Hanya Owner utama yang dapat memblokir pengguna.');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }
    if (!targetId) {
        const msg = await ctx.reply('📝 Masukkan ID Telegram user yang ingin diblokir.');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    targetId = targetId.trim();
    if (targetId === OWNER_ID) {
        const msg = await ctx.reply('❌ Anda tidak bisa memblokir diri Anda sendiri.');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    let user = getUser(targetId);
    user.is_banned = 1;
    saveUser(user);

    const maskedId = maskId(targetId);
    const msg = await ctx.reply(`🚫 **Berhasil Memblokir User!**\n\nID: \`${maskedId}\`\nUsername: @${user.username || 'N/A'}\n\nUser tersebut sekarang dibekukan dan tidak dapat menggunakan bot.`, { parse_mode: 'Markdown' });
    
    await logToChannel(global.bot, 
        `🚫 <b>User Diblokir</b>\n\n` +
        `👤 User: <b>${user.username || 'N/A'}</b>\n` +
        `🔖 <code>${maskedId}</code>`
    );
    
    setTimeout(() => {
        ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(() => {});
        ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(() => {});
    }, 3000);
}

async function handleUnblockUser(ctx, targetId) {
    const userId = ctx.from.id;
    if (!isOwner(userId)) {
        const msg = await ctx.reply('❌ Hanya Owner utama yang dapat membuka blokir.');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }
    if (!targetId) {
        const msg = await ctx.reply('📝 Masukkan ID Telegram user.');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    targetId = targetId.trim();
    let user = getUser(targetId);
    
    if (user.is_banned === 0) {
        const msg = await ctx.reply(`ℹ️ User dengan ID ${targetId} tidak sedang diblokir.`);
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    user.is_banned = 0;
    saveUser(user);

    const maskedId = maskId(targetId);
    const msg = await ctx.reply(`✅ **Blokir Dibuka!**\n\nID: \`${maskedId}\` sekarang sudah bebas dan dapat kembali menggunakan bot.`, { parse_mode: 'Markdown' });
    
    await logToChannel(global.bot, 
        `✅ <b>Blokir Dibuka</b>\n\n` +
        `👤 User: <b>${user.username || 'N/A'}</b>\n` +
        `🔖 <code>${maskedId}</code>`
    );
    
    setTimeout(() => {
        ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(() => {});
        ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(() => {});
    }, 3000);
}

// =========================================================================
// FITUR PANEL ADMIN/OWNER: MANAGEMENT SMTP MAIL
// =========================================================================
async function handleAddMail(ctx, inputText) {
    const userId = ctx.from.id;
    if (!isAdmin(userId)) {
        const msg = await ctx.reply('❌ Akses Ditolak!');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    const args = (inputText || '').trim();
    if (!args.includes('|')) {
        const msg = await ctx.reply('📝 Format:\nemail|password');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    const [email, appPass] = args.split('|').map(s => s.trim());

    try {
        const emails = readDb(EMAILS_DB);
        if (emails.find(e => e.email === email)) {
            const msg = await ctx.reply('⚠️ Email ini sudah terdaftar.');
            setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
            return;
        }

        const newEmail = {
            id: emails.length > 0 ? Math.max(...emails.map(e => e.id)) + 1 : 1,
            email: email,
            app_pass: appPass,
            limit: 30,
            added_at: new Date().toLocaleString('id-ID')
        };

        emails.push(newEmail);
        writeDb(EMAILS_DB, emails);
        
        const msg = await ctx.reply(`✅ Berhasil Menambahkan!\n\n📧 Email: \`${email}\`\n🔢 ID: ${newEmail.id}\n📊 Limit: 30x`, { parse_mode: 'Markdown' });
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);

        await logToChannel(global.bot,
            `📧 <b>Email SMTP Ditambahkan</b>\n\n` +
            `🆔 Admin: <code>${maskId(userId)}</code>\n` +
            `📧 Email: <code>${email}</code>\n` +
            `🔢 ID: ${newEmail.id}`
        );
    } catch (e) {
        const msg = await ctx.reply('❌ Gagal menyimpan database email.');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
    }
}

async function handleDelMail(ctx, inputText) {
    const userId = ctx.from.id;
    if (!isAdmin(userId)) {
        const msg = await ctx.reply('❌ Akses Ditolak!');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    const args = (inputText || '').trim();
    let emails = readDb(EMAILS_DB);
    const totalAwal = emails.length;

    if (args === 'limit') {
        emails = emails.filter(e => e.limit > 0);
        writeDb(EMAILS_DB, emails);
        const deleted = totalAwal - emails.length;
        const msg = await ctx.reply(`✅ Berhasil menghapus ${deleted} email yang sudah habis limitnya.`);
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);

        await logToChannel(global.bot,
            `🗑️ <b>Email SMTP Dihapus (Limit Habis)</b>\n\n` +
            `🆔 Admin: <code>${maskId(userId)}</code>\n` +
            `📊 Jumlah dihapus: ${deleted}`
        );
    } 
    else if (args && !isNaN(args)) {
        const targetId = parseInt(args);
        if (!emails.find(e => e.id === targetId)) {
            const msg = await ctx.reply(`❌ ID ${targetId} tidak ditemukan.`);
            setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
            return;
        }
        emails = emails.filter(e => e.id !== targetId);
        writeDb(EMAILS_DB, emails);
        const msg = await ctx.reply(`✅ Berhasil menghapus email ID: ${targetId}`);
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);

        await logToChannel(global.bot,
            `🗑️ <b>Email SMTP Dihapus</b>\n\n` +
            `🆔 Admin: <code>${maskId(userId)}</code>\n` +
            `🔢 ID Email: ${targetId}`
        );
    } 
    else {
        const msg = await ctx.reply('📝 Cara pakai:\nlimit → hapus limit 0\n<ID> → hapus ID tertentu');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
    }
}

async function handleListMail(ctx) {
    const userId = ctx.from.id;
    if (!isAdmin(userId)) {
        const msg = await ctx.reply('❌ Akses Ditolak!');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    try {
        const emails = readDb(EMAILS_DB);
        if (emails.length === 0) {
            const msg = await ctx.reply('📭 Database email kosong.');
            setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
            return;
        }

        let teks = '📋 *DAFTAR EMAIL SMTP*\n\n';
        emails.forEach(e => {
            teks += `${e.limit > 0 ? '🟢' : '🔴'} *ID:* ${e.id} | Limit: *${e.limit}x*\n📧 \`${e.email}\`\n\n`;
        });
        
        const msg = await ctx.reply(teks, { parse_mode: 'Markdown' });
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
    } catch (e) {
        const msg = await ctx.reply('❌ Gagal membaca database email.');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
    }
}

// =========================================================================
// FITUR PANEL ADMIN/OWNER: MANAGEMENT MAIL TEMPLATE (MT)
// =========================================================================
async function handleAddMt(ctx, inputText) {
    const userId = ctx.from.id;
    if (!isAdmin(userId)) {
        const msg = await ctx.reply('❌ Akses Ditolak! Perintah ini hanya untuk Admin/Owner.');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    const args = (inputText || '').trim();
    const parts = args.split('|').map(s => s.trim());

    if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) {
        const msg = await ctx.reply(
            '📝 Format:\nto_email|subject|body\n\n' +
            '💡 Gunakan {nomor} di dalam body untuk menyisipkan nomor target.\n\n' +
            '📌 Contoh:\nandroid@support.whatsapp.com|Login|Login not available +{nomor}'
        );
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    const [toEmail, subject, ...bodyParts] = parts;
    const body = bodyParts.join('|'); 

    try {
        const templates = readDb(MT_DB);
        const list = Array.isArray(templates) ? templates : [];
        
        list.forEach(t => { 
            if (t) t.active = false; 
        });

        const newMt = {
            id: list.length > 0 ? Math.max(...list.map(t => (t && t.id) ? t.id : 0)) + 1 : 1,
            subject: subject,
            body: body,
            to_email: toEmail,
            active: true,
            added_at: new Date().toLocaleString('id-ID')
        };

        list.push(newMt);
        
        const isSaved = writeDb(MT_DB, list);
        if (!isSaved) {
            throw new Error('Gagal menulis data ke file JSON database.');
        }

        const msg = await ctx.reply(
            `✅ *Template Banding Ditambahkan & Diaktifkan!*\n\n` +
            `🔢 *ID:* ${newMt.id}\n` +
            `📧 *Tujuan:* \`${toEmail}\`\n` +
            `📝 *Subjek:* ${subject}`, 
            { parse_mode: 'Markdown' }
        );
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);

        await logToChannel(global.bot,
            `📝 <b>Template Banding Ditambahkan</b>\n\n` +
            `🆔 Admin: <code>${maskId(userId)}</code>\n` +
            `🔢 ID: ${newMt.id}\n` +
            `📧 Tujuan: <code>${toEmail}</code>\n` +
            `📝 Subjek: ${subject}`
        );
    } catch (e) {
        console.error('Error handleAddMt:', e.message);
        const msg = await ctx.reply(`❌ Gagal menyimpan template banding: ${e.message}`);
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
    }
}

async function handleListMt(ctx) {
    const userId = ctx.from.id;
    if (!isAdmin(userId)) {
        const msg = await ctx.reply('❌ Akses Ditolak!');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    const templates = readDb(MT_DB);
    if (!Array.isArray(templates) || templates.length === 0) {
        const msg = await ctx.reply('📭 Belum ada template banding.');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    let teks = '📋 *DAFTAR TEMPLATE BANDING (MT)*\n\n';
    templates.forEach(t => {
        teks += `${t.active ? '🟢 AKTIF' : '⚪ nonaktif'} | *ID:* ${t.id}\n📧 \`${t.to_email}\`\n📝 ${t.subject}\n\n`;
    });
    
    const msg = await ctx.reply(teks, { parse_mode: 'Markdown' });
    setTimeout(() => { 
        if (msg?.message_id) {
            ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(() => {}); 
        }
        if (ctx.message?.message_id) {
            ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(() => {}); 
        }
    }, 3000);
}

async function handleSetMt(ctx, inputId) {
    const userId = ctx.from.id;
    if (!isAdmin(userId)) {
        const msg = await ctx.reply('❌ Akses Ditolak!');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    const targetId = parseInt((inputId || '').trim());
    if (isNaN(targetId)) {
        const msg = await ctx.reply('📝 Masukkan ID template.');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    const templates = readDb(MT_DB);
    if (!Array.isArray(templates) || !templates.find(t => t.id === targetId)) {
        const msg = await ctx.reply(`❌ ID ${targetId} tidak ada.`);
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    templates.forEach(t => { t.active = (t.id === targetId); });
    writeDb(MT_DB, templates);
    
    const msg = await ctx.reply(`✅ Template ID ${targetId} sekarang AKTIF.`);
    setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);

    await logToChannel(global.bot,
        `🔧 <b>Template Banding Diaktifkan</b>\n\n` +
        `🆔 Admin: <code>${maskId(userId)}</code>\n` +
        `🔢 ID Template: ${targetId}`
    );
}

async function handleDelMt(ctx, inputId) {
    const userId = ctx.from.id;
    if (!isAdmin(userId)) {
        const msg = await ctx.reply('❌ Akses Ditolak!');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    const targetId = parseInt((inputId || '').trim());
    if (isNaN(targetId)) {
        const msg = await ctx.reply('📝 Masukkan ID template.');
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    let templates = readDb(MT_DB);
    if (!Array.isArray(templates) || !templates.find(t => t.id === targetId)) {
        const msg = await ctx.reply(`❌ ID ${targetId} tidak ada.`);
        setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);
        return;
    }

    templates = templates.filter(t => t.id !== targetId);
    writeDb(MT_DB, templates);
    
    const msg = await ctx.reply(`✅ Template ID ${targetId} berhasil dihapus.`);
    setTimeout(() => { ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{}); ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(()=>{}); }, 3000);

    await logToChannel(global.bot,
        `🗑️ <b>Template Banding Dihapus</b>\n\n` +
        `🆔 Admin: <code>${maskId(userId)}</code>\n` +
        `🔢 ID Template: ${targetId}`
    );
}

// ==========================================
// AUTOMATIC DELETE NOTIFICATION SISA MENU
// ==========================================
async function clearPreviousNotification(ctx, userData) {
  if (userData && userData.last_menu_message_id) {
    const chatId = ctx.chat?.id || ctx.message?.chat?.id || ctx.callbackQuery?.message?.chat?.id;
    
    if (chatId) {
      try {
        await ctx.telegram.deleteMessage(chatId, parseInt(userData.last_menu_message_id));
      } catch (err) {
        // Abaikan jika pesan sudah dihapus manual atau kadaluarsa (>48 jam)
      }
    }
    
    userData.last_menu_message_id = null;
    saveUser(userData); 
  }
}


// ==========================================
// EXPORTS
// ==========================================
module.exports = {
    startWhatsApp,
    handlePair,
    handleCekbio,
    handleCekBioFile,
    handleFix,
    handleLogout,
    handleAddKey,
    handleRedeemKey,
    handleDeletePremium,
    handleBlockUser,
    handleUnblockUser,
    handleAddMail,
    handleDelMail,
    handleListMail,
    handleAddMt,   
    handleListMt,  
    handleSetMt,   
    handleDelMt,
    getUser,
    saveUser,
    isOwner,
    isAdmin,
    isPremium,
    isAllowed,
    checkPremiumExpired,
    clearPreviousNotification,
    logToChannel,
    maskId,
    formatExpiredDate,
    formatCurrency
};
