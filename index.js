console.log("START");
const { Telegraf } = require('telegraf');
const fs = require('fs');
const {
  USER_DB,
  EMAILS_DB,
  HISTORY_DB
} = require('./config');

const BOT_TOKEN = '8420796414:AAE0F3NtB7EsAoxIUipVYdnsLghhI2mNsJs'; 
const bot = new Telegraf(BOT_TOKEN);

// =========================================================================
// 1. DEKLARASI VARIABEL GLOBAL
// =========================================================================
global.bot = bot;                
global.activeSessions = {};       
global.userState = {};           

// =========================================================================
// 2. IMPORT FUNGSI DARI BACKEND
// =========================================================================
const {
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
    formatExpiredDate 
} = require('./handle/function.js');

const { logToChannel, maskId } = require('./helpers/logger');

// =========================================================================
// 3. HELPER: DASHBOARD MESSAGE BUILDER
// =========================================================================

/**
 * getRoleBadge(role)
 * Mengembalikan emoji badge berdasarkan role user.
 */
function getRoleBadge(role) {
  switch (role) {
    case 'owner':   return '👑';
    case 'admin':   return '🛡️';
    case 'premium': return '💎';
    case 'free':    return '🆓';
    default:        return '🆓';
  }
}

/**
 * getRoleLabel(role)
 * Mengembalikan label role yang rapi untuk ditampilkan.
 */
function getRoleLabel(role) {
  switch (role) {
    case 'owner':   return 'Owner';
    case 'admin':   return 'Admin';
    case 'premium': return 'VIP';
    case 'free':    return 'Free';
    default:        return 'Free';
  }
}

/**
 * buildDashboardMessage(userId, userData, isNewUser)
 * Membangun pesan dashboard utama.
 * - isNewUser = true  → sambutan untuk user baru
 * - isNewUser = false → dashboard kembali untuk user sudah terdaftar
 */
function buildDashboardMessage(userId, userData, isNewUser = false) {
  const username = userData.username || 'User';
  const role = userData.role || 'free';
  const badge = getRoleBadge(role);
  const roleLabel = getRoleLabel(role);

  // Status aktif: VIP atau Free
  const statusDisplay = (role === 'premium') ? 'VIP' : 'Free';

  // Baris pemisah dekoratif
  const divider = '━━━━━━━━━━━━━━━';

  let message = '';

  if (isNewUser) {
    // ═══ Sambutan User Baru ═══
    message += `🌊 <b>DOLPHIN BOT</b> 🌊\n\n`;
    message += `<blockquote>`;
    message += `<b>Selamat Datang!</b> 🎉\n\n`;
    message += `Halo <b>${username}</b>, terima kasih telah bergabung dengan Dolphin Bot.\n\n`;
    message += `Akun kamu telah berhasil didaftarkan.\n`;
    message += `Silakan pilih menu di bawah untuk mulai menggunakan fitur.\n`;
    message += `</blockquote>\n\n`;
    message += `${divider}\n`;
    message += `<blockquote>`;
    message += `👤 <b>Nama</b>\n${username}\n\n`;
    message += `🔖 <b>ID Telegram</b>\n<code>${userId}</code>\n\n`;
    message += `${badge} <b>Role</b>\n${roleLabel}\n\n`;
    message += `🏷️ <b>Status</b>\n${statusDisplay}`;
    message += `</blockquote>`;
  } else {
    // ═══ Dashboard Kembali ═══
    message += `🌊 <b>DOLPHIN BOT</b> 🌊\n\n`;
    message += `${divider}\n`;
    message += `<blockquote>`;
    message += `👤 <b>Nama</b>\n${username}\n\n`;
    message += `🔖 <b>ID Telegram</b>\n<code>${userId}</code>\n\n`;
    message += `${badge} <b>Role</b>\n${roleLabel}\n\n`;
    message += `🏷️ <b>Status</b>\n${statusDisplay}`;

    // Jika premium, tampilkan info expired (tanpa angka limit, cukup tulis "premium")
    if (role === 'premium' && userData.premium_expired && userData.premium_expired > 0) {
      const expiredStr = formatExpiredDate(userData.premium_expired);
      const now = Date.now();
      const remaining = userData.premium_expired - now;
      const remainingDays = Math.max(0, Math.ceil(remaining / 86400000));
      message += `\n\n⏳ <b>Masa Aktif</b>\n${remainingDays} Hari\n\n`;
      message += `📅 <b>Berlaku Hingga</b>\n${expiredStr}`;
      message += `\n\n🛠️ <b>Limit /fix</b>\nPremium ♾️`;
    }

    // Jika free, tampilkan limit fix
    if (role === 'free') {
      message += `\n\n🛠️ <b>Limit /fix</b>\n${userData.fix_limit || 0}x`;
    }

    message += `</blockquote>`;
  }

  return message;
}

// =========================================================================
// 4. HELPER: REPLY KEYBOARD BUILDER
// =========================================================================

/**
 * buildReplyKeyboard(rows)
 * Membangun objek reply_markup dengan keyboard (Reply Keyboard).
 */
function buildReplyKeyboard(rows) {
  return {
    reply_markup: {
      keyboard: rows,
      resize_keyboard: true,
      persistent: true
    }
  };
}

/**
 * buildMainMenuKeyboard(userId)
 * Menghasilkan keyboard menu utama sesuai role user (free/admin/owner).
 */
function buildMainMenuKeyboard(userId) {
  const keyboardMenu = [
    [
      { text: '📁 Cek File' },
      { text: '📱 Cek Nomor' }
    ],
    [
      { text: '🔗 Hubungkan WA' },
      { text: '🚪 Logout' }
    ],
    [
      { text: '🛠️ Banding No (Fix)' }
    ],
    [
      { text: '🎫 Redeem Key' },
      { text: '💎 Buy Premium' }
    ],
    [
      { text: '🏠 Menu' }
    ]
  ];

  const checkOwner = isOwner(userId);
  const checkAdmin = isAdmin(userId);

  if (checkOwner || checkAdmin) {
    if (checkOwner) {
      keyboardMenu.push(
        [{ text: '🔑 +Key Premium' }],
        [{ text: '🗑️ -Hapus Premium' }],
        [
          { text: '🚫 Blokir User' },
          { text: '✅ Buka Blokir' }
        ]
      );
    }
    
    keyboardMenu.push(
      [
        { text: '➕ +SMTP' },
        { text: '➖ -SMTP' }
      ],
      [
        { text: '📋 Daftar SMTP' }
      ],
      [
        { text: '➕ +MT (Template)' },
        { text: '⚙️ Set MT Aktif' }
      ],
      [
        { text: '📋 Daftar MT' },
        { text: '🗑️ Hapus MT' }
      ]
    );
  }

  return keyboardMenu;
}

/**
 * buildMainMenuReplyMarkup(userId)
 * Shortcut: langsung menghasilkan reply_markup lengkap untuk menu utama.
 */
function buildMainMenuReplyMarkup(userId) {
  return buildReplyKeyboard(buildMainMenuKeyboard(userId));
}

/**
 * buildSubmenuKeyboard(buttons)
 * Membangun submenu keyboard dengan tambahan tombol "⬅️ Kembali" di baris terakhir.
 */
function buildSubmenuKeyboard(buttons) {
  return [...buttons, [{ text: '⬅️ Kembali' }]];
}

// =========================================================================
// 5. INLINE KEYBOARD FOR BUY PREMIUM
// =========================================================================

/**
 * buildBuyPremiumMessage()
 * Membangun pesan info Buy Premium dengan inline keyboard 6 pilihan.
 */
function buildBuyPremiumMessage() {
  const message = 
    `💎 <b>BUY PREMIUM</b> 💎\n\n` +
    `<blockquote>` +
    `✨ <b>Manfaat Premium:</b>\n` +
    `• Limit /fix tidak terbatas (♾️)\n` +
    `• Prioritas layanan lebih cepat\n` +
    `• Akses fitur eksklusif\n` +
    `• Cooldown lebih singkat\n` +
    `</blockquote>\n\n` +
    `┏━━━━━━━━━━━━━━━┓\n` +
    `┃ 💰 <b>Daftar Harga</b>      ┃\n` +
    `┣━━━━━━━━━━━━━━━┫\n` +
    `┃ 1 Hari   → Rp2.000    ┃\n` +
    `┃ 3 Hari   → Rp5.000    ┃\n` +
    `┃ 7 Hari   → Rp8.000    ┃\n` +
    `┃ 14 Hari → Rp10.000   ┃\n` +
    `┃ 30 Hari → Rp25.000   ┃\n` +
    `┃ Permanen → Rp30.000  ┃\n` +
    `┗━━━━━━━━━━━━━━━┛\n\n` +
    `👇 Pilih paket di bawah:`;

  const inlineKeyboard = {
    inline_keyboard: [
      [
        { text: '1 Hari - Rp2k', callback_data: 'buy_1' },
        { text: '3 Hari - Rp5k', callback_data: 'buy_3' }
      ],
      [
        { text: '7 Hari - Rp8k', callback_data: 'buy_7' },
        { text: '14 Hari - Rp10k', callback_data: 'buy_14' }
      ],
      [
        { text: '30 Hari - Rp25k', callback_data: 'buy_30' },
        { text: 'Permanen - Rp30k', callback_data: 'buy_permanent' }
      ]
    ]
  };

  return { message, inlineKeyboard };
}

/**
 * Peta callback_data buy premium ke label harga.
 */
const BUY_PREMIUM_MAP = {
  'buy_1':        { label: '1 Hari',   price: 'Rp2.000',  days: 1 },
  'buy_3':        { label: '3 Hari',   price: 'Rp5.000',  days: 3 },
  'buy_7':        { label: '7 Hari',   price: 'Rp8.000',  days: 7 },
  'buy_14':       { label: '14 Hari',  price: 'Rp10.000', days: 14 },
  'buy_30':       { label: '30 Hari',  price: 'Rp25.000', days: 30 },
  'buy_permanent': { label: 'Permanen', price: 'Rp30.000', days: 99999 }
};

const OWNER_ID = "6761165616";

// =========================================================================
// 6. CALLBACK QUERY HANDLER (Buy Premium)
// =========================================================================
bot.on('callback_query', async (ctx) => {
  const data = ctx.callbackQuery.data;
  const userId = ctx.from.id;
  const username = ctx.from.username || ctx.from.first_name || 'User';

  // Handle Buy Premium callbacks
  if (data && data.startsWith('buy_')) {
    const packageInfo = BUY_PREMIUM_MAP[data];
    if (!packageInfo) {
      try { await ctx.answerCbQuery('❌ Paket tidak valid.'); } catch (e) {}
      return;
    }

    try {
      // Jawab callback
      await ctx.answerCbQuery('✅ Pesanan diteruskan ke admin!');

      // Kirim konfirmasi ke user
      await ctx.editMessageText(
        `✅ <b>Pesanan Diterima!</b>\n\n` +
        `<blockquote>` +
        `📦 Paket: <b>${packageInfo.label}</b>\n` +
        `💰 Harga: <b>${packageInfo.price}</b>\n` +
        `</blockquote>\n\n` +
        `📬 Pesanan anda sudah diteruskan ke admin, admin akan segera menghubungi anda untuk memberikan invoice pembayaran.`,
        { parse_mode: 'HTML' }
      );

      // Kirim notifikasi ke admin/owner dengan info user dan paket
      const ownerMsg = 
          `💰 <b>Pesanan Premium Baru</b>\n\n` +
          `👤 User: <b>${username}</b>\n` +
          `🔖 ID: <code>${userId}</code>\n` +
          `📦 Paket: <b>${packageInfo.label}</b>\n` +
          `💰 Harga: <b>${packageInfo.price}</b>\n\n` +
          `💡 Segera hubungi user dan berikan invoice pembayaran.`;
      
      await bot.telegram.sendMessage(OWNER_ID, ownerMsg, { parse_mode: 'HTML' });

      // Kirim notifikasi ke channel
      const channelMsg = 
          `💰 <b>User Buy Premium</b>\n\n` +
          `👤 User: <b>${username}</b>\n` +
          `🆔 Id: <code>${maskId(userId)}</code>\n` +
          `📦 Durasi: ${packageInfo.label}\n` +
          `💵 Price: ${packageInfo.price}`;
      await logToChannel(bot, channelMsg);

    } catch (e) {
      console.error('Error handling buy premium callback:', e.message);
    }
    return;
  }

  // Default: answer callback tanpa aksi
  try { await ctx.answerCbQuery(); } catch (e) {}
});

// =========================================================================
// 7. COMMAND: /start
// =========================================================================
bot.command('start', async (ctx) => {
  const userId = ctx.from.id;
  const username = ctx.from.username || ctx.from.first_name || 'User';

  // Cek premium expired otomatis saat user memulai bot
  checkPremiumExpired(userId);

  let userData = getUser(userId);

  // Deteksi apakah user baru (belum terdaftar di database)
  let allUsers = {};
  try {
    const rawData = fs.readFileSync(USER_DB, 'utf8');
    allUsers = rawData.trim() ? JSON.parse(rawData) : {};
  } catch (e) {
    allUsers = {};
  }
  const isNewUser = !allUsers[userId];

  userData.username = username; 
  
  await clearPreviousNotification(ctx, userData);
  
  userData.current_state = null;
  saveUser(userData);

  // Bangun pesan dashboard sesuai status user (baru / kembali)
  const dashboardMessage = buildDashboardMessage(userId, userData, isNewUser);

  const replyMarkup = buildMainMenuReplyMarkup(userId);

  await ctx.reply(dashboardMessage, {
    parse_mode: 'HTML',
    ...replyMarkup
  });
});


// =========================================================================
// 8. DOCUMENT HANDLER (Menangkap File untuk Cek Bio)
// =========================================================================

bot.on('document', async (ctx, next) => {
  const userId = ctx.from.id;
  if (!(await isAllowed(ctx, userId))) return; // Cek izin grup & role & block

  let userData = getUser(userId);
  const state = userState[userId] || { step: userData.current_state };

  if (state && state.step === 'awaiting_bio_file') {
    await clearPreviousNotification(ctx, userData);
    delete userState[userId]; 
    userData.current_state = null;
    saveUser(userData);
    
    if (!ctx.message.reply_to_message) {
      ctx.message.reply_to_message = ctx.message;
    }
    return await handleCekBioFile(ctx);
  }
  return next();
});

// =========================================================================
// 9. TEXT HANDLER (Navigasi Reply Keyboard + Input State)
// =========================================================================

/**
 * Teks tombol → state mapping
 */
const BUTTON_STATE_MAP = {
  '📱 Cek Nomor':       'awaiting_bio_numbers',
  '🔗 Hubungkan WA':    'awaiting_pair_number',
  '🛠️ Banding No (Fix)': 'awaiting_fix_number',
  '🎫 Redeem Key':      'awaiting_redeem_key',
  '🔑 +Key Premium':    'awaiting_add_key',
  '🗑️ -Hapus Premium':  'awaiting_delete_premium',
  '🚫 Blokir User':     'awaiting_block_id',
  '✅ Buka Blokir':     'awaiting_unblock_id',
  '➕ +SMTP':           'awaiting_add_mail',
  '➖ -SMTP':           'awaiting_del_mail',
  '➕ +MT (Template)':  'awaiting_add_mt',
  '⚙️ Set MT Aktif':    'awaiting_set_mt',
  '🗑️ Hapus MT':       'awaiting_del_mt'
};

/**
 * Teks tombol → pesan instruksi mapping
 */
const BUTTON_MESSAGE_MAP = {
  '📁 Cek File':        '📁 *Fitur Cek Bio Via File*\n\nSilakan **kirim file** (TXT/CSV/XLSX) berisi daftar nomor Anda, lalu **reply/balas file tersebut**.',
  '📱 Cek Nomor':       '📱 *Fitur Cek Bio Nomor (Manual)*\n\nSilakan ketik atau tempel (*paste*) nomor-nomor yang ingin dicek langsung di sini.\n\n📝 *Contoh:* `628123456789 628987654321`',
  '🔗 Hubungkan WA':    '🔗 *Fitur Pairing WhatsApp*\n\nSilakan masukkan nomor WhatsApp yang ingin Anda hubungkan.\n\n📝 *Contoh:* `628123456789`',
  '🛠️ Banding No (Fix)': '🛠️ *Fitur Banding Nomor (Fix)*\n\nSilakan masukkan nomor HP yang ingin diajukan banding.\n\n📝 *Contoh:* `628123456789`',
  '🎫 Redeem Key':      '🎫 *Fitur Redeem Key Premium*\n\nSilakan masukkan kode key premium yang Anda miliki.\n\n📝 *Contoh:* `XXXX-XXXX-XXXX`\n\n💡 Key premium bisa didapatkan dari admin atau melalui menu 💎 Buy Premium.',
  '🔑 +Key Premium':    '🔑 *Fitur Buat Key Premium*\n\nFormat: `JUMLAH_HARI`\n\n📌 Contoh: `1` (1 hari), `30` (30 hari)\n\n💡 Key akan digenerate otomatis oleh bot.\n💡 Berikan kode key ke user untuk di-redeem.',
  '🗑️ -Hapus Premium':  '🗑️ *Fitur Hapus Premium User*\n\nSilakan masukkan ID Telegram user yang premiumnya ingin dihapus.\n\n📝 *Contoh:* `628123456789`',
  '🚫 Blokir User':     '🚫 *Fitur Blokir / Ban User*\n\nSilakan masukkan ID Telegram pengguna yang ingin di-blokir dari sistem bot.',
  '✅ Buka Blokir':     '✅ *Fitur Buka Blokir / Unban User*\n\nSilakan masukkan ID Telegram pengguna yang ingin dilepas status blokirnya.',
  '➕ +SMTP':           '➕ *Fitur Tambah Email SMTP*\n\nFormat: `email|password`',
  '➖ -SMTP':           '➖ *Fitur Hapus Email SMTP*\n\nKetik `limit` atau ketik `ID_Email`.',
  '➕ +MT (Template)':  '➕ *Fitur Tambah Template Banding (MT)*\n\nFormat: `email_tujuan|Subjek Pesan|Isi pesan`',
  '⚙️ Set MT Aktif':    '⚙️ *Fitur Set Aktif Template MT*\n\nKetikkan **ID Template**.',
  '🗑️ Hapus MT':       '🗑️ *Fitur Hapus Template MT*\n\nKetikkan **ID Template**.'
};

// Daftar state yang hanya boleh diakses admin/owner
const ADMIN_ONLY_STATES = [
  'awaiting_add_key', 
  'awaiting_delete_premium',
  'awaiting_block_id', 
  'awaiting_unblock_id', 
  'awaiting_add_mail', 
  'awaiting_del_mail', 
  'awaiting_add_mt', 
  'awaiting_set_mt', 
  'awaiting_del_mt'
];

bot.on('text', async (ctx, next) => {
  const userId = ctx.from.id;
  let userData = getUser(userId);
  const inputText = ctx.message.text;

  // ─────────────────────────────────────────────────────────────────────
  // A. Jika user mengirim command (diawali /), lempar ke next
  // ─────────────────────────────────────────────────────────────────────
  if (inputText.startsWith('/')) {
    delete userState[userId]; 
    userData.current_state = null;
    saveUser(userData);
    return next();
  }

  // ─────────────────────────────────────────────────────────────────────
  // B. Tombol "⬅️ Kembali" → kembali ke menu utama
  // ─────────────────────────────────────────────────────────────────────
  if (inputText === '⬅️ Kembali') {
    delete userState[userId];
    userData.current_state = null;
    saveUser(userData);

    await clearPreviousNotification(ctx, userData);

    // Cek premium expired otomatis
    checkPremiumExpired(userId);
    userData = getUser(userId);

    const dashboardMessage = buildDashboardMessage(userId, userData, false);
    const replyMarkup = buildMainMenuReplyMarkup(userId);

    await ctx.reply(dashboardMessage, {
      parse_mode: 'HTML',
      ...replyMarkup
    });
    return;
  }

  // ─────────────────────────────────────────────────────────────────────
  // C. Tombol "🏠 Menu" → kembali ke menu utama dengan pesan welcome
  // ─────────────────────────────────────────────────────────────────────
  if (inputText === '🏠 Menu') {
    delete userState[userId];
    userData.current_state = null;
    saveUser(userData);

    await clearPreviousNotification(ctx, userData);

    // Cek premium expired otomatis
    checkPremiumExpired(userId);
    userData = getUser(userId);

    const dashboardMessage = buildDashboardMessage(userId, userData, false);
    const replyMarkup = buildMainMenuReplyMarkup(userId);

    await ctx.reply(dashboardMessage, {
      parse_mode: 'HTML',
      ...replyMarkup
    });
    return;
  }

  // ─────────────────────────────────────────────────────────────────────
  // D. Tombol "🚪 Logout" → langsung eksekusi logout
  // ─────────────────────────────────────────────────────────────────────
  if (inputText === '🚪 Logout') {
    if (!(await isAllowed(ctx, userId))) return;
    
    delete userState[userId]; 
    userData.current_state = null;
    saveUser(userData);
    await clearPreviousNotification(ctx, userData);
    await handleLogout(ctx);
    return;
  }

  // ─────────────────────────────────────────────────────────────────────
  // E. Tombol "💎 Buy Premium" → tampilkan inline keyboard paket
  // ─────────────────────────────────────────────────────────────────────
  if (inputText === '💎 Buy Premium') {
    if (!(await isAllowed(ctx, userId))) return;
    
    delete userState[userId];
    userData.current_state = null;
    saveUser(userData);

    await clearPreviousNotification(ctx, userData);

    const { message, inlineKeyboard } = buildBuyPremiumMessage();

    const sentMsg = await ctx.reply(message, {
      parse_mode: 'HTML',
      reply_markup: inlineKeyboard
    });

    userData.last_menu_message_id = sentMsg.message_id;
    saveUser(userData);
    return;
  }

  // ─────────────────────────────────────────────────────────────────────
  // F. Tombol "📋 Daftar SMTP" → langsung tampilkan daftar
  // ─────────────────────────────────────────────────────────────────────
  if (inputText === '📋 Daftar SMTP') {
    let userData = getUser(userId);
    await clearPreviousNotification(ctx, userData);
    userState[userId] = null;
    userData.current_state = null;
    saveUser(userData);
    await handleListMail(ctx);
    return;
  }

  // ─────────────────────────────────────────────────────────────────────
  // G. Tombol "📋 Daftar MT" → langsung tampilkan daftar
  // ─────────────────────────────────────────────────────────────────────
  if (inputText === '📋 Daftar MT') {
    let userData = getUser(userId);
    await clearPreviousNotification(ctx, userData);
    userData.current_state = null;
    saveUser(userData);
    await handleListMt(ctx);
    return;
  }

  // ─────────────────────────────────────────────────────────────────────
  // H. Navigasi tombol menu → set state & tampilkan instruksi
  // ─────────────────────────────────────────────────────────────────────
  const targetState = BUTTON_STATE_MAP[inputText];
  const instructionMsg = BUTTON_MESSAGE_MAP[inputText];

  if (targetState && instructionMsg) {
    // Cek akses: fitur admin tidak perlu isAllowed, fitur user biasa perlu
    const isAdminFeature = ADMIN_ONLY_STATES.includes(targetState);
    
    if (!isAdminFeature) {
      if (!(await isAllowed(ctx, userId))) return;
    }

    await clearPreviousNotification(ctx, userData);

    const sentMsg = await ctx.reply(instructionMsg, { parse_mode: 'Markdown' });

    userState[userId] = { step: targetState };
    userData.current_state = targetState;
    userData.last_menu_message_id = sentMsg.message_id;
    saveUser(userData);
    return;
  }

  // ─────────────────────────────────────────────────────────────────────
  // I. "📁 Cek File" → khusus karena butuh state awaiting_bio_file
  // ─────────────────────────────────────────────────────────────────────
  if (inputText === '📁 Cek File') {
    if (!(await isAllowed(ctx, userId))) return;
    
    const messageObj = ctx.message;
    
    // Jika user mereply ke pesan yang berisi file document
    if (messageObj && messageObj.reply_to_message && messageObj.reply_to_message.document) {
      await clearPreviousNotification(ctx, userData);
      userData.current_state = null;
      saveUser(userData);
      return await handleCekBioFile(ctx);
    } else {
      await clearPreviousNotification(ctx, userData);
      
      // Tampilkan submenu Cek File dengan tombol Kembali
      const submenuButtons = buildSubmenuKeyboard([]);
      const submenuMarkup = buildReplyKeyboard(submenuButtons);
      
      const sentMsg = await ctx.reply(
        '📁 *Fitur Cek Bio Via File*\n\nSilakan **kirim file** (TXT/CSV/XLSX) berisi daftar nomor Anda, lalu **reply/balas file tersebut**.', 
        { parse_mode: 'Markdown', ...submenuMarkup }
      );
      
      userState[userId] = { step: 'awaiting_bio_file' };
      userData.current_state = 'awaiting_bio_file';
      userData.last_menu_message_id = sentMsg.message_id;
      saveUser(userData);
      return;
    }
  }

  // ─────────────────────────────────────────────────────────────────────
  // J. Input teks dari user berdasarkan state aktif
  // ─────────────────────────────────────────────────────────────────────
  const state = userState[userId] || { step: userData.current_state };

  if (!state || !state.step) return next();

  // Jika fiturnya adalah fitur user biasa, wajib cek isAllowed dulu sebelum memproses input text
  if (!ADMIN_ONLY_STATES.includes(state.step)) {
      if (!(await isAllowed(ctx, userId))) {
          delete userState[userId];
          userData.current_state = null;
          saveUser(userData);
          return; 
      }
  }

  await clearPreviousNotification(ctx, userData);

  try {
    delete userState[userId];
    userData.current_state = null;
    saveUser(userData);

    switch (state.step) {
      case 'awaiting_bio_numbers':
        return await handleCekbio(ctx, inputText);

      case 'awaiting_bio_file':
        return await ctx.reply('❌ Silakan kirim *file* (TXT/CSV/XLSX), bukan teks.\n\nReply/balas file tersebut dengan menekan tombol 📁 Cek File.', { parse_mode: 'Markdown' });

      case 'awaiting_pair_number':
        return await handlePair(ctx, inputText);

      case 'awaiting_fix_number':
        return await handleFix(ctx, inputText);

      case 'awaiting_redeem_key':
        return await handleRedeemKey(ctx, inputText);

      case 'awaiting_add_key':
        return await handleAddKey(ctx, inputText);

      case 'awaiting_delete_premium':
        return await handleDeletePremium(ctx, inputText);

      case 'awaiting_block_id':
        return await handleBlockUser(ctx, inputText);

      case 'awaiting_unblock_id':
        return await handleUnblockUser(ctx, inputText);

      case 'awaiting_add_mail':
        return await handleAddMail(ctx, inputText);

      case 'awaiting_del_mail':
        return await handleDelMail(ctx, inputText);

      case 'awaiting_add_mt':
        return await handleAddMt(ctx, inputText);

      case 'awaiting_set_mt':
        return await handleSetMt(ctx, inputText);

      case 'awaiting_del_mt':
        return await handleDelMt(ctx, inputText);
        
      default:
        return next();
    }
  } catch (err) {
    console.error('Error in state runner:', err);
    delete userState[userId];
    userData.current_state = null;
    saveUser(userData);
    ctx.reply('❌ Terjadi kesalahan saat memproses aksi Anda. Silakan coba lagi lewat /start.');
  }
});

// =========================================================================
// 10. INISIALISASI & JALANKAN BOT
// =========================================================================

async function startBot() {
  try {
    // 1. Daftarkan menu command TERLEBIH DAHULU ke server Telegram
    await bot.telegram.setMyCommands([
      { command: 'start', description: 'Menu Utama Dolphin Bot' }
    ]);
    console.log('✅ Menu command /start berhasil didaftarkan.');

    // 2. Jalankan bot setelah command sukses terdaftar
    await bot.launch();
    console.log('Bot Telegram berjalan...');
  } catch (err) {
    console.error('❌ Gagal menjalankan bot atau mendaftarkan command:', err.message);
  }
}

// Jalankan fungsi integrasi di atas
startBot();

// Enable graceful stop (Bagus untuk menjaga performa bot)
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
