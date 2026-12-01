require('dotenv').config()

const REQUIRED_ENV = [
  'DISCORD_TOKEN',
  'CLIENT_ID',
  'CLIENT_SECRET',
  'REDIRECT_URI',
  'SESSION_SECRET',
  'ADMIN_DISCORD_ID',
  'ADMIN_SECRET'
]
const missingEnv = REQUIRED_ENV.filter(key => !process.env[key])
if (missingEnv.length > 0) {
  console.error(
    `❌ Missing required environment variables: ${missingEnv.join(', ')}`
  )
  process.exit(1)
}

process.on('unhandledRejection', error => {
  console.error('Unhandled promise rejection:', error)
  try {
    db.prepare(
      'INSERT INTO audit_logs (guild_id, action, details) VALUES (?, ?, ?)'
    ).run(
      'SYSTEM',
      'ERROR',
      `Unhandled rejection: ${error?.message || String(error)}`
    )
  } catch (e) {
    /* db might not be ready */
  }
})

process.on('uncaughtException', error => {
  console.error('Uncaught exception:', error)
  try {
    db.prepare(
      'INSERT INTO audit_logs (guild_id, action, details) VALUES (?, ?, ?)'
    ).run(
      'SYSTEM',
      'ERROR',
      `Uncaught exception: ${error?.message || String(error)}`
    )
  } catch (e) {}
  process.exit(1)
})

const {
  Client,
  GatewayIntentBits,
  PermissionFlagsBits,
  EmbedBuilder,
  Partials,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle
} = require('discord.js')
const Database = require('better-sqlite3')
const path = require('path')
const fs = require('fs')
const express = require('express')
const cookieParser = require('cookie-parser')
const passport = require('passport')
const { Strategy } = require('passport-discord')
const session = require('express-session')
const SQLiteStore = require('connect-sqlite3')(session)

const db = new Database('database.db')
db.pragma('journal_mode = WAL')
const app = express()
app.set('trust proxy', 1)
app.use(
  '/assets',
  express.static(path.join(__dirname, 'assets'), { maxAge: '7d' })
)
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessageReactions, // Added for the link reaction
    GatewayIntentBits.DirectMessages // Added for DMing the link
  ],
  partials: [Partials.Message, Partials.Reaction, Partials.User]
})
db.prepare(
  `CREATE TABLE IF NOT EXISTS guild_settings (
    guild_id TEXT PRIMARY KEY,
    guild_name TEXT,
    forum_id TEXT,
    resolved_tag TEXT,
    duplicate_tag TEXT,
    unanswered_tag TEXT,
    helper_role_id TEXT
)`
).run()

db.prepare(
  `CREATE TABLE IF NOT EXISTS thread_tracking (
    thread_id TEXT PRIMARY KEY,
    guild_id TEXT,
    created_at INTEGER,
    stale_warning_sent INTEGER DEFAULT 0,
    last_renewed_at INTEGER
)`
).run()

db.prepare(
  'CREATE TABLE IF NOT EXISTS pending_locks (thread_id TEXT PRIMARY KEY, guild_id TEXT, lock_at INTEGER)'
).run()

db.prepare(
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, 
    guild_id TEXT, 
    action TEXT, 
    details TEXT, 
    user_id TEXT,
    user_name TEXT,
    user_avatar TEXT,
    command_used TEXT,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
)`
).run()

db.prepare(
  `
CREATE TABLE IF NOT EXISTS snippets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    name TEXT NOT NULL,
    title TEXT,
    description TEXT,
    color TEXT,
    fields TEXT,
    footer TEXT,
    enabled INTEGER DEFAULT 1,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(guild_id, name)
)
`
).run()

db.prepare(
  `CREATE TABLE IF NOT EXISTS thread_links (
    thread_id TEXT PRIMARY KEY,
    guild_id TEXT,
    url TEXT,
    created_by TEXT,
    created_at INTEGER
)`
).run()

db.prepare(
  `
    CREATE TABLE IF NOT EXISTS reaction_triggers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT,
        target_user_id TEXT,
        reaction_id TEXT,
        trigger_count INTEGER,
        response_text TEXT DEFAULT 'L color',
        enabled INTEGER DEFAULT 1
    )
`
).run()

db.prepare(
  `
    CREATE TABLE IF NOT EXISTS triggered_messages (
        message_id TEXT,
        trigger_id INTEGER,
        PRIMARY KEY (message_id, trigger_id)
    )
`
).run()

db.prepare(
  `
    CREATE TABLE IF NOT EXISTS blocked_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT,
        user_id TEXT,
        reason TEXT,
        blocked_by TEXT,
        blocked_at INTEGER,
        UNIQUE(guild_id, user_id)
    )
`
).run()

db.prepare(
  `
    CREATE TABLE IF NOT EXISTS banned_users (
        user_id TEXT PRIMARY KEY,
        reason TEXT,
        banned_by TEXT,
        banned_at INTEGER
    )
`
).run()

db.prepare(
  `
    CREATE TABLE IF NOT EXISTS command_cooldowns (
        user_id TEXT,
        guild_id TEXT,
        command TEXT,
        last_used INTEGER,
        use_count INTEGER DEFAULT 1,
        PRIMARY KEY (user_id, guild_id, command)
    )
`
).run()

db.prepare(
  `
    CREATE TABLE IF NOT EXISTS suspended_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT,
        user_id TEXT,
        reason TEXT,
        suspended_at INTEGER,
        expires_at INTEGER,
        UNIQUE(guild_id, user_id)
    )
`
).run()

db.prepare(
  `
    CREATE TABLE IF NOT EXISTS helper_profiles (
        user_id TEXT PRIMARY KEY,
        display_name TEXT,
        bio TEXT,
        banner_color TEXT DEFAULT '#FFAA00',
        banner_gradient TEXT DEFAULT 'linear-gradient(135deg, #FFAA00, #ff6b00)',
        badge TEXT,
        updated_at INTEGER
    )
`
).run()

try {
  db.prepare(
    `ALTER TABLE guild_settings ADD COLUMN fun_features_enabled INTEGER DEFAULT 1`
  ).run()
} catch (e) {
  /* Column already exists */
}

try {
  db.prepare(`ALTER TABLE snippets ADD COLUMN url TEXT`).run()
  db.prepare(`ALTER TABLE snippets ADD COLUMN image_url TEXT`).run()
  db.prepare(`ALTER TABLE snippets ADD COLUMN thumbnail_url TEXT`).run()
} catch (e) {
  // Columns already exist
}

try {
  db.prepare(`ALTER TABLE audit_logs ADD COLUMN thread_id TEXT`).run()
  db.prepare(`ALTER TABLE audit_logs ADD COLUMN message_id TEXT`).run()
} catch (e) {
  /* Columns exist */
}

try {
  db.prepare(`ALTER TABLE guild_settings ADD COLUMN unanswered_tag TEXT`).run()
} catch (e) {
  /* Column exists */
}

try {
  db.prepare(
    `ALTER TABLE thread_tracking ADD COLUMN stale_warning_sent INTEGER DEFAULT 0`
  ).run()
  db.prepare(
    `ALTER TABLE thread_tracking ADD COLUMN last_renewed_at INTEGER`
  ).run()
} catch (e) {
  /* Columns exist */
}

try {
  db.prepare(
    `ALTER TABLE guild_settings ADD COLUMN audit_channel_id TEXT`
  ).run()
} catch (e) {
  /* exists */
}

try {
  db.prepare(
    `ALTER TABLE thread_tracking ADD COLUMN escalation_sent INTEGER DEFAULT 0`
  ).run()
} catch (e) {
  /* exists */
}

try {
  db.prepare(
    `ALTER TABLE thread_tracking ADD COLUMN first_response_at INTEGER`
  ).run()
  db.prepare(
    `ALTER TABLE thread_tracking ADD COLUMN first_responder_id TEXT`
  ).run()
} catch (e) {
  /* exists */
}

try {
  db.prepare(
    `ALTER TABLE helper_profiles ADD COLUMN banner_animation TEXT DEFAULT 'none'`
  ).run()
} catch (e) {
  /* exists */
}

try {
  db.prepare(`ALTER TABLE thread_tracking ADD COLUMN thread_name TEXT`).run()
} catch (e) {
  /* exists */
}
try {
  db.prepare(
    `ALTER TABLE thread_tracking ADD COLUMN message_count INTEGER DEFAULT 0`
  ).run()
} catch (e) {
  /* exists */
}
try {
  db.prepare(
    `ALTER TABLE thread_tracking ADD COLUMN last_message_at INTEGER`
  ).run()
} catch (e) {
  /* exists */
}
try {
  db.prepare(
    `ALTER TABLE thread_tracking ADD COLUMN closed INTEGER DEFAULT 0`
  ).run()
} catch (e) {
  /* exists */
}
try {
  db.prepare(
    `ALTER TABLE thread_tracking ADD COLUMN backfilled INTEGER DEFAULT 0`
  ).run()
} catch (e) {
  /* exists */
}
try {
  db.prepare(
    `ALTER TABLE thread_tracking ADD COLUMN pre_existing INTEGER DEFAULT 0`
  ).run()
} catch (e) {
  /* exists */
}
try {
  db.prepare(
    `ALTER TABLE guild_settings ADD COLUMN setup_at INTEGER`
  ).run()
} catch (e) {
  /* exists */
}

db.prepare(
  `CREATE TABLE IF NOT EXISTS user_cache (
    user_id TEXT PRIMARY KEY,
    username TEXT,
    avatar TEXT,
    updated_at INTEGER
  )`
).run()

db.prepare(
  `CREATE TABLE IF NOT EXISTS thread_message_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL,
    guild_id TEXT NOT NULL,
    user_id TEXT,
    created_at INTEGER NOT NULL
  )`
).run()

db.prepare(
  'CREATE INDEX IF NOT EXISTS idx_audit_logs_guild_time ON audit_logs(guild_id, timestamp)'
).run()
db.prepare(
  'CREATE INDEX IF NOT EXISTS idx_thread_tracking_guild ON thread_tracking(guild_id)'
).run()
db.prepare(
  'CREATE INDEX IF NOT EXISTS idx_tme_guild_time ON thread_message_events(guild_id, created_at)'
).run()
db.prepare(
  'CREATE INDEX IF NOT EXISTS idx_tme_thread_time ON thread_message_events(thread_id, created_at)'
).run()

// --- HELPERS ---
const getSettings = guildId =>
  db.prepare('SELECT * FROM guild_settings WHERE guild_id = ?').get(guildId)

function getUserAvatarUrl (user) {
  if (!user) return 'https://cdn.discordapp.com/embed/avatars/0.png'
  if (user.avatar) {
    return `https://cdn.discordapp.com/avatars/${sanitize(user.id)}/${sanitize(
      user.avatar
    )}.png`
  }
  try {
    return `https://cdn.discordapp.com/embed/avatars/${Number(
      BigInt(user.id) % 5n
    )}.png`
  } catch (e) {
    return 'https://cdn.discordapp.com/embed/avatars/0.png'
  }
}

function getNav (activePage, reqOrUser) {
  const req = reqOrUser && reqOrUser.user ? reqOrUser : null
  const user = req ? req.user : reqOrUser
  const ctx = req?.navCtx || null
  const current = activePage === 'home' ? 'overview' : activePage
  const pages = ['overview', 'snippets', 'fun', 'logs', 'metrics']
  const isAdmin = user && user.id === process.env.ADMIN_DISCORD_ID

  const managedGuilds = ctx?.managedGuilds || []
  const activeGuildId = ctx?.activeGuildId || null
  const activeGuild = managedGuilds.find(g => g.id === activeGuildId) || null
  const clearance = ctx?.clearance || {
    label: isAdmin ? 'Bot Owner' : 'Member',
    badgeClass: isAdmin
      ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
      : 'bg-slate-800 text-slate-400 border-slate-700'
  }
  const helperProfile = ctx?.helperProfile || null
  const rankInfo = ctx?.rankInfo || { rank: 0, totalRanked: 0, count: 0 }
  const recentUserActions = ctx?.recentUserActions || []
  const permissionsRefreshed = Boolean(ctx?.permissionsRefreshed)
  const returnTo = sanitize(req?.originalUrl || '/')
  const avatarUrl = getUserAvatarUrl(user)
  const realUsername = user?.username || 'user'
  const mainName =
    helperProfile?.display_name ||
    ctx?.activeDisplayName ||
    user?.global_name ||
    realUsername
  const headerBanner =
    helperProfile?.banner_gradient ||
    'linear-gradient(135deg, rgba(var(--accent-rgb), 0.35), rgba(15, 23, 42, 0.95))'
  const leaderboardHref = activeGuildId
    ? `/metrics/leaderboard?guild=${encodeURIComponent(activeGuildId)}`
    : '/metrics/leaderboard'

  const profileSection = user
    ? `
        <div class="relative shrink-0" data-profile-root>
            <button type="button"
                    data-profile-trigger
                    aria-expanded="false"
                    aria-haspopup="true"
                    class="flex items-center gap-2.5 sm:gap-3 bg-slate-900/80 hover:bg-slate-900 px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-full border border-slate-800 hover:border-[#FFAA00]/40 shadow-xl transition-all cursor-pointer">
                <div class="text-right min-w-0">
                    <p class="text-[11px] font-black text-white leading-none truncate max-w-[115px] sm:max-w-[150px]">${sanitize(
                      mainName
                    )}</p>
                    <p class="text-[9px] font-bold text-[#FFAA00] leading-none mt-1 truncate max-w-[115px] sm:max-w-[150px]">@${sanitize(
                      realUsername
                    )}${
                      activeGuild ? ` • ${sanitize(activeGuild.name)}` : ''
                    }</p>
                </div>
                <img src="${avatarUrl}" class="w-8 h-8 rounded-full border-2 border-[#FFAA00] shrink-0 object-cover">
                <svg data-profile-chevron class="w-3.5 h-3.5 text-slate-400 transition-transform duration-200 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M19 9l-7 7-7-7"></path>
                </svg>
            </button>

            <div data-profile-panel
                 class="hidden absolute right-0 mt-2.5 w-[min(21.5rem,calc(100vw-2rem))] max-h-[calc(100vh-5.5rem)] overflow-y-auto bg-[#0f172a]/95 backdrop-blur-xl border border-slate-800 rounded-2xl shadow-2xl shadow-black/60 z-50 text-left">
                <!-- 1. Personal Helper Card & Quick Stats -->
                <div class="relative border-b border-slate-800/80">
                    <div class="h-9 w-full relative z-0 rounded-t-2xl" style="background: ${sanitize(
                      headerBanner
                    )}"></div>
                    <div class="relative z-10 px-3.5 pb-3 -mt-5">
                        <div class="flex items-end gap-2.5 min-w-0">
                            <img src="${avatarUrl}" class="w-11 h-11 rounded-xl border-2 border-[#0f172a] ring-2 ring-[#FFAA00] bg-slate-900 shrink-0 object-cover shadow-lg">
                            <div class="min-w-0 flex-1 pt-5">
                                <p class="text-xs font-black text-white truncate flex items-center gap-1.5 leading-tight">
                                    <span class="truncate">${sanitize(
                                      mainName
                                    )}</span>
                                    ${
                                      helperProfile?.badge
                                        ? renderBadge(
                                            helperProfile.badge,
                                            'w-3.5 h-3.5'
                                          )
                                        : ''
                                    }
                                </p>
                                <div class="flex items-center gap-1.5 flex-wrap mt-0.5">
                                    <span class="text-[10px] font-bold text-slate-400 mono truncate">@${sanitize(
                                      realUsername
                                    )}</span>
                                    <span class="px-1.5 py-0.5 rounded border text-[8px] font-black uppercase tracking-wider leading-none ${
                                      clearance.badgeClass
                                    }">${sanitize(clearance.label)}</span>
                                </div>
                            </div>
                        </div>

                        <div class="mt-2.5 flex items-center justify-between gap-2 bg-slate-950/60 border border-slate-800/80 rounded-xl px-2.5 py-1.5">
                            <div>
                                <p class="text-[8px] font-black text-slate-500 uppercase tracking-widest leading-none">Rank</p>
                                ${
                                  rankInfo.rank > 0
                                    ? `<p class="text-[11px] font-black text-white mono mt-0.5">#${rankInfo.rank} <span class="text-[9px] text-slate-500 font-bold">of ${rankInfo.totalRanked} • ${rankInfo.count} resp</span></p>`
                                    : `<p class="text-[10px] font-bold text-slate-400 mt-0.5">Unranked</p>`
                                }
                            </div>
                            <a href="${leaderboardHref}"
                               class="shrink-0 text-[9px] font-black uppercase tracking-wider bg-[#FFAA00]/10 hover:bg-[#FFAA00] text-[#FFAA00] hover:text-black border border-[#FFAA00]/30 px-2.5 py-1 rounded-lg transition-all">
                                Customize Rank Card
                            </a>
                        </div>
                    </div>
                </div>

                <!-- 2. Global Server Switcher -->
                <div class="px-3.5 py-2.5 border-b border-slate-800/80 bg-slate-900/40">
                    <div class="flex items-center justify-between mb-1">
                        <label class="text-[9px] font-black text-slate-400 uppercase tracking-widest">Active Server</label>
                        ${
                          permissionsRefreshed
                            ? '<span class="text-[9px] font-black text-emerald-400 uppercase tracking-wider">● Synced</span>'
                            : `<span class="text-[9px] font-bold text-slate-600">${managedGuilds.length} server${
                                managedGuilds.length === 1 ? '' : 's'
                              }</span>`
                        }
                    </div>
                    ${
                      managedGuilds.length > 0
                        ? `
                        <form method="POST" action="/profile/switch-guild" class="m-0">
                            ${req ? csrfInput(req) : ''}
                            <input type="hidden" name="returnTo" value="${returnTo}" data-return-to>
                            <select name="guildId"
                                    onchange="this.form.submit()"
                                    class="w-full bg-slate-950 border border-slate-800 focus:border-[#FFAA00] text-white text-xs font-bold px-2.5 py-1.5 rounded-xl outline-none transition cursor-pointer">
                                ${managedGuilds
                                  .map(
                                    g =>
                                      `<option value="${sanitize(g.id)}" ${
                                        g.id === activeGuildId ? 'selected' : ''
                                      }>${sanitize(g.name)}</option>`
                                  )
                                  .join('')}
                            </select>
                        </form>
                    `
                        : `<p class="text-[11px] text-slate-500 italic">No managed servers detected.</p>`
                    }
                </div>

                <!-- 3. Dashboard Activity Feed -->
                <div class="px-3.5 py-2.5 border-b border-slate-800/80">
                    <div class="flex items-center justify-between mb-1.5">
                        <p class="text-[9px] font-black text-slate-400 uppercase tracking-widest">Recent Activity</p>
                        <a href="/logs?user=${sanitize(
                          user.id
                        )}" class="text-[9px] font-black text-[#FFAA00] hover:underline uppercase tracking-wider">Full History →</a>
                    </div>
                    ${
                      recentUserActions.length > 0
                        ? `
                        <div class="space-y-1">
                            ${recentUserActions
                              .map(
                                a => `
                                <div class="flex items-center justify-between gap-2 bg-slate-950/50 border border-slate-800/60 rounded-lg px-2 py-1" title="${sanitize(
                                  a.guild_name || ''
                                )}">
                                    <div class="flex items-center gap-1.5 min-w-0 flex-1">
                                        <span class="px-1.5 py-0.5 rounded border text-[7px] font-black uppercase shrink-0 ${getActionColor(
                                          a.action
                                        )}">${sanitize(
                                  a.action.replace(/_/g, ' ')
                                )}</span>
                                        <p class="text-[10px] text-slate-200 font-medium truncate">${sanitize(
                                          a.details
                                        )}</p>
                                    </div>
                                    <span class="text-[9px] mono text-slate-500 shrink-0" data-timestamp="${sanitize(
                                      a.timestamp
                                    )}">--</span>
                                </div>
                            `
                              )
                              .join('')}
                        </div>
                    `
                        : `<p class="text-[10px] text-slate-600 italic">No recent actions logged yet.</p>`
                    }
                </div>

                <!-- 4. User Preferences (localStorage) -->
                <div class="px-3.5 py-2.5 border-b border-slate-800/80 space-y-1.5">
                    <div class="flex items-center justify-between gap-2">
                        <span class="text-[10px] font-bold text-slate-400">Density</span>
                        <div class="flex items-center bg-slate-950 p-0.5 rounded-lg border border-slate-800">
                            <button type="button" data-pref-density="comfortable" class="px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider transition cursor-pointer">Comfortable</button>
                            <button type="button" data-pref-density="compact" class="px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider transition cursor-pointer">Compact</button>
                        </div>
                    </div>

                    <div class="flex items-center justify-between gap-2">
                        <span class="text-[10px] font-bold text-slate-400">Timestamps</span>
                        <div class="flex items-center bg-slate-950 p-0.5 rounded-lg border border-slate-800">
                            <button type="button" data-pref-ts="relative" class="px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider transition cursor-pointer">Relative</button>
                            <button type="button" data-pref-ts="exact" class="px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider transition cursor-pointer">Exact</button>
                        </div>
                    </div>

                    <div class="flex items-center justify-between gap-2">
                        <span class="text-[10px] font-bold text-slate-400">Accent</span>
                        <div class="flex items-center gap-1">
                            <button type="button" data-pref-accent="impulse" title="Impulse Amber (#FFAA00)" class="flex items-center gap-1 px-2 py-0.5 rounded-lg border border-slate-800 bg-slate-950 text-[9px] font-black uppercase tracking-wider transition cursor-pointer">
                                <span class="w-2 h-2 rounded-full bg-[#FFAA00]"></span>
                                <span>Impulse</span>
                            </button>
                            <button type="button" data-pref-accent="chain" title="Chain Teal (#95edc3)" class="flex items-center gap-1 px-2 py-0.5 rounded-lg border border-slate-800 bg-slate-950 text-[9px] font-black uppercase tracking-wider transition cursor-pointer">
                                <span class="w-2 h-2 rounded-full bg-[#95edc3]"></span>
                                <span>Chain</span>
                            </button>
                            <button type="button" data-pref-accent="repeat" title="Repeat Purple (#6b4bc4)" class="flex items-center gap-1 px-2 py-0.5 rounded-lg border border-slate-800 bg-slate-950 text-[9px] font-black uppercase tracking-wider transition cursor-pointer">
                                <span class="w-2 h-2 rounded-full bg-[#6b4bc4]"></span>
                                <span>Repeat</span>
                            </button>
                        </div>
                    </div>
                </div>

                <!-- 5. Quick Links & Diagnostics -->
                <div class="p-1.5 bg-slate-950/40">
                    <div class="grid grid-cols-2 gap-1">
                        <a href="/invite" class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[10px] font-bold text-slate-300 hover:text-white hover:bg-slate-800/60 transition">
                            <svg class="w-3 h-3 text-[#FFAA00] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"></path>
                            </svg>
                            <span class="truncate">Add Bot</span>
                        </a>
                        <a href="https://discord.com/users/809204882997248091" target="_blank" rel="noopener noreferrer" class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[10px] font-bold text-slate-300 hover:text-white hover:bg-slate-800/60 transition">
                            <svg class="w-3 h-3 text-amber-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path>
                            </svg>
                            <span class="truncate">Report a Bug</span>
                        </a>
                    </div>
                    <form method="POST" action="/profile/refresh-permissions" class="m-0 mt-0.5">
                        ${req ? csrfInput(req) : ''}
                        <input type="hidden" name="returnTo" value="${returnTo}" data-return-to>
                        <button type="submit" class="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[10px] font-bold text-slate-300 hover:text-white hover:bg-slate-800/60 transition text-left cursor-pointer">
                            <svg class="w-3 h-3 text-emerald-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path>
                            </svg>
                            <span>Refresh Server Permissions</span>
                        </button>
                    </form>

                    <div class="my-1 border-t border-slate-800/80"></div>

                    <a href="/logout" class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 transition">
                        <svg class="w-3 h-3 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"></path>
                        </svg>
                        <span>Terminate Session</span>
                    </a>
                </div>
            </div>
        </div>
    `
    : ''

  return `
    <nav class="flex flex-wrap md:flex-nowrap items-center justify-between gap-4 md:gap-6 mb-8 md:mb-12 relative z-30">
        <div class="order-1 flex items-center gap-3 shrink-0">
            <img src="${
              client.user?.displayAvatarURL() ||
              'https://cdn.discordapp.com/embed/avatars/0.png'
            }" class="w-9 h-9 md:w-10 md:h-10 rounded-xl shadow-lg border border-[#FFAA00]/30">
            <div>
                <h1 class="text-base md:text-lg font-black text-white uppercase tracking-tighter leading-none">Impulse</h1>
                <p class="text-[8px] font-bold text-[#FFAA00] uppercase tracking-[0.25em]">Bot Dashboard</p>
            </div>
        </div>

        <div class="order-3 w-full md:order-2 md:w-auto overflow-x-auto no-scrollbar">
            <div class="flex items-center bg-slate-900/50 p-1.5 rounded-2xl border border-slate-800 backdrop-blur-md w-max min-w-full md:min-w-0">
                ${[...pages, ...(isAdmin ? ['admin'] : [])]
                  .map(
                    p => `
                    <a href="/${p === 'overview' ? '' : p}"
                       class="px-3.5 sm:px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all whitespace-nowrap ${
                         current === p
                           ? 'bg-[#FFAA00] text-black shadow-lg shadow-amber-500/10'
                           : 'text-slate-400 hover:text-white'
                       }">
                        ${p}
                    </a>
                `
                  )
                  .join('')}
            </div>
        </div>

        <div class="order-2 md:order-3 shrink-0">
            ${profileSection}
        </div>
    </nav>
    `
}

function getAdminNav (activePage) {
  const pages = ['overview', 'users', 'errors', 'database', 'system']
  return `
    <nav class="flex flex-col md:flex-row md:items-center justify-between gap-4 md:gap-6 mb-8 md:mb-12">
        <div class="flex items-center justify-between gap-3 w-full md:w-auto">
            <div class="flex items-center gap-3">
                <div class="w-10 h-10 rounded-xl bg-red-500/20 border border-red-500/40 flex items-center justify-center shrink-0">
                    <svg class="w-5 h-5 text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/>
                    </svg>
                </div>
                <div>
                    <h1 class="text-base md:text-lg font-black text-white uppercase tracking-tighter leading-none">Impulse <span class="text-red-400">Admin</span></h1>
                    <p class="text-[8px] font-bold text-red-500 uppercase tracking-[0.25em]">Control Panel • Restricted</p>
                </div>
            </div>
            <a href="/admin/logout" class="md:hidden text-[9px] font-black text-rose-400 hover:text-white uppercase tracking-widest transition">Terminate →</a>
        </div>

        <div class="w-full md:w-auto overflow-x-auto no-scrollbar">
            <div class="flex items-center bg-slate-900/50 p-1.5 rounded-2xl border border-red-900/30 backdrop-blur-md w-max min-w-full md:min-w-0">
                ${pages
                  .map(
                    p => `
                    <a href="/admin/${p === 'overview' ? '' : p}" 
                       class="px-3.5 sm:px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all whitespace-nowrap ${
                         activePage === p
                           ? 'bg-red-500 text-white shadow-lg shadow-red-500/20'
                           : 'text-slate-400 hover:text-white'
                       }">
                        ${p}
                    </a>
                `
                  )
                  .join('')}
            </div>
        </div>

        <div class="hidden md:flex items-center gap-3 shrink-0">
            <span class="text-[9px] font-black text-red-500 uppercase tracking-widest bg-red-500/10 px-3 py-1.5 rounded-lg border border-red-500/20">⚡ Root Access</span>
            <a href="/admin/logout" class="text-[9px] font-black text-slate-500 hover:text-white uppercase tracking-widest transition">Terminate →</a>
        </div>
    </nav>`
}

const logAction = (
  guildId,
  action,
  details,
  userId = null,
  userName = null,
  userAvatar = null,
  command = null,
  threadId = null,
  messageId = null
) => {
  db.prepare(
    'INSERT INTO audit_logs (guild_id, action, details, user_id, user_name, user_avatar, command_used, thread_id, message_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    guildId,
    action,
    details,
    userId,
    userName,
    userAvatar,
    command,
    threadId,
    messageId
  )
}

async function logToDiscord (
  guildId,
  action,
  details,
  userId = null,
  color = 0xffaa00
) {
  try {
    const settings = getSettings(guildId)
    if (!settings?.audit_channel_id) return

    const channel = await client.channels
      .fetch(settings.audit_channel_id)
      .catch(() => null)
    if (!channel) return

    const actionColors = {
      LOCK: 0xf59e0b,
      AUTO_CLOSE: 0x6b7280,
      RESOLVED: 0x10b981,
      DUPLICATE: 0x0ea5e9,
      SNIPPET_DELETE: 0xef4444,
      USER_BLOCKED: 0xef4444,
      USER_BANNED: 0x7f1d1d,
      AUTO_SUSPEND: 0xf97316,
      BULK_CLOSE: 0x6b7280,
      STALE_WARNING: 0xf59e0b,
      SNIPPET_CREATE: 0x3b82f6,
      SETUP: 0x10b981
    }

    const embed = new EmbedBuilder()
      .setTitle(`📋 ${action.replace(/_/g, ' ')}`)
      .setDescription(details)
      .setColor(actionColors[action] || color)
      .setTimestamp()
      .setFooter({ text: 'Impulse Bot • Audit Log' })

    if (userId)
      embed.addFields({ name: 'User', value: `<@${userId}>`, inline: true })

    await channel.send({ embeds: [embed] })
  } catch (e) {
    console.error('Discord audit log error:', e.message)
  }
}

function hasHelperRole (member, settings) {
  if (!settings || !settings.helper_role_id) return false
  const roleIDs = settings.helper_role_id
    .split(',')
    .map(id => id.trim())
    .filter(Boolean)
  return member.roles.cache.some(role => roleIDs.includes(role.id))
}

function isUserBlocked (userId, guildId) {
  const banned = db
    .prepare('SELECT 1 FROM banned_users WHERE user_id = ?')
    .get(userId)
  if (banned)
    return {
      blocked: true,
      reason: 'You are globally banned from using this bot.'
    }
  const blocked = db
    .prepare(
      'SELECT reason FROM blocked_users WHERE user_id = ? AND guild_id = ?'
    )
    .get(userId, guildId)
  if (blocked)
    return {
      blocked: true,
      reason: `You are blocked from using bot commands in this server.${
        blocked.reason ? ` Reason: ${blocked.reason}` : ''
      }`
    }
  const suspended = db
    .prepare(
      'SELECT reason, expires_at FROM suspended_users WHERE user_id = ? AND guild_id = ?'
    )
    .get(userId, guildId)
  if (suspended) {
    if (suspended.expires_at && Date.now() > suspended.expires_at) {
      db.prepare(
        'DELETE FROM suspended_users WHERE user_id = ? AND guild_id = ?'
      ).run(userId, guildId)
      return { blocked: false }
    }
    const expiresIn = suspended.expires_at
      ? `<t:${Math.floor(suspended.expires_at / 1000)}:R>`
      : 'indefinitely'
    return {
      blocked: true,
      reason: `You are temporarily suspended from using bot commands. Expires ${expiresIn}.`
    }
  }
  return { blocked: false }
}

// Returns true if the user should be rate limited, auto-suspends on spam
function checkCooldown (
  userId,
  guildId,
  command,
  limitSeconds = 10,
  maxUses = 3
) {
  const now = Date.now()
  const window = limitSeconds * 1000
  const row = db
    .prepare(
      'SELECT last_used, use_count FROM command_cooldowns WHERE user_id = ? AND guild_id = ? AND command = ?'
    )
    .get(userId, guildId, command)

  if (!row) {
    db.prepare(
      'INSERT INTO command_cooldowns (user_id, guild_id, command, last_used, use_count) VALUES (?, ?, ?, ?, 1)'
    ).run(userId, guildId, command, now)
    return { limited: false }
  }

  const timeSince = now - row.last_used
  if (timeSince > window) {
    // Reset window
    db.prepare(
      'UPDATE command_cooldowns SET last_used = ?, use_count = 1 WHERE user_id = ? AND guild_id = ? AND command = ?'
    ).run(now, userId, guildId, command)
    return { limited: false }
  }

  const newCount = row.use_count + 1
  db.prepare(
    'UPDATE command_cooldowns SET use_count = ?, last_used = ? WHERE user_id = ? AND guild_id = ? AND command = ?'
  ).run(newCount, now, userId, guildId, command)

  if (newCount > maxUses * 2) {
    // Only auto-suspend if they hit DOUBLE the limit — genuine spam
    const suspendUntil = now + 5 * 60 * 1000 // 5 min instead of 10
    db.prepare(
      'INSERT OR REPLACE INTO suspended_users (guild_id, user_id, reason, suspended_at, expires_at) VALUES (?, ?, ?, ?, ?)'
    ).run(
      guildId,
      userId,
      `Auto-suspended: Spammed /${command} ${newCount} times in ${limitSeconds}s`,
      now,
      suspendUntil
    )
    return {
      limited: true,
      suspended: true,
      message: `⚠️ You've been temporarily suspended for **5 minutes** due to excessive command spam.`
    }
  }

  const retryAfter = Math.ceil((window - timeSince) / 1000)
  return {
    limited: true,
    message: `⏳ Slow down! You can use this command again in **${retryAfter}s**.`
  }
}

function parseVars (text, interaction = null) {
  if (!text || text === 'null') return ''
  let processed = String(text)

  if (interaction) {
    const now = new Date()
    const timeStr =
      now.toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'UTC'
      }) + ' UTC'
    const dateStr = now.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    })
    const memberCount = interaction.guild.memberCount ?? '?'

    // Thread-specific vars — only available if in a thread
    const isThread = interaction.channel?.isThread?.()
    const threadAuthor =
      isThread && interaction.channel.ownerId
        ? `<@${interaction.channel.ownerId}>`
        : interaction.user.toString()
    const threadLink = isThread
      ? `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}`
      : ''

    processed = processed
      .replace(/{user}/g, interaction.user.toString())
      .replace(/{username}/g, interaction.user.username)
      .replace(/{server}/g, interaction.guild.name)
      .replace(/{channel}/g, interaction.channel.toString())
      .replace(/{thread_author}/g, threadAuthor)
      .replace(/{thread_link}/g, threadLink)
      .replace(/{current_time}/g, timeStr)
      .replace(/{current_date}/g, dateStr)
      .replace(/{member_count}/g, memberCount.toLocaleString())
  }

  processed = processed.replace(/{br}/g, '\n')

  return processed.length > 4000
    ? processed.substring(0, 4000) + '...'
    : processed
}

function sanitize (str) {
  if (!str) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

const STICKER_PACK_LABELS = {
  'minecraft-vanilla': 'MC Vanilla',
  'minecraft-cats': 'MC Cats',
  cats: 'Cats',
  'server-tags': 'Server Tags',
  'minecraft-emoticons': 'MC Effects',
  'utility-icons': 'Utility'
}

function getStickerPacks () {
  const baseDir = path.join(__dirname, 'assets', 'stickers')
  if (!fs.existsSync(baseDir)) return []
  return fs
    .readdirSync(baseDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(dir => {
      const files = fs
        .readdirSync(path.join(baseDir, dir.name))
        .filter(f => /\.(png|gif|webp)$/i.test(f))
        .sort()
      return {
        id: dir.name,
        label: STICKER_PACK_LABELS[dir.name] || dir.name,
        items: files.map(f => ({
          name: f.replace(/^\d+[-_]?/, '').replace(/\.[^.]+$/, ''),
          url: `/assets/stickers/${dir.name}/${f}`
        }))
      }
    })
    .filter(p => p.items.length > 0)
}

function renderBadge (badge, sizeClass = 'w-5 h-5') {
  if (!badge) return ''
  if (/^\/assets\/stickers\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(badge)) {
    return `<img src="${sanitize(badge)}" alt="badge" class="${sizeClass} inline-block object-contain align-middle">`
  }
  return `<span class="text-base align-middle">${sanitize(badge)}</span>`
}

function renderRankMedal (index, sizeClass = 'w-6 h-6') {
  if (index === 0)
    return `<img src="/assets/ranks/1st.png" alt="1st" class="${sizeClass} object-contain drop-shadow">`
  if (index === 1)
    return `<img src="/assets/ranks/2nd.png" alt="2nd" class="${sizeClass} object-contain drop-shadow">`
  if (index === 2)
    return `<img src="/assets/ranks/3rd.png" alt="3rd" class="${sizeClass} object-contain drop-shadow">`
  return ''
}

function parseDuration (str) {
  if (!str) return null
  if (str.toLowerCase() === 'permanent') return null // null = no expiry

  const match = str.match(/^(\d+)(m|h|d|w)$/i)
  if (!match) return undefined // undefined = invalid format

  const amount = parseInt(match[1])
  const unit = match[2].toLowerCase()
  const multipliers = { m: 60000, h: 3600000, d: 86400000, w: 604800000 }
  return Date.now() + amount * multipliers[unit]
}

function getErrorPage (title, message, code = '403') {
  return `
    <html>
    ${getHead('Impulse | ' + title)}
    <body class="bg-[#0b0f1a] text-slate-200 min-h-screen flex items-center justify-center p-6">
        <div class="max-w-md w-full text-center space-y-6">
            <div class="relative">
                <h1 class="text-9xl font-black text-white/5 tracking-tighter select-none">${code}</h1>
                <div class="absolute inset-0 flex items-center justify-center">
                    <div class="w-16 h-16 bg-[#FFAA00]/20 rounded-full flex items-center justify-center border border-[#FFAA00]/50 animate-pulse">
                        <svg class="w-8 h-8 text-[#FFAA00]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/>
                        </svg>
                    </div>
                </div>
            </div>
            
            <div class="space-y-2">
                <h2 class="text-2xl font-black text-white uppercase tracking-tight">${title}</h2>
                <p class="text-slate-500 text-sm font-medium leading-relaxed">${message}</p>
            </div>

            <div class="pt-4">
                <a href="/" class="inline-block bg-slate-900 hover:bg-slate-800 text-white px-8 py-3 rounded-xl border border-slate-800 text-xs font-black uppercase tracking-widest transition-all">
                    Return to Dashboard
                </a>
            </div>
        </div>
    </body>
    </html>
    `
}

function getDiscordLink (guildId, channelId, messageId = null) {
  if (messageId) {
    return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`
  }
  return `https://discord.com/channels/${guildId}/${channelId}`
}

function getReadableName (channelId, guildId) {
  try {
    const guild = client.guilds.cache.get(guildId)
    const channel = guild?.channels.cache.get(channelId)

    if (channel) return channel.name
    const tracked = db
      .prepare('SELECT thread_name FROM thread_tracking WHERE thread_id = ?')
      .get(channelId)
    if (tracked?.thread_name) return tracked.thread_name
    const settings = getSettings(guildId)
    if (settings && settings.forum_id === channelId) return 'Main Forum'
    return `Thread #${channelId.slice(-4)}`
  } catch (e) {
    return `ID: ${channelId.slice(-4)}`
  }
}

function cacheDiscordUser (user) {
  if (!user || !user.id || user.bot) return
  try {
    const avatar =
      typeof user.displayAvatarURL === 'function'
        ? user.displayAvatarURL({ size: 64 })
        : null
    db.prepare(
      `INSERT INTO user_cache (user_id, username, avatar, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         username = COALESCE(excluded.username, user_cache.username),
         avatar = COALESCE(excluded.avatar, user_cache.avatar),
         updated_at = excluded.updated_at`
    ).run(user.id, user.username || null, avatar, Date.now())
  } catch (e) {}
}

// Resolves a Discord user ID to a display name, checking cache → user_cache → audit_logs → truncated ID
function resolveUserName (userId) {
  if (!userId) return 'System'
  // Check Discord cache first
  const cached = client.users.cache.get(userId)
  if (cached) return cached.username
  const fromUserCache = db
    .prepare('SELECT username FROM user_cache WHERE user_id = ?')
    .get(userId)
  if (fromUserCache?.username) return fromUserCache.username
  // Fall back to most recent audit log entry for this user
  const fromLog = db
    .prepare(
      'SELECT user_name FROM audit_logs WHERE user_id = ? AND user_name IS NOT NULL ORDER BY timestamp DESC LIMIT 1'
    )
    .get(userId)
  if (fromLog?.user_name) return fromLog.user_name
  // Last resort: truncated ID
  return `User …${userId.slice(-5)}`
}

function resolveUserAvatar (userId) {
  if (!userId) return 'https://cdn.discordapp.com/embed/avatars/0.png'
  const cached = client.users.cache.get(userId)
  if (cached) return cached.displayAvatarURL({ size: 64 })
  const fromUserCache = db
    .prepare('SELECT avatar FROM user_cache WHERE user_id = ?')
    .get(userId)
  if (fromUserCache?.avatar) return fromUserCache.avatar
  const fromLog = db
    .prepare(
      'SELECT user_id, user_avatar FROM audit_logs WHERE user_id = ? AND user_avatar IS NOT NULL ORDER BY timestamp DESC LIMIT 1'
    )
    .get(userId)
  if (fromLog?.user_avatar) return fromLog.user_avatar
  return `https://cdn.discordapp.com/embed/avatars/${Number(userId) % 5}.png`
}

// --- PASSPORT / OAUTH2 CONFIG ---
passport.serializeUser((user, done) => done(null, user))
passport.deserializeUser((obj, done) => done(null, obj))

passport.use(
  new Strategy(
    {
      clientID: process.env.CLIENT_ID,
      clientSecret: process.env.CLIENT_SECRET,
      callbackURL: process.env.REDIRECT_URI,
      scope: ['identify', 'guilds', 'guilds.members.read']
    },
    (accessToken, refreshToken, profile, done) => {
      process.nextTick(() => done(null, profile))
    }
  )
)

app.use(
  session({
    store: new SQLiteStore({ db: 'sessions.db', table: 'sessions', dir: './' }),
    secret: process.env.SESSION_SECRET || 'keyboard cat',
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 7 * 24 * 60 * 60 * 1000,
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax'
    }
  })
)

app.use(passport.initialize())
app.use(cookieParser())

const crypto = require('crypto')
function getCsrfToken (req) {
  if (!req.session) return ''
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex')
  }
  return req.session.csrfToken
}
function csrfInput (req) {
  return `<input type="hidden" name="_csrf" value="${getCsrfToken(req)}">`
}
function verifyCsrf (req, res, next) {
  if (req.method !== 'POST') return next()
  const sessionToken = req.session?.csrfToken
  const bodyToken = req.body?._csrf
  if (
    !sessionToken ||
    !bodyToken ||
    typeof bodyToken !== 'string' ||
    sessionToken.length !== bodyToken.length ||
    !crypto.timingSafeEqual(Buffer.from(sessionToken), Buffer.from(bodyToken))
  ) {
    return res
      .status(403)
      .send(
        getErrorPage(
          'Invalid Request',
          'Your session token expired or failed CSRF verification. Please go back, refresh the page, and try again.',
          '403'
        )
      )
  }
  next()
}

const rateLimit = require('express-rate-limit')
app.use(
  '/auth',
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: 'Too many auth attempts, try again later.'
  })
)
app.use(
  '/admin/login',
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: 'Too many admin login attempts.'
  })
)

app.use(express.json({ limit: '50kb' }))
app.use(express.urlencoded({ extended: true, limit: '50kb' }))
app.use(passport.session())
app.use(verifyCsrf)

const adminSessions = new Map()
function getAdminSession (req) {
  const token = req.cookies?.admin_token
  if (!token) return null
  const session = adminSessions.get(token)
  if (!session) return null
  if (Date.now() > session.expires) {
    adminSessions.delete(token)
    return null
  }
  session.expires = Date.now() + 2 * 60 * 60 * 1000 // refresh on activity
  return session
}

function requireAdmin (req, res, next) {
  // Layer 2: Must be logged in via Discord OAuth
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  // Layer 2: Must be your specific Discord account
  if (req.user.id !== process.env.ADMIN_DISCORD_ID) {
    return res
      .status(403)
      .send(
        getErrorPage(
          'Access Denied',
          'This area is restricted to authorized personnel only.',
          '403'
        )
      )
  }

  // Layer 3: Must have active admin session token
  const adminSession = getAdminSession(req)
  if (!adminSession) return res.redirect('/admin/login')

  next()
}

function safeReturnPath (raw) {
  if (typeof raw !== 'string') return '/'
  const trimmed = raw.trim()
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    /[\r\n]/.test(trimmed)
  ) {
    return '/'
  }
  return trimmed
}

async function getNavContext (req) {
  const userId = req.user.id
  const guilds = [...client.guilds.cache.values()]
  const managedGuilds = []

  for (const guild of guilds) {
    const settings = getSettings(guild.id)
    if (!settings) continue
    const member =
      guild.members.cache.get(userId) ||
      (await guild.members.fetch(userId).catch(() => null))
    if (!member) continue

    const isAdmin = member.permissions.has(PermissionFlagsBits.Administrator)
    const isHelper = hasHelperRole(member, settings)
    if (isAdmin || isHelper) {
      managedGuilds.push({
        id: guild.id,
        name: guild.name,
        isAdmin,
        isHelper,
        memberDisplayName: member.displayName || null
      })
    }
  }

  const managedIds = managedGuilds.map(g => g.id)
  let activeGuildId = req.session?.activeGuildId || null

  if (
    ['/fun', '/metrics', '/metrics/leaderboard'].includes(req.path) &&
    typeof req.query.guild === 'string' &&
    managedIds.includes(req.query.guild)
  ) {
    activeGuildId = req.query.guild
  } else if (!activeGuildId || !managedIds.includes(activeGuildId)) {
    activeGuildId = managedIds[0] || null
  }

  if (req.session) {
    req.session.activeGuildId = activeGuildId
  }

  const activeGuildObj = managedGuilds.find(g => g.id === activeGuildId) || null
  const isOwner = userId === process.env.ADMIN_DISCORD_ID

  let clearance
  if (isOwner) {
    clearance = {
      label: 'Bot Owner',
      badgeClass: 'bg-rose-500/15 text-rose-400 border-rose-500/30'
    }
  } else if (
    activeGuildObj?.isAdmin ||
    (!activeGuildObj && managedGuilds.some(g => g.isAdmin))
  ) {
    clearance = {
      label: 'Admin',
      badgeClass: 'bg-sky-500/15 text-sky-400 border-sky-500/30'
    }
  } else if (
    activeGuildObj?.isHelper ||
    (!activeGuildObj && managedGuilds.some(g => g.isHelper))
  ) {
    clearance = {
      label: 'Command Helper',
      badgeClass: 'bg-[#FFAA00]/15 text-[#FFAA00] border-[#FFAA00]/30'
    }
  } else {
    clearance = {
      label: 'Member',
      badgeClass: 'bg-slate-800 text-slate-400 border-slate-700'
    }
  }

  const helperProfile =
    db.prepare('SELECT * FROM helper_profiles WHERE user_id = ?').get(userId) ||
    null

  let rankInfo = { rank: 0, totalRanked: 0, count: 0 }
  if (activeGuildId) {
    const responseRows = db
      .prepare(
        'SELECT first_responder_id FROM thread_tracking WHERE guild_id = ? AND first_responder_id IS NOT NULL'
      )
      .all(activeGuildId)
    const counts = {}
    for (const row of responseRows) {
      counts[row.first_responder_id] = (counts[row.first_responder_id] || 0) + 1
    }
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1])
    const idx = sorted.findIndex(([uid]) => uid === userId)
    rankInfo = {
      rank: idx >= 0 ? idx + 1 : 0,
      totalRanked: sorted.length,
      count: counts[userId] || 0
    }
  }

  const recentUserActions =
    managedIds.length > 0
      ? db
          .prepare(
            `SELECT audit_logs.action, audit_logs.details, audit_logs.timestamp, audit_logs.guild_id, guild_settings.guild_name
             FROM audit_logs
             LEFT JOIN guild_settings ON audit_logs.guild_id = guild_settings.guild_id
             WHERE audit_logs.user_id = ?
               AND audit_logs.guild_id IN (${managedIds.map(() => '?').join(',')})
             ORDER BY audit_logs.timestamp DESC
             LIMIT 3`
          )
          .all(userId, ...managedIds)
      : db
          .prepare(
            `SELECT audit_logs.action, audit_logs.details, audit_logs.timestamp, audit_logs.guild_id, guild_settings.guild_name
             FROM audit_logs
             LEFT JOIN guild_settings ON audit_logs.guild_id = guild_settings.guild_id
             WHERE audit_logs.user_id = ?
             ORDER BY audit_logs.timestamp DESC
             LIMIT 3`
          )
          .all(userId)

  const permissionsRefreshed = Boolean(
    req.session?.permissionsRefreshedAt &&
      Date.now() - req.session.permissionsRefreshedAt < 15000
  )
  if (permissionsRefreshed && req.session) {
    delete req.session.permissionsRefreshedAt
  }

  return {
    managedGuilds,
    activeGuildId,
    activeDisplayName:
      activeGuildObj?.memberDisplayName ||
      req.user.global_name ||
      req.user.username,
    clearance,
    helperProfile,
    rankInfo,
    recentUserActions,
    permissionsRefreshed
  }
}

app.use(async (req, res, next) => {
  if (
    req.method === 'GET' &&
    req.isAuthenticated() &&
    !req.path.startsWith('/admin') &&
    !req.path.startsWith('/auth') &&
    req.path !== '/logout'
  ) {
    try {
      req.navCtx = await getNavContext(req)
    } catch (e) {
      console.error('Nav context error:', e)
    }
  }
  next()
})

// --- ROUTES ---
app.get('/auth/discord', passport.authenticate('discord'))
app.get(
  '/auth/discord/callback',
  passport.authenticate('discord', { failureRedirect: '/' }),
  (req, res) => res.redirect('/')
)
app.get('/logout', (req, res) => {
  req.logout(() => res.redirect('/'))
})

app.post('/profile/switch-guild', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')
  const guildId = typeof req.body.guildId === 'string' ? req.body.guildId : ''
  const managedGuilds = await getManagedGuilds(req.user.id)

  if (managedGuilds.includes(guildId) && req.session) {
    req.session.activeGuildId = guildId
  }

  const returnTo = safeReturnPath(req.body.returnTo || req.get('Referer') || '/')
  try {
    const parsed = new URL(returnTo, 'http://localhost')
    if (
      ['/fun', '/metrics', '/metrics/leaderboard'].includes(parsed.pathname) &&
      managedGuilds.includes(guildId)
    ) {
      parsed.searchParams.set('guild', guildId)
    } else if (parsed.pathname === '/logs' && managedGuilds.includes(guildId)) {
      parsed.searchParams.delete('all')
      parsed.searchParams.delete('guild')
      parsed.searchParams.set('guild', guildId)
    }
    return res.redirect(parsed.pathname + parsed.search)
  } catch (e) {
    return res.redirect('/')
  }
})

app.post('/profile/refresh-permissions', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  for (const guild of client.guilds.cache.values()) {
    if (!getSettings(guild.id)) continue
    await guild.members.fetch({ user: req.user.id, force: true }).catch(() => null)
  }

  const managedGuilds = await getManagedGuilds(req.user.id)
  if (req.session) {
    if (!managedGuilds.includes(req.session.activeGuildId)) {
      req.session.activeGuildId = managedGuilds[0] || null
    }
    req.session.permissionsRefreshedAt = Date.now()
  }

  const returnTo = safeReturnPath(req.body.returnTo || req.get('Referer') || '/')
  res.redirect(returnTo)
})

// HELPER: Shared Header/Favicon HTML
const getHead = title => `
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>${title}</title>
        <link rel="icon" type="image/png" href="${
          client.user?.displayAvatarURL() ||
          'https://cdn.discordapp.com/embed/avatars/0.png'
        }">
        <script>
            (function () {
                try {
                    var d = document.documentElement;
                    d.setAttribute('data-accent', localStorage.getItem('impulse_accent') || 'impulse');
                    d.setAttribute('data-density', localStorage.getItem('impulse_density') || 'comfortable');
                    d.setAttribute('data-ts-mode', localStorage.getItem('impulse_ts_mode') || 'relative');
                } catch (e) {}
            })();
        </script>
        <script src="https://cdn.tailwindcss.com"></script>
        <style>
            @import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@300;500;700&family=JetBrains+Mono&display=swap');
            :root, html[data-accent="impulse"] {
                --accent: #FFAA00;
                --accent-hover: #ffbb33;
                --accent-rgb: 255, 170, 0;
                --accent-fg: #000000;
            }
            html[data-accent="chain"] {
                --accent: #95edc3;
                --accent-hover: #b2f2d3;
                --accent-rgb: 149, 237, 195;
                --accent-fg: #000000;
            }
            html[data-accent="repeat"] {
                --accent: #6b4bc4;
                --accent-hover: #8163d4;
                --accent-rgb: 107, 75, 196;
                --accent-fg: #ffffff;
            }
            html, body { overflow-x: hidden; }
            body { font-family: 'Space Grotesk', sans-serif; }
            .mono { font-family: 'JetBrains Mono', monospace; }
            .glow-amber { box-shadow: 0 0 20px rgba(var(--accent-rgb), 0.15); }
            .border-amber { border-color: rgba(var(--accent-rgb), 0.3); }
            ::-webkit-scrollbar { width: 8px; }
            ::-webkit-scrollbar-track { background: #0b0f1a; }
            ::-webkit-scrollbar-thumb { background: #334155; border-radius: 10px; }
            ::-webkit-scrollbar-thumb:hover { background: var(--accent); }
            .no-scrollbar::-webkit-scrollbar { display: none; }

            /* Accent Theme CSS variable overrides */
            html[data-accent="chain"] .text-\\[\\#FFAA00\\],
            html[data-accent="repeat"] .text-\\[\\#FFAA00\\],
            html[data-accent="chain"] .text-amber-500,
            html[data-accent="repeat"] .text-amber-500,
            html[data-accent="chain"] .text-amber-300,
            html[data-accent="repeat"] .text-amber-300 { color: var(--accent); }

            html[data-accent="chain"] .hover\\:text-amber-300:hover,
            html[data-accent="repeat"] .hover\\:text-amber-300:hover { color: var(--accent-hover); }

            html[data-accent="chain"] .bg-\\[\\#FFAA00\\],
            html[data-accent="repeat"] .bg-\\[\\#FFAA00\\] { background-color: var(--accent); }

            html[data-accent="chain"] .bg-\\[\\#FFAA00\\].text-black,
            html[data-accent="repeat"] .bg-\\[\\#FFAA00\\].text-black,
            html[data-accent="chain"] .hover\\:text-black:hover,
            html[data-accent="repeat"] .hover\\:text-black:hover { color: var(--accent-fg); }

            html[data-accent="chain"] .hover\\:bg-\\[\\#FFAA00\\]:hover,
            html[data-accent="repeat"] .hover\\:bg-\\[\\#FFAA00\\]:hover,
            html[data-accent="chain"] .hover\\:bg-amber-400:hover,
            html[data-accent="repeat"] .hover\\:bg-amber-400:hover,
            html[data-accent="chain"] .hover\\:bg-\\[\\#ffbb33\\]:hover,
            html[data-accent="repeat"] .hover\\:bg-\\[\\#ffbb33\\]:hover,
            html[data-accent="chain"] .hover\\:bg-\\[\\#FFC040\\]:hover,
            html[data-accent="repeat"] .hover\\:bg-\\[\\#FFC040\\]:hover { background-color: var(--accent-hover); }

            html[data-accent="chain"] .bg-\\[\\#FFAA00\\]\\/5,
            html[data-accent="repeat"] .bg-\\[\\#FFAA00\\]\\/5,
            html[data-accent="chain"] .hover\\:bg-\\[\\#FFAA00\\]\\/5:hover,
            html[data-accent="repeat"] .hover\\:bg-\\[\\#FFAA00\\]\\/5:hover { background-color: rgba(var(--accent-rgb), 0.05); }

            html[data-accent="chain"] .bg-\\[\\#FFAA00\\]\\/10,
            html[data-accent="repeat"] .bg-\\[\\#FFAA00\\]\\/10,
            html[data-accent="chain"] .bg-amber-500\\/10,
            html[data-accent="repeat"] .bg-amber-500\\/10 { background-color: rgba(var(--accent-rgb), 0.1); }

            html[data-accent="chain"] .bg-\\[\\#FFAA00\\]\\/15,
            html[data-accent="repeat"] .bg-\\[\\#FFAA00\\]\\/15 { background-color: rgba(var(--accent-rgb), 0.15); }

            html[data-accent="chain"] .bg-\\[\\#FFAA00\\]\\/20,
            html[data-accent="repeat"] .bg-\\[\\#FFAA00\\]\\/20 { background-color: rgba(var(--accent-rgb), 0.2); }

            html[data-accent="chain"] .bg-\\[\\#FFAA00\\]\\/80,
            html[data-accent="repeat"] .bg-\\[\\#FFAA00\\]\\/80 { background-color: rgba(var(--accent-rgb), 0.8); }

            html[data-accent="chain"] .border-\\[\\#FFAA00\\],
            html[data-accent="repeat"] .border-\\[\\#FFAA00\\] { border-color: var(--accent); }

            html[data-accent="chain"] .ring-\\[\\#FFAA00\\],
            html[data-accent="repeat"] .ring-\\[\\#FFAA00\\] { --tw-ring-color: var(--accent); }

            html[data-accent="chain"] .border-\\[\\#FFAA00\\]\\/10,
            html[data-accent="repeat"] .border-\\[\\#FFAA00\\]\\/10 { border-color: rgba(var(--accent-rgb), 0.1); }

            html[data-accent="chain"] .border-\\[\\#FFAA00\\]\\/20,
            html[data-accent="repeat"] .border-\\[\\#FFAA00\\]\\/20,
            html[data-accent="chain"] .border-amber-500\\/20,
            html[data-accent="repeat"] .border-amber-500\\/20 { border-color: rgba(var(--accent-rgb), 0.2); }

            html[data-accent="chain"] .border-\\[\\#FFAA00\\]\\/30,
            html[data-accent="repeat"] .border-\\[\\#FFAA00\\]\\/30 { border-color: rgba(var(--accent-rgb), 0.3); }

            html[data-accent="chain"] .border-\\[\\#FFAA00\\]\\/40,
            html[data-accent="repeat"] .border-\\[\\#FFAA00\\]\\/40 { border-color: rgba(var(--accent-rgb), 0.4); }

            html[data-accent="chain"] .border-\\[\\#FFAA00\\]\\/50,
            html[data-accent="repeat"] .border-\\[\\#FFAA00\\]\\/50 { border-color: rgba(var(--accent-rgb), 0.5); }

            html[data-accent="chain"] .hover\\:border-\\[\\#FFAA00\\]:hover,
            html[data-accent="repeat"] .hover\\:border-\\[\\#FFAA00\\]:hover { border-color: var(--accent); }

            html[data-accent="chain"] .hover\\:border-\\[\\#FFAA00\\]\\/30:hover,
            html[data-accent="repeat"] .hover\\:border-\\[\\#FFAA00\\]\\/30:hover { border-color: rgba(var(--accent-rgb), 0.3); }

            html[data-accent="chain"] .hover\\:border-\\[\\#FFAA00\\]\\/40:hover,
            html[data-accent="repeat"] .hover\\:border-\\[\\#FFAA00\\]\\/40:hover { border-color: rgba(var(--accent-rgb), 0.4); }

            html[data-accent="chain"] .hover\\:border-\\[\\#FFAA00\\]\\/50:hover,
            html[data-accent="repeat"] .hover\\:border-\\[\\#FFAA00\\]\\/50:hover { border-color: rgba(var(--accent-rgb), 0.5); }

            html[data-accent="chain"] .focus\\:border-\\[\\#FFAA00\\]:focus,
            html[data-accent="repeat"] .focus\\:border-\\[\\#FFAA00\\]:focus { border-color: var(--accent); }

            html[data-accent="chain"] .shadow-amber-500\\/10,
            html[data-accent="repeat"] .shadow-amber-500\\/10,
            html[data-accent="chain"] .shadow-amber-500\\/20,
            html[data-accent="repeat"] .shadow-amber-500\\/20,
            html[data-accent="chain"] .shadow-amber-500\\/30,
            html[data-accent="repeat"] .shadow-amber-500\\/30 { --tw-shadow-color: rgba(var(--accent-rgb), 0.25); }

            /* Compact Table Density */
            html[data-density="compact"] .impulse-table th {
                padding: 0.55rem 0.75rem;
            }
            html[data-density="compact"] .impulse-table td {
                padding: 0.45rem 0.75rem;
                font-size: 11px;
            }
            html[data-density="compact"] .impulse-table td img.w-6.h-6 {
                width: 1.25rem;
                height: 1.25rem;
            }
            html[data-density="compact"] .impulse-density-row {
                padding-top: 0.55rem;
                padding-bottom: 0.55rem;
            }

            /* Preference Button Active States */
            html[data-density="comfortable"] [data-pref-density="comfortable"],
            html[data-density="compact"] [data-pref-density="compact"],
            html[data-ts-mode="relative"] [data-pref-ts="relative"],
            html[data-ts-mode="exact"] [data-pref-ts="exact"] {
                background: var(--accent);
                color: var(--accent-fg);
            }
            html[data-ts-mode="relative"] [data-pref-ts="exact"],
            html[data-ts-mode="exact"] [data-pref-ts="relative"],
            html[data-density="comfortable"] [data-pref-density="compact"],
            html[data-density="compact"] [data-pref-density="comfortable"] {
                color: #94a3b8;
            }
            html[data-accent="impulse"] [data-pref-accent="impulse"],
            html[data-accent="chain"] [data-pref-accent="chain"],
            html[data-accent="repeat"] [data-pref-accent="repeat"] {
                border-color: var(--accent);
                background-color: rgba(var(--accent-rgb), 0.15);
                color: #ffffff;
            }
            html[data-accent] [data-pref-accent]:not([data-pref-accent="impulse"]):not([data-pref-accent="chain"]):not([data-pref-accent="repeat"]) {
                color: #94a3b8;
            }
        </style>
        <script>
            (function () {
                function parseTs(raw) {
                    if (!raw) return null;
                    if (/^\\d+$/.test(raw)) return new Date(parseInt(raw, 10));
                    if (raw.indexOf(' ') !== -1 && raw.indexOf('T') === -1) {
                        return new Date(raw.replace(' ', 'T') + 'Z');
                    }
                    return new Date(raw);
                }
                function formatExactParts(date) {
                    var dateStr = date.toLocaleDateString('en-US', {
                        month: '2-digit',
                        day: '2-digit',
                        year: 'numeric'
                    });
                    var timeStr = date.toLocaleTimeString('en-US', {
                        hour: '2-digit',
                        minute: '2-digit',
                        hour12: true
                    });
                    return { dateStr: dateStr, timeStr: timeStr, full: dateStr + ' ' + timeStr };
                }
                function formatRelative(date) {
                    var diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
                    if (diffSec < 45) return 'just now';
                    var diffMin = Math.floor(diffSec / 60);
                    if (diffMin < 60) return diffMin + 'm ago';
                    var diffHr = Math.floor(diffMin / 60);
                    if (diffHr < 24) return diffHr + 'h ago';
                    var diffDay = Math.floor(diffHr / 24);
                    if (diffDay < 30) return diffDay + 'd ago';
                    var diffMo = Math.floor(diffDay / 30);
                    if (diffMo < 12) return diffMo + 'mo ago';
                    return Math.floor(diffDay / 365) + 'y ago';
                }
                window.impulseUpdateTimestamps = function () {
                    var mode = document.documentElement.getAttribute('data-ts-mode') || 'relative';
                    document.querySelectorAll('[data-timestamp]').forEach(function (el) {
                        var raw = el.getAttribute('data-timestamp');
                        var date = parseTs(raw);
                        if (!date || isNaN(date.getTime())) return;
                        var exact = formatExactParts(date);
                        var rel = formatRelative(date);
                        var style = el.getAttribute('data-timestamp-style');
                        el.title = mode === 'exact' ? rel : exact.full;
                        if (style === 'stacked') {
                            if (mode === 'exact') {
                                el.innerHTML = '<div class="font-bold">' + exact.dateStr + '</div><div class="text-slate-600">' + exact.timeStr + '</div>';
                            } else {
                                el.innerHTML = '<div class="font-bold text-slate-300">' + rel + '</div><div class="text-slate-600">' + exact.timeStr + '</div>';
                            }
                        } else if (style === 'opened') {
                            el.textContent = mode === 'exact' ? 'Opened ' + exact.full : 'Opened ' + rel;
                        } else {
                            el.textContent = mode === 'exact' ? exact.full : rel;
                        }
                    });
                };
                window.impulseUpdateTimers = function () {
                    var mode = document.documentElement.getAttribute('data-ts-mode') || 'relative';
                    document.querySelectorAll('[data-expire]').forEach(function (el) {
                        var expireMs = parseInt(el.getAttribute('data-expire'), 10);
                        var diff = expireMs - Date.now();
                        if (diff <= 0) {
                            el.textContent = 'LOCKED';
                            el.className = 'text-xs font-bold text-rose-500 mono uppercase';
                            return;
                        }
                        var m = Math.floor(diff / 60000);
                        var s = Math.floor((diff % 60000) / 1000);
                        var countdown = m + 'm ' + s + 's';
                        var exact = formatExactParts(new Date(expireMs)).full;
                        el.title = mode === 'exact' ? 'Locks in ' + countdown : 'Locks at ' + exact;
                        el.textContent = mode === 'exact' ? exact : countdown;
                    });
                };

                document.addEventListener('DOMContentLoaded', function () {
                    window.impulseUpdateTimestamps();
                    window.impulseUpdateTimers();
                    setInterval(window.impulseUpdateTimers, 1000);
                    setInterval(window.impulseUpdateTimestamps, 30000);

                    document.querySelectorAll('[data-profile-root]').forEach(function (root) {
                        var trigger = root.querySelector('[data-profile-trigger]');
                        var panel = root.querySelector('[data-profile-panel]');
                        var chevron = root.querySelector('[data-profile-chevron]');
                        if (!trigger || !panel) return;

                        function setOpen(open) {
                            panel.classList.toggle('hidden', !open);
                            trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
                            if (chevron) chevron.style.transform = open ? 'rotate(180deg)' : '';
                            if (open) {
                                root.querySelectorAll('[data-return-to]').forEach(function (inp) {
                                    inp.value = window.location.pathname + window.location.search;
                                });
                            }
                        }

                        trigger.addEventListener('click', function (e) {
                            e.stopPropagation();
                            setOpen(panel.classList.contains('hidden'));
                        });
                        panel.addEventListener('click', function (e) {
                            e.stopPropagation();
                        });
                        document.addEventListener('click', function () {
                            setOpen(false);
                        });
                        document.addEventListener('keydown', function (e) {
                            if (e.key === 'Escape') setOpen(false);
                        });
                    });

                    document.querySelectorAll('[data-pref-density]').forEach(function (btn) {
                        btn.addEventListener('click', function () {
                            var val = btn.getAttribute('data-pref-density');
                            localStorage.setItem('impulse_density', val);
                            document.documentElement.setAttribute('data-density', val);
                        });
                    });
                    document.querySelectorAll('[data-pref-ts]').forEach(function (btn) {
                        btn.addEventListener('click', function () {
                            var val = btn.getAttribute('data-pref-ts');
                            localStorage.setItem('impulse_ts_mode', val);
                            document.documentElement.setAttribute('data-ts-mode', val);
                            window.impulseUpdateTimestamps();
                            window.impulseUpdateTimers();
                        });
                    });
                    document.querySelectorAll('[data-pref-accent]').forEach(function (btn) {
                        btn.addEventListener('click', function () {
                            var val = btn.getAttribute('data-pref-accent');
                            localStorage.setItem('impulse_accent', val);
                            document.documentElement.setAttribute('data-accent', val);
                        });
                    });
                });
            })();
        </script>
    </head>
`

async function canManageSnippet (req, guild_id) {
  try {
    let guild = client.guilds.cache.get(guild_id)
    if (!guild) guild = await client.guilds.fetch(guild_id)

    const member =
      guild.members.cache.get(req.user.id) ||
      (await guild.members.fetch(req.user.id))
    const settings = getSettings(guild_id)
    return (
      member.permissions.has(PermissionFlagsBits.Administrator) ||
      hasHelperRole(member, settings)
    )
  } catch (e) {
    return false
  }
}

const getActionColor = action => {
  const colors = {
    SNIPPET_CREATE: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
    SNIPPET_UPDATE: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
    SNIPPET_DELETE: 'bg-rose-500/10 text-rose-400 border-rose-500/20',
    SNIPPET: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
    LOCK: 'bg-amber-500/10 text-amber-500 border-amber-500/20',
    CANCEL: 'bg-orange-500/10 text-orange-500 border-orange-500/20',
    GREET: 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20',
    DUPLICATE: 'bg-sky-500/10 text-sky-500 border-sky-500/20',
    SETUP: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20',
    RESOLVED: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20',
    ANSWERED: 'bg-green-500/10 text-green-500 border-green-500/20',
    AUTO_CLOSE: 'bg-gray-500/10 text-gray-500 border-gray-500/20',
    STALE_WARNING: 'bg-yellow-500/10 text-yellow-500 border-yellow-500/20',
    THREAD_RENEWED: 'bg-cyan-500/10 text-cyan-500 border-cyan-500/20',
    LINK_ADDED: 'bg-blue-600/10 text-blue-600 border-blue-600/20',
    LINK_ACCESSED: 'bg-purple-500/10 text-purple-500 border-purple-500/20',
    LINK_REMOVED: 'bg-red-500/10 text-red-500 border-red-500/20',
    TRIGGER_CREATE: 'bg-pink-500/10 text-pink-400 border-pink-500/20',
    USER_BLOCKED: 'bg-red-600/10 text-red-400 border-red-600/20',
    USER_UNBLOCKED: 'bg-teal-500/10 text-teal-400 border-teal-500/20',
    USER_BANNED: 'bg-red-900/20 text-red-300 border-red-900/30',
    USER_UNBANNED: 'bg-teal-600/10 text-teal-300 border-teal-600/20',
    AUTO_SUSPEND: 'bg-orange-500/10 text-orange-400 border-orange-500/20',
    BULK_CLOSE: 'bg-slate-500/10 text-slate-300 border-slate-500/20',
    MANUAL_SUSPEND: 'bg-orange-600/10 text-orange-300 border-orange-600/20',
    ESCALATION: 'bg-red-500/10 text-red-400 border-red-500/20'
  }
  return colors[action] || 'bg-slate-800 text-slate-400 border-slate-700'
}

async function getManagedGuilds (userId) {
  const guilds = [...client.guilds.cache.values()]
  const results = await Promise.all(
    guilds.map(async guild => {
      const settings = getSettings(guild.id)
      if (!settings) return null
      const member =
        guild.members.cache.get(userId) ||
        (await guild.members.fetch(userId).catch(() => null))
      if (!member) return null

      const isHandler = hasHelperRole(member, settings)
      const isAdmin = member.permissions.has(PermissionFlagsBits.Administrator)

      return isHandler || isAdmin ? guild.id : null
    })
  )
  return results.filter(Boolean)
}

app.get('/', async (req, res) => {
  if (!req.isAuthenticated()) {
    return res.send(`
        <html>
        ${getHead('Impulse | Terminal Access')}
        <body class="bg-[#0b0f1a] text-white flex items-center justify-center min-h-screen p-6">
            <div class="max-w-md w-full">
                <div class="text-center mb-8">
                    <div class="inline-block p-4 rounded-full bg-[#FFAA00]/10 border-2 border-[#FFAA00] shadow-[0_0_20px_rgba(255,170,0,0.3)] mb-4 animate-pulse">
                        <img src="${
                          client.user?.displayAvatarURL() ||
                          'https://cdn.discordapp.com/embed/avatars/0.png'
                        }" class="w-16 h-16 rounded-full">
                    </div>
                    <h1 class="text-4xl font-black tracking-tighter text-white uppercase">Impulse <span class="text-[#FFAA00]">OS</span></h1>
                    <p class="text-slate-500 text-[10px] mt-2 uppercase tracking-[0.2em]">Improving Quality of Life and More!</p>
                </div>
                
                <div class="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 md:p-8 shadow-2xl backdrop-blur-md relative overflow-hidden">
                    <div class="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-transparent via-[#FFAA00] to-transparent opacity-20"></div>
                    
                    <div class="space-y-4 mb-8">
                        <div class="flex items-start gap-3">
                            <div class="mt-1 w-2 h-2 rounded-full bg-[#FFAA00] shrink-0"></div>
                            <p class="text-xs text-slate-400 font-mono"><span class="text-[#FFAA00]">STATUS:</span> System online. Monitoring 24/7 forum threads and community health.</p>
                        </div>
                        <div class="flex items-start gap-3">
                            <div class="mt-1 w-2 h-2 rounded-full bg-[#FFAA00] shrink-0"></div>
                            <p class="text-xs text-slate-400 font-mono"><span class="text-[#FFAA00]">SECURE:</span> OAuth2 Protocol active. Impulse Bot Dashboard requires Admin or Command Helper clearance.</p>
                        </div>
                    </div>

                    <div class="space-y-3">
                        <a href="/auth/discord" class="w-full text-center bg-[#FFAA00] hover:bg-[#ffbb33] text-black py-4 rounded-xl font-black text-xs uppercase tracking-widest transition-all shadow-[0_0_15px_rgba(255,170,0,0.2)] block">
                            Establish Connection
                        </a>
                        
                        <a href="/invite" class="w-full text-center bg-slate-800 hover:bg-slate-700 text-[#FFAA00] py-3 rounded-xl font-bold text-xs uppercase tracking-widest transition-all border-2 border-[#FFAA00]/30 hover:border-[#FFAA00] block flex items-center justify-center gap-2">
                            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"></path>
                            </svg>
                            Add Bot to Server
                        </a>

                        <a href="/commands" class="w-full text-center bg-slate-900/90 hover:bg-slate-800 text-slate-200 py-3 rounded-xl font-bold text-xs uppercase tracking-widest transition-all border border-slate-700 hover:border-slate-500 block flex items-center justify-center gap-2">
                            <svg class="w-4 h-4 text-[#FFAA00]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"></path>
                            </svg>
                            View Command List
                        </a>
                    </div>
                    
                    <p class="text-[9px] text-center text-slate-600 mt-6 uppercase tracking-widest italic font-bold">Authorized personnel only</p>
                </div>
            </div>
        </body></html>`)
  }

  const botAvatar = client.user.displayAvatarURL()
  const allSettings = db.prepare(`SELECT * FROM guild_settings`).all()
  const authorizedGuilds = []

  for (const settings of allSettings) {
    const guild = client.guilds.cache.get(settings.guild_id)
    if (!guild) continue
    try {
      const member =
      guild.members.cache.get(req.user.id) ||
      (await guild.members.fetch(req.user.id))
      if (
        member.permissions.has(PermissionFlagsBits.Administrator) ||
        hasHelperRole(member, settings)
      ) {
        const timers = db
          .prepare(
            'SELECT thread_id, lock_at FROM pending_locks WHERE guild_id = ?'
          )
          .all(settings.guild_id)
        const snippetCount = db
          .prepare('SELECT COUNT(*) as count FROM snippets WHERE guild_id = ?')
          .get(settings.guild_id).count
        authorizedGuilds.push({ ...settings, timers, snippetCount })
      }
    } catch (e) {}
  }

  // Sort active server first if selected
  const activeGuildId = req.navCtx?.activeGuildId || null
  if (activeGuildId) {
    authorizedGuilds.sort((a, b) =>
      a.guild_id === activeGuildId ? -1 : b.guild_id === activeGuildId ? 1 : 0
    )
  }

  // Scope all activity and stats to only the guilds this user can access
  const authorizedGuildIds = authorizedGuilds.map(g => g.guild_id)

  const recentLogs =
    authorizedGuildIds.length > 0
      ? db
          .prepare(
            `SELECT audit_logs.*, guild_settings.guild_name 
         FROM audit_logs 
         LEFT JOIN guild_settings ON audit_logs.guild_id = guild_settings.guild_id 
         WHERE audit_logs.guild_id IN (${authorizedGuildIds
           .map(() => '?')
           .join(',')})
         ORDER BY timestamp DESC LIMIT 5`
          )
          .all(...authorizedGuildIds)
      : []

  const totalSnippets =
    authorizedGuildIds.length > 0
      ? db
          .prepare(
            `SELECT COUNT(*) as count FROM snippets WHERE guild_id IN (${authorizedGuildIds
              .map(() => '?')
              .join(',')})`
          )
          .get(...authorizedGuildIds).count
      : 0
  const totalLocks =
    authorizedGuildIds.length > 0
      ? db
          .prepare(
            `SELECT COUNT(*) as count FROM pending_locks WHERE guild_id IN (${authorizedGuildIds
              .map(() => '?')
              .join(',')})`
          )
          .get(...authorizedGuildIds).count
      : 0
  const totalLogs =
    authorizedGuildIds.length > 0
      ? db
          .prepare(
            `SELECT COUNT(*) as count FROM audit_logs WHERE guild_id IN (${authorizedGuildIds
              .map(() => '?')
              .join(',')})`
          )
          .get(...authorizedGuildIds).count
      : 0

  // User is logged in but has no server access — show invite page
  if (authorizedGuildIds.length === 0) {
    const botAvatar = client.user.displayAvatarURL()
    const uptimeSeconds = process.uptime()
    const d = Math.floor(uptimeSeconds / 86400)
    const h = Math.floor((uptimeSeconds % 86400) / 3600)
    const m = Math.floor((uptimeSeconds % 3600) / 60)
    return res.send(`
      <html>
      ${getHead('Impulse | No Server Access')}
      <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-6 md:p-8">
      <div class="max-w-3xl mx-auto">
          ${getNav('overview', req)}
          <div class="text-center py-16">
              <div class="inline-block relative mb-8">
                  <div class="absolute inset-0 bg-[#FFAA00] blur-2xl opacity-20 rounded-full"></div>
                  <img src="${botAvatar}" class="w-20 h-20 rounded-2xl border-2 border-[#FFAA00]/30 relative z-10">
              </div>
              <h1 class="text-3xl font-black text-white uppercase tracking-tighter mb-2">
                  Welcome, <span class="text-[#FFAA00]">${sanitize(
                    req.user.username
                  )}</span>
              </h1>
              <p class="text-slate-500 text-sm mb-8">You're not an admin or helper in any server where Impulse is set up yet.</p>

              <div class="grid grid-cols-1 md:grid-cols-3 gap-4 mb-10 text-left">
                  <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-5">
                      <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Bot Status</p>
                      <div class="flex items-center gap-2">
                          <div class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div>
                          <p class="text-sm font-bold text-emerald-400">Online</p>
                      </div>
                  </div>
                  <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-5">
                      <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Uptime</p>
                      <p class="text-sm font-bold text-white">${
                        d > 0 ? d + 'd ' : ''
                      }${h}h ${m}m</p>
                  </div>
                  <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-5">
                      <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Version</p>
                      <p class="text-sm font-bold text-[#FFAA00]">2.5.0 • Stable</p>
                  </div>
              </div>

              <div class="grid grid-cols-1 md:grid-cols-3 gap-4 mb-10 text-left">
                  <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-5 text-center">
                      <p class="text-3xl font-black text-white mb-1">${
                        client.guilds.cache.size
                      }</p>
                      <p class="text-[9px] text-slate-500 uppercase font-bold tracking-wider">Active Servers</p>
                  </div>
                  <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-5 text-center">
                      <p class="text-3xl font-black text-white mb-1">${client.users.cache.size.toLocaleString()}</p>
                      <p class="text-[9px] text-slate-500 uppercase font-bold tracking-wider">Cached Users</p>
                  </div>
                  <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-5 text-center">
                      <p class="text-3xl font-black text-white mb-1">${db
                        .prepare('SELECT COUNT(*) as c FROM audit_logs')
                        .get()
                        .c.toLocaleString()}</p>
                      <p class="text-[9px] text-slate-500 uppercase font-bold tracking-wider">Total Events Logged</p>
                  </div>
              </div>

              <div class="flex flex-col sm:flex-row items-center justify-center gap-4">
                  <a href="/invite" class="bg-[#FFAA00] hover:bg-amber-400 text-black px-8 py-4 rounded-2xl font-black text-sm uppercase tracking-widest transition-all shadow-lg shadow-amber-500/20">
                      Add Impulse to Your Server
                  </a>
                  <a href="/logout" class="bg-slate-800 hover:bg-slate-700 text-slate-300 px-8 py-4 rounded-2xl font-black text-sm uppercase tracking-widest transition-all border border-slate-700">
                      Switch Account
                  </a>
              </div>
          </div>
      </div>
      </body></html>
    `)
  }

  res.send(`
    <html>
    ${getHead('Impulse | Dashboard Overview')}
    <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-4 md:p-8">
        <div class="max-w-6xl mx-auto">
            ${getNav('overview', req)}

            <div class="mb-10">
                <h1 class="text-3xl md:text-4xl font-black text-white uppercase tracking-tighter mb-2">
                    System <span class="text-[#FFAA00]">Overview</span>
                </h1>
                <p class="text-xs text-slate-500 uppercase font-bold tracking-widest">Real-time monitoring & statistics</p>
            </div>

            <!-- Stats Grid -->
            <div class="grid grid-cols-1 md:grid-cols-3 gap-6 mb-10">
                <div class="bg-slate-900/40 backdrop-blur-md p-6 rounded-2xl border border-slate-800/50 hover:border-[#FFAA00]/30 transition">
                    <div class="flex items-center justify-between mb-4">
                        <h3 class="text-[10px] font-black text-slate-500 uppercase tracking-widest">Active Servers</h3>
                        <svg class="w-5 h-5 text-[#FFAA00]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2m-2-4h.01M17 16h.01"></path>
                        </svg>
                    </div>
                    <p class="text-4xl font-black text-white">${
                      authorizedGuilds.length
                    }</p>
                    <p class="text-[10px] text-slate-600 uppercase font-bold tracking-wider mt-1">Monitored guilds</p>
                </div>

                <div class="bg-slate-900/40 backdrop-blur-md p-6 rounded-2xl border border-slate-800/50 hover:border-emerald-500/30 transition">
                    <div class="flex items-center justify-between mb-4">
                        <h3 class="text-[10px] font-black text-slate-500 uppercase tracking-widest">Pending Locks</h3>
                        <svg class="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"></path>
                        </svg>
                    </div>
                    <p class="text-4xl font-black text-white">${totalLocks}</p>
                    <p class="text-[10px] text-slate-600 uppercase font-bold tracking-wider mt-1">Active timers</p>
                </div>

                <div class="bg-slate-900/40 backdrop-blur-md p-6 rounded-2xl border border-slate-800/50 hover:border-blue-500/30 transition">
                    <div class="flex items-center justify-between mb-4">
                        <h3 class="text-[10px] font-black text-slate-500 uppercase tracking-widest">Total Snippets</h3>
                        <svg class="w-5 h-5 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z"></path>
                        </svg>
                    </div>
                    <p class="text-4xl font-black text-white">${totalSnippets}</p>
                    <p class="text-[10px] text-slate-600 uppercase font-bold tracking-wider mt-1">Saved templates</p>
                </div>
            </div>

            <!-- Server Cards -->
            <div class="mb-10">
                <div class="flex items-center justify-between mb-6">
                    <h2 class="text-xl font-black text-white uppercase tracking-tight">Managed Servers</h2>
                    <a href="/metrics" class="text-[#FFAA00] text-[9px] font-black tracking-widest hover:underline uppercase">View All →</a>
                </div>
                <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    ${authorizedGuilds
                      .slice(0, 6)
                      .map(s => {
                        const isActiveServer = s.guild_id === activeGuildId
                        return `
                        <div class="bg-slate-900/40 backdrop-blur-md p-6 rounded-2xl border ${
                          isActiveServer
                            ? 'border-[#FFAA00]/40 shadow-lg shadow-amber-500/10'
                            : 'border-slate-800/50 hover:border-[#FFAA00]/30 shadow-lg'
                        } transition">
                            <div class="flex items-center justify-between gap-2 mb-4">
                                <h3 class="text-[#FFAA00] uppercase text-[10px] font-black tracking-widest opacity-80 truncate flex-1">${sanitize(
                                  s.guild_name
                                )}</h3>
                                <div class="flex items-center gap-1.5 shrink-0">
                                    ${
                                      isActiveServer
                                        ? '<span class="text-[8px] bg-[#FFAA00]/15 border border-[#FFAA00]/30 px-2 py-0.5 rounded text-[#FFAA00] font-black uppercase tracking-wider">ACTIVE</span>'
                                        : ''
                                    }
                                    <span class="text-[8px] bg-slate-800 px-2 py-1 rounded text-slate-500 font-bold">${
                                      s.snippetCount
                                    } SNIPPETS</span>
                                </div>
                            </div>
                            <div class="space-y-2">
                                ${
                                  s.timers.length > 0
                                    ? s.timers
                                        .slice(0, 3)
                                        .map((t) => {
                                            const threadName = getReadableName(t.thread_id, s.guild_id);
                                            return `
                                            <div class="flex justify-between items-center bg-black/40 p-3 rounded-lg border border-slate-800/50">
                                                <div class="flex flex-col">
                                                    <span class="text-[10px] font-bold text-white truncate max-w-[100px]">${sanitize(threadName)}</span>
                                                    <span class="text-[8px] mono text-slate-600">ID: ${t.thread_id.slice(-5)}</span>
                                                </div>
                                                <span class="text-xs font-bold text-emerald-400 mono" data-expire="${t.lock_at}">--:--</span>
                                            </div>
                                        `})
                                        .join("")
                                    : '<div class="text-slate-600 text-xs py-2 italic text-center">No active timers</div>'
                                }
                            </div>
                        </div>`
                      })
                      .join('')}
                </div>
            </div>

            <!-- Recent Activity -->
            <div class="bg-slate-900/40 rounded-2xl border border-slate-800 overflow-hidden shadow-2xl">
                <div class="p-6 border-b border-slate-800 flex justify-between items-center bg-slate-900/20">
                    <h2 class="text-md md:text-lg font-bold text-white flex items-center gap-2 uppercase tracking-tight">
                        <span class="w-2 h-2 bg-emerald-500 rounded-full animate-pulse"></span>
                        Recent Activity
                    </h2>
                    <a href="/logs" class="text-[#FFAA00] text-[9px] font-black tracking-widest hover:bg-[#FFAA00] hover:text-black transition px-4 py-2 rounded-lg border border-[#FFAA00]/20 uppercase">Full Logs</a>
                </div>
                <div class="divide-y divide-slate-800/40">
                    ${recentLogs
                      .map(l => {
                        return `
                        <div class="p-4 impulse-density-row hover:bg-[#FFAA00]/5 transition flex items-center gap-4">
                            <div class="hidden md:block text-[10px] mono text-slate-600 w-28 text-right shrink-0" data-timestamp="${
                              l.timestamp
                            }">
                                --:--:--
                            </div>
                            <div class="w-20 flex items-center justify-center shrink-0">
                                <span class="px-2 py-0.5 rounded text-[8px] font-black mono ${getActionColor(
                                  l.action
                                )} inline-block text-center min-w-[70px]">
                                    ${l.action}
                                </span>
                            </div>
                            <div class="flex-1 min-w-0">
                                <p class="text-xs text-slate-300 truncate font-medium">${sanitize(
                                  l.details
                                )}</p>
                            </div>
                            <div class="text-[9px] font-black text-slate-600 uppercase tracking-widest shrink-0 w-24 text-right">
                                ${sanitize(l.guild_name || 'System')}
                            </div>
                        </div>
                    `
                      })
                      .join('')}
                </div>
                <div class="p-4 bg-slate-900/20 text-center">
                    <p class="text-[10px] text-slate-600 font-mono">Total Events: ${totalLogs.toLocaleString()}</p>
                </div>
            </div>

            <!-- INFO FOOTER -->
            <footer class="mt-12 pt-8 border-t border-slate-800/50">
                <div class="max-w-5xl mx-auto space-y-6">

                    <!-- Bot Status Bar -->
                    <div class="grid grid-cols-1 md:grid-cols-4 gap-4">
                        <div class="bg-slate-900/40 border border-slate-800 rounded-xl p-4 flex items-center gap-3">
                            <div class="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse shrink-0"></div>
                            <div>
                                <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest">Bot Status</p>
                                <p class="text-xs font-bold text-emerald-400">Online</p>
                            </div>
                        </div>
                        <div class="bg-slate-900/40 border border-slate-800 rounded-xl p-4">
                            <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Uptime</p>
                            <p class="text-xs font-bold text-white mono" id="uptimeDisplay">calculating...</p>
                        </div>
                        <div class="bg-slate-900/40 border border-slate-800 rounded-xl p-4">
                            <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Dashboard</p>
                            <div class="flex items-center gap-2">
                                <div class="w-2 h-2 rounded-full bg-emerald-500"></div>
                                <p class="text-xs font-bold text-emerald-400">Operational</p>
                            </div>
                        </div>
                        <div class="bg-slate-900/40 border border-slate-800 rounded-xl p-4">
                            <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Version</p>
                            <p class="text-xs font-bold text-[#FFAA00]">2.5.0 • Stable</p>
                        </div>
                    </div>

                    <!-- Bot Specs -->
                    <div class="bg-slate-900/40 border border-slate-800 rounded-xl p-5">
                        <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-4">System Specs</p>
                        <div class="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
                            <div>
                                <p class="text-lg font-black text-white">${
                                  client.guilds.cache.size
                                }</p>
                                <p class="text-[9px] text-slate-600 uppercase font-bold tracking-wider">Servers</p>
                            </div>
                            <div>
                                <p class="text-lg font-black text-white">${
                                  client.users.cache.size
                                }</p>
                                <p class="text-[9px] text-slate-600 uppercase font-bold tracking-wider">Cached Users</p>
                            </div>
                            <div>
                                <p class="text-lg font-black text-white">${
                                  db
                                    .prepare(
                                      'SELECT COUNT(*) as c FROM blocked_users'
                                    )
                                    .get().c
                                }</p>
                                <p class="text-[9px] text-slate-600 uppercase font-bold tracking-wider">Blocked Users</p>
                            </div>
                            <div>
                                <p class="text-lg font-black text-white">${
                                  db
                                    .prepare(
                                      'SELECT COUNT(*) as c FROM banned_users'
                                    )
                                    .get().c
                                }</p>
                                <p class="text-[9px] text-slate-600 uppercase font-bold tracking-wider">Banned Users</p>
                            </div>
                        </div>
                    </div>

                    <!-- Privacy + Report Bug -->
                    <div class="bg-slate-900/40 border border-slate-800 rounded-xl p-6">
                        <p class="text-xs text-slate-400 leading-relaxed mb-3">
                            <span class="text-[#FFAA00] font-bold">Privacy Notice:</span> This dashboard does not store, collect, or use any personal user data. 
                            It only accesses Discord OAuth2 to verify your server membership and display relevant information from servers where the bot is installed.
                        </p>
                        <p class="text-[10px] text-slate-500 italic">All data is pulled in real-time and nothing is cached or saved beyond your active session.</p>
                    </div>

                    <!-- Footer Links -->
                    <div class="flex flex-col md:flex-row items-center justify-between gap-4 pb-4">
                        <div class="flex items-center gap-3">
                            <img src="${botAvatar}" class="w-7 h-7 rounded-full border border-[#FFAA00]/30">
                            <div>
                                <p class="text-[10px] font-black text-[#FFAA00] uppercase tracking-widest">Impulse Dashboard</p>
                                <p class="text-[9px] text-slate-600">Built for Gups Command Central • Powered by Discord.js</p>
                            </div>
                        </div>
                        <div class="flex items-center gap-3 flex-wrap justify-center">
                            <a href="/commands"
                              class="flex items-center gap-2 bg-[#FFAA00]/10 hover:bg-[#FFAA00] border border-[#FFAA00]/30 text-[#FFAA00] hover:text-black px-5 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all">
                                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/>
                                </svg>
                                Command List
                            </a>
                            <a href="https://discord.com/users/809204882997248091" 
                              target="_blank"
                              class="flex items-center gap-2 bg-rose-900/30 hover:bg-rose-900/50 border border-rose-800/50 text-rose-300 px-5 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all">
                                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/>
                                </svg>
                                Report a Bug
                            </a>
                        </div>
                    </div>
                </div>
            </footer>
            <script>
                const botStartTime = ${Date.now() - process.uptime() * 1000};
                function updateUptime() {
                    const diff = Date.now() - botStartTime;
                    const d = Math.floor(diff / 86400000);
                    const h = Math.floor((diff % 86400000) / 3600000);
                    const m = Math.floor((diff % 3600000) / 60000);
                    const s = Math.floor((diff % 60000) / 1000);
                    document.getElementById('uptimeDisplay').innerText = 
                        (d > 0 ? d + 'd ' : '') + (h > 0 ? h + 'h ' : '') + m + 'm ' + s + 's';
                }
                setInterval(updateUptime, 1000);
                updateUptime();
            </script>
        </div>
    </body></html>`)
})

app.get('/logs', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  const filterActions = [].concat(req.query.action || [])
  const rawFilterGuilds = [].concat(req.query.guild || [])
  const filterUsers = [].concat(req.query.user || [])
  const showAllGuilds = req.query.all === '1'

  const managedGuildIds = await getManagedGuilds(req.user.id)

  if (managedGuildIds.length === 0) {
    return res.send(
      getErrorPage(
        'No Access',
        "You don't have permission to view logs from any servers."
      )
    )
  }

  const activeGuildId = req.navCtx?.activeGuildId || null
  const filterGuilds =
    rawFilterGuilds.length > 0
      ? rawFilterGuilds.filter(id => managedGuildIds.includes(id))
      : !showAllGuilds && filterUsers.length === 0 && activeGuildId
      ? [activeGuildId]
      : []

  const buildLogsHref = ({ actions = filterActions, guilds = filterGuilds, users = filterUsers, all = false } = {}) => {
    const params = new URLSearchParams()
    actions.forEach(a => params.append('action', a))
    guilds.forEach(g => params.append('guild', g))
    users.forEach(u => params.append('user', u))
    if (all || (guilds.length === 0 && users.length === 0)) params.set('all', '1')
    const qs = params.toString()
    return qs ? `/logs?${qs}` : '/logs'
  }

  let query = `SELECT * FROM audit_logs WHERE guild_id IN (${managedGuildIds
    .map(() => '?')
    .join(',')})`
  let params = [...managedGuildIds]

  if (filterActions.length > 0) {
    query += ` AND action IN (${filterActions.map(() => '?').join(',')})`
    params.push(...filterActions)
  }

  if (filterGuilds.length > 0) {
    query += ` AND guild_id IN (${filterGuilds.map(() => '?').join(',')})`
    params.push(...filterGuilds)
  }

  if (filterUsers.length > 0) {
    query += ` AND user_id IN (${filterUsers.map(() => '?').join(',')})`
    params.push(...filterUsers)
  }

  query += ' ORDER BY timestamp DESC LIMIT 100'

  const rawLogs = db.prepare(query).all(...params)

  const logs = rawLogs.map(log => {
    const guild = client.guilds.cache.get(log.guild_id)
    let contextLink = null
    let readableContext = null

    if (log.thread_id && log.message_id) {
      contextLink = getDiscordLink(log.guild_id, log.thread_id, log.message_id)
      readableContext = getReadableName(log.thread_id, log.guild_id)
    } else if (log.thread_id) {
      contextLink = getDiscordLink(log.guild_id, log.thread_id)
      readableContext = getReadableName(log.thread_id, log.guild_id)
    }

    return {
      ...log,
      displayName: guild ? guild.name : `Server ${log.guild_id.slice(-4)}`,
      contextLink,
      readableContext,
      actionStyle: getActionColor(log.action)
    }
  })

  const allActions = [
    'SNIPPET_CREATE',
    'SNIPPET_UPDATE',
    'SNIPPET_DELETE',
    'SNIPPET',
    'LOCK',
    'CANCEL',
    'GREET',
    'DUPLICATE',
    'SETUP',
    'RESOLVED',
    'ANSWERED',
    'AUTO_CLOSE',
    'STALE_WARNING',
    'THREAD_RENEWED',
    'LINK_ADDED',
    'LINK_ACCESSED',
    'LINK_REMOVED',
    'TRIGGER_CREATE',
    'USER_BLOCKED',
    'USER_UNBLOCKED',
    'USER_BANNED',
    'USER_UNBANNED',
    'AUTO_SUSPEND',
    'BULK_CLOSE',
    'ESCALATION'
  ]

  const managedGuilds = managedGuildIds.map(id => {
    const guild = client.guilds.cache.get(id)
    return { id, name: guild ? guild.name : `Server ${id.slice(-4)}` }
  })

  const userList = db
    .prepare(
      `
    SELECT DISTINCT user_id, user_name 
    FROM audit_logs 
    WHERE guild_id IN (${managedGuildIds.map(() => '?').join(',')}) 
    AND user_id IS NOT NULL
    ORDER BY user_name ASC
`
    )
    .all(...managedGuildIds)

  res.send(`
    <html>
    ${getHead('Impulse | Audit Logs')}
    <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-6 md:p-8">
        <div class="max-w-7xl mx-auto">
            ${getNav('logs', req)}

            <div class="mb-8">
                <h1 class="text-3xl md:text-4xl font-black text-white uppercase tracking-tighter mb-2">
                    Audit <span class="text-[#FFAA00]">Logs</span>
                </h1>
                <p class="text-xs text-slate-500 uppercase font-bold tracking-widest">System • Security • Activity</p>
            </div>

            <!-- FILTERS - Horizontal layout -->
<div class="mb-10 space-y-6">
    <!-- Action Type Row -->
    <div>
        <p class="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">Action Type</p>
        <div class="flex flex-wrap gap-2">
            <a href="${buildLogsHref({ actions: [] })}"
               class="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase transition-all ${
                 filterActions.length === 0
                   ? 'bg-[#FFAA00] text-black shadow-lg shadow-amber-500/30'
                   : 'bg-slate-800/70 text-slate-400 hover:bg-slate-700'
               } border border-slate-700">
                All Actions
            </a>
            ${allActions
              .map(act => {
                const active = filterActions.includes(act)
                const currentActions = active
                  ? filterActions.filter(a => a !== act)
                  : [...filterActions, act]

                return `
                <a href="${buildLogsHref({ actions: currentActions })}"
                   class="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase transition-all ${
                     active
                       ? 'bg-[#FFAA00] text-black shadow-md shadow-amber-500/30'
                       : 'bg-slate-800/70 text-slate-400 hover:bg-slate-700'
                   } border border-slate-700">
                    ${act.replace(/_/g, ' ')}
                </a>`
              })
              .join('')}
        </div>
    </div>

    <!-- Server Row -->
    <div>
        <p class="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">Server</p>
        <div class="flex flex-wrap gap-2">
            <a href="${buildLogsHref({ guilds: [], all: true })}"
               class="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase transition-all ${
                 filterGuilds.length === 0
                   ? 'bg-[#FFAA00] text-black shadow-lg shadow-amber-500/30'
                   : 'bg-slate-800/70 text-slate-400 hover:bg-slate-700'
               } border border-slate-700">
                All Servers
            </a>
            ${managedGuilds
              .map(g => {
                const active = filterGuilds.includes(g.id)
                const currentGuilds = active
                  ? filterGuilds.filter(id => id !== g.id)
                  : [...filterGuilds, g.id]

                return `
                <a href="${buildLogsHref({
                  guilds: currentGuilds,
                  all: currentGuilds.length === 0
                })}"
                   class="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase transition-all ${
                     active
                       ? 'bg-[#FFAA00] text-black shadow-md shadow-amber-500/30'
                       : 'bg-slate-800/70 text-slate-400 hover:bg-slate-700'
                   } border border-slate-700">
                    ${sanitize(g.name)}
                </a>`
              })
              .join('')}
        </div>
    </div>

    <!-- User Row -->
    <div>
        <p class="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">User</p>
        <div class="flex flex-wrap gap-2">
            <a href="${buildLogsHref({ users: [] })}"
               class="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase transition-all ${
                 filterUsers.length === 0
                   ? 'bg-[#FFAA00] text-black shadow-lg shadow-amber-500/30'
                   : 'bg-slate-800/70 text-slate-400 hover:bg-slate-700'
               } border border-slate-700">
                All Users
            </a>
            ${
              userList.length > 0
                ? userList
                    .map(u => {
                      const active = filterUsers.includes(u.user_id)
                      const currentUsers = active
                        ? filterUsers.filter(id => id !== u.user_id)
                        : [...filterUsers, u.user_id]

                      return `
                <a href="${buildLogsHref({ users: currentUsers })}"
                   class="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase transition-all ${
                     active
                       ? 'bg-purple-600/80 text-white shadow-md shadow-purple-500/30'
                       : 'bg-slate-800/70 text-slate-400 hover:bg-slate-700'
                   } border border-slate-700">
                    @${sanitize(u.user_name || 'Unknown')}
                </a>`
                    })
                    .join('')
                : `
                <span class="px-3 py-1.5 text-[10px] text-slate-600 italic">No users found in logs yet</span>
            `
            }
        </div>
    </div>

    <!-- Clear Filters + Active Filters Summary -->
    <div class="flex flex-wrap items-center gap-4 pt-4 border-t border-slate-800/70">
        <a href="/logs?all=1"
           class="px-5 py-2 bg-rose-900/60 hover:bg-rose-800/80 text-rose-300 text-[11px] font-black uppercase rounded-lg border border-rose-800/50 transition-all shadow-sm">
            Clear All Filters
        </a>

        ${
          filterActions.length + filterGuilds.length + filterUsers.length > 0
            ? `
        <div class="flex items-center gap-3">
            <span class="text-[10px] text-slate-500 font-bold uppercase tracking-widest">Active:</span>
            <div class="flex flex-wrap gap-2">
                ${filterActions
                  .map(
                    a =>
                      `<span class="px-2.5 py-1 bg-blue-950/70 text-blue-300 text-[10px] rounded border border-blue-900/40">${a.replace(
                        /_/g,
                        ' '
                      )}</span>`
                  )
                  .join('')}
                ${filterGuilds
                  .map(id => {
                    const g = managedGuilds.find(g => g.id === id)
                    return g
                      ? `<span class="px-2.5 py-1 bg-amber-950/70 text-amber-300 text-[10px] rounded border border-amber-900/40">${g.name}</span>`
                      : ''
                  })
                  .join('')}
                ${filterUsers
                  .map(id => {
                    const u = userList.find(u => u.user_id === id)
                    return u
                      ? `<span class="px-2.5 py-1 bg-purple-950/70 text-purple-300 text-[10px] rounded border border-purple-900/40">@${
                          u.user_name || 'unknown'
                        }</span>`
                      : ''
                  })
                  .join('')}
            </div>
        </div>`
            : ''
        }
    </div>
</div>

            <div class="bg-slate-900/40 rounded-2xl border border-slate-800 overflow-hidden shadow-2xl">
                <div class="overflow-x-auto">
                    <table class="w-full text-left border-collapse min-w-[800px] impulse-table">
                        <thead class="bg-slate-900/60 border-b border-slate-800">
                            <tr>
                                <th class="p-4 text-[10px] font-black uppercase text-slate-500 tracking-widest">Timestamp</th>
                                <th class="p-4 text-[10px] font-black uppercase text-slate-500 tracking-widest">Source</th>
                                <th class="p-4 text-[10px] font-black uppercase text-slate-500 tracking-widest">Action</th>
                                <th class="p-4 text-[10px] font-black uppercase text-slate-500 tracking-widest">Context</th>
                                <th class="p-4 text-[10px] font-black uppercase text-slate-500 tracking-widest">User</th>
                                <th class="p-4 text-[10px] font-black uppercase text-slate-500 tracking-widest">Details</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-800/40">
                            ${
                              logs.length > 0
                                ? logs
                                    .map(l => {
                                      // Force SQLite UTC → browser local time
                                      const iso = l.timestamp.includes(' ')
                                        ? l.timestamp.replace(' ', 'T') + 'Z'
                                        : l.timestamp

                                      const date = new Date(iso)

                                      const formattedDate =
                                        date.toLocaleDateString('en-US', {
                                          month: 'short',
                                          day: 'numeric',
                                          year: 'numeric'
                                        })
                                      const formattedTime =
                                        date.toLocaleTimeString('en-US', {
                                          hour: '2-digit',
                                          minute: '2-digit',
                                          second: '2-digit',
                                          hour12: false
                                        })

                                      return `
                                <tr class="hover:bg-white/5 transition-colors">
                                    <td class="p-4 text-[10px] text-slate-500 whitespace-nowrap font-mono" data-timestamp="${sanitize(
                                      l.timestamp
                                    )}" data-timestamp-style="stacked">
                                        <div class="font-bold">${formattedDate}</div>
                                        <div class="text-slate-600">${formattedTime}</div>
                                    </td>
                                    <td class="p-4">
                                        <span class="text-[10px] font-black text-[#FFAA00] uppercase bg-[#FFAA00]/5 px-2 py-1 rounded border border-[#FFAA00]/10">
                                            ${sanitize(l.displayName)}
                                        </span>
                                    </td>
                                    <td class="p-4">
                                        <span class="px-2 py-1 rounded border text-[9px] font-bold uppercase ${
                                          l.actionStyle
                                        }">
                                            ${sanitize(l.action)}
                                        </span>
                                    </td>
                                    <td class="p-4">
                                        ${
                                          l.contextLink
                                            ? `
                                            <a href="${l.contextLink}" target="_blank" class="flex items-center gap-2 text-xs text-blue-400 hover:text-blue-300 transition group">
                                                <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"></path>
                                                </svg>
                                                <span class="truncate max-w-[120px]" title="${sanitize(l.readableContext)}">${sanitize(l.readableContext)}</span>
                                            </a>
                                        `
                                            : '<span class="text-xs text-slate-600">—</span>'
                                        }
                                    </td>
                                    <td class="p-4">
                                        <div class="flex items-center gap-2">
                                            <img src="${
                                              l.user_avatar ||
                                              'https://cdn.discordapp.com/embed/avatars/0.png'
                                            }" 
                                                 class="w-6 h-6 rounded-full border border-slate-700">
                                            <span class="text-xs font-bold text-slate-300">${sanitize(
                                              l.user_name || 'SYSTEM'
                                            )}</span>
                                        </div>
                                    </td>
                                    <td class="p-4">
                                        <details class="group">
                                            <summary class="list-none flex items-center justify-between hover:text-white transition-all cursor-pointer text-xs text-slate-400">
                                                <span class="truncate max-w-md">${sanitize(
                                                  l.details
                                                )}</span>
                                                <svg class="w-3 h-3 text-slate-600 group-open:rotate-180 transition-transform shrink-0 ml-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>
                                                </svg>
                                            </summary>
                                            <div class="mt-3 p-3 bg-black/40 rounded-lg border border-slate-800 font-mono text-[10px] text-blue-400">
                                                <span class="text-slate-600 mr-2">>_</span>${sanitize(
                                                  l.command_used ||
                                                    'N/A (Automated Event)'
                                                )}
                                            </div>
                                        </details>
                                    </td>
                                </tr>
                            `
                                    })
                                    .join('')
                                : `
                                <tr>
                                    <td colspan="6" class="p-8 text-center text-slate-500">
                                        <div class="flex flex-col items-center gap-3">
                                            <svg class="w-12 h-12 text-slate-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path>
                                            </svg>
                                            <p class="text-sm font-bold uppercase tracking-widest">No logs found</p>
                                            <p class="text-xs">Try adjusting your filters</p>
                                        </div>
                                    </td>
                                </tr>
                            `
                            }
                        </tbody>
                    </table>
                </div>
            </div>

            <div class="mt-6 text-center text-xs text-slate-600 font-mono">
                Showing ${logs.length} ${
    logs.length === 1 ? 'entry' : 'entries'
  } • Last updated: ${new Date().toLocaleTimeString()}
            </div>
        </div>
    </body>
    </html>
    `)
})

app.get('/threads', (req, res) => {
  res.redirect('/metrics')
})

app.get('/invite', (req, res) => {
  const permissions = '292057869376'
  const inviteUrl = `https://discord.com/api/oauth2/authorize?client_id=${process.env.CLIENT_ID}&permissions=${permissions}&scope=bot%20applications.commands`

  const botAvatar = client.user?.displayAvatarURL() || ''

  res.send(`
    <html>
    ${getHead('Impulse OS | Authorization Protocol')}
    <body class="bg-[#0b0f1a] text-slate-200 min-h-screen py-12 px-6 overflow-x-hidden relative">
        <!-- Background Glow -->
        <div class="absolute inset-0 opacity-30 pointer-events-none">
            <div class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[800px] h-[800px] bg-[#FFAA00] rounded-full blur-[120px] animate-pulse"></div>
        </div>

        <div class="max-w-5xl mx-auto w-full relative z-10">
            <!-- Hero Header -->
            <div class="text-center mb-16">
                <div class="inline-block relative mb-8">
                    <div class="absolute inset-0 bg-[#FFAA00] blur-xl opacity-40 rounded-full animate-pulse"></div>
                    <img src="${botAvatar}" class="w-32 h-32 rounded-full border-4 border-[#FFAA00] shadow-2xl relative z-10">
                </div>
                <h1 class="text-5xl md:text-7xl font-black tracking-tighter uppercase bg-gradient-to-r from-white to-[#FFAA00] bg-clip-text text-transparent">
                    Impulse<span class="text-[#FFAA00]">OS</span>
                </h1>
                <p class="text-base md:text-lg font-bold text-[#FFAA00] uppercase tracking-[0.4em] mt-4">Built for Gup's Command Central</p>
                <p class="text-slate-400 max-w-2xl mx-auto mt-6 leading-relaxed text-sm md:text-base">Precision thread management • Reusable resource snippets • Secure link delivery • Full audit dashboard</p>
            </div>

            <!-- Features Grid -->
            <div class="grid grid-cols-1 md:grid-cols-3 gap-8 mb-16">
                <div class="bg-slate-900/60 backdrop-blur-md border border-slate-800 rounded-2xl p-8 hover:border-[#FFAA00]/50 transition-all group">
                    <div class="w-12 h-12 bg-emerald-500/20 rounded-xl flex items-center justify-center mb-6 group-hover:scale-110 transition-transform">
                        <svg class="w-7 h-7 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>
                    </div>
                    <h3 class="text-lg font-black uppercase text-white mb-3">Smart Automation</h3>
                    <ul class="space-y-3 text-sm text-slate-400">
                        <li>• Instant greeting embeds on thread creation</li>
                        <li>• Auto "unanswered" tagging</li>
                        <li>• 24-day stale warnings → 30-day auto-lock</li>
                        <li>• /resolved → tag + 30min timed lock</li>
                        <li>• /cancel to undo or renew</li>
                    </ul>
                </div>

                <div class="bg-slate-900/60 backdrop-blur-md border border-slate-800 rounded-2xl p-8 hover:border-[#FFAA00]/50 transition-all group">
                    <div class="w-12 h-12 bg-blue-500/20 rounded-xl flex items-center justify-center mb-6 group-hover:scale-110 transition-transform">
                        <svg class="w-7 h-7 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
                    </div>
                    <h3 class="text-lg font-black uppercase text-white mb-3">Resource Snippets</h3>
                    <ul class="space-y-3 text-sm text-slate-400">
                        <li>• Create rich reusable embeds via dashboard</li>
                        <li>• Supports variables {user}, {server}, images, thumbnails</li>
                        <li>• Instant access with /snippet &lt;name&gt;</li>
                        <li>• Perfect for FAQs, guides, common fixes</li>
                    </ul>
                </div>

                <div class="bg-slate-900/60 backdrop-blur-md border border-slate-800 rounded-2xl p-8 hover:border-[#FFAA00]/50 transition-all group">
                    <div class="w-12 h-12 bg-purple-500/20 rounded-xl flex items-center justify-center mb-6 group-hover:scale-110 transition-transform">
                        <svg class="w-7 h-7 text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
                    </div>
                    <h3 class="text-lg font-black uppercase text-white mb-3">Secure Link System</h3>
                    <ul class="space-y-3 text-sm text-slate-400">
                        <li>• Thread owners attach private links (/link)</li>
                        <li>• Users react 🔗 on starter message → get DM</li>
                        <li>• Bot auto-removes reaction for clean UI</li>
                        <li>• Staff can remove with /removelink</li>
                    </ul>
                </div>
            </div>

            <!-- Permissions & Privacy -->
            <div class="grid grid-cols-1 md:grid-cols-2 gap-8 mb-16">
                <div class="bg-slate-900/60 backdrop-blur-md border border-slate-800 rounded-2xl p-8">
                    <h3 class="text-[#FFAA00] font-black uppercase tracking-widest mb-6">Required Permissions</h3>
                    <p class="text-sm text-slate-400 mb-6">Minimal & transparent — no Administrator access needed.</p>
                    <ul class="space-y-4 text-sm">
                        <li class="flex justify-between"><span class="text-slate-400">Manage Threads</span><span class="text-emerald-400 font-bold">Essential</span></li>
                        <li class="flex justify-between"><span class="text-slate-400">Manage Messages</span><span class="text-emerald-400 font-bold">Essential</span></li>
                        <li class="flex justify-between"><span class="text-slate-400">Embed Links & Send in Threads</span><span class="text-emerald-400 font-bold">Essential</span></li>
                        <li class="flex justify-between"><span class="text-slate-400">Add Reactions</span><span class="text-emerald-400 font-bold">Essential</span></li>
                    </ul>
                    <p class="text-[10px] text-slate-500 mt-6 italic">Manage Messages is used only to cleanly remove 🔗 reactions after DM delivery.</p>
                </div>

                <div class="bg-slate-900/60 backdrop-blur-md border border-slate-800 rounded-2xl p-8">
                    <h3 class="text-cyan-400 font-black uppercase tracking-widest mb-6">Privacy & Security</h3>
                    <ul class="space-y-4 text-sm text-slate-400">
                        <li>• No personal data stored — OAuth only verifies role access</li>
                        <li>• Dashboard data loaded real-time, nothing cached</li>
                        <li>• Full audit logs for all bot actions</li>
                        <li>• Open-source friendly — self-hostable</li>
                    </ul>
                </div>
            </div>

            <!-- CTA -->
            <div class="text-center mb-16">
                <a href="${inviteUrl}" target="_blank" class="inline-block bg-gradient-to-r from-[#FFAA00] to-amber-400 text-black px-16 py-6 rounded-2xl font-black text-2xl uppercase tracking-widest shadow-2xl hover:shadow-[#FFAA00]/50 hover:scale-105 transition-all">
                    Deploy Impulse OS
                </a>
                <p class="text-slate-500 text-sm mt-6 uppercase tracking-wider">One-click authorization • Instant setup with /setup</p>
            </div>

            <!-- Footer Links -->
            <div class="text-center text-[10px] font-bold text-slate-600 uppercase tracking-widest space-y-2 pb-8">
                <p>Dashboard: <a href="https://impulse.gztexh.com" class="text-[#FFAA00] hover:underline">impulse.gztexh.com</a></p>
                <div class="flex items-center justify-center gap-6">
                    <a href="/" class="hover:text-[#FFAA00] transition-colors">← Terminal Access</a>
                    <span>•</span>
                    <span>Version 2.4.0 • Stable Release</span>
                </div>
            </div>
        </div>
    </body>
    </html>
  `)
})

app.get('/snippets', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  // 1. Get IDs of guilds where the user has permission (using async fetch)
  const allowedGuildIds = await getManagedGuilds(req.user.id)

  // Handle case where user has no access to any servers
  if (allowedGuildIds.length === 0) {
    return res.send(
      `<html>${getHead(
        'Snippets'
      )} <body class="bg-[#0b0f1a] text-white p-8">${getNav(
        'snippets',
        req
      )} <p>No snippets found or no server access.</p></body></html>`
    )
  }

  // 2. Fetch snippets for those guilds
  const snippets = db
    .prepare(
      `
        SELECT * FROM snippets
        WHERE guild_id IN (${allowedGuildIds.map(() => '?').join(',')})
        ORDER BY updated_at DESC
    `
    )
    .all(...allowedGuildIds)

  res.send(`
    <html>
    ${getHead('Impulse | Snippets')}
    <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-6">
        <div class="max-w-6xl mx-auto">
            ${getNav('snippets', req)}

            <div class="flex items-center justify-between mb-8">
                <div>
                    <h1 class="text-3xl font-black text-white uppercase tracking-tighter">Snippet <span class="text-[#FFAA00]">Manager</span></h1>
                    <p class="text-xs text-slate-500 uppercase font-bold tracking-widest">Reusable Embeds & Slash Command Responses</p>
                </div>
                <a href="/snippets/new" class="bg-[#FFAA00] hover:bg-[#FFC040] text-black px-5 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition shadow-lg shadow-amber-500/10">
                    + Create Snippet
                </a>
            </div>

            ${
              snippets.length === 0
                ? `
            <div class="text-center py-20 bg-slate-900/20 rounded-2xl border border-slate-800/60">
                <p class="text-slate-500 text-sm font-bold uppercase tracking-widest mb-2">No Snippets Yet</p>
                <p class="text-slate-600 text-xs">Click <span class="text-[#FFAA00] font-bold">+ Create Snippet</span> to build your first reusable embed.</p>
            </div>`
                : `
            <div class="grid gap-4">
                ${snippets
                  .map(s => {
                    const guild = client.guilds.cache.get(s.guild_id)
                    const creatorName = sanitize(resolveUserName(s.created_by))
                    const accentColor = /^#[0-9a-fA-F]{6}$/.test(s.color || '')
                      ? s.color
                      : '#FFAA00'
                    return `
                    <div class="bg-slate-900/40 p-5 rounded-xl border border-slate-800 flex items-center justify-between gap-4 hover:border-slate-700 transition" style="border-left: 4px solid ${accentColor}">
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-2.5 flex-wrap">
                                <code class="text-sm font-black text-[#FFAA00] bg-[#FFAA00]/10 px-2.5 py-0.5 rounded-lg border border-[#FFAA00]/20">/snippet ${sanitize(
                                  s.name
                                )}</code>
                                <span class="text-[9px] font-black uppercase tracking-wider bg-slate-800 px-2 py-0.5 rounded text-slate-400">${sanitize(
                                  guild ? guild.name : 'Unknown Server'
                                )}</span>
                                <span class="text-[10px] text-slate-500">by <span class="text-slate-400 font-bold">@${creatorName}</span></span>
                            </div>
                            <p class="text-xs text-slate-300 font-medium mt-2 truncate">${sanitize(
                              s.title || s.description || 'No title or description'
                            )}</p>
                        </div>
                        <div class="flex items-center gap-4 shrink-0">
                            <form method="POST" action="/snippets/toggle/${
                              s.id
                            }" class="m-0">
                                ${csrfInput(req)}
                                <button type="submit" class="text-[9px] px-2.5 py-1 rounded border font-black uppercase cursor-pointer transition ${
                                  s.enabled
                                    ? 'text-emerald-400 border-emerald-500/20 bg-emerald-500/10 hover:bg-emerald-500/20'
                                    : 'text-rose-400 border-rose-500/20 bg-rose-500/10 hover:bg-rose-500/20'
                                }">
                                    ${s.enabled ? 'Enabled' : 'Disabled'}
                                </button>
                            </form>
                            <a href="/snippets/edit/${
                              s.id
                            }" class="text-[10px] font-black uppercase tracking-widest text-sky-400 hover:text-sky-300 transition">Edit</a>
                            <form method="POST" action="/snippets/delete/${
                              s.id
                            }" class="m-0" onsubmit="return confirm('Delete this snippet?')">
                                ${csrfInput(req)}
                                <button type="submit" class="text-rose-500 hover:text-rose-400 text-[10px] font-black uppercase tracking-widest transition bg-transparent border-0 cursor-pointer p-0">Delete</button>
                            </form>
                        </div>
                    </div>
                `
                  })
                  .join('')}
            </div>`
            }
        </div>
    </body>
    </html>
    `)
})

app.get('/snippets/new', (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  const guilds = db
    .prepare(`SELECT guild_id, guild_name FROM guild_settings`)
    .all()
    .filter(g => {
      const guild = client.guilds.cache.get(g.guild_id)
      if (!guild) return false
      const member = guild.members.cache.get(req.user.id)
      return (
        member &&
        (member.permissions.has(PermissionFlagsBits.Administrator) ||
          hasHelperRole(member, getSettings(g.guild_id)))
      )
    })

  res.send(`
    <html>
    ${getHead('Impulse | Create Snippet')}
    <style>
        #preTitle:empty, #preDesc:empty, #preFooter:empty, #preImage:not([src]), #preThumb:not([src]) { display: none; }
        .markdown-hint { color: #5865F2; cursor: help; border-bottom: 1px dashed #5865F2; }
    </style>
    <body class="bg-[#0b0f1a] text-slate-200 p-6">
        <div class="max-w-7xl mx-auto">
            ${getNav('snippets', req)}
            
            <div class="mb-8 flex justify-between items-end">
                <div>
                    <h1 class="text-3xl font-black text-white uppercase tracking-tighter">Create <span class="text-[#FFAA00]">Snippet</span></h1>
                    <p class="text-xs text-slate-500 uppercase font-bold tracking-widest mt-1">
                        Supports <span class="markdown-hint" title="**Bold**, *Italics*, [Links](url), <@User>">Discord Markdown</span>
                    </p>
                </div>
            </div>

            <div class="grid grid-cols-1 lg:grid-cols-2 gap-12">
                <form id="snippetForm" method="POST" action="/snippets/new" class="space-y-4">
                    ${csrfInput(req)}
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div class="bg-slate-900/50 p-4 rounded-xl border border-slate-800">
                            <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-2 block">Target Server</label>
                            <select name="guild_id" required class="w-full bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs font-bold text-white focus:border-[#FFAA00] outline-none">
                                ${(() => {
                                  const activeGuildId =
                                    req.navCtx?.activeGuildId || null
                                  const hasMatch = guilds.some(
                                    g => g.guild_id === activeGuildId
                                  )
                                  return `
                                    <option value="" disabled ${
                                      hasMatch ? '' : 'selected'
                                    }>Choose server...</option>
                                    ${guilds
                                      .map(
                                        g =>
                                          `<option value="${g.guild_id}" ${
                                            g.guild_id === activeGuildId
                                              ? 'selected'
                                              : ''
                                          }>${sanitize(g.guild_name)}</option>`
                                      )
                                      .join('')}
                                  `
                                })()}
                            </select>
                        </div>
                        <div class="bg-slate-900/50 p-4 rounded-xl border border-slate-800">
                            <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-2 block">Trigger Name</label>
                            <input name="name" required placeholder="e.g. welcome" class="w-full bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs font-bold text-white focus:border-[#FFAA00] outline-none">
                        </div>
                    </div>

                    <div class="bg-slate-900/50 p-6 rounded-xl border border-slate-800 space-y-4">
                        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                                <label class="text-[9px] font-black text-slate-500 uppercase mb-1 block">Title</label>
                                <input id="inTitle" name="title" placeholder="Embed Title" class="w-full bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs text-white focus:border-[#FFAA00] outline-none">
                            </div>
                            <div>
                                <label class="text-[9px] font-black text-slate-500 uppercase mb-1 block">Title Link (URL)</label>
                                <input id="inUrl" name="url" placeholder="https://..." class="w-full bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs text-white focus:border-[#FFAA00] outline-none">
                            </div>
                        </div>
                        
                        <div>
                            <div class="flex justify-between items-end mb-2">
                                <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest">Description</label>
                                <div class="flex gap-2">
                                    <span class="text-[8px] font-bold bg-slate-800 text-amber-500 px-2 py-0.5 rounded border border-amber-500/20 cursor-help" title="Mentions the user who ran the command">{user}</span>
                                    <span class="text-[8px] font-bold bg-slate-800 text-amber-500 px-2 py-0.5 rounded border border-amber-500/20 cursor-help" title="The name of the Discord Server">{server}</span>
                                    <span class="text-[8px] font-bold bg-slate-800 text-amber-500 px-2 py-0.5 rounded border border-amber-500/20 cursor-help" title="The current channel">{channel}</span>
                                    <span class="text-[8px] font-bold bg-slate-800 text-amber-500 px-2 py-0.5 rounded border border-amber-500/20 cursor-help" title="Inserts a line break">{br}</span>
                                    <span class="text-[8px] font-bold bg-slate-800 text-amber-500 px-2 py-0.5 rounded border border-amber-500/20 cursor-help" title="Mentions the thread's original poster">{thread_author}</span>
                                    <span class="text-[8px] font-bold bg-slate-800 text-amber-500 px-2 py-0.5 rounded border border-amber-500/20 cursor-help" title="Direct link to this thread">{thread_link}</span>
                                    <span class="text-[8px] font-bold bg-slate-800 text-amber-500 px-2 py-0.5 rounded border border-amber-500/20 cursor-help" title="Current time in UTC">{current_time}</span>
                                    <span class="text-[8px] font-bold bg-slate-800 text-amber-500 px-2 py-0.5 rounded border border-amber-500/20 cursor-help" title="Total server member count">{member_count}</span>
                                </div>
                            </div>
                            <textarea id="inDesc" name="description" placeholder="Hello {user}, welcome to {server}!" class="w-full bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs text-white h-32 focus:border-[#FFAA00] outline-none resize-none"></textarea>
                            <p class="text-[9px] text-slate-500 mt-1 italic font-medium">✨ Supports Discord Markdown (**bold**, [links](url), etc)</p>
                        </div>
                    </div>

                    <div class="bg-slate-900/50 p-6 rounded-xl border border-slate-800 space-y-4">
                        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                                <label class="text-[9px] font-black text-slate-500 uppercase mb-1 block">Main Image URL</label>
                                <input id="inImage" name="image_url" placeholder="https://.../banner.png" class="w-full bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs text-white focus:border-[#FFAA00] outline-none">
                            </div>
                            <div>
                                <label class="text-[9px] font-black text-slate-500 uppercase mb-1 block">Thumbnail URL</label>
                                <input id="inThumb" name="thumbnail_url" placeholder="https://.../icon.png" class="w-full bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs text-white focus:border-[#FFAA00] outline-none">
                            </div>
                        </div>
                    </div>

                    <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div class="md:col-span-2">
                             <input id="inFooter" name="footer" placeholder="Footer text" class="w-full bg-slate-900/50 p-4 rounded-xl border border-slate-800 text-xs text-white focus:border-[#FFAA00] outline-none">
                        </div>
                        <div class="bg-slate-900/50 p-4 rounded-xl border border-slate-800 flex items-center justify-between">
                            <input id="inColor" name="color" type="color" value="#FFAA00" class="bg-transparent border-none w-8 h-8 cursor-pointer">
                            <span class="text-[10px] font-mono text-slate-500" id="hexVal">#FFAA00</span>
                        </div>
                    </div>

                    <button type="submit" class="w-full bg-[#FFAA00] text-black py-4 rounded-xl font-black uppercase text-[10px] tracking-widest hover:bg-[#FFC040] transition-all">
                        Create Snippet
                    </button>

                    <div class="flex gap-4">
                        <a href="/snippets" class="flex-1 bg-slate-800 text-slate-400 py-4 rounded-xl font-black uppercase text-[10px] tracking-widest text-center hover:bg-slate-700 transition-all border border-slate-700">
                            Cancel
                        </a>
                    </div>

                </form>

                <div class="sticky top-6">
                    <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-4 block text-center">Live Preview</label>
                    <div class="bg-[#313338] p-4 rounded-xl border border-slate-800 shadow-2xl font-['gg_sans',_sans-serif]">
                        <div class="flex items-start gap-4">
                            <img src="${
                              client.user?.displayAvatarURL() ||
                              'https://cdn.discordapp.com/embed/avatars/0.png'
                            }" class="w-10 h-10 rounded-full">
                            <div class="flex-1 overflow-hidden">
                                <div class="flex items-center gap-2 mb-1">
                                    <span class="font-medium text-white text-sm">${sanitize(
                                      client.user?.username || 'Impulse'
                                    )}</span>
                                    <span class="bg-[#5865F2] text-white text-[10px] px-1.5 py-0.5 rounded-[3px] font-bold uppercase">App</span>
                                    <span class="text-[#949ba4] text-[10px]">Today at ${new Date().toLocaleTimeString(
                                      [],
                                      { hour: '2-digit', minute: '2-digit' }
                                    )}</span>
                                </div>
                                
                                <div id="preBorder" class="bg-[#2b2d31] border-l-[4px] border-[#FFAA00] rounded-[4px] p-3 mt-1 max-w-[432px] relative">
                                    <img id="preThumb" src="" alt="" style="display:none" onerror="this.style.display='none'" class="float-right ml-3 mb-2 w-20 h-20 rounded-md object-cover">
                                    
                                    <div id="preTitle" class="text-white font-bold text-base mb-1"></div>
                                    <div id="preDesc" class="text-[#dbdee1] text-sm leading-[1.375rem] whitespace-pre-wrap"></div>
                                    
                                    <img id="preImage" src="" alt="" style="display:none" onerror="this.style.display='none'" class="mt-3 rounded-md w-full max-h-80 object-cover clear-both">
                                    
                                    <div id="preFooter" class="text-[#b5bac1] text-[10px] mt-2 font-medium clear-both"></div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <script>
            const inputs = {
                title: document.getElementById('inTitle'),
                url: document.getElementById('inUrl'),
                desc: document.getElementById('inDesc'),
                footer: document.getElementById('inFooter'),
                color: document.getElementById('inColor'),
                image: document.getElementById('inImage'),
                thumb: document.getElementById('inThumb')
            };

            const preview = {
                title: document.getElementById('preTitle'),
                desc: document.getElementById('preDesc'),
                footer: document.getElementById('preFooter'),
                border: document.getElementById('preBorder'),
                hex: document.getElementById('hexVal'),
                image: document.getElementById('preImage'),
                thumb: document.getElementById('preThumb')
            };

            const previewUser = ${JSON.stringify(req.user.username || 'User')};

            function simulateVars(text) {
                if (!text) return "";
                const safeUser = previewUser.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
                return text
                    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
                    .replace(/{user}/g, '<span class="text-[#5865F2] font-medium">@' + safeUser + '</span>')
                    .replace(/{username}/g, '<span class="text-[#5865F2] font-medium">' + safeUser + '</span>')
                    .replace(/{server}/g, '<strong>This Server</strong>')
                    .replace(/{channel}/g, '<span class="text-[#5865F2] font-medium">#this-channel</span>')
                    .replace(/{thread_author}/g, '<span class="text-[#5865F2] font-medium">@ThreadAuthor</span>')
                    .replace(/{thread_link}/g, '<a href="#" class="text-[#00a8fc] hover:underline">Thread Link</a>')
                    .replace(/{current_time}/g, '<span class="text-slate-300">12:00 PM UTC</span>')
                    .replace(/{current_date}/g, '<span class="text-slate-300">Jan 1, 2026</span>')
                    .replace(/{member_count}/g, '<span class="text-slate-300">1,234</span>')
                    .replace(/{br}/g, '<br>')
                    .replace(/\\*\\*\\*(.*?)\\*\\*\\*/g, '<strong><em>$1</em></strong>')
                    .replace(/\\*\\*(.*?)\\*\\*/g, '<strong>$1</strong>')
                    .replace(/\\*(.*?)\\*/g, '<em>$1</em>')
                    .replace(/__(.*?)__/g, '<u>$1</u>')
                    .replace(/~~(.*?)~~/g, '<s>$1</s>')
                    .replace(/\\x60([^\\x60]+)\\x60/g, '<code class="bg-black/30 px-1 rounded text-[#f47067] text-xs font-mono">$1</code>')
                    .replace(/\\[(.*?)\\]\\((.*?)\\)/g, '<a href="#" class="text-[#00a8fc] hover:underline">$1</a>');
            }

            function updatePreview() {
                const rawTitle = inputs.title ? inputs.title.value : '';
                const rawUrl = inputs.url ? inputs.url.value.trim() : '';
                if (rawUrl) {
                    preview.title.innerHTML = '<a href="#" class="text-[#00a8fc] hover:underline">' + (simulateVars(rawTitle) || 'Untitled Link') + '</a>';
                } else {
                    preview.title.innerHTML = simulateVars(rawTitle);
                }

                preview.desc.innerHTML = simulateVars(inputs.desc ? inputs.desc.value : '');
                preview.footer.innerHTML = simulateVars(inputs.footer ? inputs.footer.value : '');

                if (inputs.color && preview.border) {
                    preview.border.style.borderLeftColor = inputs.color.value;
                }
                if (inputs.color && preview.hex) {
                    preview.hex.innerText = inputs.color.value.toUpperCase();
                }

                const imgVal = inputs.image ? inputs.image.value.trim() : '';
                if (/^https?:\\/\\//i.test(imgVal)) {
                    preview.image.src = imgVal;
                    preview.image.style.display = 'block';
                } else {
                    preview.image.removeAttribute('src');
                    preview.image.style.display = 'none';
                }

                const thumbVal = inputs.thumb ? inputs.thumb.value.trim() : '';
                if (/^https?:\\/\\//i.test(thumbVal)) {
                    preview.thumb.src = thumbVal;
                    preview.thumb.style.display = 'block';
                } else {
                    preview.thumb.removeAttribute('src');
                    preview.thumb.style.display = 'none';
                }
            }

            Object.values(inputs).forEach(input => {
                if (input) input.addEventListener('input', updatePreview);
            });
            updatePreview();
        </script>
    </body>
    </html>
    `)
})

app.post('/snippets/new', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  const {
    guild_id,
    name,
    title,
    description,
    color,
    footer,
    url,
    image_url,
    thumbnail_url
  } = req.body

  try {
    // --- SECURITY VALIDATION ---
    const guild = client.guilds.cache.get(guild_id)
    if (!guild)
      return res.status(403).send('Forbidden: Bot is not in this server.')

    const member =
      guild.members.cache.get(req.user.id) ||
      (await guild.members.fetch(req.user.id)).catch(() => null)
    if (!member)
      return res.status(403).send('Forbidden: You are not in this server.')

    const isAuthorized =
      member.permissions.has(PermissionFlagsBits.Administrator) ||
      hasHelperRole(member, getSettings(guild_id))

    if (!isAuthorized) {
      return res
        .status(403)
        .send(
          getErrorPage(
            'Access Denied',
            'Clearance Level: Administrator or Command Helper required for snippet creation.'
          )
        )
    }

    // --- DUPLICATE CHECK ---
    const existing = db
      .prepare(`SELECT id FROM snippets WHERE guild_id = ? AND name = ?`)
      .get(guild_id, name.toLowerCase())
    if (existing) {
      return res.send(`<html>${getHead(
        'Error'
      )}<body class="bg-[#0b0f1a] text-white p-8">
                <h1 class="text-xl font-bold">Duplicate Trigger Name!</h1>
                <p>A snippet named "${name}" already exists for this server.</p>
                <button onclick="window.history.back()" class="mt-4 bg-white text-black px-4 py-2 rounded">Go Back</button>
            </body></html>`)
    }

    // --- DATABASE INSERT ---
    db.prepare(
      `
            INSERT INTO snippets (
                guild_id, name, title, description, color, footer, url, image_url, thumbnail_url, created_by
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `
    ).run(
      guild_id,
      name.toLowerCase(),
      title,
      description,
      color,
      footer,
      url,
      image_url,
      thumbnail_url,
      req.user.id
    )

    logAction(
      guild_id,
      'SNIPPET_CREATE',
      `Created snippet: ${name}`,
      req.user.id,
      req.user.username,
      `https://cdn.discordapp.com/avatars/${req.user.id}/${req.user.avatar}.png`,
      '/snippet',
      null,
      null
    )

    res.redirect('/snippets')
  } catch (err) {
    console.error('Critical Post Error:', err)
    res.status(500).send('Internal Server Error')
  }
})

app.get('/snippets/edit/:id', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  const snippet = db
    .prepare(`SELECT * FROM snippets WHERE id = ?`)
    .get(req.params.id)
  if (!snippet)
    return res
      .status(404)
      .send(
        getErrorPage(
          'Data Missing',
          'The requested snippet ID could not be located in the database.',
          '404'
        )
      )
  if (!(await canManageSnippet(req, snippet.guild_id)))
    return res
      .status(403)
      .send(
        getErrorPage(
          'Access Denied',
          "You don't have the required permissions to manage snippets in this server."
        )
      )

  res.send(`
    <html>
    ${getHead('Impulse | Edit Snippet')}
    <body class="bg-[#0b0f1a] text-slate-200 p-6">
        <div class="max-w-6xl mx-auto">
            ${getNav('snippets', req)}
            
            <div class="mb-8">
                <h1 class="text-3xl font-black text-white uppercase tracking-tighter text-[#FFAA00]">Edit Snippet</h1>
                <p class="text-[10px] text-slate-500 uppercase font-bold tracking-widest mt-1">Modifying trigger: /snippet name:${sanitize(
                  snippet.name
                )}</p>
            </div>

            <form id="editForm" method="POST" action="/snippets/edit/${
              snippet.id
            }" class="grid grid-cols-1 lg:grid-cols-2 gap-12">
                ${csrfInput(req)}
                <div class="space-y-6">
                    <div class="bg-slate-900/50 p-4 rounded-xl border border-slate-800">
                        <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-2 block">Trigger Name (Command)</label>
                        <input name="name" value="${sanitize(
                          snippet.name
                        )}" required class="w-full bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs font-bold text-white focus:border-[#FFAA00] outline-none">
                    </div>

                    <div class="bg-slate-900/50 p-6 rounded-xl border border-slate-800 space-y-4">
                        <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest block">Embed Content</label>
                        <input id="inTitle" name="title" value="${sanitize(
                          snippet.title || ''
                        )}" placeholder="Embed Title" class="w-full bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs text-white focus:border-[#FFAA00] outline-none">
                        <input id="inUrl" name="url" value="${sanitize(
                          snippet.url || ''
                        )}" placeholder="Title Link (URL)" class="w-full bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs text-white focus:border-[#FFAA00] outline-none">
                        <textarea id="inDesc" name="description" placeholder="Description" class="w-full bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs text-white h-48 focus:border-[#FFAA00] outline-none resize-none">${sanitize(
                          snippet.description || ''
                        )}</textarea>
                        <div class="flex items-center gap-3">
                            <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest">Embed Color</label>
                            <input id="inColor" type="color" name="color" value="${sanitize(
                              snippet.color || '#FFAA00'
                            )}" class="h-9 w-16 bg-slate-950 p-1 rounded-lg border border-slate-800 cursor-pointer">
                        </div>
                    </div>

                    <div class="bg-slate-900/50 p-6 rounded-xl border border-slate-800 space-y-4">
                        <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest block">Assets & Footer</label>
                        <input id="inFooter" name="footer" value="${sanitize(
                          snippet.footer || ''
                        )}" placeholder="Footer Text" class="w-full bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs text-white focus:border-[#FFAA00] outline-none">
                        <div class="grid grid-cols-2 gap-4">
                            <input id="inImage" name="image_url" value="${sanitize(
                              snippet.image_url || ''
                            )}" placeholder="Main Image URL" class="bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs text-white">
                            <input id="inThumb" name="thumbnail_url" value="${sanitize(
                              snippet.thumbnail_url || ''
                            )}" placeholder="Thumbnail URL" class="bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs text-white">
                        </div>
                    </div>

                    <button type="submit" class="w-full bg-[#FFAA00] text-black py-4 rounded-xl font-black uppercase text-xs tracking-widest hover:bg-[#FFC040] transition-all shadow-lg shadow-amber-500/10">Save Changes</button>
                    <a href="/snippets" class="block text-center text-slate-500 text-[10px] font-bold uppercase hover:text-white">Cancel & Exit</a>
                </div>

                <div class="sticky top-6">
                    <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-4 block text-center">Live Preview</label>
                    <div class="bg-[#313338] p-4 rounded-xl border border-slate-800 shadow-2xl font-['gg_sans',_sans-serif]">
                        <div class="flex items-start gap-4">
                            <img src="${
                              client.user?.displayAvatarURL() ||
                              'https://cdn.discordapp.com/embed/avatars/0.png'
                            }" class="w-10 h-10 rounded-full">
                            <div class="flex-1 overflow-hidden">
                                <div class="flex items-center gap-2 mb-1">
                                    <span class="font-medium text-white text-sm">${sanitize(
                                      client.user?.username || 'Impulse'
                                    )}</span>
                                    <span class="bg-[#5865F2] text-white text-[10px] px-1.5 py-0.5 rounded-[3px] font-bold uppercase">App</span>
                                    <span class="text-[#949ba4] text-[10px]">Today at ${new Date().toLocaleTimeString(
                                      [],
                                      { hour: '2-digit', minute: '2-digit' }
                                    )}</span>
                                </div>
                                
                                <div id="preBorder" class="bg-[#2b2d31] border-l-[4px] border-[#FFAA00] rounded-[4px] p-3 mt-1 max-w-[432px] relative">
                                    <img id="preThumb" src="" alt="" style="display:none" onerror="this.style.display='none'" class="float-right ml-3 mb-2 w-20 h-20 rounded-md object-cover">
                                    <div id="preTitle" class="text-white font-bold text-base mb-1"></div>
                                    <div id="preDesc" class="text-[#dbdee1] text-sm leading-[1.375rem] whitespace-pre-wrap"></div>
                                    <img id="preImage" src="" alt="" style="display:none" onerror="this.style.display='none'" class="mt-3 rounded-md w-full max-h-80 object-cover clear-both">
                                    <div id="preFooter" class="text-[#b5bac1] text-[10px] mt-2 font-medium clear-both"></div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </form>
        </div>

        <script>
    const inputs = {
        title: document.getElementById('inTitle'),
        desc: document.getElementById('inDesc'),
        footer: document.getElementById('inFooter'),
        color: document.getElementById('inColor'),
        url: document.getElementById('inUrl'),
        image: document.getElementById('inImage'),
        thumb: document.getElementById('inThumb')
    };
    const preview = {
        title: document.getElementById('preTitle'),
        desc: document.getElementById('preDesc'),
        footer: document.getElementById('preFooter'),
        border: document.getElementById('preBorder'),
        image: document.getElementById('preImage'),
        thumb: document.getElementById('preThumb')
    };

    function simulateVars(text) {
        if (!text) return "";
        return text
            .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
            .replace(/{user}/g, '<span class="text-[#5865F2] font-medium">@You</span>')
            .replace(/{username}/g, '<span class="text-[#5865F2] font-medium">you</span>')
            .replace(/{server}/g, '<strong>This Server</strong>')
            .replace(/{channel}/g, '<span class="text-[#5865F2] font-medium">#this-channel</span>')
            .replace(/{thread_author}/g, '<span class="text-[#5865F2] font-medium">@ThreadAuthor</span>')
            .replace(/{thread_link}/g, '<a href="#" class="text-[#00a8fc] hover:underline">Thread Link</a>')
            .replace(/{current_time}/g, '<span class="text-slate-300">12:00 PM UTC</span>')
            .replace(/{current_date}/g, '<span class="text-slate-300">Jan 1, 2026</span>')
            .replace(/{member_count}/g, '<span class="text-slate-300">1,234</span>')
            .replace(/{br}/g, '<br>')
            .replace(/\\*\\*\\*(.*?)\\*\\*\\*/g, '<strong><em>$1</em></strong>')
            .replace(/\\*\\*(.*?)\\*\\*/g, '<strong>$1</strong>')
            .replace(/\\*(.*?)\\*/g, '<em>$1</em>')
            .replace(/__(.*?)__/g, '<u>$1</u>')
            .replace(/~~(.*?)~~/g, '<s>$1</s>')
            .replace(/\\x60([^\\x60]+)\\x60/g, '<code class="bg-black/30 px-1 rounded text-[#f47067] text-xs font-mono">$1</code>')
            .replace(/\\[(.*?)\\]\\((.*?)\\)/g, '<a href="#" class="text-[#00a8fc] hover:underline">$1</a>');
    }

    function update() {
        const rawTitle = inputs.title ? inputs.title.value : '';
        const rawUrl = inputs.url ? inputs.url.value.trim() : '';
        if (rawUrl) {
            preview.title.innerHTML = '<a href="#" class="text-[#00a8fc] hover:underline">' + (simulateVars(rawTitle) || 'Untitled Link') + '</a>';
        } else {
            preview.title.innerHTML = simulateVars(rawTitle);
        }
        preview.desc.innerHTML = simulateVars(inputs.desc ? inputs.desc.value : '');
        preview.footer.innerHTML = simulateVars(inputs.footer ? inputs.footer.value : '');
        if (inputs.color && preview.border) {
            preview.border.style.borderLeftColor = inputs.color.value;
        }
        const imgVal = inputs.image ? inputs.image.value.trim() : '';
        if (/^https?:\\/\\//i.test(imgVal)) {
            preview.image.src = imgVal;
            preview.image.style.display = 'block';
        } else {
            preview.image.removeAttribute('src');
            preview.image.style.display = 'none';
        }
        const thumbVal = inputs.thumb ? inputs.thumb.value.trim() : '';
        if (/^https?:\\/\\//i.test(thumbVal)) {
            preview.thumb.src = thumbVal;
            preview.thumb.style.display = 'block';
        } else {
            preview.thumb.removeAttribute('src');
            preview.thumb.style.display = 'none';
        }
    }
    Object.values(inputs).forEach(i => { if (i) i.addEventListener('input', update); });
    update();
</script>
    </body>
    </html>
    `)
})

app.post('/snippets/edit/:id', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  const snippet = db
    .prepare(`SELECT * FROM snippets WHERE id = ?`)
    .get(req.params.id)
  if (!snippet) return res.redirect('/snippets')

  if (!(await canManageSnippet(req, snippet.guild_id)))
    return res
      .status(403)
      .send(
        getErrorPage(
          'Access Denied',
          'System security prevents unauthorized modification of this snippet.'
        )
      )

  const {
    name,
    title,
    description,
    footer,
    color,
    url,
    image_url,
    thumbnail_url
  } = req.body

  try {
    db.prepare(
      `
            UPDATE snippets 
            SET name = ?, title = ?, description = ?, footer = ?, color = ?, url = ?, image_url = ?, thumbnail_url = ?
            WHERE id = ?
        `
    ).run(
      name.toLowerCase(),
      title,
      description,
      footer,
      color || '#FFAA00',
      url,
      image_url,
      thumbnail_url,
      req.params.id
    )

    logAction(
      snippet.guild_id,
      'SNIPPET_UPDATE',
      `Updated snippet: ${name}`,
      req.user.id,
      req.user.username,
      `https://cdn.discordapp.com/avatars/${req.user.id}/${req.user.avatar}.png`,
      null,
      null,
      null
    )

    res.redirect('/snippets')
  } catch (err) {
    console.error(err)
    res.status(500).send('Failed to update database.')
  }
})

app.post('/snippets/delete/:id', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  const snippet = db
    .prepare(`SELECT * FROM snippets WHERE id = ?`)
    .get(req.params.id)
  if (!snippet) return res.redirect('/snippets')

  if (!(await canManageSnippet(req, snippet.guild_id))) {
    return res
      .status(403)
      .send(
        getErrorPage(
          'Access Denied',
          'Deletion sequence aborted. Required permissions not detected.'
        )
      )
  }

  db.prepare(`DELETE FROM snippets WHERE id = ?`).run(req.params.id)

  logAction(
    snippet.guild_id,
    'SNIPPET_DELETE',
    `Deleted snippet: ${snippet.name}`,
    req.user.id,
    req.user.username,
    `https://cdn.discordapp.com/avatars/${req.user.id}/${req.user.avatar}.png`,
    null,
    null
  )

  res.redirect('/snippets')
})

app.post('/snippets/toggle/:id', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')
  const snippet = db
    .prepare(`SELECT * FROM snippets WHERE id = ?`)
    .get(req.params.id)
  if (!snippet || !(await canManageSnippet(req, snippet.guild_id)))
    return res.redirect('/snippets')

  db.prepare(
    `
        UPDATE snippets SET enabled = NOT enabled WHERE id = ?
    `
  ).run(snippet.id)

  res.redirect('/snippets')
})

app.get('/fun', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  const managedGuilds = await getManagedGuilds(req.user.id)
  if (managedGuilds.length === 0)
    return res.send(getErrorPage('No Access', 'Admin/Helper role required.'))

  const selectedGuildId =
    req.query.guild && managedGuilds.includes(req.query.guild)
      ? req.query.guild
      : req.navCtx?.activeGuildId || managedGuilds[0]
  const settings = getSettings(selectedGuildId)
  const triggers = db
    .prepare('SELECT * FROM reaction_triggers WHERE guild_id = ?')
    .all(selectedGuildId)
  const funEnabled = settings?.fun_features_enabled !== 0

  const selectedGuildObj = client.guilds.cache.get(selectedGuildId)
  const selectedGuildName = selectedGuildObj
    ? selectedGuildObj.name
    : selectedGuildId

  res.send(`
        <html>
        ${getHead('Impulse | Fun Features')}
        <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-6">
            <div class="max-w-6xl mx-auto">
                ${getNav('fun', req)}
                
                <div class="flex flex-wrap items-center justify-between gap-4 mb-8">
                    <div>
                        <h1 class="text-3xl font-black text-white uppercase tracking-tighter">Fun <span class="text-[#FFAA00]">Features</span></h1>
                        <p class="text-xs text-slate-500 uppercase font-bold tracking-widest">Reaction Triggers & Auto-Replies</p>
                    </div>
                    <div class="flex items-center gap-3 flex-wrap">
                        <span class="text-[10px] font-black uppercase tracking-widest bg-slate-900/70 border border-slate-800 px-3.5 py-2 rounded-xl text-slate-400">
                            Server: <span class="text-[#FFAA00]">${sanitize(
                              selectedGuildName
                            )}</span>
                        </span>
                        <form method="POST" action="/fun/toggle?guild=${selectedGuildId}" class="m-0">
                            ${csrfInput(req)}
                            <button type="submit" class="flex items-center gap-3 bg-slate-900/50 px-4 py-2 rounded-2xl border border-slate-800 cursor-pointer hover:border-[#FFAA00]/30 transition">
                                <span class="text-[10px] font-black uppercase tracking-widest ${
                                  funEnabled ? 'text-emerald-400' : 'text-rose-500'
                                }">
                                    ${
                                      funEnabled
                                        ? '● System Active'
                                        : '○ System Offline'
                                    }
                                </span>
                            </button>
                        </form>
                    </div>
                </div>

                ${
                  triggers.length === 0
                    ? `
                <div class="text-center py-20">
                    <p class="text-slate-600 text-sm font-bold uppercase tracking-widest mb-2">No Active Triggers</p>
                    <p class="text-slate-700 text-xs">Use <code class="bg-slate-800 px-2 py-0.5 rounded text-[#FFAA00]">/reactmessage</code> in Discord to create one.</p>
                </div>`
                    : `
                <div class="grid gap-4">
                    ${triggers
                      .map(t => {
                        const isCustomEmojiId = /^\d{17,20}$/.test(
                          t.reaction_id
                        )
                        const emojiDisplay = isCustomEmojiId
                          ? `<img src="https://cdn.discordapp.com/emojis/${t.reaction_id}.webp?size=48" alt="${sanitize(t.reaction_id)}" class="w-7 h-7 object-contain">`
                          : sanitize(t.reaction_id)
                        const targetName = sanitize(
                          resolveUserName(t.target_user_id)
                        )
                        return `
                        <div class="bg-slate-900/40 p-5 rounded-xl border border-slate-800 flex items-center justify-between">
                            <div class="flex items-center gap-4">
                                <div class="w-12 h-12 bg-[#FFAA00]/10 rounded-xl flex items-center justify-center text-2xl border border-[#FFAA00]/20">
                                    ${emojiDisplay}
                                </div>
                                <div>
                                    <p class="text-white font-bold text-sm">Target: <span class="text-[#FFAA00] mono">@${targetName}</span></p>
                                    <p class="text-[10px] text-slate-400 uppercase font-bold mt-0.5">Threshold: ${
                                      t.trigger_count
                                    } reaction${t.trigger_count === 1 ? '' : 's'}</p>
                                    <p class="text-xs text-slate-500 mt-1">Reply: <span class="text-slate-300 italic">"${sanitize(
                                      t.response_text
                                    )}"</span></p>
                                </div>
                            </div>
                            <div class="flex items-center gap-4">
                                <form method="POST" action="/fun/toggle-trigger/${
                                  t.id
                                }?guild=${selectedGuildId}" class="m-0">
                                    ${csrfInput(req)}
                                    <button type="submit" class="text-[9px] px-2.5 py-1 rounded border font-black uppercase cursor-pointer transition ${
                                      t.enabled
                                        ? 'text-emerald-400 border-emerald-500/20 bg-emerald-500/10 hover:bg-emerald-500/20'
                                        : 'text-rose-400 border-rose-500/20 bg-rose-500/10 hover:bg-rose-500/20'
                                    }">${t.enabled ? 'Enabled' : 'Disabled'}</button>
                                </form>
                                <form method="POST" action="/fun/delete/${
                                  t.id
                                }?guild=${selectedGuildId}" onsubmit="return confirm('Delete this trigger?')" class="m-0">
                                    ${csrfInput(req)}
                                    <button type="submit" class="text-rose-500 hover:text-rose-400 text-[10px] font-black uppercase tracking-widest transition bg-transparent border-0 cursor-pointer p-0">Delete</button>
                                </form>
                            </div>
                        </div>
                    `
                      })
                      .join('')}
                </div>`
                }
            </div>
        </body>
        </html>
    `)
})

app.post('/fun/toggle', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')
  const guildId = req.query.guild
  if (!guildId) return res.redirect('/fun')
  const managedGuilds = await getManagedGuilds(req.user.id)
  if (!managedGuilds.includes(guildId))
    return res.status(403).send(getErrorPage('Access Denied', 'Unauthorized.'))
  db.prepare(
    'UPDATE guild_settings SET fun_features_enabled = CASE WHEN fun_features_enabled = 1 THEN 0 ELSE 1 END WHERE guild_id = ?'
  ).run(guildId)
  res.redirect(`/fun?guild=${guildId}`)
})

app.post('/fun/toggle-trigger/:id', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  const trigger = db
    .prepare('SELECT * FROM reaction_triggers WHERE id = ?')
    .get(req.params.id)
  if (!trigger) return res.redirect('/fun')

  const managedGuilds = await getManagedGuilds(req.user.id)
  if (!managedGuilds.includes(trigger.guild_id)) {
    return res
      .status(403)
      .send(
        getErrorPage(
          'Access Denied',
          "You don't have permission to modify this trigger."
        )
      )
  }

  db.prepare(
    'UPDATE reaction_triggers SET enabled = CASE WHEN enabled = 1 THEN 0 ELSE 1 END WHERE id = ?'
  ).run(req.params.id)

  const redirectGuild = req.query.guild || trigger.guild_id
  res.redirect(`/fun?guild=${redirectGuild}`)
})

app.post('/fun/delete/:id', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  const trigger = db
    .prepare('SELECT * FROM reaction_triggers WHERE id = ?')
    .get(req.params.id)
  if (!trigger) return res.redirect('/fun')

  const managedGuilds = await getManagedGuilds(req.user.id)
  if (!managedGuilds.includes(trigger.guild_id)) {
    return res
      .status(403)
      .send(
        getErrorPage(
          'Access Denied',
          "You don't have permission to delete this trigger."
        )
      )
  }

  db.prepare('DELETE FROM reaction_triggers WHERE id = ?').run(req.params.id)
  db.prepare('DELETE FROM triggered_messages WHERE trigger_id = ?').run(
    req.params.id
  )

  const redirectGuild = req.query.guild || trigger.guild_id
  res.redirect(`/fun?guild=${redirectGuild}`)
})

// ============================================================
// ADMIN PANEL ROUTES
// ============================================================

app.get('/admin/login', (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')
  if (req.user.id !== process.env.ADMIN_DISCORD_ID) {
    return res
      .status(403)
      .send(getErrorPage('Access Denied', 'Restricted area.', '403'))
  }

  const error = req.query.error
  res.send(`
        <html>
        ${getHead('Impulse | Admin Access')}
        <body class="bg-[#0b0f1a] text-white flex items-center justify-center min-h-screen p-6">
            <div class="max-w-sm w-full">
                <div class="text-center mb-8">
                    <div class="inline-flex w-16 h-16 rounded-2xl bg-red-500/20 border border-red-500/40 items-center justify-center mb-4">
                        <svg class="w-8 h-8 text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
                        </svg>
                    </div>
                    <h1 class="text-2xl font-black uppercase tracking-tight">Admin <span class="text-red-400">Verification</span></h1>
                    <p class="text-slate-500 text-[10px] uppercase tracking-widest mt-2">Enter your admin passphrase to continue</p>
                </div>

                <div class="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-2xl">
                    ${
                      error
                        ? `<div class="bg-red-500/10 border border-red-500/20 text-red-400 text-xs font-bold px-4 py-3 rounded-xl mb-4 uppercase tracking-widest">❌ ${sanitize(error)}</div>`
                        : ''
                    }
                    <form method="POST" action="/admin/login" class="space-y-4">
                        ${csrfInput(req)}
                        <div>
                            <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-2 block">Passphrase</label>
                            <input type="password" name="secret" autofocus
                                class="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-sm text-white focus:border-red-500 outline-none font-mono"
                                placeholder="••••••••••••">
                        </div>
                        <button type="submit" class="w-full bg-red-500 hover:bg-red-400 text-white py-3 rounded-xl font-black text-xs uppercase tracking-widest transition-all shadow-lg shadow-red-500/20">
                            Authenticate
                        </button>
                    </form>
                    <p class="text-[9px] text-center text-slate-600 mt-4 uppercase tracking-widest">This session expires after 2 hours of inactivity</p>
                </div>
            </div>
        </body>
        </html>
    `)
})

app.post('/admin/login', (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')
  if (req.user.id !== process.env.ADMIN_DISCORD_ID)
    return res.status(403).send('Forbidden')

  if (req.body.secret !== process.env.ADMIN_SECRET) {
    return res.redirect('/admin/login?error=Invalid+passphrase')
  }

  const token = require('crypto').randomBytes(32).toString('hex')
  adminSessions.set(token, {
    userId: req.user.id,
    expires: Date.now() + 2 * 60 * 60 * 1000
  })

  res.cookie('admin_token', token, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    maxAge: 2 * 60 * 60 * 1000
  })

  res.redirect('/admin')
})

app.get('/admin/logout', (req, res) => {
  const token = req.cookies?.admin_token
  if (token) adminSessions.delete(token)
  res.clearCookie('admin_token')
  res.redirect('/')
})

// ADMIN OVERVIEW
app.get('/admin', requireAdmin, (req, res) => {
  const stats = {
    guilds: client.guilds.cache.size,
    users: client.users.cache.size,
    totalLogs: db.prepare('SELECT COUNT(*) as c FROM audit_logs').get().c,
    totalSnippets: db.prepare('SELECT COUNT(*) as c FROM snippets').get().c,
    totalThreads: db.prepare('SELECT COUNT(*) as c FROM thread_tracking').get()
      .c,
    pendingLocks: db.prepare('SELECT COUNT(*) as c FROM pending_locks').get().c,
    blockedUsers: db.prepare('SELECT COUNT(*) as c FROM blocked_users').get().c,
    bannedUsers: db.prepare('SELECT COUNT(*) as c FROM banned_users').get().c,
    suspendedUsers: db
      .prepare('SELECT COUNT(*) as c FROM suspended_users WHERE expires_at > ?')
      .get(Date.now()).c,
    recentErrors: db
      .prepare(
        "SELECT COUNT(*) as c FROM audit_logs WHERE action = 'ERROR' AND timestamp > datetime('now', '-24 hours')"
      )
      .get().c
  }

  const recentLogs = db
    .prepare('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 20')
    .all()
  const allGuilds = db.prepare('SELECT * FROM guild_settings').all()

  res.send(`
        <html>
        ${getHead('Impulse | Admin Control Panel')}
        <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-6 md:p-8">
        <div class="max-w-7xl mx-auto">
            ${getAdminNav('overview')}

            <div class="mb-8">
                <h1 class="text-3xl font-black text-white uppercase tracking-tighter">Global <span class="text-red-400">Overview</span></h1>
                <p class="text-xs text-slate-500 uppercase font-bold tracking-widest">Full system visibility • Root access</p>
            </div>

            <!-- Stats Grid -->
            <div class="grid grid-cols-2 md:grid-cols-5 gap-4 mb-8">
                ${[
                  { label: 'Servers', value: stats.guilds, color: 'amber' },
                  { label: 'Cached Users', value: stats.users, color: 'blue' },
                  {
                    label: 'Total Logs',
                    value: stats.totalLogs,
                    color: 'slate'
                  },
                  {
                    label: 'Active Threads',
                    value: stats.totalThreads,
                    color: 'emerald'
                  },
                  {
                    label: 'Pending Locks',
                    value: stats.pendingLocks,
                    color: 'orange'
                  },
                  {
                    label: 'Blocked Users',
                    value: stats.blockedUsers,
                    color: 'red'
                  },
                  {
                    label: 'Banned Users',
                    value: stats.bannedUsers,
                    color: 'red'
                  },
                  {
                    label: 'Suspended',
                    value: stats.suspendedUsers,
                    color: 'yellow'
                  },
                  {
                    label: 'Snippets',
                    value: stats.totalSnippets,
                    color: 'purple'
                  },
                  {
                    label: 'Errors (24h)',
                    value: stats.recentErrors,
                    color: stats.recentErrors > 0 ? 'red' : 'slate'
                  }
                ]
                  .map(
                    s => `
                    <div class="bg-slate-900/40 border border-slate-800 rounded-xl p-4">
                        <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">${s.label}</p>
                        <p class="text-2xl font-black text-white">${s.value}</p>
                    </div>
                `
                  )
                  .join('')}
            </div>

            <!-- Per-server breakdown -->
            <div class="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden mb-8">
                <div class="p-5 border-b border-slate-800">
                    <h2 class="text-sm font-black text-white uppercase tracking-tight">All Configured Servers</h2>
                </div>
                <div class="overflow-x-auto">
                    <table class="w-full text-left">
                        <thead class="bg-slate-900/60 border-b border-slate-800">
                            <tr>
                                ${[
                                  'Server',
                                  'Guild ID',
                                  'Forum',
                                  'Snippets',
                                  'Threads Tracked',
                                  'Pending Locks',
                                  'Blocked Users'
                                ]
                                  .map(
                                    h =>
                                      `<th class="p-4 text-[9px] font-black uppercase text-slate-500 tracking-widest">${h}</th>`
                                  )
                                  .join('')}
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-800/40">
                            ${allGuilds
                              .map(g => {
                                const guild = client.guilds.cache.get(
                                  g.guild_id
                                )
                                const snippets = db
                                  .prepare(
                                    'SELECT COUNT(*) as c FROM snippets WHERE guild_id = ?'
                                  )
                                  .get(g.guild_id).c
                                const threads = db
                                  .prepare(
                                    'SELECT COUNT(*) as c FROM thread_tracking WHERE guild_id = ?'
                                  )
                                  .get(g.guild_id).c
                                const locks = db
                                  .prepare(
                                    'SELECT COUNT(*) as c FROM pending_locks WHERE guild_id = ?'
                                  )
                                  .get(g.guild_id).c
                                const blocked = db
                                  .prepare(
                                    'SELECT COUNT(*) as c FROM blocked_users WHERE guild_id = ?'
                                  )
                                  .get(g.guild_id).c
                                return `
                                <tr class="hover:bg-white/5 transition">
                                    <td class="p-4 text-sm font-bold text-white">${sanitize(
                                      g.guild_name
                                    )}</td>
                                    <td class="p-4 text-[10px] mono text-slate-500">${
                                      g.guild_id
                                    }</td>
                                    <td class="p-4 text-[10px] mono text-slate-500">${
                                      g.forum_id
                                    }</td>
                                    <td class="p-4 text-sm text-slate-300">${snippets}</td>
                                    <td class="p-4 text-sm text-slate-300">${threads}</td>
                                    <td class="p-4 text-sm ${
                                      locks > 0
                                        ? 'text-emerald-400'
                                        : 'text-slate-500'
                                    }">${locks}</td>
                                    <td class="p-4 text-sm ${
                                      blocked > 0
                                        ? 'text-red-400'
                                        : 'text-slate-500'
                                    }">${blocked}</td>
                                </tr>`
                              })
                              .join('')}
                        </tbody>
                    </table>
                </div>
            </div>

            <!-- Recent logs -->
            <div class="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
                <div class="p-5 border-b border-slate-800 flex justify-between items-center">
                    <h2 class="text-sm font-black text-white uppercase tracking-tight">Recent Activity (Global)</h2>
                    <a href="/admin/errors" class="text-red-400 text-[9px] font-black uppercase tracking-widest hover:underline">Errors Only →</a>
                </div>
                <div class="divide-y divide-slate-800/40">
                    ${recentLogs
                      .map(
                        l => `
                        <div class="p-4 hover:bg-white/5 transition flex items-center gap-4">
                            <span class="px-2 py-0.5 rounded text-[8px] font-black ${getActionColor(
                              l.action
                            )} border shrink-0">${l.action}</span>
                            <p class="text-xs text-slate-400 flex-1 truncate">${sanitize(
                              l.details
                            )}</p>
                            <span class="text-[9px] text-slate-600 mono shrink-0">${new Date(
                              l.timestamp
                            ).toLocaleString()}</span>
                        </div>
                    `
                      )
                      .join('')}
                </div>
            </div>
        </div>
        </body></html>
    `)
})

// ADMIN USERS PAGE
app.get('/admin/users', requireAdmin, (req, res) => {
  const blockedUsers = db
    .prepare(
      'SELECT bu.*, gs.guild_name FROM blocked_users bu LEFT JOIN guild_settings gs ON bu.guild_id = gs.guild_id ORDER BY bu.blocked_at DESC'
    )
    .all()
  const bannedUsers = db
    .prepare('SELECT * FROM banned_users ORDER BY banned_at DESC')
    .all()
  const suspendedUsers = db
    .prepare(
      'SELECT su.*, gs.guild_name FROM suspended_users su LEFT JOIN guild_settings gs ON su.guild_id = gs.guild_id WHERE su.expires_at > ? ORDER BY su.suspended_at DESC'
    )
    .all(Date.now())

  res.send(`
        <html>
        ${getHead('Impulse Admin | Users')}
        <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-6 md:p-8">
        <div class="max-w-7xl mx-auto">
            ${getAdminNav('users')}

            <div class="mb-8">
                <h1 class="text-3xl font-black text-white uppercase tracking-tighter">User <span class="text-red-400">Management</span></h1>
                <p class="text-xs text-slate-500 uppercase font-bold tracking-widest">Global view of all restricted users</p>
            </div>

            <!-- Banned Users -->
            <div class="bg-slate-900/40 border border-red-900/30 rounded-2xl overflow-hidden mb-6">
                <div class="p-5 border-b border-red-900/30 bg-red-900/10">
                    <h2 class="text-sm font-black text-red-400 uppercase tracking-tight">🔨 Globally Banned (${
                      bannedUsers.length
                    })</h2>
                </div>
                ${
                  bannedUsers.length === 0
                    ? '<p class="text-center text-slate-600 py-8 text-xs italic">No globally banned users</p>'
                    : `
                <div class="divide-y divide-slate-800/40">
                    ${bannedUsers
                      .map(u => {
                        const name = resolveUserName(u.user_id)
                        const avatar = resolveUserAvatar(u.user_id)
                        const bannedByName = resolveUserName(u.banned_by)
                        return `
                        <div class="p-4 flex items-center justify-between hover:bg-white/5 transition">
                            <div class="flex items-center gap-3">
                                <img src="${avatar}" class="w-8 h-8 rounded-full border border-red-900/40">
                                <div>
                                    <p class="text-sm font-bold text-white">${sanitize(
                                      name
                                    )} <span class="text-slate-600 text-[9px] mono">…${u.user_id.slice(
                          -5
                        )}</span></p>
                                    <p class="text-[10px] text-slate-500">${sanitize(
                                      u.reason || 'No reason given'
                                    )} • Banned by ${sanitize(bannedByName)}</p>
                                </div>
                            </div>
                            <div class="flex items-center gap-3">
                                <span class="text-[9px] text-slate-600 mono">${new Date(
                                  u.banned_at
                                ).toLocaleDateString()}</span>
                                <form method="POST" action="/admin/globalunban/${
                                  u.user_id
                                }" onsubmit="return confirm('Remove ${sanitize(
                          name
                        )} from global blacklist?')" class="inline m-0">
                                    ${csrfInput(req)}
                                    <button type="submit" class="text-[9px] font-black uppercase text-emerald-400 hover:text-emerald-300 transition bg-transparent border-0 cursor-pointer p-0">Unban</button>
                                </form>
                            </div>
                        </div>`
                      })
                      .join('')}
                </div>`
                }
            </div>

            <!-- Blocked Users -->
            <div class="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden mb-6">
                <div class="p-5 border-b border-slate-800">
                    <h2 class="text-sm font-black text-orange-400 uppercase tracking-tight">🚫 Server Blocked (${
                      blockedUsers.length
                    })</h2>
                </div>
                ${
                  blockedUsers.length === 0
                    ? '<p class="text-center text-slate-600 py-8 text-xs italic">No blocked users</p>'
                    : `
                <div class="divide-y divide-slate-800/40">
                    ${blockedUsers
                      .map(u => {
                        const name = sanitize(u.user_name || 'Unknown User')
                        const avatar =
                          u.user_avatar ||
                          'https://cdn.discordapp.com/embed/avatars/0.png'
                        const maskedId = u.user_id
                          ? '...' + u.user_id.slice(-5)
                          : 'Unknown'
                        const date = new Date(u.blocked_at).toLocaleDateString()

                        return (
                          '<div class="p-4 flex items-center justify-between hover:bg-white/5 transition">' +
                          '<div class="flex items-center gap-3">' +
                          '<img src="' +
                          avatar +
                          '" class="w-8 h-8 rounded-full border border-slate-700 shadow-sm" onerror="this.src=\'https://cdn.discordapp.com/embed/avatars/0.png\'">' +
                          '<div>' +
                          '<p class="text-sm font-bold text-white">' +
                          name +
                          ' <span class="text-slate-600 text-[9px] font-mono bg-black/20 px-1 rounded">' +
                          maskedId +
                          '</span></p>' +
                          '<p class="text-[10px] text-slate-500">' +
                          sanitize(u.guild_name || 'Unknown server') +
                          ' • ' +
                          sanitize(u.reason || 'No reason') +
                          '</p>' +
                          '</div>' +
                          '</div>' +
                          '<div class="flex items-center gap-3">' +
                          '<span class="text-[9px] text-slate-600 font-mono">' +
                          date +
                          '</span>' +
                          '<form method="POST" action="/admin/unblock/' +
                          u.guild_id +
                          '/' +
                          u.user_id +
                          '" onsubmit="return confirm(\'Unblock this user?\')" class="inline m-0">' +
                          csrfInput(req) +
                          '<button type="submit" class="text-[9px] font-black uppercase text-emerald-400 hover:text-emerald-300 transition px-2 py-1 bg-emerald-400/10 rounded border-0 cursor-pointer">Unblock</button></form>' +
                          '</div>' +
                          '</div>'
                        )
                      })
                      .join('')}
                </div>`
                }
            </div>

            <!-- Suspended Users -->
            <div class="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
                <div class="p-5 border-b border-slate-800">
                    <h2 class="text-sm font-black text-yellow-400 uppercase tracking-tight">⏸ Auto-Suspended (${
                      suspendedUsers.length
                    })</h2>
                </div>
                ${
                  suspendedUsers.length === 0
                    ? '<p class="text-center text-slate-600 py-8 text-xs italic">No active suspensions</p>'
                    : `
                <div class="divide-y divide-slate-800/40">
                    ${suspendedUsers
                      .map(
                        u => `
                        <div class="p-4 flex items-center justify-between hover:bg-white/5 transition">
                            <div>
                                <p class="text-sm font-bold text-white">${sanitize(
                                  resolveUserName(u.user_id)
                                )} <span class="text-slate-600 text-[9px] mono">…${u.user_id.slice(
                          -5
                        )}</span></p>
                                <p class="text-[10px] text-slate-500">${sanitize(
                                  u.guild_name || 'Unknown server'
                                )} • ${sanitize(u.reason)}</p>
                            </div>
                            <div class="flex items-center gap-3">
                                <span class="text-[9px] text-yellow-500 font-bold">Expires <span data-expire="${
                                  u.expires_at
                                }">...</span></span>
                                <form method="POST" action="/admin/unsuspend/${u.guild_id}/${
                          u.user_id
                        }" onsubmit="return confirm('Lift this suspension?')" class="inline m-0">
                                    ${csrfInput(req)}
                                    <button type="submit" class="text-[9px] font-black uppercase text-emerald-400 hover:text-emerald-300 transition bg-transparent border-0 cursor-pointer p-0">Lift</button>
                                </form>
                            </div>
                        </div>
                    `
                      )
                      .join('')}
                </div>`
                }
            </div>
        </div>
        <script>
            document.querySelectorAll('[data-expire]').forEach(el => {
                const diff = parseInt(el.getAttribute('data-expire')) - Date.now();
                const m = Math.floor(diff / 60000);
                el.innerText = m + 'm';
            });
        </script>
        </body></html>
    `)
})

// ADMIN ERRORS PAGE
app.get('/admin/errors', requireAdmin, (req, res) => {
  const errors = db
    .prepare(
      "SELECT * FROM audit_logs WHERE action IN ('ERROR', 'AUTO_SUSPEND', 'AUTO_CLOSE') ORDER BY timestamp DESC LIMIT 100"
    )
    .all()

  res.send(`
        <html>
        ${getHead('Impulse Admin | Errors')}
        <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-6 md:p-8">
        <div class="max-w-7xl mx-auto">
            ${getAdminNav('errors')}
            <div class="mb-8">
                <h1 class="text-3xl font-black text-white uppercase tracking-tighter">Error <span class="text-red-400">Monitor</span></h1>
                <p class="text-xs text-slate-500 uppercase font-bold tracking-widest">Auto-suspensions, errors, and automated actions</p>
            </div>

            <div class="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
                ${
                  errors.length === 0
                    ? '<p class="text-center text-slate-600 py-16 text-sm italic">No errors or automated events logged. All clear!</p>'
                    : `
                <div class="divide-y divide-slate-800/40">
                    ${errors
                      .map(
                        e => `
                        <div class="p-4 hover:bg-white/5 transition flex items-start gap-4">
                            <span class="px-2 py-0.5 rounded text-[8px] font-black ${getActionColor(
                              e.action
                            )} border shrink-0 mt-0.5">${e.action}</span>
                            <div class="flex-1 min-w-0">
                                <p class="text-xs text-slate-300 font-medium">${sanitize(
                                  e.details
                                )}</p>
                                ${
                                  e.user_name
                                    ? `<p class="text-[10px] text-slate-600 mt-0.5">User: ${sanitize(e.user_name)} (${sanitize(e.user_id)})</p>`
                                    : ''
                                }
                            </div>
                            <span class="text-[9px] text-slate-600 mono shrink-0">${new Date(
                              e.timestamp
                            ).toLocaleString()}</span>
                        </div>
                    `
                      )
                      .join('')}
                </div>`
                }
            </div>
        </div>
        </body></html>
    `)
})

// ADMIN DATABASE PAGE
app.get('/admin/database', requireAdmin, (req, res) => {
  const tables = [
    'guild_settings',
    'thread_tracking',
    'pending_locks',
    'audit_logs',
    'snippets',
    'thread_links',
    'reaction_triggers',
    'blocked_users',
    'banned_users',
    'suspended_users',
    'command_cooldowns'
  ]
  const tableCounts = tables.map(t => ({
    name: t,
    count: db.prepare(`SELECT COUNT(*) as c FROM ${t}`).get().c
  }))
  const dbSize = (() => {
    try {
      return require('fs').statSync('database.db').size
    } catch (e) {
      return 0
    }
  })()

  res.send(`
        <html>
        ${getHead('Impulse Admin | Database')}
        <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-6 md:p-8">
        <div class="max-w-7xl mx-auto">
            ${getAdminNav('database')}
            <div class="mb-8">
                <h1 class="text-3xl font-black text-white uppercase tracking-tighter">Database <span class="text-red-400">Inspector</span></h1>
                <p class="text-xs text-slate-500 uppercase font-bold tracking-widest">Table row counts • DB size • Health check</p>
            </div>

            <div class="bg-slate-900/40 border border-slate-800 rounded-xl p-5 mb-6 flex items-center justify-between">
                <div>
                    <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Database File Size</p>
                    <p class="text-2xl font-black text-white">${(
                      dbSize / 1024
                    ).toFixed(
                      1
                    )} <span class="text-sm text-slate-500">KB</span></p>
                </div>
                <div>
                    <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Total Tables</p>
                    <p class="text-2xl font-black text-white">${
                      tables.length
                    }</p>
                </div>
                <div>
                    <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Total Rows</p>
                    <p class="text-2xl font-black text-white">${tableCounts
                      .reduce((a, t) => a + t.count, 0)
                      .toLocaleString()}</p>
                </div>
                <form method="POST" action="/admin/database/vacuum" onsubmit="return confirm('Run VACUUM? This will optimize the database.')" class="m-0">
                    ${csrfInput(req)}
                    <button type="submit" class="bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white px-5 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition cursor-pointer">
                        Run VACUUM
                    </button>
                </form>
            </div>

            <div class="grid grid-cols-2 md:grid-cols-3 gap-4">
                ${tableCounts
                  .map(
                    t => `
                    <div class="bg-slate-900/40 border border-slate-800 rounded-xl p-5">
                        <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-2 mono">${
                          t.name
                        }</p>
                        <p class="text-3xl font-black text-white">${t.count.toLocaleString()}</p>
                        <p class="text-[9px] text-slate-600 uppercase font-bold mt-1">rows</p>
                    </div>
                `
                  )
                  .join('')}
            </div>
        </div>
        </body></html>
    `)
})

app.post('/admin/database/vacuum', requireAdmin, (req, res) => {
  db.prepare('VACUUM').run()
  res.redirect('/admin/database')
})

// ADMIN SYSTEM PAGE
app.get('/admin/system', requireAdmin, (req, res) => {
  const memUsage = process.memoryUsage()
  const uptimeSeconds = process.uptime()
  const d = Math.floor(uptimeSeconds / 86400)
  const h = Math.floor((uptimeSeconds % 86400) / 3600)
  const m = Math.floor((uptimeSeconds % 3600) / 60)
  const s = Math.floor(uptimeSeconds % 60)
  const uptimeStr = `${d}d ${h}h ${m}m ${s}s`

  res.send(`
        <html>
        ${getHead('Impulse Admin | System')}
        <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-6 md:p-8">
        <div class="max-w-7xl mx-auto">
            ${getAdminNav('system')}
            <div class="mb-8">
                <h1 class="text-3xl font-black text-white uppercase tracking-tighter">System <span class="text-red-400">Monitor</span></h1>
                <p class="text-xs text-slate-500 uppercase font-bold tracking-widest">Process health • Memory • Runtime info</p>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
                    <h3 class="text-[10px] font-black text-slate-500 uppercase tracking-widest">Process Info</h3>
                    ${[
                      ['Uptime', uptimeStr],
                      ['Node.js Version', process.version],
                      ['Platform', process.platform],
                      ['PID', process.pid],
                      [
                        'Discord.js',
                        require('./node_modules/discord.js/package.json')
                          .version
                      ]
                    ]
                      .map(
                        ([k, v]) => `
                        <div class="flex justify-between items-center py-2 border-b border-slate-800/50">
                            <span class="text-[10px] font-black text-slate-500 uppercase tracking-widest">${k}</span>
                            <span class="text-xs font-bold text-white mono">${v}</span>
                        </div>
                    `
                      )
                      .join('')}
                </div>

                <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
                    <h3 class="text-[10px] font-black text-slate-500 uppercase tracking-widest">Memory Usage</h3>
                    ${[
                      [
                        'Heap Used',
                        (memUsage.heapUsed / 1024 / 1024).toFixed(2) + ' MB'
                      ],
                      [
                        'Heap Total',
                        (memUsage.heapTotal / 1024 / 1024).toFixed(2) + ' MB'
                      ],
                      ['RSS', (memUsage.rss / 1024 / 1024).toFixed(2) + ' MB'],
                      [
                        'External',
                        (memUsage.external / 1024 / 1024).toFixed(2) + ' MB'
                      ]
                    ]
                      .map(
                        ([k, v]) => `
                        <div class="flex justify-between items-center py-2 border-b border-slate-800/50">
                            <span class="text-[10px] font-black text-slate-500 uppercase tracking-widest">${k}</span>
                            <span class="text-xs font-bold text-[#FFAA00] mono">${v}</span>
                        </div>
                    `
                      )
                      .join('')}

                    <div class="pt-2">
                        <p class="text-[9px] text-slate-600 uppercase font-bold tracking-widest mb-2">Heap Usage</p>
                        <div class="w-full bg-slate-800 rounded-full h-2">
                            <div class="bg-[#FFAA00] h-2 rounded-full transition-all" style="width: ${Math.min(
                              100,
                              (memUsage.heapUsed / memUsage.heapTotal) * 100
                            ).toFixed(1)}%"></div>
                        </div>
                        <p class="text-[9px] text-slate-600 mt-1">${(
                          (memUsage.heapUsed / memUsage.heapTotal) *
                          100
                        ).toFixed(1)}% used</p>
                    </div>
                </div>

                <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 md:col-span-2">
                    <h3 class="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-4">Discord Client</h3>
                    <div class="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
                        ${[
                          ['Ping', client.ws.ping + 'ms'],
                          ['Guilds', client.guilds.cache.size],
                          ['Cached Users', client.users.cache.size],
                          ['Cached Channels', client.channels.cache.size]
                        ]
                          .map(
                            ([k, v]) => `
                            <div class="bg-slate-800/50 rounded-xl p-4">
                                <p class="text-2xl font-black text-white">${v}</p>
                                <p class="text-[9px] text-slate-500 uppercase font-bold tracking-wider mt-1">${k}</p>
                            </div>
                        `
                          )
                          .join('')}
                    </div>
                </div>
            </div>
        </div>
        </body></html>
    `)
})

// ADMIN action routes
app.post('/admin/globalunban/:userId', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM banned_users WHERE user_id = ?').run(
    req.params.userId
  )
  res.redirect('/admin/users')
})

app.post('/admin/unblock/:guildId/:userId', requireAdmin, (req, res) => {
  db.prepare(
    'DELETE FROM blocked_users WHERE guild_id = ? AND user_id = ?'
  ).run(req.params.guildId, req.params.userId)
  res.redirect('/admin/users')
})

app.post('/admin/unsuspend/:guildId/:userId', requireAdmin, (req, res) => {
  db.prepare(
    'DELETE FROM suspended_users WHERE guild_id = ? AND user_id = ?'
  ).run(req.params.guildId, req.params.userId)
  res.redirect('/admin/users')
})

app.get('/metrics/leaderboard', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  const managedGuildIds = await getManagedGuilds(req.user.id)
  if (managedGuildIds.length === 0) return res.redirect('/metrics')

  const selectedGuildId =
    req.query.guild && managedGuildIds.includes(req.query.guild)
      ? req.query.guild
      : req.navCtx?.activeGuildId || managedGuildIds[0]
  const selectedGuildObj = client.guilds.cache.get(selectedGuildId)
  const selectedGuildName = selectedGuildObj
    ? selectedGuildObj.name
    : selectedGuildId

  const responseTimes = db
    .prepare(
      'SELECT first_responder_id FROM thread_tracking WHERE guild_id = ? AND first_responder_id IS NOT NULL'
    )
    .all(selectedGuildId)

  const counts = {}
  for (const t of responseTimes)
    counts[t.first_responder_id] = (counts[t.first_responder_id] || 0) + 1

  const leaderboard = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([uid, count]) => ({
      uid,
      count,
      name: resolveUserName(uid),
      avatar: resolveUserAvatar(uid),
      profile:
        db
          .prepare('SELECT * FROM helper_profiles WHERE user_id = ?')
          .get(uid) || null
    }))

  const myProfile = db
    .prepare('SELECT * FROM helper_profiles WHERE user_id = ?')
    .get(req.user.id)
  const myRank = leaderboard.findIndex(r => r.uid === req.user.id) + 1

  const gradientPresets = [
    // Solid-style
    { label: 'Gold', value: 'linear-gradient(135deg, #FFAA00, #ff6b00)' },
    { label: 'Ocean', value: 'linear-gradient(135deg, #0ea5e9, #6366f1)' },
    { label: 'Forest', value: 'linear-gradient(135deg, #10b981, #059669)' },
    { label: 'Rose', value: 'linear-gradient(135deg, #f43f5e, #ec4899)' },
    { label: 'Violet', value: 'linear-gradient(135deg, #8b5cf6, #6366f1)' },
    { label: 'Slate', value: 'linear-gradient(135deg, #334155, #0f172a)' },
    { label: 'Crimson', value: 'linear-gradient(135deg, #dc2626, #7f1d1d)' },
    { label: 'Cyan', value: 'linear-gradient(135deg, #06b6d4, #0284c7)' },
    // Multi-stop
    {
      label: 'Sunset',
      value: 'linear-gradient(135deg, #f97316, #ec4899, #8b5cf6)'
    },
    {
      label: 'Aurora',
      value: 'linear-gradient(135deg, #10b981, #06b6d4, #8b5cf6)'
    },
    {
      label: 'Fire',
      value: 'linear-gradient(135deg, #fbbf24, #ef4444, #7f1d1d)'
    },
    {
      label: 'Galaxy',
      value: 'linear-gradient(135deg, #1e1b4b, #4c1d95, #0ea5e9)'
    },
    {
      label: 'Mint',
      value: 'linear-gradient(135deg, #ecfdf5, #6ee7b7, #059669)'
    },
    {
      label: 'Midnight',
      value: 'linear-gradient(135deg, #0f172a, #1e3a5f, #0ea5e9)'
    },
    {
      label: 'Candy',
      value: 'linear-gradient(135deg, #f9a8d4, #a78bfa, #6ee7b7)'
    },
    {
      label: 'Lava',
      value: 'linear-gradient(135deg, #450a0a, #dc2626, #fbbf24)'
    }
  ]

  const solidPresets = [
    { label: 'Obsidian', value: '#1e293b' },
    { label: 'Midnight', value: '#0f172a' },
    { label: 'Amber', value: '#b45309' },
    { label: 'Crimson', value: '#991b1b' },
    { label: 'Emerald', value: '#065f46' },
    { label: 'Cobalt', value: '#1e40af' },
    { label: 'Amethyst', value: '#5b21b6' },
    { label: 'Rose', value: '#9d174d' }
  ]

  const stickerPacks = getStickerPacks()

  const badgeOptions = [
    { label: 'Star', value: '⭐' },
    { label: 'Fire', value: '🔥' },
    { label: 'Crown', value: '👑' },
    { label: 'Lightning', value: '⚡' },
    { label: 'Diamond', value: '💎' },
    { label: 'Rocket', value: '🚀' },
    { label: 'Shield', value: '🛡️' },
    { label: 'Sword', value: '⚔️' },
    { label: 'Trophy', value: '🏆' },
    { label: 'Ghost', value: '👻' },
    { label: 'Robot', value: '🤖' },
    { label: 'Alien', value: '👾' },
    { label: 'Ninja', value: '🥷' },
    { label: 'Wizard', value: '🧙' }
  ]

  const animationOptions = [
    { label: 'None', value: 'none' },
    { label: 'Shimmer', value: 'shimmer' },
    { label: 'Pulse', value: 'pulse' },
    { label: 'Glow', value: 'glow' }
  ]

  res.send(`
        <html>
        ${getHead('Impulse | Helper Leaderboard')}
        <style>
            @keyframes shimmer {
                0% { background-position: -200% center; }
                100% { background-position: 200% center; }
            }
            @keyframes pulse-glow {
                0%, 100% { box-shadow: 0 0 8px 2px rgba(255,170,0,0.2); }
                50% { box-shadow: 0 0 20px 6px rgba(255,170,0,0.5); }
            }
            @keyframes slow-pulse {
                0%, 100% { opacity: 1; }
                50% { opacity: 0.7; }
            }
            .anim-shimmer .card-banner {
                background-size: 200% auto !important;
                animation: shimmer 3s linear infinite;
            }
            .anim-pulse .card-banner {
                animation: slow-pulse 2s ease-in-out infinite;
            }
            .anim-glow {
                animation: pulse-glow 2.5s ease-in-out infinite;
            }
        </style>
        <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-6 md:p-8">
        <div class="max-w-5xl mx-auto">
            ${getNav('metrics', req)}

            <div class="flex flex-wrap items-center justify-between gap-4 mb-8">
                <div>
                    <h1 class="text-3xl font-black text-white uppercase tracking-tighter">Helper <span class="text-[#FFAA00]">Leaderboard</span></h1>
                    <p class="text-xs text-slate-500 uppercase font-bold tracking-widest">First response rankings • Customize your card below</p>
                </div>
                <div class="flex items-center gap-3">
                    <span class="text-[10px] font-black uppercase tracking-widest bg-slate-900/70 border border-slate-800 px-3 py-1.5 rounded-xl text-slate-400">
                        Server: <span class="text-[#FFAA00]">${sanitize(
                          selectedGuildName
                        )}</span>
                    </span>
                    <a href="/metrics?guild=${selectedGuildId}" class="text-[9px] font-black text-slate-500 uppercase tracking-widest hover:text-white transition">← Back to Metrics</a>
                </div>
            </div>

            <!-- Profile Editor (only shows if logged in user is on the leaderboard) -->
            ${
              myRank > 0
                ? `
            <div class="bg-slate-900/40 border border-[#FFAA00]/20 rounded-2xl p-6 mb-8">
                <h3 class="text-[10px] font-black text-[#FFAA00] uppercase tracking-widest mb-5">✨ Your Rank Card — Customize It</h3>
                <div class="grid grid-cols-1 md:grid-cols-2 gap-8">
                    <!-- Editor -->
                    <form method="POST" action="/metrics/leaderboard/profile" class="space-y-4">
                        ${csrfInput(req)}
                        <input type="hidden" name="guild" value="${selectedGuildId}">

                        <div class="grid grid-cols-2 gap-3">
                            <div>
                                <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1 block">Display Name</label>
                                <input name="display_name" value="${sanitize(
                                  myProfile?.display_name ||
                                    resolveUserName(req.user.id)
                                )}"
                                    class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:border-[#FFAA00] outline-none">
                            </div>
                            <div>
                                <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1 block">Bio <span class="text-slate-600 normal-case font-normal">(80 chars)</span></label>
                                <input name="bio" maxlength="80" value="${sanitize(
                                  myProfile?.bio || ''
                                )}" placeholder="A short tagline..."
                                    class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:border-[#FFAA00] outline-none">
                            </div>
                        </div>

                        <div>
                            <div class="flex items-center justify-between mb-2">
                                <label class="text-[10px] font-black text-slate-400 uppercase tracking-widest">Sticker / Badge</label>
                                <button type="button" onclick="setBadge('')" class="text-[9px] font-black uppercase text-slate-500 hover:text-rose-400 transition cursor-pointer">Clear Badge</button>
                            </div>
                            <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-2 mb-2">
                                ${stickerPacks
                                  .map(
                                    (pack, idx) => `
                                    <button type="button" onclick="switchStickerTab('${pack.id}')" data-tab="${pack.id}"
                                        class="sticker-tab shrink-0 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider border transition cursor-pointer ${
                                          idx === 0
                                            ? 'bg-[#FFAA00] text-black border-[#FFAA00]'
                                            : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:text-white'
                                        }">${sanitize(pack.label)}</button>
                                `
                                  )
                                  .join('')}
                                <button type="button" onclick="switchStickerTab('emoji')" data-tab="emoji"
                                    class="sticker-tab shrink-0 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider border transition cursor-pointer ${
                                      stickerPacks.length === 0
                                        ? 'bg-[#FFAA00] text-black border-[#FFAA00]'
                                        : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:text-white'
                                    }">Emojis</button>
                            </div>

                            ${stickerPacks
                              .map(
                                (pack, idx) => `
                                <div id="sticker-panel-${pack.id}" class="sticker-panel ${
                                  idx === 0 ? '' : 'hidden'
                                } grid grid-cols-6 sm:grid-cols-8 gap-1.5 max-h-40 overflow-y-auto p-2 bg-slate-950/70 rounded-xl border border-slate-800">
                                    ${pack.items
                                      .map(
                                        item => `
                                        <button type="button" onclick="setBadge('${item.url}')" title="${sanitize(
                                          item.name
                                        )}"
                                            class="badge-btn h-10 rounded-lg border-2 flex items-center justify-center transition cursor-pointer p-1 ${
                                              (myProfile?.badge || '') ===
                                              item.url
                                                ? 'border-[#FFAA00] bg-[#FFAA00]/15'
                                                : 'border-slate-800/80 bg-slate-900/40 hover:border-slate-600'
                                            }"
                                            data-value="${item.url}">
                                            <img src="${item.url}" alt="${sanitize(
                                          item.name
                                        )}" loading="lazy" class="w-7 h-7 object-contain">
                                        </button>
                                    `
                                      )
                                      .join('')}
                                </div>
                            `
                              )
                              .join('')}

                            <div id="sticker-panel-emoji" class="sticker-panel ${
                              stickerPacks.length === 0 ? '' : 'hidden'
                            } p-2.5 bg-slate-950/70 rounded-xl border border-slate-800 space-y-2">
                                <div class="grid grid-cols-7 gap-1.5">
                                    ${badgeOptions
                                      .map(
                                        b => `
                                        <button type="button" onclick="setBadge('${
                                          b.value
                                        }')" title="${b.label}"
                                            class="badge-btn h-9 rounded-lg border-2 text-lg flex items-center justify-center transition cursor-pointer ${
                                              (myProfile?.badge || '') ===
                                              b.value
                                                ? 'border-[#FFAA00] bg-[#FFAA00]/15'
                                                : 'border-slate-800 bg-slate-900/40 hover:border-slate-600'
                                            }"
                                            data-value="${b.value}">${b.value}</button>
                                    `
                                      )
                                      .join('')}
                                </div>
                                <div class="flex items-center gap-2 pt-1">
                                    <input type="text" id="customBadgeInput" maxlength="8" placeholder="Or paste any emoji..."
                                        class="flex-1 bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-white focus:border-[#FFAA00] outline-none">
                                    <button type="button" onclick="setBadge(document.getElementById('customBadgeInput').value)"
                                        class="text-[10px] font-black uppercase text-[#FFAA00] border border-[#FFAA00]/30 px-3 py-1.5 rounded-lg hover:bg-[#FFAA00]/10 transition cursor-pointer">Use</button>
                                </div>
                            </div>

                            <input type="hidden" name="badge" id="badgeInput" value="${sanitize(
                              myProfile?.badge || ''
                            )}">
                        </div>

                        <div class="space-y-2.5">
                            <label class="text-[10px] font-black text-slate-400 uppercase tracking-widest block">Banner Style</label>
                            <p class="text-[9px] font-bold text-slate-500 uppercase tracking-wider">Gradients</p>
                            <div class="grid grid-cols-6 sm:grid-cols-8 gap-1.5">
                                ${gradientPresets
                                  .map(
                                    g => `
                                    <button type="button" onclick="setGradient('${
                                      g.value
                                    }')"
                                        class="gradient-btn h-8 rounded-lg border-2 transition cursor-pointer
                                               ${
                                                 (myProfile?.banner_gradient ||
                                                   '') === g.value
                                                   ? 'border-white scale-105'
                                                   : 'border-transparent hover:border-white/40'
                                               }"
                                        style="background: ${g.value}" title="${
                                      g.label
                                    }" data-value="${g.value}"></button>
                                `
                                  )
                                  .join('')}
                            </div>

                            <p class="text-[9px] font-bold text-slate-500 uppercase tracking-wider pt-1">Solid Colors</p>
                            <div class="grid grid-cols-8 gap-1.5">
                                ${solidPresets
                                  .map(
                                    s => `
                                    <button type="button" onclick="setGradient('${
                                      s.value
                                    }')"
                                        class="gradient-btn h-7 rounded-lg border-2 transition cursor-pointer
                                               ${
                                                 (myProfile?.banner_gradient ||
                                                   '') === s.value
                                                   ? 'border-white scale-105'
                                                   : 'border-transparent hover:border-white/40'
                                               }"
                                        style="background: ${s.value}" title="${
                                      s.label
                                    }" data-value="${s.value}"></button>
                                `
                                  )
                                  .join('')}
                            </div>

                            <div class="p-3 bg-slate-950/70 rounded-xl border border-slate-800 space-y-2">
                                <div class="flex items-center justify-between">
                                    <span class="text-[9px] font-black text-slate-400 uppercase tracking-widest">Custom Banner Builder</span>
                                    <div class="flex gap-1">
                                        <button type="button" id="modeSolidBtn" onclick="setBannerMode('solid')" class="text-[9px] font-black uppercase px-2 py-0.5 rounded bg-slate-800 text-slate-300 hover:text-white cursor-pointer">Solid</button>
                                        <button type="button" id="modeGradBtn" onclick="setBannerMode('gradient')" class="text-[9px] font-black uppercase px-2 py-0.5 rounded bg-[#FFAA00] text-black cursor-pointer">Gradient</button>
                                    </div>
                                </div>
                                <div id="customSolidRow" class="hidden flex items-center gap-3">
                                    <input type="color" id="customSolidColor" value="#1e293b" oninput="applyCustomSolid()" class="w-9 h-8 rounded cursor-pointer bg-transparent border-0">
                                    <span class="text-xs text-slate-400 font-mono" id="customSolidHex">#1E293B</span>
                                </div>
                                <div id="customGradRow" class="flex flex-wrap items-center gap-2">
                                    <input type="color" id="gradColor1" value="#ffaa00" oninput="applyCustomGradient()" class="w-8 h-8 rounded cursor-pointer bg-transparent border-0" title="Start Color">
                                    <span class="text-slate-500 text-xs">→</span>
                                    <input type="color" id="gradColor2" value="#ea580c" oninput="applyCustomGradient()" class="w-8 h-8 rounded cursor-pointer bg-transparent border-0" title="End Color">
                                    <select id="gradAngle" onchange="applyCustomGradient()" class="ml-auto bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-[10px] font-bold text-white outline-none">
                                        <option value="135deg">Diagonal ↘</option>
                                        <option value="90deg">Horizontal →</option>
                                        <option value="180deg">Vertical ↓</option>
                                        <option value="45deg">Diagonal ↗</option>
                                    </select>
                                </div>
                            </div>

                            <input type="hidden" name="banner_gradient" id="bannerGradientInput" value="${sanitize(
                              myProfile?.banner_gradient ||
                                'linear-gradient(135deg, #1e293b, #0f172a)'
                            )}">
                        </div>

                        <div class="grid grid-cols-2 gap-3">
                            <div>
                                <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1 block">Accent Color</label>
                                <div class="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2">
                                    <input type="color" name="banner_color" id="bannerColorPicker" value="${
                                      myProfile?.banner_color || '#FFAA00'
                                    }"
                                        class="w-6 h-6 rounded cursor-pointer bg-transparent border-none">
                                    <span class="text-[9px] text-slate-500">Border + stat color</span>
                                </div>
                            </div>
                            <div>
                                <label class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1 block">Card Animation</label>
                                <select name="banner_animation" id="animationSelect"
                                    class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:border-[#FFAA00] outline-none">
                                    ${animationOptions
                                      .map(
                                        a => `
                                        <option value="${a.value}" ${
                                          (myProfile?.banner_animation ||
                                            'none') === a.value
                                            ? 'selected'
                                            : ''
                                        }>${a.label}</option>
                                    `
                                      )
                                      .join('')}
                                </select>
                            </div>
                        </div>

                        <button type="submit" class="w-full bg-[#FFAA00] text-black py-3 rounded-xl font-black text-[10px] uppercase tracking-widest hover:bg-amber-400 transition shadow-lg shadow-amber-500/20">
                            Save Profile
                        </button>
                    </form>

                    <!-- Live Preview -->
                    <div>
                        <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-3">Preview</p>
                        <div id="cardPreview" class="rounded-xl overflow-hidden border border-slate-800">
                            <div id="previewBanner" class="h-16 w-full" style="background: ${
                              myProfile?.banner_gradient ||
                              'linear-gradient(135deg, #1e293b, #0f172a)'
                            }"></div>
                            <div class="bg-slate-900/80 px-5 pb-4 pt-0 flex items-center justify-between">
                                <div class="flex items-center gap-3 -mt-5">
                                    <img src="${resolveUserAvatar(
                                      req.user.id
                                    )}" class="w-12 h-12 rounded-full border-2 border-slate-900">
                                    <div class="mt-5">
                                        <p class="text-base font-black text-white flex items-center gap-2" id="previewName"><span>${sanitize(
                                          myProfile?.display_name ||
                                            resolveUserName(req.user.id)
                                        )}</span> <span id="previewBadge" class="inline-flex items-center">${renderBadge(
                                          myProfile?.badge || '',
                                          'w-6 h-6'
                                        )}</span></p>
                                        <p class="text-xs text-slate-400 italic mt-0.5" id="previewBio">${sanitize(
                                          myProfile?.bio || ''
                                        )}</p>
                                    </div>
                                </div>
                                <div class="mt-5 text-right">
                                    <p class="text-xl font-black" id="previewColor" style="color: ${
                                      myProfile?.banner_color || '#FFAA00'
                                    }">${
                    myRank > 0 ? counts[req.user.id] || 0 : 0
                  }</p>
                                    <p class="text-[8px] text-slate-600 uppercase font-bold">responses</p>
                                    <p class="text-[9px] font-black text-slate-400 mt-1">Rank #${myRank}</p>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>`
                : ''
            }

            <!-- Full Leaderboard -->
            <div class="space-y-3">
                ${leaderboard
                  .map((r, i) => {
                    const gradient =
                      r.profile?.banner_gradient ||
                      'linear-gradient(135deg, #1e293b, #0f172a)'
                    const accentColor = r.profile?.banner_color || '#FFAA00'
                    const badge = r.profile?.badge || ''
                    const displayName = r.profile?.display_name || r.name
                    const anim = r.profile?.banner_animation || 'none'
                    const animClass = anim !== 'none' ? `anim-${anim}` : ''
                    const rankMedal = renderRankMedal(i, 'w-7 h-7')
                    const isMe = r.uid === req.user.id
                    return `
                    <div class="rounded-2xl overflow-hidden border transition ${
                      isMe
                        ? 'border-[#FFAA00]/40'
                        : 'border-slate-800 hover:border-slate-700'
                    } ${anim === 'glow' ? 'anim-glow' : ''} ${animClass}">
                        <div class="card-banner h-12 w-full" style="background: ${sanitize(
                          gradient
                        )}"></div>
                        <div class="bg-slate-900/70 px-5 pb-4 pt-0 flex items-center justify-between gap-4">
                            <div class="flex items-center gap-4 -mt-6 min-w-0">
                                <div class="relative shrink-0">
                                    <img src="${
                                      r.avatar
                                    }" class="w-14 h-14 rounded-full border-2 border-slate-900">
                                    ${
                                      rankMedal
                                        ? `<span class="absolute -top-2 -right-2">${rankMedal}</span>`
                                        : ''
                                    }
                                </div>
                                <div class="mt-6 min-w-0">
                                    <div class="flex items-center gap-2 flex-wrap">
                                        <p class="text-base font-black text-white truncate">${sanitize(
                                          displayName
                                        )}</p>
                                        ${renderBadge(badge, 'w-6 h-6')}
                                        ${
                                          i >= 3
                                            ? `<span class="text-xs font-black text-slate-500">#${
                                                i + 1
                                              }</span>`
                                            : ''
                                        }
                                    </div>
                                    ${
                                      r.profile?.bio
                                        ? `<p class="text-xs text-slate-400 italic mt-0.5 truncate">${sanitize(
                                            r.profile.bio
                                          )}</p>`
                                        : ''
                                    }
                                </div>
                            </div>
                            <div class="mt-6 flex items-center gap-4 shrink-0">
                                <div class="text-right">
                                    <p class="text-2xl sm:text-3xl font-black leading-none" style="color: ${sanitize(
                                      accentColor
                                    )}">${r.count}</p>
                                    <p class="text-[10px] text-slate-500 uppercase font-bold mt-1">first responses</p>
                                </div>
                                <div class="w-20 bg-slate-800 rounded-full h-2 hidden md:block">
                                    <div class="h-2 rounded-full transition-all" style="width: ${Math.round(
                                      (r.count / leaderboard[0].count) * 100
                                    )}%; background: ${accentColor}"></div>
                                </div>
                            </div>
                        </div>
                    </div>`
                  })
                  .join('')}
                ${
                  leaderboard.length === 0
                    ? `
                    <div class="text-center py-20">
                        <p class="text-slate-600 text-sm font-bold uppercase tracking-widest">No response data yet</p>
                        <p class="text-slate-700 text-xs mt-2">Rankings populate as helpers respond to threads</p>
                    </div>`
                    : ''
                }
            </div>
        </div>

        <script>
            function switchStickerTab(tabId) {
                document.querySelectorAll('.sticker-panel').forEach(p => p.classList.add('hidden'));
                const target = document.getElementById('sticker-panel-' + tabId);
                if (target) target.classList.remove('hidden');
                document.querySelectorAll('.sticker-tab').forEach(btn => {
                    const active = btn.dataset.tab === tabId;
                    btn.className = 'sticker-tab shrink-0 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider border transition cursor-pointer ' +
                        (active ? 'bg-[#FFAA00] text-black border-[#FFAA00]' : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:text-white');
                });
            }

            function setGradient(gradient) {
                document.getElementById('bannerGradientInput').value = gradient;
                document.getElementById('previewBanner').style.background = gradient;
                // Update selected state
                document.querySelectorAll('.gradient-btn').forEach(btn => {
                    const isSelected = btn.dataset.value === gradient;
                    btn.classList.toggle('border-white', isSelected);
                    btn.classList.toggle('scale-105', isSelected);
                    btn.classList.toggle('border-transparent', !isSelected);
                });
            }

            function setBannerMode(mode) {
                const isSolid = mode === 'solid';
                document.getElementById('customSolidRow').classList.toggle('hidden', !isSolid);
                document.getElementById('customGradRow').classList.toggle('hidden', isSolid);
                document.getElementById('modeSolidBtn').className = 'text-[9px] font-black uppercase px-2 py-0.5 rounded cursor-pointer ' +
                    (isSolid ? 'bg-[#FFAA00] text-black' : 'bg-slate-800 text-slate-300 hover:text-white');
                document.getElementById('modeGradBtn').className = 'text-[9px] font-black uppercase px-2 py-0.5 rounded cursor-pointer ' +
                    (!isSolid ? 'bg-[#FFAA00] text-black' : 'bg-slate-800 text-slate-300 hover:text-white');
                if (isSolid) applyCustomSolid();
                else applyCustomGradient();
            }

            function applyCustomSolid() {
                const c = document.getElementById('customSolidColor').value;
                document.getElementById('customSolidHex').textContent = c.toUpperCase();
                setGradient(c);
            }

            function applyCustomGradient() {
                const c1 = document.getElementById('gradColor1').value;
                const c2 = document.getElementById('gradColor2').value;
                const angle = document.getElementById('gradAngle').value;
                setGradient('linear-gradient(' + angle + ', ' + c1 + ', ' + c2 + ')');
            }

            function setBadge(val) {
                if (val === undefined || val === null) return;
                document.getElementById('badgeInput').value = val;
                const previewBadge = document.getElementById('previewBadge');
                if (!val) {
                    previewBadge.innerHTML = '';
                } else if (val.startsWith('/assets/stickers/')) {
                    previewBadge.innerHTML = '<img src="' + val + '" alt="badge" class="w-6 h-6 inline-block object-contain align-middle">';
                } else {
                    previewBadge.textContent = val;
                }
                // Update selected state on badge buttons
                document.querySelectorAll('.badge-btn').forEach(btn => {
                    const isSelected = btn.dataset.value === val;
                    btn.classList.toggle('border-[#FFAA00]', isSelected);
                    btn.classList.toggle('bg-[#FFAA00]/15', isSelected);
                    btn.classList.toggle('border-slate-800', !isSelected);
                });
            }

            // Live preview updates
            const nameInput = document.querySelector('input[name="display_name"]');
            const bioInput = document.querySelector('input[name="bio"]');
            const colorPicker = document.getElementById('bannerColorPicker');
            const animSelect = document.getElementById('animationSelect');
            const previewCard = document.getElementById('cardPreview');

            if (nameInput) nameInput.addEventListener('input', e => {
                const span = document.getElementById('previewName').querySelector('span');
                if (span) span.textContent = e.target.value || 'Your Name';
            });
            if (bioInput) bioInput.addEventListener('input', e => {
                document.getElementById('previewBio').textContent = e.target.value;
            });
            if (colorPicker) colorPicker.addEventListener('input', e => {
                document.getElementById('previewColor').style.color = e.target.value;
                document.getElementById('cardPreview').style.borderColor = e.target.value + '66';
            });
            if (animSelect) animSelect.addEventListener('change', e => {
                if (!previewCard) return;
                previewCard.classList.remove('anim-shimmer', 'anim-pulse', 'anim-glow');
                if (e.target.value !== 'none') previewCard.classList.add('anim-' + e.target.value);
            });
        </script>
        </body></html>
    `)
})

app.post(
  '/metrics/leaderboard/profile',
  express.urlencoded({ extended: true }),
  async (req, res) => {
    if (!req.isAuthenticated()) return res.redirect('/auth/discord')

    const {
      display_name,
      bio,
      badge,
      banner_gradient,
      banner_color,
      banner_animation,
      guild
    } = req.body

    // Validate — must be on the leaderboard to save a profile
    const hasResponded = db
      .prepare(
        'SELECT 1 FROM thread_tracking WHERE first_responder_id = ? LIMIT 1'
      )
      .get(req.user.id)

    if (!hasResponded) {
      return res.redirect(`/metrics/leaderboard?guild=${guild || ''}`)
    }

    const cleanBadge =
      typeof badge === 'string' &&
      /^\/assets\/stickers\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(badge)
        ? badge
        : (badge || '').trim().slice(0, 16)

    const validBanner =
      typeof banner_gradient === 'string' &&
      (/^\#[0-9a-fA-F]{6}$/.test(banner_gradient.trim()) ||
        /^linear-gradient\(\s*\d{1,3}deg\s*(?:,\s*#[0-9a-fA-F]{6}\s*)+\)$/.test(
          banner_gradient.trim()
        ))
        ? banner_gradient.trim()
        : 'linear-gradient(135deg, #1e293b, #0f172a)'

    const validColor =
      typeof banner_color === 'string' && /^#[0-9a-fA-F]{6}$/.test(banner_color)
        ? banner_color
        : '#FFAA00'

    db.prepare(
      `
        INSERT INTO helper_profiles (user_id, display_name, bio, badge, banner_gradient, banner_color, banner_animation, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
            display_name = excluded.display_name,
            bio = excluded.bio,
            badge = excluded.badge,
            banner_gradient = excluded.banner_gradient,
            banner_color = excluded.banner_color,
            banner_animation = excluded.banner_animation,
            updated_at = excluded.updated_at
    `
    ).run(
      req.user.id,
      (display_name || '').trim().slice(0, 32),
      (bio || '').trim().slice(0, 80),
      cleanBadge,
      validBanner,
      validColor,
      ['none', 'shimmer', 'pulse', 'glow'].includes(banner_animation)
        ? banner_animation
        : 'none',
      Date.now()
    )

    res.redirect(`/metrics/leaderboard?guild=${guild || ''}`)
  }
)

function parseSqlUtcMs (raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (!raw) return null
  const str = String(raw).trim()
  if (/^\d+$/.test(str)) return parseInt(str, 10)
  const iso =
    str.includes(' ') && !str.includes('T') ? str.replace(' ', 'T') + 'Z' : str
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? null : ms
}

function formatDurationShort (ms) {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return 'No data'
  if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))}s`
  if (ms < 3600000) return `${Math.round(ms / 60000)}m`
  if (ms < 86400000) return `${(ms / 3600000).toFixed(1)}h`
  return `${(ms / 86400000).toFixed(1)}d`
}

function getBucketKey (ms, granularity) {
  const d = new Date(ms)
  if (granularity === 'month') {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(
      2,
      '0'
    )}`
  }
  if (granularity === 'week') {
    const day = d.getUTCDay() || 7
    const mon = new Date(
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - (day - 1))
    )
    return mon.toISOString().slice(0, 10)
  }
  return d.toISOString().slice(0, 10)
}

function buildMetricsBuckets (range, fromStr, toStr, allTimestamps) {
  const DAY = 86400000
  const now = Date.now()
  const nowDate = new Date(now)
  const todayStart = Date.UTC(
    nowDate.getUTCFullYear(),
    nowDate.getUTCMonth(),
    nowDate.getUTCDate()
  )
  const todayEnd = todayStart + DAY - 1

  let cleanRange = ['week', 'month', 'year', 'all', 'custom'].includes(range)
    ? range
    : 'month'
  let startMs = todayStart - 29 * DAY
  let endMs = todayEnd
  let resolvedFrom = ''
  let resolvedTo = ''

  if (cleanRange === 'week') {
    startMs = todayStart - 6 * DAY
  } else if (cleanRange === 'month') {
    startMs = todayStart - 29 * DAY
  } else if (cleanRange === 'year') {
    startMs = Date.UTC(
      nowDate.getUTCFullYear(),
      nowDate.getUTCMonth() - 11,
      1
    )
  } else if (cleanRange === 'all') {
    const valid = allTimestamps.filter(t => Number.isFinite(t) && t > 0)
    const minTs = valid.length > 0 ? Math.min(...valid) : todayStart - 29 * DAY
    const minDate = new Date(minTs)
    const minDay = Date.UTC(
      minDate.getUTCFullYear(),
      minDate.getUTCMonth(),
      minDate.getUTCDate()
    )
    startMs = Math.min(minDay, todayStart - 6 * DAY)
  } else if (cleanRange === 'custom') {
    const parsedFrom = /^\d{4}-\d{2}-\d{2}$/.test(fromStr || '')
      ? Date.parse(`${fromStr}T00:00:00Z`)
      : NaN
    const parsedTo = /^\d{4}-\d{2}-\d{2}$/.test(toStr || '')
      ? Date.parse(`${toStr}T23:59:59.999Z`)
      : NaN
    if (!Number.isNaN(parsedFrom) && !Number.isNaN(parsedTo)) {
      startMs = Math.min(parsedFrom, parsedTo)
      endMs = Math.max(parsedFrom, parsedTo)
      if (endMs - startMs > 1825 * DAY) {
        startMs = endMs - 1825 * DAY
      }
    } else {
      cleanRange = 'month'
      startMs = todayStart - 29 * DAY
    }
  }

  resolvedFrom = new Date(startMs).toISOString().slice(0, 10)
  resolvedTo = new Date(endMs).toISOString().slice(0, 10)

  const spanDays = Math.max(1, Math.ceil((endMs - startMs) / DAY))
  let granularity = 'day'
  if (cleanRange === 'year' || spanDays > 365) {
    granularity = 'month'
  } else if (spanDays > 62) {
    granularity = 'week'
  }

  const buckets = []
  const seenKeys = new Set()

  if (granularity === 'month') {
    const s = new Date(startMs)
    const e = new Date(endMs)
    let y = s.getUTCFullYear()
    let m = s.getUTCMonth()
    const endY = e.getUTCFullYear()
    const endM = e.getUTCMonth()
    while ((y < endY || (y === endY && m <= endM)) && buckets.length < 120) {
      const cur = new Date(Date.UTC(y, m, 1))
      const key = `${cur.getUTCFullYear()}-${String(
        cur.getUTCMonth() + 1
      ).padStart(2, '0')}`
      if (!seenKeys.has(key)) {
        seenKeys.add(key)
        buckets.push({
          key,
          label: cur.toLocaleDateString('en-US', {
            month: 'short',
            year: 'numeric',
            timeZone: 'UTC'
          }),
          shortLabel: cur.toLocaleDateString('en-US', {
            month: 'short',
            year: '2-digit',
            timeZone: 'UTC'
          })
        })
      }
      m++
      if (m > 11) {
        m = 0
        y++
      }
    }
  } else if (granularity === 'week') {
    const s = new Date(startMs)
    const day = s.getUTCDay() || 7
    let curMs = Date.UTC(
      s.getUTCFullYear(),
      s.getUTCMonth(),
      s.getUTCDate() - (day - 1)
    )
    while (curMs <= endMs && buckets.length < 120) {
      const cur = new Date(curMs)
      const key = cur.toISOString().slice(0, 10)
      if (!seenKeys.has(key)) {
        seenKeys.add(key)
        const short = cur.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          timeZone: 'UTC'
        })
        buckets.push({
          key,
          label: `Week of ${short}`,
          shortLabel: short
        })
      }
      curMs += 7 * DAY
    }
  } else {
    const s = new Date(startMs)
    let curMs = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate())
    while (curMs <= endMs && buckets.length < 120) {
      const cur = new Date(curMs)
      const key = cur.toISOString().slice(0, 10)
      if (!seenKeys.has(key)) {
        seenKeys.add(key)
        buckets.push({
          key,
          label: cur.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            timeZone: 'UTC'
          }),
          shortLabel: cur.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            timeZone: 'UTC'
          })
        })
      }
      curMs += DAY
    }
  }

  return {
    range: cleanRange,
    granularity,
    startMs,
    endMs,
    resolvedFrom,
    resolvedTo,
    buckets
  }
}

function renderSvgActivityChart (chartId, buckets, newSeries, answeredSeries) {
  const W = 640
  const H = 220
  const padL = 36
  const padR = 14
  const padT = 16
  const padB = 30
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const rawMax = Math.max(...newSeries, ...answeredSeries, 1)
  const niceMax =
    rawMax <= 4 ? 4 : Math.ceil(rawMax / 4) * 4
  const n = buckets.length
  const xAt = i => (n > 1 ? padL + (i / (n - 1)) * plotW : padL + plotW / 2)
  const yAt = v => padT + plotH - (v / niceMax) * plotH
  const colW = n > 1 ? plotW / n : plotW

  const toLinePath = vals =>
    vals
      .map((v, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(v).toFixed(1)}`)
      .join(' ')
  const toAreaPath = vals =>
    `${toLinePath(vals)} L ${xAt(vals.length - 1).toFixed(1)} ${(
      padT + plotH
    ).toFixed(1)} L ${xAt(0).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(f => ({
    val: Math.round(niceMax * f),
    y: padT + plotH - f * plotH
  }))

  const maxLabels = Math.min(n, 7)
  const labelIndices = new Set()
  if (n === 1) {
    labelIndices.add(0)
  } else {
    for (let k = 0; k < maxLabels; k++) {
      labelIndices.add(Math.round((k / (maxLabels - 1)) * (n - 1)))
    }
  }

  return `
    <div class="relative select-none" data-chart-root="${chartId}">
        <svg viewBox="0 0 ${W} ${H}" class="w-full h-56 overflow-visible">
            <defs>
                <linearGradient id="${chartId}-grad-new" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" style="stop-color: var(--accent); stop-opacity: 0.28"/>
                    <stop offset="100%" style="stop-color: var(--accent); stop-opacity: 0"/>
                </linearGradient>
                <linearGradient id="${chartId}-grad-ans" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#10b981" stop-opacity="0.24"/>
                    <stop offset="100%" stop-color="#10b981" stop-opacity="0"/>
                </linearGradient>
            </defs>

            ${yTicks
              .map(
                t => `
                <line x1="${padL}" y1="${t.y.toFixed(1)}" x2="${W - padR}" y2="${t.y.toFixed(1)}" stroke="#1e293b" stroke-dasharray="3 3" stroke-width="1"/>
                <text x="${padL - 8}" y="${(t.y + 3).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="9" font-family="JetBrains Mono, monospace">${t.val}</text>
            `
              )
              .join('')}

            ${
              n > 1
                ? `
                <path d="${toAreaPath(newSeries)}" fill="url(#${chartId}-grad-new)"/>
                <path d="${toAreaPath(answeredSeries)}" fill="url(#${chartId}-grad-ans)"/>
                <path d="${toLinePath(newSeries)}" fill="none" style="stroke: var(--accent)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
                <path d="${toLinePath(answeredSeries)}" fill="none" stroke="#10b981" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
            `
                : ''
            }

            ${buckets
              .map((_, i) => {
                const x = xAt(i)
                return `
                    <circle cx="${x.toFixed(1)}" cy="${yAt(newSeries[i]).toFixed(1)}" r="${n > 35 ? 2 : 3.2}" style="fill: var(--accent); stroke: #0b0f1a" stroke-width="1.5"/>
                    <circle cx="${x.toFixed(1)}" cy="${yAt(answeredSeries[i]).toFixed(1)}" r="${n > 35 ? 2 : 3.2}" fill="#10b981" stroke="#0b0f1a" stroke-width="1.5"/>
                `
              })
              .join('')}

            <line data-chart-guide x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="#94a3b8" stroke-dasharray="2 2" stroke-width="1" opacity="0"/>

            ${buckets
              .map((b, i) => {
                if (!labelIndices.has(i)) return ''
                return `<text x="${xAt(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="#64748b" font-size="9" font-family="JetBrains Mono, monospace">${sanitize(
                  b.shortLabel
                )}</text>`
              })
              .join('')}

            ${buckets
              .map((b, i) => {
                const x = xAt(i)
                const rectX = n > 1 ? Math.max(padL, x - colW / 2) : padL
                const tip = sanitize(
                  JSON.stringify({
                    label: b.label,
                    xPct: Number(((x / W) * 100).toFixed(1)),
                    items: [
                      { name: 'New Threads', value: newSeries[i], color: 'var(--accent)' },
                      { name: 'Answered', value: answeredSeries[i], color: '#10b981' }
                    ]
                  })
                )
                return `<rect x="${rectX.toFixed(1)}" y="${padT}" width="${colW.toFixed(1)}" height="${plotH}" fill="transparent" class="cursor-crosshair" data-chart-x="${x.toFixed(1)}" data-chart-tip="${tip}"/>`
              })
              .join('')}
        </svg>
        <div data-chart-tooltip class="hidden pointer-events-none absolute top-2 z-20 bg-slate-950/95 border border-slate-700 rounded-xl px-3 py-2 shadow-xl text-[10px] min-w-[140px]"></div>
    </div>
  `
}

function renderSvgResponseTimeChart (chartId, buckets, bucketStats, periodAvgMs) {
  const W = 640
  const H = 220
  const padL = 42
  const padR = 14
  const padT = 16
  const padB = 30
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const avgValues = bucketStats.map(s => (s.count > 0 ? s.avgMs : null))
  const validAvgs = avgValues.filter(v => v !== null)
  const maxMs = Math.max(
    ...validAvgs,
    periodAvgMs || 0,
    600000 // at least 10m scale
  )
  const useHours = maxMs >= 5400000 // >= 90m -> scale ticks in hours
  const maxUnitVal = useHours ? maxMs / 3600000 : maxMs / 60000
  const niceMaxUnit =
    maxUnitVal <= 10
      ? Math.ceil(maxUnitVal / 2) * 2
      : Math.ceil(maxUnitVal / 10) * 10
  const niceMaxMs = niceMaxUnit * (useHours ? 3600000 : 60000)

  const n = buckets.length
  const slotW = plotW / Math.max(n, 1)
  const barW = Math.max(4, Math.min(26, slotW * 0.62))
  const xCenter = i => padL + (i + 0.5) * slotW
  const yAtMs = ms => padT + plotH - Math.min(1, ms / niceMaxMs) * plotH

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(f => ({
    label: `${Math.round(niceMaxUnit * f * 10) / 10}${useHours ? 'h' : 'm'}`,
    y: padT + plotH - f * plotH
  }))

  const maxLabels = Math.min(n, 7)
  const labelIndices = new Set()
  if (n === 1) {
    labelIndices.add(0)
  } else {
    for (let k = 0; k < maxLabels; k++) {
      labelIndices.add(Math.round((k / (maxLabels - 1)) * (n - 1)))
    }
  }

  return `
    <div class="relative select-none" data-chart-root="${chartId}">
        <svg viewBox="0 0 ${W} ${H}" class="w-full h-56 overflow-visible">
            ${yTicks
              .map(
                t => `
                <line x1="${padL}" y1="${t.y.toFixed(1)}" x2="${W - padR}" y2="${t.y.toFixed(1)}" stroke="#1e293b" stroke-dasharray="3 3" stroke-width="1"/>
                <text x="${padL - 8}" y="${(t.y + 3).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="9" font-family="JetBrains Mono, monospace">${t.label}</text>
            `
              )
              .join('')}

            ${
              periodAvgMs !== null
                ? `<line x1="${padL}" y1="${yAtMs(periodAvgMs).toFixed(1)}" x2="${W - padR}" y2="${yAtMs(periodAvgMs).toFixed(1)}" style="stroke: var(--accent)" stroke-dasharray="5 4" stroke-width="1.5" opacity="0.75"/>`
                : ''
            }

            ${buckets
              .map((_, i) => {
                const st = bucketStats[i]
                if (!st || st.count === 0) return ''
                const cx = xCenter(i)
                const yTop = yAtMs(st.avgMs)
                const barH = Math.max(3, padT + plotH - yTop)
                return `<rect x="${(cx - barW / 2).toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="3" fill="#38bdf8" fill-opacity="0.82"/>`
              })
              .join('')}

            <line data-chart-guide x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="#94a3b8" stroke-dasharray="2 2" stroke-width="1" opacity="0"/>

            ${buckets
              .map((b, i) => {
                if (!labelIndices.has(i)) return ''
                return `<text x="${xCenter(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="#64748b" font-size="9" font-family="JetBrains Mono, monospace">${sanitize(
                  b.shortLabel
                )}</text>`
              })
              .join('')}

            ${buckets
              .map((b, i) => {
                const st = bucketStats[i]
                const cx = xCenter(i)
                const tip = sanitize(
                  JSON.stringify({
                    label: b.label,
                    xPct: Number(((cx / W) * 100).toFixed(1)),
                    items: [
                      {
                        name: st.count > 0 ? `Avg (${st.count} resp)` : 'No responses',
                        value: st.count > 0 ? formatDurationShort(st.avgMs) : '—',
                        color: '#38bdf8'
                      }
                    ]
                  })
                )
                return `<rect x="${(padL + i * slotW).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH}" fill="transparent" class="cursor-crosshair" data-chart-x="${cx.toFixed(1)}" data-chart-tip="${tip}"/>`
              })
              .join('')}
        </svg>
        <div data-chart-tooltip class="hidden pointer-events-none absolute top-2 z-20 bg-slate-950/95 border border-slate-700 rounded-xl px-3 py-2 shadow-xl text-[10px] min-w-[140px]"></div>
    </div>
  `
}

app.get('/metrics', async (req, res) => {
  if (!req.isAuthenticated()) return res.redirect('/auth/discord')

  const managedGuildIds = await getManagedGuilds(req.user.id)
  if (managedGuildIds.length === 0)
    return res.send(getErrorPage('No Access', 'No managed servers found.'))

  const selectedGuildId =
    req.query.guild && managedGuildIds.includes(req.query.guild)
      ? req.query.guild
      : req.navCtx?.activeGuildId || managedGuildIds[0]
  const selectedGuildObj = client.guilds.cache.get(selectedGuildId)
  const selectedGuildName = selectedGuildObj
    ? selectedGuildObj.name
    : selectedGuildId
  const guildSettings = getSettings(selectedGuildId)

  // Live forum thread cache map (for messageCount, tags, names, open/locked state)
  const liveThreads = new Map()
  const forumChannel = guildSettings?.forum_id
    ? selectedGuildObj?.channels.cache.get(guildSettings.forum_id)
    : null
  if (forumChannel?.threads?.cache) {
    for (const [tid, thread] of forumChannel.threads.cache) {
      liveThreads.set(tid, thread)
    }
  }

  // Pull all tracked threads + relevant audit logs for accurate unified analytics
  const trackedRows = db
    .prepare('SELECT * FROM thread_tracking WHERE guild_id = ?')
    .all(selectedGuildId)
  const trackedMap = new Map(trackedRows.map(r => [r.thread_id, r]))

  const threadAuditRows = db
    .prepare(
      `SELECT action, details, timestamp, thread_id
       FROM audit_logs
       WHERE guild_id = ? AND action IN ('GREET', 'ANSWERED', 'RESOLVED', 'AUTO_CLOSE', 'DUPLICATE')
       ORDER BY timestamp ASC`
    )
    .all(selectedGuildId)

  // Build deduplicated thread creation events & answered events
  const createdEvents = []
  const createdThreadIds = new Set()
  for (const row of trackedRows) {
    if (row.created_at) {
      createdEvents.push({
        threadId: row.thread_id,
        name: row.thread_name || null,
        ts: row.created_at
      })
      createdThreadIds.add(row.thread_id)
    }
  }
  for (const [tid, lt] of liveThreads) {
    if (!createdThreadIds.has(tid) && lt.createdTimestamp) {
      createdEvents.push({
        threadId: tid,
        name: lt.name || null,
        ts: lt.createdTimestamp
      })
      createdThreadIds.add(tid)
    }
  }
  for (const log of threadAuditRows) {
    if (log.action !== 'GREET') continue
    const ts = parseSqlUtcMs(log.timestamp)
    if (!ts) continue
    if (log.thread_id) {
      if (!createdThreadIds.has(log.thread_id)) {
        createdEvents.push({ threadId: log.thread_id, name: null, ts })
        createdThreadIds.add(log.thread_id)
      }
    } else {
      const logName = (log.details || '').replace(/^Welcomed user in\s+/i, '').trim()
      const hasMatch = createdEvents.some(
        ev => ev.name && ev.name === logName && Math.abs(ev.ts - ts) < 300000
      )
      if (!hasMatch) {
        createdEvents.push({ threadId: null, name: logName, ts })
      }
    }
  }

  const answeredEvents = []
  const answeredThreadIds = new Set()
  for (const row of trackedRows) {
    if (row.first_response_at) {
      answeredEvents.push({
        threadId: row.thread_id,
        name: row.thread_name || null,
        ts: row.first_response_at
      })
      answeredThreadIds.add(row.thread_id)
    }
  }
  for (const log of threadAuditRows) {
    if (log.action !== 'ANSWERED') continue
    const ts = parseSqlUtcMs(log.timestamp)
    if (!ts) continue
    if (log.thread_id) {
      if (!answeredThreadIds.has(log.thread_id)) {
        answeredEvents.push({ threadId: log.thread_id, name: null, ts })
        answeredThreadIds.add(log.thread_id)
      }
    } else {
      const logName = (log.details || '')
        .replace(/^Removed unanswered tag from:\s*/i, '')
        .trim()
      const hasMatch = answeredEvents.some(
        ev => ev.name && ev.name === logName && Math.abs(ev.ts - ts) < 300000
      )
      if (!hasMatch) {
        answeredEvents.push({ threadId: null, name: logName, ts })
      }
    }
  }

  // Only count responses under 24h — late responses are recorded but excluded from rankings
  const responseTimes = db
    .prepare(
      `
        SELECT first_response_at, created_at, first_responder_id
        FROM thread_tracking 
        WHERE guild_id = ? 
        AND first_response_at IS NOT NULL 
        AND first_responder_id IS NOT NULL
        AND (first_response_at - created_at) <= 86400000
    `
    )
    .all(selectedGuildId)

  const allResponseTimestamps = trackedRows
    .filter(
      r =>
        r.first_response_at &&
        r.created_at &&
        r.first_response_at >= r.created_at &&
        r.first_response_at - r.created_at <= 86400000
    )
    .map(r => ({
      ts: r.first_response_at,
      durationMs: r.first_response_at - r.created_at
    }))

  const allTimestamps = [
    ...createdEvents.map(e => e.ts),
    ...answeredEvents.map(e => e.ts),
    ...allResponseTimestamps.map(r => r.ts)
  ]

  const timeCtx = buildMetricsBuckets(
    req.query.range,
    req.query.from,
    req.query.to,
    allTimestamps
  )

  const bucketIndex = new Map(timeCtx.buckets.map((b, i) => [b.key, i]))
  const newSeries = new Array(timeCtx.buckets.length).fill(0)
  const answeredSeries = new Array(timeCtx.buckets.length).fill(0)
  const responseBucketSums = timeCtx.buckets.map(() => ({ sumMs: 0, count: 0 }))

  let rangeNewCount = 0
  for (const ev of createdEvents) {
    if (ev.ts < timeCtx.startMs || ev.ts > timeCtx.endMs) continue
    const idx = bucketIndex.get(getBucketKey(ev.ts, timeCtx.granularity))
    if (idx !== undefined) {
      newSeries[idx]++
      rangeNewCount++
    }
  }

  let rangeAnsweredCount = 0
  for (const ev of answeredEvents) {
    if (ev.ts < timeCtx.startMs || ev.ts > timeCtx.endMs) continue
    const idx = bucketIndex.get(getBucketKey(ev.ts, timeCtx.granularity))
    if (idx !== undefined) {
      answeredSeries[idx]++
      rangeAnsweredCount++
    }
  }

  let periodRespSum = 0
  let periodRespCount = 0
  for (const r of allResponseTimestamps) {
    if (r.ts < timeCtx.startMs || r.ts > timeCtx.endMs) continue
    periodRespSum += r.durationMs
    periodRespCount++
    const idx = bucketIndex.get(getBucketKey(r.ts, timeCtx.granularity))
    if (idx !== undefined) {
      responseBucketSums[idx].sumMs += r.durationMs
      responseBucketSums[idx].count++
    }
  }
  const responseBucketStats = responseBucketSums.map(b => ({
    count: b.count,
    avgMs: b.count > 0 ? b.sumMs / b.count : 0
  }))
  const periodAvgMs =
    periodRespCount > 0 ? periodRespSum / periodRespCount : null

  const avgResponseMs =
    responseTimes.length > 0
      ? responseTimes.reduce(
          (a, t) => a + (t.first_response_at - t.created_at),
          0
        ) / responseTimes.length
      : null

  const avgResponseDisplay =
    periodAvgMs !== null
      ? formatDurationShort(periodAvgMs)
      : avgResponseMs !== null
      ? formatDurationShort(avgResponseMs)
      : 'No data'

  // Top responders
  const responderCounts = {}
  for (const t of responseTimes) {
    if (t.first_responder_id) {
      responderCounts[t.first_responder_id] =
        (responderCounts[t.first_responder_id] || 0) + 1
    }
  }
  const topResponders = Object.entries(responderCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([uid, count]) => {
      const profile = db
        .prepare('SELECT * FROM helper_profiles WHERE user_id = ?')
        .get(uid)
      return {
        uid,
        count,
        name: resolveUserName(uid),
        avatar: resolveUserAvatar(uid),
        profile: profile || null
      }
    })

  // Action counts for charts
  const actionCounts = db
    .prepare(
      `
        SELECT action, COUNT(*) as count 
        FROM audit_logs 
        WHERE guild_id = ?
        GROUP BY action 
        ORDER BY count DESC
        LIMIT 12
    `
    )
    .all(selectedGuildId)

  // Resolution stats
  const totalResolved = db
    .prepare(
      "SELECT COUNT(*) as c FROM audit_logs WHERE guild_id = ? AND action = 'RESOLVED'"
    )
    .get(selectedGuildId).c
  const totalAutoClose = db
    .prepare(
      "SELECT COUNT(*) as c FROM audit_logs WHERE guild_id = ? AND action = 'AUTO_CLOSE'"
    )
    .get(selectedGuildId).c
  const totalGreets = db
    .prepare(
      "SELECT COUNT(*) as c FROM audit_logs WHERE guild_id = ? AND action = 'GREET'"
    )
    .get(selectedGuildId).c
  const totalEscalations = db
    .prepare(
      "SELECT COUNT(*) as c FROM audit_logs WHERE guild_id = ? AND action = 'ESCALATION'"
    )
    .get(selectedGuildId).c
  const totalSnippets = db
    .prepare(
      "SELECT COUNT(*) as c FROM audit_logs WHERE guild_id = ? AND action = 'SNIPPET'"
    )
    .get(selectedGuildId).c

  const totalThreadsAllTime = Math.max(totalGreets, createdEvents.length)
  const resolutionRate =
    totalThreadsAllTime > 0
      ? ((totalResolved / totalThreadsAllTime) * 100).toFixed(1)
      : '0'

  // Weekly message activity & popular threads
  const oneWeekAgo = Date.now() - 7 * 86400000
  const weeklyMsgRows = db
    .prepare(
      `SELECT thread_id, COUNT(*) as msg_count, MAX(created_at) as latest_at
       FROM thread_message_events
       WHERE guild_id = ? AND created_at >= ?
       GROUP BY thread_id
       ORDER BY msg_count DESC`
    )
    .all(selectedGuildId, oneWeekAgo)
  const weeklyMsgMap = new Map(weeklyMsgRows.map(r => [r.thread_id, r]))
  const totalWeeklyEventMsgs = weeklyMsgRows.reduce(
    (sum, r) => sum + r.msg_count,
    0
  )

  const allMessageThreadStats = db
    .prepare(
      `SELECT thread_id, COUNT(*) as msg_count, MAX(created_at) as latest_at
       FROM thread_message_events
       WHERE guild_id = ?
       GROUP BY thread_id`
    )
    .all(selectedGuildId)
  const totalEventMsgMap = new Map(
    allMessageThreadStats.map(r => [r.thread_id, r])
  )

  const mergedThreadIds = new Set([
    ...trackedMap.keys(),
    ...liveThreads.keys(),
    ...totalEventMsgMap.keys()
  ])
  const threadStatsList = []
  for (const tid of mergedThreadIds) {
    const dbRow = trackedMap.get(tid)
    const lt = liveThreads.get(tid)
    const evTotal = totalEventMsgMap.get(tid)
    const evWeek = weeklyMsgMap.get(tid)
    const msgCount = Math.max(
      dbRow?.message_count || 0,
      lt?.messageCount || 0,
      evTotal?.msg_count || 0
    )
    const createdAt = dbRow?.created_at || lt?.createdTimestamp || evTotal?.latest_at || 0
    const lastActiveAt = Math.max(
      dbRow?.last_message_at || 0,
      evTotal?.latest_at || 0,
      createdAt
    )
    const name = lt?.name || dbRow?.thread_name || getReadableName(tid, selectedGuildId)
    const tags = lt?.appliedTags || []
    const isResolved =
      Boolean(dbRow?.closed) ||
      Boolean(guildSettings?.resolved_tag && tags.includes(guildSettings.resolved_tag)) ||
      Boolean(guildSettings?.duplicate_tag && tags.includes(guildSettings.duplicate_tag)) ||
      Boolean(lt?.locked) ||
      Boolean(lt?.archived)
    const hasUnansweredTag = Boolean(
      guildSettings?.unanswered_tag && tags.includes(guildSettings.unanswered_tag)
    )
    const isAnswered = Boolean(dbRow?.first_response_at) || (!hasUnansweredTag && msgCount > 1 && lt && !hasUnansweredTag)

    threadStatsList.push({
      threadId: tid,
      name,
      msgCount,
      weeklyMsgs: evWeek?.msg_count || 0,
      createdAt,
      lastActiveAt,
      isResolved,
      hasUnansweredTag,
      firstResponseAt: dbRow?.first_response_at || null,
      isAnswered
    })
  }

  // Most Active Thread This Week
  let mostActiveThisWeek = null
  let weeklyMetricMode = 'events'
  if (weeklyMsgRows.length > 0) {
    const topWeekId = weeklyMsgRows[0].thread_id
    mostActiveThisWeek =
      threadStatsList.find(t => t.threadId === topWeekId) || null
  } else {
    weeklyMetricMode = 'total'
    const recentActive = threadStatsList
      .filter(t => t.lastActiveAt >= oneWeekAgo && t.msgCount > 0)
      .sort((a, b) => b.msgCount - a.msgCount)
    mostActiveThisWeek = recentActive[0] || null
  }

  // Most Popular Threads (most messages & relative share/multiplier)
  const popularThreads = threadStatsList
    .filter(t => t.msgCount > 0)
    .sort((a, b) => b.msgCount - a.msgCount)
    .slice(0, 5)
  const avgThreadMessages =
    popularThreads.length > 0
      ? threadStatsList.reduce((s, t) => s + t.msgCount, 0) /
        Math.max(threadStatsList.filter(t => t.msgCount > 0).length, 1)
      : 0

  // Newly Unanswered Threads (open threads awaiting first response, newest first)
  const nowMs = Date.now()
  const unansweredThreads = threadStatsList
    .filter(t => {
      if (t.isResolved) return false
      if (t.hasUnansweredTag) return true
      return !t.firstResponseAt && trackedMap.has(t.threadId)
    })
    .sort((a, b) => b.createdAt - a.createdAt)
  const newlyUnanswered24hCount = unansweredThreads.filter(
    t => nowMs - t.createdAt < 86400000
  ).length

  const rangeLabelMap = {
    week: 'Past Week',
    month: 'Past Month',
    year: 'Past Year',
    all: 'All Time',
    custom: `${timeCtx.resolvedFrom} → ${timeCtx.resolvedTo}`
  }
  const rangeHref = (r, extra = '') =>
    `/metrics?guild=${encodeURIComponent(selectedGuildId)}&range=${r}${extra}`

  res.send(`
        <html>
        ${getHead('Impulse | Metrics')}
        <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-6 md:p-8">
        <div class="max-w-7xl mx-auto">
            ${getNav('metrics', req)}

            <div class="flex flex-wrap items-center justify-between gap-4 mb-6">
                <div>
                    <h1 class="text-3xl font-black text-white uppercase tracking-tighter">
                        Server <span class="text-[#FFAA00]">Metrics</span>
                    </h1>
                    <p class="text-xs text-slate-500 uppercase font-bold tracking-widest">Analytics • Response Times • Activity</p>
                </div>
                <div class="flex items-center gap-3 flex-wrap">
                    <span class="text-[10px] font-black uppercase tracking-widest bg-slate-900/70 border border-slate-800 px-3.5 py-2 rounded-xl text-slate-400">
                        Server: <span class="text-[#FFAA00]">${sanitize(
                          selectedGuildName
                        )}</span>
                    </span>
                    <a href="/metrics/leaderboard?guild=${selectedGuildId}" class="inline-flex items-center gap-2 bg-[#FFAA00] hover:bg-[#FFC040] text-black px-4 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition shadow-lg shadow-amber-500/10">
                        <img src="/assets/ranks/1st.png" alt="" class="w-4 h-4 object-contain">
                        Helper Leaderboard →
                    </a>
                </div>
            </div>

            <!-- Time Range Controls -->
            <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-4 mb-6 flex flex-wrap items-center justify-between gap-4">
                <div class="flex items-center gap-2 flex-wrap">
                    <span class="text-[9px] font-black text-slate-500 uppercase tracking-widest mr-1">Timeframe:</span>
                    ${[
                      { id: 'week', label: 'Past Week' },
                      { id: 'month', label: 'Past Month' },
                      { id: 'year', label: 'Past Year' },
                      { id: 'all', label: 'All Time' }
                    ]
                      .map(
                        opt => `
                        <a href="${rangeHref(opt.id)}"
                           class="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition border ${
                             timeCtx.range === opt.id
                               ? 'bg-[#FFAA00] text-black border-[#FFAA00] shadow-md shadow-amber-500/10'
                               : 'bg-slate-950/70 text-slate-400 border-slate-800 hover:text-white hover:border-slate-700'
                           }">${opt.label}</a>
                    `
                      )
                      .join('')}
                    <button type="button"
                            id="customRangeToggle"
                            class="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition border cursor-pointer ${
                              timeCtx.range === 'custom'
                                ? 'bg-[#FFAA00] text-black border-[#FFAA00]'
                                : 'bg-slate-950/70 text-slate-400 border-slate-800 hover:text-white hover:border-slate-700'
                            }">Custom</button>
                </div>

                <form method="GET" action="/metrics" id="customRangeForm" class="${
                  timeCtx.range === 'custom' ? 'flex' : 'hidden'
                } items-center gap-2 flex-wrap m-0">
                    <input type="hidden" name="guild" value="${sanitize(selectedGuildId)}">
                    <input type="hidden" name="range" value="custom">
                    <input type="date" name="from" value="${sanitize(
                      timeCtx.resolvedFrom
                    )}" required class="bg-slate-950 border border-slate-800 focus:border-[#FFAA00] text-white text-[11px] font-bold px-2.5 py-1.5 rounded-lg outline-none">
                    <span class="text-[10px] text-slate-500 font-bold">to</span>
                    <input type="date" name="to" value="${sanitize(
                      timeCtx.resolvedTo
                    )}" required class="bg-slate-950 border border-slate-800 focus:border-[#FFAA00] text-white text-[11px] font-bold px-2.5 py-1.5 rounded-lg outline-none">
                    <button type="submit" class="bg-[#FFAA00] hover:bg-[#FFC040] text-black px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider cursor-pointer transition">Apply</button>
                </form>

                <span class="text-[10px] mono text-slate-500">${sanitize(
                  rangeLabelMap[timeCtx.range]
                )} • ${timeCtx.buckets.length} ${
                  timeCtx.granularity
                }${timeCtx.buckets.length === 1 ? '' : 's'}</span>
            </div>

            <!-- Top Stats -->
            <div class="grid grid-cols-2 md:grid-cols-5 gap-4 mb-6">
                ${[
                  {
                    label: 'Threads',
                    value: rangeNewCount,
                    sub: `${totalThreadsAllTime.toLocaleString()} all time`
                  },
                  {
                    label: 'Answered',
                    value: rangeAnsweredCount,
                    sub: `${
                      rangeNewCount > 0
                        ? Math.min(
                            100,
                            Math.round((rangeAnsweredCount / rangeNewCount) * 100)
                          )
                        : 0
                    }% in range`
                  },
                  {
                    label: 'Newly Unanswered',
                    value: newlyUnanswered24hCount,
                    sub: `${unansweredThreads.length} open unanswered`
                  },
                  {
                    label: 'Resolved',
                    value: totalResolved,
                    sub: `${resolutionRate}% rate • ${totalAutoClose} auto`
                  },
                  {
                    label: 'Escalations',
                    value: totalEscalations,
                    sub: `${totalSnippets.toLocaleString()} snippet uses`
                  }
                ]
                  .map(
                    s => `
                    <div class="bg-slate-900/40 border border-slate-800 rounded-xl p-5">
                        <p class="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">${
                          s.label
                        }</p>
                        <p class="text-3xl font-black text-white">${s.value.toLocaleString()}</p>
                        <p class="text-[9px] text-slate-600 uppercase font-bold mt-1">${
                          s.sub
                        }</p>
                    </div>
                `
                  )
                  .join('')}
            </div>

            <!-- Graphs Row: Thread Activity (New vs Answered) + Average Response Time -->
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
                <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-6">
                    <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
                        <div>
                            <h3 class="text-[10px] font-black text-slate-400 uppercase tracking-widest">Thread Activity — ${sanitize(
                              rangeLabelMap[timeCtx.range]
                            )}</h3>
                            <p class="text-[10px] text-slate-600 mt-0.5">Created threads vs. answered threads</p>
                        </div>
                        <div class="flex items-center gap-3 text-[10px] font-bold">
                            <span class="inline-flex items-center gap-1.5 text-slate-300">
                                <span class="w-2.5 h-2.5 rounded-full bg-[#FFAA00]"></span>
                                New (${rangeNewCount})
                            </span>
                            <span class="inline-flex items-center gap-1.5 text-slate-300">
                                <span class="w-2.5 h-2.5 rounded-full bg-emerald-500"></span>
                                Answered (${rangeAnsweredCount})
                            </span>
                        </div>
                    </div>
                    ${
                      rangeNewCount === 0 && rangeAnsweredCount === 0
                        ? `
                        <div class="h-56 flex flex-col items-center justify-center text-center border border-dashed border-slate-800 rounded-xl px-4">
                            <p class="text-slate-500 text-xs font-bold">No thread activity in ${sanitize(
                              rangeLabelMap[timeCtx.range]
                            )}.</p>
                            ${
                              timeCtx.range !== 'all'
                                ? `<a href="${rangeHref(
                                    'all'
                                  )}" class="mt-3 text-[10px] font-black uppercase tracking-wider text-[#FFAA00] hover:underline">Switch to All Time →</a>`
                                : ''
                            }
                        </div>`
                        : renderSvgActivityChart(
                            'threadActivityChart',
                            timeCtx.buckets,
                            newSeries,
                            answeredSeries
                          )
                    }
                </div>

                <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-6">
                    <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
                        <div>
                            <h3 class="text-[10px] font-black text-slate-400 uppercase tracking-widest">Average Response Time — ${sanitize(
                              rangeLabelMap[timeCtx.range]
                            )}</h3>
                            <p class="text-[10px] text-slate-600 mt-0.5">${
                              periodRespCount > 0
                                ? `Period avg: ${formatDurationShort(
                                    periodAvgMs
                                  )} across ${periodRespCount} thread${
                                    periodRespCount === 1 ? '' : 's'
                                  }`
                                : 'First helper response speed (under 24h)'
                            }</p>
                        </div>
                        <div class="flex items-center gap-3 text-[10px] font-bold">
                            <span class="inline-flex items-center gap-1.5 text-slate-300">
                                <span class="w-2.5 h-2.5 rounded-sm bg-sky-400"></span>
                                Avg Time
                            </span>
                            <span class="inline-flex items-center gap-1.5 text-slate-400">
                                <span class="w-3 border-t-2 border-dashed border-[#FFAA00]"></span>
                                Period Avg
                            </span>
                        </div>
                    </div>
                    ${
                      periodRespCount === 0
                        ? `
                        <div class="h-56 flex flex-col items-center justify-center text-center border border-dashed border-slate-800 rounded-xl px-4">
                            <p class="text-slate-500 text-xs font-bold">No timed responses recorded in ${sanitize(
                              rangeLabelMap[timeCtx.range]
                            )}.</p>
                            ${
                              timeCtx.range !== 'all'
                                ? `<a href="${rangeHref(
                                    'all'
                                  )}" class="mt-3 text-[10px] font-black uppercase tracking-wider text-[#FFAA00] hover:underline">Switch to All Time →</a>`
                                : ''
                            }
                        </div>`
                        : renderSvgResponseTimeChart(
                            'responseTimeChart',
                            timeCtx.buckets,
                            responseBucketStats,
                            periodAvgMs
                          )
                    }
                </div>
            </div>

            <!-- Thread Activity Highlights: Most Active This Week + Most Popular + Newly Unanswered -->
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
                <!-- Most Active This Week & Popular Threads -->
                <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 flex flex-col gap-5">
                    <div>
                        <div class="flex items-center justify-between mb-3">
                            <h3 class="text-[10px] font-black text-slate-400 uppercase tracking-widest">Most Active Thread This Week</h3>
                            <span class="text-[9px] font-bold text-slate-500 uppercase">Last 7 Days</span>
                        </div>
                        ${
                          mostActiveThisWeek
                            ? `
                            <div class="bg-slate-950/70 border border-[#FFAA00]/30 rounded-xl p-4 flex items-center justify-between gap-4">
                                <div class="min-w-0 flex-1">
                                    <p class="text-sm font-black text-white truncate">${sanitize(
                                      mostActiveThisWeek.name
                                    )}</p>
                                    <div class="flex items-center gap-3 flex-wrap mt-1 text-[10px] text-slate-400">
                                        <span class="text-[#FFAA00] font-black">${
                                          weeklyMetricMode === 'events'
                                            ? `${mostActiveThisWeek.weeklyMsgs} msgs this week`
                                            : `${mostActiveThisWeek.msgCount} total msgs`
                                        }</span>
                                        ${
                                          weeklyMetricMode === 'events' &&
                                          totalWeeklyEventMsgs > 0
                                            ? `<span>${Math.round(
                                                (mostActiveThisWeek.weeklyMsgs /
                                                  totalWeeklyEventMsgs) *
                                                  100
                                              )}% of weekly traffic</span>`
                                            : ''
                                        }
                                        <span class="mono text-slate-500" data-timestamp="${mostActiveThisWeek.lastActiveAt}">--</span>
                                    </div>
                                </div>
                                <a href="https://discord.com/channels/${selectedGuildId}/${mostActiveThisWeek.threadId}" target="_blank"
                                   class="shrink-0 bg-[#FFAA00] hover:bg-[#FFC040] text-black px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wider transition">
                                    Open →
                                </a>
                            </div>
                        `
                            : `<p class="text-xs text-slate-600 italic bg-slate-950/40 border border-slate-800/60 rounded-xl p-4">No thread message activity recorded this week yet.</p>`
                        }
                    </div>

                    <div>
                        <div class="flex items-center justify-between mb-3">
                            <h3 class="text-[10px] font-black text-slate-400 uppercase tracking-widest">Most Popular Threads</h3>
                            <span class="text-[9px] font-bold text-slate-600 uppercase">Messages & Relative Share</span>
                        </div>
                        ${
                          popularThreads.length > 0
                            ? `
                            <div class="space-y-2.5">
                                ${popularThreads
                                  .map((t, idx) => {
                                    const maxMsgs = popularThreads[0].msgCount
                                    const pct = Math.max(
                                      6,
                                      Math.round((t.msgCount / maxMsgs) * 100)
                                    )
                                    const relMult =
                                      avgThreadMessages > 0
                                        ? (t.msgCount / avgThreadMessages).toFixed(1)
                                        : '1.0'
                                    return `
                                    <div class="bg-slate-950/50 border border-slate-800/70 rounded-xl p-3 impulse-density-row">
                                        <div class="flex items-center justify-between gap-2 mb-1.5">
                                            <a href="https://discord.com/channels/${selectedGuildId}/${t.threadId}" target="_blank"
                                               class="text-xs font-bold text-white hover:text-[#FFAA00] truncate flex-1 transition">
                                                <span class="text-slate-500 mono mr-1.5">#${
                                                  idx + 1
                                                }</span>${sanitize(t.name)}
                                            </a>
                                            <div class="flex items-center gap-2 shrink-0">
                                                ${
                                                  t.weeklyMsgs > 0
                                                    ? `<span class="text-[9px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded">+${t.weeklyMsgs} wk</span>`
                                                    : ''
                                                }
                                                <span class="text-[10px] font-black text-[#FFAA00] mono">${t.msgCount} msgs</span>
                                                <span class="text-[9px] text-slate-500 mono">${relMult}x avg</span>
                                            </div>
                                        </div>
                                        <div class="w-full bg-slate-800/80 rounded-full h-1.5">
                                            <div class="bg-[#FFAA00] h-1.5 rounded-full transition-all" style="width: ${pct}%"></div>
                                        </div>
                                    </div>`
                                  })
                                  .join('')}
                            </div>
                        `
                            : `<p class="text-xs text-slate-600 italic py-4 text-center">No thread message counts recorded yet.</p>`
                        }
                    </div>
                </div>

                <!-- Newly Unanswered Threads -->
                <div class="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden flex flex-col">
                    <div class="p-5 border-b border-slate-800 flex items-center justify-between gap-3">
                        <div class="flex items-center gap-2.5">
                            <span class="w-2 h-2 rounded-full ${
                              unansweredThreads.length > 0
                                ? 'bg-[#FFAA00] animate-pulse'
                                : 'bg-emerald-500'
                            }"></span>
                            <h3 class="text-[10px] font-black text-slate-300 uppercase tracking-widest">
                                Newly Unanswered Threads (${unansweredThreads.length})
                            </h3>
                        </div>
                        <span class="text-[9px] font-bold uppercase text-slate-500">${newlyUnanswered24hCount} under 24h</span>
                    </div>
                    ${
                      unansweredThreads.length === 0
                        ? `<div class="flex-1 flex flex-col items-center justify-center p-8 text-center">
                               <p class="text-xs font-bold text-emerald-400 uppercase tracking-wider">All caught up!</p>
                               <p class="text-[11px] text-slate-600 mt-1">No open threads are waiting for a first response.</p>
                           </div>`
                        : `<div class="divide-y divide-slate-800/40 max-h-[420px] overflow-y-auto">
                            ${unansweredThreads
                              .slice(0, 12)
                              .map(t => {
                                const isNew = nowMs - t.createdAt < 86400000
                                return `
                                <div class="p-4 impulse-density-row hover:bg-white/5 transition flex items-center justify-between gap-3">
                                    <div class="min-w-0 flex-1">
                                        <div class="flex items-center gap-2">
                                            <span class="px-1.5 py-0.5 rounded border text-[8px] font-black uppercase shrink-0 ${
                                              isNew
                                                ? 'bg-[#FFAA00]/15 text-[#FFAA00] border-[#FFAA00]/30'
                                                : 'bg-red-500/10 text-red-400 border-red-500/30'
                                            }">${isNew ? 'New' : '24h+'}</span>
                                            <p class="text-xs font-bold text-white truncate">${sanitize(
                                              t.name
                                            )}</p>
                                        </div>
                                        <div class="flex items-center gap-2.5 mt-1 text-[10px] text-slate-500">
                                            <span class="mono" data-timestamp="${t.createdAt}">--</span>
                                            <span>•</span>
                                            <span>${t.msgCount} msg${
                                              t.msgCount === 1 ? '' : 's'
                                            }</span>
                                        </div>
                                    </div>
                                    <a href="https://discord.com/channels/${selectedGuildId}/${t.threadId}" target="_blank"
                                       class="shrink-0 text-[9px] font-black uppercase tracking-widest text-[#FFAA00] hover:text-amber-300 border border-[#FFAA00]/30 px-3 py-1.5 rounded-lg transition">
                                        Answer →
                                    </a>
                                </div>`
                              })
                              .join('')}
                        </div>`
                    }
                </div>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
                <!-- Response Time -->
                <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-6">
                    <h3 class="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-5">Response Time</h3>
                    <div class="text-center py-4">
                        <p class="text-4xl font-black text-[#FFAA00] mb-2">${avgResponseDisplay}</p>
                        <p class="text-[10px] text-slate-500 uppercase font-bold tracking-wider">Average first helper response</p>
                        <p class="text-[9px] text-slate-600 mt-1">Based on ${
                          periodRespCount > 0 ? periodRespCount : responseTimes.length
                        } threads with responses</p>
                    </div>

                    ${
                      topResponders.length > 0
                        ? `
                    <div class="mt-6">
                        <div class="flex items-center justify-between mb-3">
                            <p class="text-[10px] font-black text-slate-400 uppercase tracking-widest">Top Responders</p>
                            <a href="/metrics/leaderboard?guild=${selectedGuildId}" class="text-[10px] font-black text-[#FFAA00] bg-[#FFAA00]/10 border border-[#FFAA00]/30 hover:bg-[#FFAA00] hover:text-black px-3 py-1 rounded-lg uppercase tracking-wider transition">Full Board →</a>
                        </div>
                        <div class="space-y-2">
                        ${topResponders
                          .slice(0, 5)
                          .map((r, i) => {
                            const gradient =
                              r.profile?.banner_gradient ||
                              'linear-gradient(135deg, #1e293b, #0f172a)'
                            const badge = r.profile?.badge || ''
                            const bio = r.profile?.bio || ''
                            const rankMedal = renderRankMedal(i, 'w-5 h-5')
                            return `
                            <div class="rounded-xl overflow-hidden border border-slate-800 hover:border-[#FFAA00]/30 transition group">
                                <div class="h-8 w-full" style="background: ${sanitize(
                                  gradient
                                )}"></div>
                                <div class="bg-slate-900/60 px-4 pb-3 pt-0 flex items-center justify-between">
                                    <div class="flex items-center gap-3 -mt-4">
                                        <div class="relative">
                                            <img src="${
                                              r.avatar
                                            }" class="w-10 h-10 rounded-full border-2 border-slate-900">
                                            ${
                                              rankMedal
                                                ? `<span class="absolute -top-1.5 -left-1.5">${rankMedal}</span>`
                                                : `<span class="absolute -top-1 -left-1 text-[10px] font-black bg-slate-900 rounded-full w-5 h-5 flex items-center justify-center border border-slate-700 text-slate-500">${
                                                    i + 1
                                                  }</span>`
                                            }
                                        </div>
                                        <div class="mt-4">
                                            <p class="text-xs font-black text-white flex items-center gap-1.5">${sanitize(
                                              r.name
                                            )} ${renderBadge(badge, 'w-4 h-4')}</p>
                                            ${
                                              bio
                                                ? `<p class="text-[9px] text-slate-500 italic truncate max-w-[180px]">${sanitize(
                                                    bio
                                                  )}</p>`
                                                : ''
                                            }
                                        </div>
                                    </div>
                                    <div class="flex items-center gap-3 mt-2">
                                        <div class="text-right">
                                            <p class="text-lg font-black text-[#FFAA00]">${
                                              r.count
                                            }</p>
                                            <p class="text-[8px] text-slate-600 uppercase font-bold">responses</p>
                                        </div>
                                        <div class="w-16 bg-slate-800 rounded-full h-1.5 hidden md:block">
                                            <div class="h-1.5 rounded-full" style="width: ${Math.round(
                                              (r.count /
                                                topResponders[0].count) *
                                                100
                                            )}%; background: ${
                              r.profile?.banner_color || '#FFAA00'
                            }"></div>
                                        </div>
                                    </div>
                                </div>
                            </div>`
                          })
                          .join('')}
                        </div>
                    </div>`
                        : ''
                    }
                </div>

                <!-- Action Breakdown -->
                <div class="bg-slate-900/40 border border-slate-800 rounded-2xl p-6">
                    <h3 class="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-5">Action Breakdown</h3>
                    <div class="space-y-3">
                        ${
                          actionCounts.length === 0
                            ? '<p class="text-xs text-slate-600 italic py-6 text-center">No audit actions recorded yet.</p>'
                            : actionCounts
                                .map(a => {
                                  const maxCount = actionCounts[0].count
                                  const pct = Math.round(
                                    (a.count / maxCount) * 100
                                  )
                                  return `
                            <div>
                                <div class="flex justify-between mb-1">
                                    <span class="text-[10px] font-black text-slate-400 uppercase">${a.action.replace(
                                      /_/g,
                                      ' '
                                    )}</span>
                                    <span class="text-[10px] font-black text-white">${a.count.toLocaleString()}</span>
                                </div>
                                <div class="w-full bg-slate-800 rounded-full h-1.5">
                                    <div class="bg-[#FFAA00] h-1.5 rounded-full transition-all" style="width: ${pct}%"></div>
                                </div>
                            </div>`
                                })
                                .join('')
                        }
                    </div>
                </div>
            </div>

            <!-- Active Escalations -->
            ${(() => {
              const activeEscalations = db
                .prepare(
                  `
                    SELECT tt.thread_id, tt.guild_id, tt.created_at, tt.escalation_sent,
                           al.details
                    FROM thread_tracking tt
                    LEFT JOIN (
                        SELECT thread_id, details, MAX(timestamp) as latest
                        FROM audit_logs WHERE action = 'ESCALATION'
                        GROUP BY thread_id
                    ) al ON al.thread_id = tt.thread_id
                    WHERE tt.guild_id = ? AND tt.escalation_sent = 1 AND COALESCE(tt.closed, 0) = 0
                    ORDER BY tt.created_at ASC
                    LIMIT 20
                `
                )
                .all(selectedGuildId)

              if (activeEscalations.length === 0) return ''

              return `
                <div class="bg-slate-900/40 border border-red-900/30 rounded-2xl overflow-hidden mt-6">
                    <div class="p-5 border-b border-red-900/30 bg-red-900/10 flex items-center justify-between">
                        <div class="flex items-center gap-3">
                            <div class="w-2 h-2 rounded-full bg-red-500 animate-pulse"></div>
                            <h3 class="text-sm font-black text-red-400 uppercase tracking-tight">
                                Needs Attention — ${
                                  activeEscalations.length
                                } Unanswered Thread${
                activeEscalations.length !== 1 ? 's' : ''
              } (24h+)
                            </h3>
                        </div>
                        <span class="text-[9px] text-red-500 font-bold uppercase tracking-widest">No helpers have responded</span>
                    </div>
                    <div class="divide-y divide-slate-800/40">
                        ${activeEscalations
                          .map(
                            e => `
                            <div class="p-4 impulse-density-row hover:bg-red-900/5 transition flex items-center justify-between gap-4">
                                <div class="flex-1 min-w-0">
                                    <p class="text-xs font-bold text-slate-200 truncate">${sanitize(
                                      e.details
                                        ?.split('|')[0]
                                        ?.replace('Unanswered 24h+: ', '') ||
                                        'Unknown thread'
                                    )}</p>
                                    <p class="text-[10px] text-slate-500 mt-0.5" data-timestamp="${sanitize(
                                      e.created_at
                                    )}" data-timestamp-style="opened">Opened ${new Date(
                                      e.created_at
                                    ).toLocaleString()}</p>
                                </div>
                                <a href="https://discord.com/channels/${selectedGuildId}/${
                              e.thread_id
                            }" 
                                   target="_blank"
                                   class="shrink-0 text-[9px] font-black uppercase tracking-widest text-red-400 hover:text-red-300 border border-red-900/40 hover:border-red-500/40 px-3 py-1.5 rounded-lg transition">
                                    View Thread →
                                </a>
                            </div>
                        `
                          )
                          .join('')}
                    </div>
                </div>`
            })()}

            <!-- Active Lock Timers & Thread Automation (merged from /threads) -->
            ${(() => {
              const activeTimers = db
                .prepare(
                  'SELECT thread_id, lock_at FROM pending_locks WHERE guild_id = ? ORDER BY lock_at ASC'
                )
                .all(selectedGuildId)
              const guildSettings = getSettings(selectedGuildId)
              const trackedTotal = db
                .prepare(
                  'SELECT COUNT(*) as count FROM thread_tracking WHERE guild_id = ? AND COALESCE(closed, 0) = 0'
                )
                .get(selectedGuildId).count

              return `
                <div class="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden mt-6">
                    <div class="p-5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                        <div class="flex items-center gap-3">
                            <div class="w-2 h-2 rounded-full ${
                              activeTimers.length > 0
                                ? 'bg-emerald-500 animate-pulse'
                                : 'bg-slate-600'
                            }"></div>
                            <h3 class="text-sm font-black text-white uppercase tracking-tight">
                                Active Lock Timers (${activeTimers.length})
                            </h3>
                        </div>
                        <div class="flex items-center gap-3 text-[10px] font-bold uppercase text-slate-500">
                            ${
                              guildSettings?.forum_id
                                ? `<span>Forum: <span class="text-[#FFAA00]">#${sanitize(
                                    getReadableName(
                                      guildSettings.forum_id,
                                      selectedGuildId
                                    )
                                  )}</span></span>`
                                : ''
                            }
                            <span>•</span>
                            <span>${trackedTotal} Tracked</span>
                        </div>
                    </div>
                    ${
                      activeTimers.length === 0
                        ? `<p class="text-center text-slate-600 py-10 text-xs italic">All clear — no pending 30m thread lock timers.</p>`
                        : `<div class="divide-y divide-slate-800/40">
                            ${activeTimers
                              .map(
                                t => `
                                <div class="p-4 impulse-density-row hover:bg-white/5 transition flex flex-wrap items-center justify-between gap-4">
                                    <div class="min-w-0 flex-1">
                                        <p class="text-xs font-bold text-white truncate">${sanitize(
                                          getReadableName(
                                            t.thread_id,
                                            selectedGuildId
                                          )
                                        )}</p>
                                        <p class="text-[10px] text-slate-500 mono mt-0.5">ID: …${t.thread_id.slice(
                                          -8
                                        )}</p>
                                    </div>
                                    <div class="flex items-center gap-4 shrink-0">
                                        <div class="text-right">
                                            <p class="text-[9px] text-slate-500 uppercase font-bold">Locks In</p>
                                            <p class="text-sm font-black text-emerald-400 mono" data-expire="${
                                              t.lock_at
                                            }">--:--</p>
                                        </div>
                                        <a href="https://discord.com/channels/${selectedGuildId}/${
                                  t.thread_id
                                }" target="_blank"
                                           class="text-[9px] font-black uppercase tracking-widest text-[#FFAA00] hover:text-amber-300 border border-[#FFAA00]/30 px-3 py-1.5 rounded-lg transition">
                                            View →
                                        </a>
                                    </div>
                                </div>
                            `
                              )
                              .join('')}
                        </div>`
                    }
                </div>`
            })()}

        </div>
        <script>
            (function () {
                var toggleBtn = document.getElementById('customRangeToggle');
                var customForm = document.getElementById('customRangeForm');
                if (toggleBtn && customForm) {
                    toggleBtn.addEventListener('click', function () {
                        customForm.classList.toggle('hidden');
                        customForm.classList.toggle('flex');
                    });
                }

                document.querySelectorAll('[data-chart-root]').forEach(function (root) {
                    var guide = root.querySelector('[data-chart-guide]');
                    var tooltip = root.querySelector('[data-chart-tooltip]');
                    if (!tooltip) return;

                    function showTip(rect) {
                        var raw = rect.getAttribute('data-chart-tip');
                        var x = rect.getAttribute('data-chart-x');
                        if (!raw) return;
                        var data;
                        try { data = JSON.parse(raw); } catch (e) { return; }

                        if (guide && x) {
                            guide.setAttribute('x1', x);
                            guide.setAttribute('x2', x);
                            guide.setAttribute('opacity', '0.55');
                        }

                        tooltip.textContent = '';
                        var hdr = document.createElement('div');
                        hdr.className = 'font-black text-white mb-1 mono';
                        hdr.textContent = data.label || '';
                        tooltip.appendChild(hdr);

                        (data.items || []).forEach(function (item) {
                            var row = document.createElement('div');
                            row.className = 'flex items-center justify-between gap-3';
                            var left = document.createElement('span');
                            left.className = 'flex items-center gap-1.5 text-slate-300';
                            var dot = document.createElement('span');
                            dot.className = 'w-2 h-2 rounded-full inline-block shrink-0';
                            dot.style.background = item.color || 'var(--accent)';
                            var nameSpan = document.createElement('span');
                            nameSpan.textContent = item.name;
                            left.appendChild(dot);
                            left.appendChild(nameSpan);

                            var val = document.createElement('span');
                            val.className = 'font-black text-white mono';
                            val.textContent = String(item.value);

                            row.appendChild(left);
                            row.appendChild(val);
                            tooltip.appendChild(row);
                        });

                        tooltip.classList.remove('hidden');
                        if (data.xPct > 65) {
                            tooltip.style.left = '';
                            tooltip.style.right = Math.max(4, 100 - data.xPct + 2) + '%';
                        } else {
                            tooltip.style.right = '';
                            tooltip.style.left = Math.min(72, data.xPct + 2) + '%';
                        }
                    }

                    function hideTip() {
                        tooltip.classList.add('hidden');
                        if (guide) guide.setAttribute('opacity', '0');
                    }

                    root.querySelectorAll('[data-chart-tip]').forEach(function (rect) {
                        rect.addEventListener('mouseenter', function () { showTip(rect); });
                        rect.addEventListener('click', function () { showTip(rect); });
                    });
                    root.addEventListener('mouseleave', hideTip);
                });
            })();
        </script>
        </body></html>
    `)
})

app.get('/commands', (req, res) => {
  const isOwner = req.isAuthenticated() && req.user?.id === process.env.ADMIN_DISCORD_ID

  const sections = [
    {
      title: 'Thread & General Commands',
      badge: 'Everyone / Thread OP',
      badgeClass: 'text-emerald-400 border-emerald-500/20 bg-emerald-500/10',
      commands: [
        { name: '/info', usage: '/info', desc: 'Shows bot configuration, forum channel, helper roles, active timers, and tags for this server.' },
        { name: '/resolved', usage: '/resolved', desc: 'Marks the current thread as resolved and schedules an automatic lock in 30 minutes. (Thread OP, Helpers, Admins)' },
        { name: '/cancel', usage: '/cancel', desc: 'Cancels a pending 30-minute lock timer or resets a 24-day inactivity warning. (Thread OP, Helpers, Admins)' },
        { name: '/link', usage: '/link url:<url>', desc: 'Attaches a URL to your thread so members can react with 🔗 on the starter post to get it via DM. (Thread OP only)' },
        { name: '/removelink', usage: '/removelink', desc: 'Removes the attached link and 🔗 reaction from the current thread. (Thread OP, Helpers, Admins)' },
        { name: '/snippet', usage: '/snippet name:<name>', desc: 'Sends a saved reusable embed snippet created on the dashboard.' },
        { name: '/icr', usage: '/icr opponent:@user', desc: 'Challenges another member to Impulse / Chain / Repeat (Command Block Rock-Paper-Scissors).' },
        { name: '/hangman', usage: '/hangman', desc: 'Starts an interactive Bedrock Command Hangman game with buttons and an optional Hint button.' }
      ]
    },
    {
      title: 'Helper & Moderation Commands',
      badge: 'Helpers / Staff',
      badgeClass: 'text-[#FFAA00] border-[#FFAA00]/20 bg-[#FFAA00]/10',
      commands: [
        { name: '/duplicate', usage: '/duplicate link:<url>', desc: 'Tags the thread as Duplicate, posts the original thread link, and locks it immediately. (Helpers, Admins)' },
        { name: '/reactmessage', usage: '/reactmessage user:<@user> count:<num> reaction:<emoji> message:<text>', desc: 'Sets an auto-reply trigger when a user’s message reaches a reaction threshold. (Manage Messages, Helpers, Admins)' },
        { name: '/blockuser', usage: '/blockuser user:<@user> [reason]', desc: 'Blocks a user from using Impulse Bot commands in this server. (Manage Messages, Helpers, Admins)' },
        { name: '/unblockuser', usage: '/unblockuser user:<@user>', desc: 'Unblocks a previously blocked or suspended user in this server. (Manage Messages, Helpers, Admins)' },
        { name: '/suspend', usage: '/suspend user:<@user> duration:<1h|30m|7d|permanent> [reason]', desc: 'Temporarily or permanently suspends a user from bot commands in this server. (Manage Server, Helpers)' },
        { name: '/unsuspend', usage: '/unsuspend user:<@user>', desc: 'Lifts an active suspension in this server. (Manage Server, Helpers)' }
      ]
    },
    {
      title: 'Server Admin Commands',
      badge: 'Administrator',
      badgeClass: 'text-sky-400 border-sky-500/20 bg-sky-500/10',
      commands: [
        { name: '/setup', usage: '/setup forum:<#channel> helper_roles:<ids> resolved_tag:<tag> duplicate_tag:<tag> [unanswered_tag] [audit_channel]', desc: 'Configures the support forum, helper roles, forum tags (by ID or name), and optional audit log channel.' },
        { name: '/closethreads', usage: '/closethreads days:<num> [warn] [dry_run]', desc: 'Bulk-closes active forum threads older than X days, with optional warning embeds and dry-run preview.' }
      ]
    }
  ]

  if (isOwner) {
    sections.push({
      title: 'Bot Owner Commands',
      badge: 'Owner Only',
      badgeClass: 'text-rose-400 border-rose-500/20 bg-rose-500/10',
      commands: [
        { name: '/globalban', usage: '/globalban user:<@user> [reason]', desc: 'Globally blacklists a user from Impulse Bot across every server.' },
        { name: '/globalunban', usage: '/globalunban user:<@user>', desc: 'Removes a user from the global blacklist.' }
      ]
    })
  }

  res.send(`
    <html>
    ${getHead('Impulse | Command Reference')}
    <body class="bg-[#0b0f1a] text-slate-200 min-h-screen p-6 md:p-8">
        <div class="max-w-5xl mx-auto">
            ${req.isAuthenticated() ? getNav('overview', req) : `
                <div class="flex items-center justify-between mb-10">
                    <div class="flex items-center gap-3">
                        <img src="${client.user?.displayAvatarURL() || 'https://cdn.discordapp.com/embed/avatars/0.png'}" class="w-10 h-10 rounded-xl border border-[#FFAA00]/30">
                        <div>
                            <h1 class="text-lg font-black text-white uppercase tracking-tighter leading-none">Impulse</h1>
                            <p class="text-[8px] font-bold text-[#FFAA00] uppercase tracking-[0.25em]">Command Reference</p>
                        </div>
                    </div>
                    <a href="/" class="text-[10px] font-black uppercase tracking-widest text-[#FFAA00] border border-[#FFAA00]/30 px-4 py-2 rounded-xl hover:bg-[#FFAA00] hover:text-black transition">← Back to Dashboard</a>
                </div>
            `}

            <div class="flex flex-wrap items-center justify-between gap-4 mb-8">
                <div>
                    <h1 class="text-3xl font-black text-white uppercase tracking-tighter">Command <span class="text-[#FFAA00]">Reference</span></h1>
                    <p class="text-xs text-slate-500 uppercase font-bold tracking-widest">All available slash commands & permissions</p>
                </div>
                <a href="/" class="text-[10px] font-black text-slate-400 uppercase tracking-widest hover:text-white transition">← Back to Overview</a>
            </div>

            <div class="space-y-8">
                ${sections
                  .map(
                    sec => `
                    <div class="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
                        <div class="p-5 border-b border-slate-800 bg-slate-900/30 flex items-center justify-between gap-3">
                            <h2 class="text-sm font-black text-white uppercase tracking-tight">${sec.title}</h2>
                            <span class="text-[9px] font-black uppercase tracking-widest px-2.5 py-1 rounded-lg border ${sec.badgeClass}">${sec.badge}</span>
                        </div>
                        <div class="divide-y divide-slate-800/50">
                            ${sec.commands
                              .map(
                                cmd => `
                                <div class="p-4 sm:p-5 hover:bg-white/5 transition">
                                    <div class="flex flex-wrap items-center gap-2.5 mb-1.5">
                                        <span class="text-sm font-black text-[#FFAA00] mono">${cmd.name}</span>
                                        <code class="text-[10px] text-slate-400 bg-slate-950 px-2.5 py-0.5 rounded border border-slate-800 mono">${sanitize(cmd.usage)}</code>
                                    </div>
                                    <p class="text-xs text-slate-300 leading-relaxed">${cmd.desc}</p>
                                </div>
                            `
                              )
                              .join('')}
                        </div>
                    </div>
                `
                  )
                  .join('')}
            </div>
        </div>
    </body>
    </html>
  `)
})

app.use((req, res) => {
  res
    .status(404)
    .send(
      getErrorPage(
        'Page Not Found',
        'The system module you requested does not exist or has been moved.',
        '404'
      )
    )
})

app.listen(3000, '0.0.0.0')

// --- BOT EVENTS ---
const IMPULSE_COLOR = 0xffaa00

const activeBackfills = new Set()

async function backfillGuildThreads (
  guildId,
  { maxAgeDays = 30, fetchMessages = true } = {}
) {
  if (activeBackfills.has(guildId)) return { skipped: true }
  activeBackfills.add(guildId)

  try {
    const settings = getSettings(guildId)
    if (!settings?.forum_id) return { threadsScanned: 0, messagesScanned: 0 }

    const guild = client.guilds.cache.get(guildId)
    if (!guild) return { threadsScanned: 0, messagesScanned: 0 }

    const forumChannel = await guild.channels
      .fetch(settings.forum_id)
      .catch(() => null)
    if (!forumChannel || !forumChannel.isThreadOnly()) {
      return { threadsScanned: 0, messagesScanned: 0 }
    }

    const cutoffMs = Date.now() - maxAgeDays * 86400000
    const discovered = new Map()

    const activeRes = await forumChannel.threads.fetchActive().catch(() => null)
    if (activeRes?.threads) {
      for (const [tid, thread] of activeRes.threads) {
        discovered.set(tid, thread)
      }
    }

    let before = undefined
    for (let page = 0; page < 10; page++) {
      const archivedRes = await forumChannel.threads
        .fetchArchived({ type: 'public', limit: 100, before })
        .catch(() => null)
      if (!archivedRes?.threads || archivedRes.threads.size === 0) break

      let oldestInPage = Infinity
      for (const [tid, thread] of archivedRes.threads) {
        const ts = thread.createdTimestamp || 0
        if (ts < oldestInPage) oldestInPage = ts
        if (ts >= cutoffMs && !discovered.has(tid)) {
          discovered.set(tid, thread)
        }
      }

      if (!archivedRes.hasMore || oldestInPage < cutoffMs) break
      before = archivedRes.threads.lastKey()
      if (!before) break
      await sleep(250)
    }

    const upsertMeta = db.prepare(
      `INSERT INTO thread_tracking (
         thread_id, guild_id, created_at, thread_name, message_count, last_message_at, closed, backfilled, pre_existing
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1)
       ON CONFLICT(thread_id) DO UPDATE SET
         thread_name = COALESCE(excluded.thread_name, thread_tracking.thread_name),
         message_count = MAX(COALESCE(thread_tracking.message_count, 0), excluded.message_count),
         last_message_at = COALESCE(thread_tracking.last_message_at, excluded.last_message_at),
         closed = CASE WHEN excluded.closed = 1 THEN 1 ELSE COALESCE(thread_tracking.closed, 0) END`
    )

    const threadList = [...discovered.values()].filter(
      t => (t.createdTimestamp || 0) >= cutoffMs || !t.archived
    )

    const upsertBatch = db.transaction(items => {
      for (const thread of items) {
        const tags = thread.appliedTags || []
        const isClosed =
          Boolean(thread.locked) ||
          Boolean(thread.archived) ||
          Boolean(settings.resolved_tag && tags.includes(settings.resolved_tag)) ||
          Boolean(settings.duplicate_tag && tags.includes(settings.duplicate_tag))
        const createdTs = thread.createdTimestamp || Date.now()
        upsertMeta.run(
          thread.id,
          guildId,
          createdTs,
          thread.name || null,
          thread.messageCount || 0,
          createdTs,
          isClosed ? 1 : 0
        )
      }
    })
    upsertBatch(threadList)

    let messagesScanned = 0
    if (fetchMessages) {
      const candidates = threadList
        .filter(t => (t.createdTimestamp || 0) >= cutoffMs)
        .filter(t => {
          const row = db
            .prepare(
              'SELECT backfilled, first_response_at FROM thread_tracking WHERE thread_id = ?'
            )
            .get(t.id)
          return row && !row.backfilled
        })
        .slice(0, 400)

      const hasEventsStmt = db.prepare(
        'SELECT 1 FROM thread_message_events WHERE thread_id = ? LIMIT 1'
      )
      const insertMsgEvent = db.prepare(
        'INSERT INTO thread_message_events (thread_id, guild_id, user_id, created_at) VALUES (?, ?, ?, ?)'
      )
      const markBackfilled = db.prepare(
        `UPDATE thread_tracking
         SET backfilled = 1,
             first_response_at = COALESCE(first_response_at, ?),
             first_responder_id = COALESCE(first_responder_id, ?),
             last_message_at = MAX(COALESCE(last_message_at, 0), ?),
             message_count = MAX(COALESCE(message_count, 0), ?)
         WHERE thread_id = ?`
      )

      for (const thread of candidates) {
        try {
          let fetched = await thread.messages
            .fetch({ after: thread.id, limit: 100 })
            .catch(() => null)
          if (!fetched || fetched.size === 0) {
            fetched = await thread.messages.fetch({ limit: 100 }).catch(() => null)
          }

          if (!fetched) {
            db.prepare(
              'UPDATE thread_tracking SET backfilled = 1 WHERE thread_id = ?'
            ).run(thread.id)
            await sleep(300)
            continue
          }

          const sortedMsgs = [...fetched.values()].sort(
            (a, b) => a.createdTimestamp - b.createdTimestamp
          )
          const humanMsgs = sortedMsgs.filter(m => m.author && !m.author.bot)
          const seenAuthors = new Set()
          for (const m of humanMsgs) {
            if (!seenAuthors.has(m.author.id)) {
              seenAuthors.add(m.author.id)
              cacheDiscordUser(m.author)
            }
          }

          const threadCreatedAt = thread.createdTimestamp || Date.now()
          const firstReply = humanMsgs.find(
            m => m.author.id !== thread.ownerId && m.id !== thread.id
          )
          let firstRespAt = null
          let firstRespId = null
          if (firstReply) {
            const diff = firstReply.createdTimestamp - threadCreatedAt
            firstRespAt = firstReply.createdTimestamp
            if (diff >= 0 && diff <= 86400000) {
              firstRespId = firstReply.author.id
            }
          }

          const lastMsgAt =
            sortedMsgs.length > 0
              ? sortedMsgs[sortedMsgs.length - 1].createdTimestamp
              : threadCreatedAt

          const alreadyHasEvents = Boolean(hasEventsStmt.get(thread.id))
          const commitThread = db.transaction(() => {
            if (!alreadyHasEvents) {
              for (const m of humanMsgs) {
                insertMsgEvent.run(
                  thread.id,
                  guildId,
                  m.author.id,
                  m.createdTimestamp
                )
              }
            }
            markBackfilled.run(
              firstRespAt,
              firstRespId,
              lastMsgAt,
              Math.max(thread.messageCount || 0, humanMsgs.length),
              thread.id
            )
          })
          commitThread()
          messagesScanned++
        } catch (err) {
          console.error(`Backfill message scan error (${thread.id}):`, err.message)
        }
        await sleep(350)
      }
    }

    console.log(
      `✅ ${guild.name}: 30d backfill synced ${threadList.length} threads (${messagesScanned} scanned)`
    )
    return { threadsScanned: threadList.length, messagesScanned }
  } finally {
    activeBackfills.delete(guildId)
  }
}

client.once('clientReady', async c => {
  console.log(`✅ Logged in as ${c.user.tag}`)

  // Background 30-day thread sync across configured servers
  const allSettings = db.prepare('SELECT * FROM guild_settings').all()
  ;(async () => {
    console.log('📊 Syncing 30-day thread history across configured guilds...')
    for (const settings of allSettings) {
      await backfillGuildThreads(settings.guild_id, {
        maxAgeDays: 30,
        fetchMessages: true
      }).catch(e =>
        console.error(`Backfill error for ${settings.guild_id}:`, e.message)
      )
    }
    console.log('✅ Initial 30-day thread sync complete!')
  })()

  // Timer for locking resolved threads (every 1 minute)
  setInterval(async () => {
    const rows = db
      .prepare('SELECT * FROM pending_locks WHERE lock_at <= ?')
      .all(Date.now())
    for (const row of rows) {
      const settings = getSettings(row.guild_id)
      if (!settings) continue
      try {
        const thread = await client.channels.fetch(row.thread_id)
        if (thread) {
          await thread.setAppliedTags([settings.resolved_tag])
          await thread.setLocked(true)

          const lockEmbed = new EmbedBuilder()
            .setTitle('🔒 Thread Locked')
            .setDescription(
              `This thread was marked as resolved and has now been locked as of <t:${Math.floor(
                Date.now() / 1000
              )}:F>. Thank you for using our support forum!`
            )
            .setColor(IMPULSE_COLOR)
            .setTimestamp()
            .setFooter({ text: 'Impulse Bot • Automated Lock' })

          await thread.send({ embeds: [lockEmbed] })
          logAction(row.guild_id, 'LOCK', `Locked thread: ${thread.name}`)
          await logToDiscord(
            row.guild_id,
            'LOCK',
            `Thread auto-locked: **${thread.name}**`
          )
        }
      } catch (e) {
        console.error('Lock error:', e)
      }
      db.prepare('UPDATE thread_tracking SET closed = 1 WHERE thread_id = ?').run(
        row.thread_id
      )
      db.prepare('DELETE FROM pending_locks WHERE thread_id = ?').run(
        row.thread_id
      )
    }
  }, 60000)

  setInterval(async () => {
    await checkStaleThreads()
  }, 6 * 60 * 60 * 1000)

  // Daily pruning of audit_logs older than 90 days
  setInterval(() => {
    try {
      db.prepare(
        "DELETE FROM audit_logs WHERE timestamp < datetime('now', '-90 days')"
      ).run()
    } catch (e) {
      console.error('Log pruning error:', e.message)
    }
  }, 24 * 60 * 60 * 1000)

  await checkStaleThreads()
})

// Sends messages in chunks to avoid Discord rate limits
async function sleep (ms) {
  return new Promise(r => setTimeout(r, ms))
}

async function processInChunks (items, handler, chunkSize = 5, delayMs = 1500) {
  let processed = 0,
    failed = 0
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize)
    await Promise.allSettled(
      chunk.map(async item => {
        try {
          await handler(item)
          processed++
        } catch (e) {
          console.error('Chunk handler error:', e.message)
          failed++
        }
      })
    )
    if (i + chunkSize < items.length) await sleep(delayMs)
  }
  return { processed, failed }
}

async function checkStaleThreads () {
  console.log('🔍 Checking for stale threads...')

  const warningThreshold = Date.now() - 24 * 24 * 60 * 60 * 1000
  const closeThreshold = Date.now() - 30 * 24 * 60 * 60 * 1000

  // 1. WARNING PHASE (exempts pre_existing backfilled threads)
  const threadsNeedingWarning = db
    .prepare(
      `
        SELECT * FROM thread_tracking 
        WHERE created_at <= ? 
        AND stale_warning_sent = 0
        AND COALESCE(closed, 0) = 0
        AND COALESCE(pre_existing, 0) = 0
        AND (last_renewed_at IS NULL OR last_renewed_at <= ?)
    `
    )
    .all(warningThreshold, warningThreshold)

  console.log(`⚠️  ${threadsNeedingWarning.length} threads need stale warnings`)

  await processInChunks(
    threadsNeedingWarning,
    async tracked => {
      const settings = getSettings(tracked.guild_id)
      if (!settings) return

      const thread = await client.channels
        .fetch(tracked.thread_id)
        .catch(() => null)
      if (!thread || thread.locked || thread.archived) {
        db.prepare('UPDATE thread_tracking SET closed = 1 WHERE thread_id = ?').run(
          tracked.thread_id
        )
        return
      }
      if (thread.appliedTags.includes(settings.resolved_tag)) {
        db.prepare('UPDATE thread_tracking SET closed = 1 WHERE thread_id = ?').run(
          tracked.thread_id
        )
        return
      }

      const closeTime = Math.floor((Date.now() + 6 * 24 * 60 * 60 * 1000) / 1000)
      const warningEmbed = new EmbedBuilder()
        .setTitle('⚠️ Thread Inactivity Warning')
        .setDescription(
          `Hey <@${
            thread.ownerId
          }>! This thread has been inactive since <t:${Math.floor(
            tracked.created_at / 1000
          )}:D> and will be automatically closed <t:${closeTime}:R> at <t:${closeTime}:t>.\n\n` +
            `**To keep this thread open:**\n• Reply to this thread, OR\n• Use \`/cancel\` to renew it\n\n` +
            `If you no longer need help, you can ignore this.`
        )
        .setColor(0xf59e0b)
        .setTimestamp()
        .setFooter({ text: 'Impulse Bot • Stale Thread Warning' })

      await thread.send({
        content: `<@${thread.ownerId}>`,
        embeds: [warningEmbed]
      })
      db.prepare(
        'UPDATE thread_tracking SET stale_warning_sent = 1 WHERE thread_id = ?'
      ).run(tracked.thread_id)
      logAction(
        tracked.guild_id,
        'STALE_WARNING',
        `Sent stale warning for: ${thread.name}`
      )
      console.log(`⚠️  Warned: ${thread.name}`)
    },
    5,
    1500
  )

  const escalationThreshold = Date.now() - 24 * 60 * 60 * 1000
  const threadsNeedingEscalation = db
    .prepare(
      `
        SELECT * FROM thread_tracking 
        WHERE created_at <= ? 
        AND escalation_sent = 0 
        AND stale_warning_sent = 0
        AND COALESCE(closed, 0) = 0
        AND COALESCE(pre_existing, 0) = 0
        AND (last_renewed_at IS NULL OR last_renewed_at <= ?)
    `
    )
    .all(escalationThreshold, escalationThreshold)

  console.log(
    `🚨 ${threadsNeedingEscalation.length} threads need staff escalation`
  )

  await processInChunks(
    threadsNeedingEscalation,
    async tracked => {
      const settings = getSettings(tracked.guild_id)
      if (!settings?.unanswered_tag) return

      const thread = await client.channels
        .fetch(tracked.thread_id)
        .catch(() => null)
      if (!thread || thread.locked || thread.archived) return
      if (!thread.appliedTags.includes(settings.unanswered_tag)) return

      // Just log it — no pinging, visible in metrics tab
      db.prepare(
        'UPDATE thread_tracking SET escalation_sent = 1 WHERE thread_id = ?'
      ).run(tracked.thread_id)
      logAction(
        tracked.guild_id,
        'ESCALATION',
        `Unanswered 24h+: ${thread.name} | Owner: <@${
          thread.ownerId
        }> | Opened: <t:${Math.floor(tracked.created_at / 1000)}:R>`,
        null,
        null,
        null,
        null,
        tracked.thread_id,
        null
      )
      console.log(`📋 Logged escalation (no ping): ${thread.name}`)
    },
    3,
    1500
  )

  // 3. AUTO-CLOSE PHASE (exempts pre_existing backfilled threads)
  const threadsToClose = db
    .prepare(
      `
        SELECT * FROM thread_tracking 
        WHERE created_at <= ?
        AND stale_warning_sent = 1
        AND COALESCE(closed, 0) = 0
        AND COALESCE(pre_existing, 0) = 0
        AND (last_renewed_at IS NULL OR last_renewed_at <= ?)
    `
    )
    .all(closeThreshold, closeThreshold)

  console.log(`🔒 ${threadsToClose.length} threads queued for auto-close`)

  await processInChunks(
    threadsToClose,
    async tracked => {
      const settings = getSettings(tracked.guild_id)
      if (!settings) return

      const thread = await client.channels
        .fetch(tracked.thread_id)
        .catch(() => null)
      if (!thread || thread.locked || thread.archived) {
        db.prepare('UPDATE thread_tracking SET closed = 1 WHERE thread_id = ?').run(
          tracked.thread_id
        )
        return
      }
      if (thread.appliedTags.includes(settings.resolved_tag)) {
        db.prepare('UPDATE thread_tracking SET closed = 1 WHERE thread_id = ?').run(
          tracked.thread_id
        )
        return
      }

      await thread.setLocked(true)
      const autoCloseEmbed = new EmbedBuilder()
        .setTitle('🔒 Thread Auto-Closed')
        .setDescription(
          `This thread was opened <t:${Math.floor(
            tracked.created_at / 1000
          )}:R> and has been automatically closed due to inactivity. If you still need help, please create a new thread.`
        )
        .setColor(0x6b7280)
        .setTimestamp()
        .setFooter({ text: 'Impulse Bot • Auto-Close' })

      await thread.send({ embeds: [autoCloseEmbed] })
      logAction(
        tracked.guild_id,
        'AUTO_CLOSE',
        `Auto-closed stale thread: ${thread.name}`
      )
      db.prepare('UPDATE thread_tracking SET closed = 1 WHERE thread_id = ?').run(
        tracked.thread_id
      )
      console.log(`🔒 Closed: ${thread.name}`)
    },
    3,
    2000
  )

  console.log('✅ Stale thread check complete!')
}

client.on('threadCreate', async thread => {
  const settings = getSettings(thread.guildId)
  if (!settings || thread.parentId !== settings.forum_id) return

  const now = Date.now()
  db.prepare(
    'INSERT OR REPLACE INTO thread_tracking (thread_id, guild_id, created_at, thread_name, message_count, last_message_at, closed, backfilled, pre_existing) VALUES (?, ?, ?, ?, ?, ?, 0, 1, 0)'
  ).run(thread.id, thread.guildId, now, thread.name || null, 1, now)

  if (settings.unanswered_tag) {
    try {
      const currentTags = thread.appliedTags || []
      if (
        !currentTags.includes(settings.unanswered_tag) &&
        currentTags.length < 5
      ) {
        await thread.setAppliedTags([...currentTags, settings.unanswered_tag])
      }
    } catch (e) {
      console.error('Error applying unanswered tag:', e)
    }
  }

  const welcomeEmbed = new EmbedBuilder()
    .setTitle('Welcome to the Command Help Thread!')
    .setDescription(
      `Hey <@${thread.ownerId}>!\n\n` +
        `**What happens next?**\n` +
        `• A command helper will help you soon!\n` +
        `• Use \`/resolved\` when your issue is fixed\n` +
        `• The thread will auto-lock 30 minutes after being marked resolved\n\n` +
        `*Please provide as much detail as possible about your issue!*`
    )
    .setColor(IMPULSE_COLOR)
    .setTimestamp()
    .setFooter({ text: 'Impulse Bot • Automated Greeting' })

  await thread.send({ embeds: [welcomeEmbed] })

  logAction(
    thread.guildId,
    'GREET',
    `Welcomed user in ${thread.name}`,
    null,
    null,
    null,
    null,
    thread.id,
    null
  )
})

client.on('messageCreate', async message => {
  if (message.author.bot) return
  if (!message.channel.isThread()) return

  const settings = getSettings(message.guildId)

  if (!settings || message.channel.parentId !== settings.forum_id) return

  const now = Date.now()
  const isPreExisting =
    settings.setup_at && (message.channel.createdTimestamp || now) < settings.setup_at
      ? 1
      : 0
  cacheDiscordUser(message.author)
  db.prepare(
    `INSERT OR IGNORE INTO thread_tracking (thread_id, guild_id, created_at, thread_name, message_count, last_message_at, closed, backfilled, pre_existing)
     VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?)`
  ).run(
    message.channel.id,
    message.guildId,
    message.channel.createdTimestamp || now,
    message.channel.name || null,
    message.channel.messageCount || 0,
    now,
    isPreExisting
  )
  db.prepare(
    `UPDATE thread_tracking
     SET thread_name = COALESCE(?, thread_name),
         message_count = MAX(COALESCE(message_count, 0) + 1, ?),
         last_message_at = ?,
         closed = 0
     WHERE thread_id = ?`
  ).run(
    message.channel.name || null,
    message.channel.messageCount || 0,
    now,
    message.channel.id
  )
  db.prepare(
    'INSERT INTO thread_message_events (thread_id, guild_id, user_id, created_at) VALUES (?, ?, ?, ?)'
  ).run(message.channel.id, message.guildId, message.author.id, now)

  const tracked = db
    .prepare('SELECT * FROM thread_tracking WHERE thread_id = ?')
    .get(message.channel.id)

  if (settings.unanswered_tag && !tracked?.pre_existing) {
    try {
      const currentTags = message.channel.appliedTags

      // Only remove unanswered tag if:
      // 1. The thread has the unanswered tag
      // 2. The message is NOT from the thread owner (OP)
      if (
        currentTags.includes(settings.unanswered_tag) &&
        message.author.id !== message.channel.ownerId
      ) {
        const newTags = currentTags.filter(tag => tag !== settings.unanswered_tag)
        await message.channel.setAppliedTags(newTags)
        // Reset escalation so if thread goes unanswered again it can re-escalate
        db.prepare(
          'UPDATE thread_tracking SET escalation_sent = 0 WHERE thread_id = ?'
        ).run(message.channel.id)
        logAction(
          message.guildId,
          'ANSWERED',
          `Removed unanswered tag from: ${message.channel.name}`,
          message.author.id,
          message.author.username,
          message.author.displayAvatarURL(),
          null,
          message.channel.id,
          message.id
        )
      }
    } catch (e) {
      console.error('Error removing unanswered tag:', e)
    }
  }

  // Track first helper response time — only count if under 24 hours (avoids stale warning skew)
  if (message.author.id !== message.channel.ownerId) {
    if (tracked && !tracked.first_response_at) {
      const responseTimeMs = Date.now() - tracked.created_at
      const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000
      if (responseTimeMs <= TWENTY_FOUR_HOURS) {
        db.prepare(
          'UPDATE thread_tracking SET first_response_at = ?, first_responder_id = ? WHERE thread_id = ?'
        ).run(Date.now(), message.author.id, message.channel.id)
        console.log(
          `⏱️ First response in ${Math.round(responseTimeMs / 60000)}min for: ${
            message.channel.name
          }`
        )
      } else {
        // Still record who responded but mark it as unranked (null responder = not counted)
        db.prepare(
          'UPDATE thread_tracking SET first_response_at = ? WHERE thread_id = ?'
        ).run(Date.now(), message.channel.id)
        console.log(
          `⏱️ Late response (${Math.round(
            responseTimeMs / 3600000
          )}h) — not counted for rankings: ${message.channel.name}`
        )
      }
    }
  }

  // Reset stale warning if thread owner replies (only for monitored post-setup threads)
  if (message.author.id === message.channel.ownerId && !tracked?.pre_existing) {
    db.prepare(
      'UPDATE thread_tracking SET stale_warning_sent = 0, last_renewed_at = ? WHERE thread_id = ?'
    ).run(Date.now(), message.channel.id)
  }
})

// Thread Chain add Link reaction handler
client.on('messageReactionAdd', async (reaction, user) => {
  if (user.bot) return

  if (reaction.partial) await reaction.fetch().catch(() => null)
  if (user.partial) await user.fetch().catch(() => null)

  if (reaction.emoji.name !== '🔗') return
  if (!reaction.message.channel.isThread()) return

  const starterMessage = await reaction.message.channel
    .fetchStarterMessage()
    .catch(() => null)
  if (!starterMessage || starterMessage.id !== reaction.message.id) return

  // Check if this thread has a link
  const threadLink = db
    .prepare('SELECT * FROM thread_links WHERE thread_id = ?')
    .get(reaction.message.channel.id)

  if (!threadLink) return

  // ONLY remove the reaction if we are actually processing a link delivery
  try {
    await reaction.users.remove(user.id)
  } catch (e) {
    console.warn("Missing 'Manage Messages' permission to remove reaction.")
  }
  // Send DM to user
  try {
    const dmEmbed = new EmbedBuilder()
      .setTitle('🔗 Thread Link')
      .setDescription(
        `You've requested the link from the thread: **${reaction.message.channel.name}**\n\n` +
          `**Link:** ${threadLink.url}\n\n` +
          `⚠️ **Disclaimer:** Impulse Bot is not responsible for this content. It was provided by <@${threadLink.created_by}>.`
      )
      .setColor(0x3b82f6)
      .setTimestamp()
      .setFooter({ text: 'Impulse Bot • Link System' })

    await user.send({ embeds: [dmEmbed] })

    logAction(
      threadLink.guild_id,
      'LINK_ACCESSED',
      `${user.username} accessed link in: ${reaction.message.channel.name}`,
      user.id,
      user.username,
      user.displayAvatarURL(),
      'Reaction: 🔗',
      reaction.message.channel.id,
      null
    )
  } catch (error) {
    console.log(`User ${user.tag} has DMs disabled`)
    // Fallback: Notify the user in the thread
    const channel = reaction.message.channel
    const msg = await channel.send(
      `<@${user.id}>, I couldn't DM you! Please enable DMs in your privacy settings.`
    )
    setTimeout(() => msg.delete().catch(() => {}), 10000)
  }
})

// Reaction Trigger handler LColor
client.on('messageReactionAdd', async (reaction, user) => {
  if (user.bot) return
  if (reaction.partial) await reaction.fetch().catch(() => null)

  const { message, emoji } = reaction
  if (!message?.guildId || !message?.author) return

  const settings = getSettings(message.guildId)
  if (!settings?.fun_features_enabled) return

  const emojiId = emoji.id || emoji.name // Works for custom and standard emojis
  const emojiName = emoji.name
  const authorId = message.author.id

  const triggers = db
    .prepare(
      `
        SELECT * FROM reaction_triggers 
        WHERE guild_id = ? AND target_user_id = ? AND (reaction_id = ? OR reaction_id = ?) AND enabled = 1
    `
    )
    .all(message.guildId, authorId, emojiId, emojiName)

  for (const trigger of triggers) {
    if (reaction.count >= trigger.trigger_count) {
      // Check if we've already replied to THIS message for THIS trigger
      const alreadyTriggered = db
        .prepare(
          `SELECT 1 FROM triggered_messages WHERE message_id = ? AND trigger_id = ?`
        )
        .get(message.id, trigger.id)

      if (!alreadyTriggered) {
        db.prepare(
          `INSERT INTO triggered_messages (message_id, trigger_id) VALUES (?, ?)`
        ).run(message.id, trigger.id)
        await message.reply(trigger.response_text).catch(() => null)
      }
    }
  }
})

const icrGames = new Map()
const hangmanGames = new Map()

const BEDROCK_COMMANDS = [
  { word: 'execute', clue: 'Runs a command on behalf of another entity or at a different position/dimension' },
  { word: 'scoreboard', clue: 'Tracks, modifies, and displays scores for players and entities' },
  { word: 'structure', clue: 'Saves or loads 3D builds and entities in the world' },
  { word: 'tickingarea', clue: 'Keeps specific chunks loaded even when no players are nearby' },
  { word: 'replaceitem', clue: 'Sets or replaces an item in a specific inventory or armor slot' },
  { word: 'camerashake', clue: 'Applies a screen-shaking effect to targeted players' },
  { word: 'playanimation', clue: 'Forces an entity to play a Bedrock animation' },
  { word: 'dialogue', clue: 'Opens or changes an NPC dialogue scene for a player' },
  { word: 'fog', clue: 'Pushes or removes custom atmospheric fog presets for players' },
  { word: 'hud', clue: 'Hides or resets HUD elements like the hotbar or health bar' },
  { word: 'inputpermission', clue: 'Enables or disables player movement or camera input' },
  { word: 'music', clue: 'Controls custom background music tracks and volume' },
  { word: 'ride', clue: 'Makes an entity mount or dismount another entity' },
  { word: 'scriptevent', clue: 'Sends a custom event message to Bedrock Script API listeners' },
  { word: 'spreadplayers', clue: 'Randomly teleports entities across a surface area' },
  { word: 'titleraw', clue: 'Displays JSON-formatted titles, subtitles, or actionbars' },
  { word: 'tellraw', clue: 'Sends a JSON-formatted chat message to players' },
  { word: 'testforblocks', clue: 'Compares two regions of blocks to see if they match' },
  { word: 'clone', clue: 'Copies a region of blocks from one location to another' },
  { word: 'fill', clue: 'Fills a 3D region with a specified block' },
  { word: 'particle', clue: 'Spawns visual particle effects at a coordinate' },
  { word: 'playsound', clue: 'Plays a sound effect to targeted players' },
  { word: 'summon', clue: 'Spawns an entity at a given location' },
  { word: 'teleport', clue: 'Moves entities to a new position or rotation' },
  { word: 'effect', clue: 'Gives or clears potion status effects on entities' },
  { word: 'enchant', clue: 'Adds an enchantment to a player’s held item' },
  { word: 'gamemode', clue: 'Changes a player’s game mode (Survival, Creative, Adventure)' },
  { word: 'gamerule', clue: 'Sets or queries world rules like keepInventory or doDaylightCycle' },
  { word: 'give', clue: 'Places items directly into a player’s inventory' },
  { word: 'locate', clue: 'Finds the coordinates of the nearest structure or biome' },
  { word: 'setblock', clue: 'Changes a single block at specific coordinates' },
  { word: 'stopsound', clue: 'Stops one or all currently playing sounds for players' },
  { word: 'damage', clue: 'Deals a specific amount of damage to entities' },
  { word: 'camera', clue: 'Controls custom camera perspectives, fades, and presets' },
  { word: 'event', clue: 'Triggers a behavior-pack entity event on matching entities' },
  { word: 'tag', clue: 'Adds or removes scoreboard tags on entities for selector filtering' }
]

const HANGMAN_STAGES = [
  '  +---+\n  |   |\n      |\n      |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n      |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n  |   |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|   |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|\\  |\n      |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|\\  |\n /    |\n      |\n=========',
  '  +---+\n  |   |\n  O   |\n /|\\  |\n / \\  |\n      |\n========='
]

function buildHangmanEmbed (game) {
  const masked = game.word
    .split('')
    .map(ch => (game.guessed.has(ch) || game.status !== 'playing' ? ch.toUpperCase() : '_'))
    .join(' ')

  const livesLeft = game.maxWrong - game.wrongCount
  const hearts = '❤️'.repeat(Math.max(0, livesLeft)) + '🖤'.repeat(Math.min(game.maxWrong, game.wrongCount))
  const guessedList = [...game.guessed].map(l => l.toUpperCase()).join(', ') || 'None yet'

  const color =
    game.status === 'won'
      ? 0x10b981
      : game.status === 'lost'
      ? 0xef4444
      : 0xffaa00

  const title =
    game.status === 'won'
      ? `🎉 Command Solved: /${game.word}`
      : game.status === 'lost'
      ? `💀 Out of Lives! It was /${game.word}`
      : '🎮 Bedrock Command Hangman'

  let desc =
    `\`\`\`\n${HANGMAN_STAGES[Math.min(game.wrongCount, 6)]}\n\`\`\`\n` +
    `**Command:** \`/ ${masked}\` *(${game.word.length} letters)*\n` +
    `**Clue:** ${
      game.hintRevealed || game.status !== 'playing'
        ? game.clue
        : '*Hidden — click 💡 Hint if you get stuck!*'
    }\n` +
    `**Lives:** ${hearts} (${livesLeft}/${game.maxWrong})\n` +
    `**Guessed:** ${guessedList}`

  if (game.status === 'won' && game.winnerId) {
    desc += `\n\n🏆 **Solved by <@${game.winnerId}>!**`
  }

  return new EmbedBuilder()
    .setTitle(title)
    .setDescription(desc)
    .setColor(color)
    .setFooter({ text: `Started by ${game.hostName} • Impulse Mini-Games` })
    .setTimestamp()
}

function buildHangmanRows (game, gameId) {
  const disabledAll = game.status !== 'playing'
  const quickLetters = ['a', 'e', 'i', 'o', 'u', 's', 't', 'r', 'n', 'l']

  const row1 = new ActionRowBuilder().addComponents(
    quickLetters.slice(0, 5).map(l =>
      new ButtonBuilder()
        .setCustomId(`hm_let_${gameId}_${l}`)
        .setLabel(l.toUpperCase())
        .setStyle(
          game.guessed.has(l)
            ? game.word.includes(l)
              ? ButtonStyle.Success
              : ButtonStyle.Danger
            : ButtonStyle.Secondary
        )
        .setDisabled(disabledAll || game.guessed.has(l))
    )
  )

  const row2 = new ActionRowBuilder().addComponents(
    quickLetters.slice(5, 10).map(l =>
      new ButtonBuilder()
        .setCustomId(`hm_let_${gameId}_${l}`)
        .setLabel(l.toUpperCase())
        .setStyle(
          game.guessed.has(l)
            ? game.word.includes(l)
              ? ButtonStyle.Success
              : ButtonStyle.Danger
            : ButtonStyle.Secondary
        )
        .setDisabled(disabledAll || game.guessed.has(l))
    )
  )

  const row3 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`hm_pick_${gameId}`)
      .setLabel('🔤 Guess Any Letter')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabledAll),
    new ButtonBuilder()
      .setCustomId(`hm_solve_${gameId}`)
      .setLabel('✨ Solve Command')
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabledAll),
    new ButtonBuilder()
      .setCustomId(`hm_hint_${gameId}`)
      .setLabel('💡 Hint')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabledAll || game.hintRevealed)
  )

  return [row1, row2, row3]
}

function applyHangmanGuess (game, rawInput, userId) {
  const clean = rawInput.toLowerCase().replace(/^\/+/, '').replace(/[^a-z]/g, '')
  if (!clean) return { ok: false, message: '❌ Please enter letters only (A–Z).' }

  if (clean.length === 1) {
    if (game.guessed.has(clean)) {
      return { ok: false, message: `⚠️ \`${clean.toUpperCase()}\` has already been guessed!` }
    }
    game.guessed.add(clean)
    if (!game.word.includes(clean)) {
      game.wrongCount++
    }
    const allRevealed = game.word.split('').every(ch => game.guessed.has(ch))
    if (allRevealed) {
      game.status = 'won'
      game.winnerId = userId
    } else if (game.wrongCount >= game.maxWrong) {
      game.status = 'lost'
    }
    return { ok: true }
  }

  // Full word guess
  if (clean === game.word) {
    for (const ch of game.word) game.guessed.add(ch)
    game.status = 'won'
    game.winnerId = userId
    return { ok: true }
  } else {
    game.wrongCount++
    if (game.wrongCount >= game.maxWrong) {
      game.status = 'lost'
    }
    return { ok: true, wrongWord: clean }
  }
}

client.on('interactionCreate', async interaction => {
  if (interaction.isButton()) {
    const id = interaction.customId

    // --- ICR BUTTON HANDLER ---
    if (id.startsWith('icr_')) {
      const parts = id.split('_') // icr_<gameId>_<choice>
      const gameId = parts[1]
      const choice = parts[2]
      const game = icrGames.get(gameId)

      if (!game) {
        return interaction.reply({
          content: '⌛ This Impulse / Chain / Repeat match has expired.',
          ephemeral: true
        })
      }

      if (
        interaction.user.id !== game.p1 &&
        interaction.user.id !== game.p2
      ) {
        return interaction.reply({
          content: `❌ This match is between <@${game.p1}> and <@${game.p2}>! Start your own with \`/icr\`.`,
          ephemeral: true
        })
      }

      if (game.choices[interaction.user.id]) {
        return interaction.reply({
          content: `⚠️ You already locked in **${game.choices[interaction.user.id]}**! Waiting for your opponent.`,
          ephemeral: true
        })
      }

      game.choices[interaction.user.id] = choice

      if (!game.choices[game.p1] || !game.choices[game.p2]) {
        const waitingFor = !game.choices[game.p1] ? game.p1 : game.p2
        await interaction.reply({
          content: `✅ Locked in **${choice.toUpperCase()}**! Waiting for <@${waitingFor}>...`,
          ephemeral: true
        })
        return
      }

      // Both players chose — resolve match!
      const c1 = game.choices[game.p1]
      const c2 = game.choices[game.p2]
      icrGames.delete(gameId)

      const icons = { impulse: '⚡ Impulse', chain: '🔗 Chain', repeat: '🔁 Repeat' }
      const rules = {
        repeat_impulse: 'Repeat overwhelms a single Impulse pulse!',
        impulse_chain: 'Chain blocks need an initial Impulse to fire!',
        chain_repeat: 'Structured Chain sequence redirects an infinite Repeat loop!'
      }

      let outcomeText
      let color = 0xffaa00
      if (c1 === c2) {
        outcomeText = `🤝 **Deadlock Tie!** Both command blocks chose **${icons[c1]}**.`
      } else if (
        (c1 === 'repeat' && c2 === 'impulse') ||
        (c1 === 'impulse' && c2 === 'chain') ||
        (c1 === 'chain' && c2 === 'repeat')
      ) {
        color = 0x10b981
        outcomeText = `🏆 **<@${game.p1}> wins!**\n*${rules[`${c1}_${c2}`]}*`
      } else {
        color = 0x10b981
        outcomeText = `🏆 **<@${game.p2}> wins!**\n*${rules[`${c2}_${c1}`]}*`
      }

      const resultEmbed = new EmbedBuilder()
        .setTitle('⚡ Impulse • Chain • Repeat — Results')
        .setDescription(
          `<@${game.p1}> chose **${icons[c1]}**\n` +
            `<@${game.p2}> chose **${icons[c2]}**\n\n` +
            outcomeText
        )
        .setColor(color)
        .setTimestamp()
        .setFooter({ text: 'Impulse Mini-Games' })

      const disabledRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('icr_done_1')
          .setLabel('⚡ Impulse')
          .setStyle(ButtonStyle.Primary)
          .setDisabled(true),
        new ButtonBuilder()
          .setCustomId('icr_done_2')
          .setLabel('🔗 Chain')
          .setStyle(ButtonStyle.Success)
          .setDisabled(true),
        new ButtonBuilder()
          .setCustomId('icr_done_3')
          .setLabel('🔁 Repeat')
          .setStyle(ButtonStyle.Danger)
          .setDisabled(true)
      )

      return interaction.update({ embeds: [resultEmbed], components: [disabledRow] })
    }

    // --- HANGMAN BUTTON HANDLERS ---
    if (id.startsWith('hm_')) {
      const parts = id.split('_')
      const action = parts[1]
      const gameId = parts[2]
      const game = hangmanGames.get(gameId)

      if (!game || game.status !== 'playing') {
        return interaction.reply({
          content: '⌛ This Hangman game has ended or expired. Start a new one with `/hangman`!',
          ephemeral: true
        })
      }

      if (action === 'let') {
        const letter = parts[3]
        applyHangmanGuess(game, letter, interaction.user.id)
        if (game.status !== 'playing') hangmanGames.delete(gameId)
        return interaction.update({
          embeds: [buildHangmanEmbed(game)],
          components: buildHangmanRows(game, gameId)
        })
      }

      if (action === 'hint') {
        game.hintRevealed = true
        return interaction.update({
          embeds: [buildHangmanEmbed(game)],
          components: buildHangmanRows(game, gameId)
        })
      }

      if (action === 'pick') {
        const modal = new ModalBuilder()
          .setCustomId(`hm_modal_letter_${gameId}`)
          .setTitle('Guess a Letter (A–Z)')
        const input = new TextInputBuilder()
          .setCustomId('guess_input')
          .setLabel('Enter a single letter')
          .setStyle(TextInputStyle.Short)
          .setMinLength(1)
          .setMaxLength(1)
          .setPlaceholder('e.g. X')
          .setRequired(true)
        modal.addComponents(new ActionRowBuilder().addComponents(input))
        return interaction.showModal(modal)
      }

      if (action === 'solve') {
        const modal = new ModalBuilder()
          .setCustomId(`hm_modal_word_${gameId}`)
          .setTitle('Solve the Bedrock Command')
        const input = new TextInputBuilder()
          .setCustomId('guess_input')
          .setLabel('Enter the full command name (no / needed)')
          .setStyle(TextInputStyle.Short)
          .setMinLength(2)
          .setMaxLength(30)
          .setPlaceholder('e.g. execute')
          .setRequired(true)
        modal.addComponents(new ActionRowBuilder().addComponents(input))
        return interaction.showModal(modal)
      }
    }
    return
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId.startsWith('hm_modal_')) {
      const parts = interaction.customId.split('_') // hm_modal_<type>_<gameId>
      const gameId = parts[3]
      const game = hangmanGames.get(gameId)

      if (!game || game.status !== 'playing') {
        return interaction.reply({
          content: '⌛ This Hangman game has already ended.',
          ephemeral: true
        })
      }

      const raw = interaction.fields.getTextInputValue('guess_input')
      const res = applyHangmanGuess(game, raw, interaction.user.id)
      if (!res.ok) {
        return interaction.reply({ content: res.message, ephemeral: true })
      }

      if (game.status !== 'playing') hangmanGames.delete(gameId)

      await interaction.update({
        embeds: [buildHangmanEmbed(game)],
        components: buildHangmanRows(game, gameId)
      })
    }
    return
  }

  if (!interaction.isChatInputCommand()) return

  const userId = interaction.user.id
  const userName = interaction.user.username
  const userAvatar = interaction.user.displayAvatarURL()

  // GATE 1: Global blacklist check — runs before ANYTHING else
  const globalBan = db
    .prepare('SELECT reason FROM banned_users WHERE user_id = ?')
    .get(userId)
  if (globalBan) {
    return interaction.reply({
      content: `🚫 You have been globally blacklisted from using Impulse Bot.${
        globalBan.reason ? ` Reason: ${globalBan.reason}` : ''
      }`,
      ephemeral: true
    })
  }

  const settings = getSettings(interaction.guildId)

  // GATE 2: Server block/suspend check — skip for moderation commands themselves
  const modCommands = [
    'setup',
    'blockuser',
    'unblockuser',
    'suspend',
    'unsuspend',
    'globalban',
    'globalunban'
  ]
  if (!modCommands.includes(interaction.commandName)) {
    const blockCheck = isUserBlocked(userId, interaction.guildId)
    if (blockCheck.blocked) {
      return interaction.reply({
        content: `🚫 ${blockCheck.reason}`,
        ephemeral: true
      })
    }

    // Cooldown check for spammable commands
    const cooldownCommands = {
      snippet: [30, 5], // 5 uses per 30s (was 3 per 15s)
      reactmessage: [60, 3], // 3 uses per 60s (was 2 per 30s)
      link: [120, 3], // 3 uses per 2min (was 2 per 60s)
      duplicate: [60, 5], // 5 uses per 60s (was 3 per 30s)
      resolved: [30, 3], // new — wasn't rate limited before
      closethreads: [300, 2] // new — bulk command, 2 per 5min
    }
    if (cooldownCommands[interaction.commandName]) {
      const [secs, max] = cooldownCommands[interaction.commandName]
      const cd = checkCooldown(
        userId,
        interaction.guildId,
        interaction.commandName,
        secs,
        max
      )
      if (cd.limited) {
        if (cd.suspended) {
          logAction(
            interaction.guildId,
            'AUTO_SUSPEND',
            `Auto-suspended for spamming /${interaction.commandName}`,
            userId,
            userName,
            userAvatar,
            `/${interaction.commandName}`,
            null,
            null
          )
        }
        return interaction.reply({ content: cd.message, ephemeral: true })
      }
    }
  }

  if (interaction.commandName === 'setup') {
    if (
      !interaction.member.permissions.has(PermissionFlagsBits.Administrator)
    ) {
      return interaction.reply({
        content: '❌ **Access Denied:** Administrator permissions required.',
        ephemeral: true
      })
    }

    const forum = interaction.options.getChannel('forum')
    const rawResTag = interaction.options.getString('resolved_tag').trim()
    const rawDupTag = interaction.options.getString('duplicate_tag').trim()
    const rawUnansTag = interaction.options.getString('unanswered_tag')?.trim() || null
    const rawRoles = interaction.options.getString('helper_roles')
    const roleList = rawRoles
      .replace(/[<@&>\s]/g, '')
      .split(',')
      .filter(id => /^\d{17,20}$/.test(id))
    const cleanRoles = [...new Set(roleList)].join(',')
    const auditChannel = interaction.options.getChannel('audit_channel')

    if (roleList.length === 0) {
      return interaction.reply({
        content:
          '❌ No valid Role IDs found in `helper_roles`. Paste numeric Role IDs (or role mentions) separated by commas.',
        ephemeral: true
      })
    }

    const availableTags = forum.availableTags || []
    const resolveTag = input => {
      if (!input) return null
      const byId = availableTags.find(t => t.id === input)
      if (byId) return byId.id
      const byName = availableTags.find(
        t => t.name.toLowerCase() === input.toLowerCase()
      )
      return byName ? byName.id : null
    }

    const resTag = resolveTag(rawResTag)
    const dupTag = resolveTag(rawDupTag)
    const unansTag = rawUnansTag ? resolveTag(rawUnansTag) : null

    if (!resTag || !dupTag || (rawUnansTag && !unansTag)) {
      const tagList =
        availableTags.length > 0
          ? availableTags.map(t => `• **${t.name}**: \`${t.id}\``).join('\n')
          : '*(No tags exist on this forum channel yet — create them in Discord first!)*'
      return interaction.reply({
        content: `❌ One or more forum tags could not be found in <#${forum.id}>.\nYou can enter either the **tag name** or **tag ID**. Available tags:\n${tagList}`,
        ephemeral: true
      })
    }

    const existingSetup = getSettings(interaction.guildId)
    const setupAt =
      existingSetup && existingSetup.forum_id === forum.id && existingSetup.setup_at
        ? existingSetup.setup_at
        : Date.now()

    db.prepare(
      `INSERT OR REPLACE INTO guild_settings (guild_id, guild_name, forum_id, resolved_tag, duplicate_tag, unanswered_tag, helper_role_id, audit_channel_id, setup_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      interaction.guildId,
      interaction.guild.name,
      forum.id,
      resTag,
      dupTag,
      unansTag,
      cleanRoles,
      auditChannel?.id || null,
      setupAt
    )

    logAction(
      interaction.guildId,
      'SETUP',
      `Setup updated with Roles: ${cleanRoles}`,
      userId,
      userName,
      userAvatar,
      '/setup',
      null,
      null
    )

    const setupEmbed = new EmbedBuilder()
      .setTitle('✅ Setup Complete!')
      .addFields(
        { name: 'Forum Channel', value: `<#${forum.id}>`, inline: true },
        {
          name: 'Helper Roles',
          value: cleanRoles
            .split(',')
            .map(id => `<@&${id}>`)
            .join(' '),
          inline: true
        },
        {
          name: 'Tags Configured',
          value: `Resolved: \`${resTag}\`\nDuplicate: \`${dupTag}\`${
            unansTag ? `\nUnanswered: \`${unansTag}\`` : ''
          }`,
          inline: false
        },
        {
          name: 'Audit Channel',
          value: auditChannel ? `<#${auditChannel.id}>` : 'Not configured',
          inline: true
        }
      )
      .setColor(IMPULSE_COLOR)
      .setTimestamp()
      .setFooter({ text: 'Impulse Bot • Background 30-day thread sync started' })

    backfillGuildThreads(interaction.guildId, {
      maxAgeDays: 30,
      fetchMessages: true
    }).catch(e => console.error('Setup backfill error:', e.message))

    return interaction.reply({ embeds: [setupEmbed], ephemeral: true })
  }

  if (interaction.commandName === 'info') {
    if (!settings) {
      return interaction.reply({
        content:
          "❌ This server hasn't been configured yet. Use `/setup` first.",
        ephemeral: true
      })
    }

    const timerCount = db
      .prepare('SELECT COUNT(*) as count FROM pending_locks WHERE guild_id = ?')
      .get(interaction.guildId).count

    const infoEmbed = new EmbedBuilder()
      .setTitle('Bot Configuration Status')
      .addFields(
        {
          name: 'Forum Channel',
          value: `<#${settings.forum_id}>`,
          inline: true
        },
        {
          name: 'Helper Roles',
          value: settings.helper_role_id
            .split(',')
            .map(id => `<@&${id}>`)
            .join(', '),
          inline: true
        },
        { name: 'Active Timers', value: timerCount.toString(), inline: true },
        {
          name: 'Resolved Tag',
          value: `\`${settings.resolved_tag}\``,
          inline: true
        },
        {
          name: 'Duplicate Tag',
          value: `\`${settings.duplicate_tag}\``,
          inline: true
        }
      )
      .setColor(IMPULSE_COLOR)
      .setTimestamp()
      .setFooter({ text: 'Impulse Bot' })

    return interaction.reply({ embeds: [infoEmbed] })
  }

  if (!settings) {
    return interaction.reply({
      content: '❌ Please run `/setup` first.',
      ephemeral: true
    })
  }

  if (interaction.commandName === 'resolved') {
    if (!interaction.channel?.isThread()) {
      return interaction.reply({
        content: '❌ This command can only be used inside a forum thread.',
        ephemeral: true
      })
    }

    const isOwner = interaction.user.id === interaction.channel.ownerId
    const isAdmin = interaction.member.permissions.has(
      PermissionFlagsBits.Administrator
    )
    const isHelper = hasHelperRole(interaction.member, settings)

    if (!isOwner && !isAdmin && !isHelper) {
      return interaction.reply({
        content:
          '❌ **Access Denied:** Only the thread creator or staff/helpers can mark this as resolved.',
        ephemeral: true
      })
    }

    const lockTime = Date.now() + 30 * 60 * 1000 // Hardcoded 30 mins

    db.prepare(
      'INSERT OR REPLACE INTO pending_locks (thread_id, guild_id, lock_at) VALUES (?, ?, ?)'
    ).run(interaction.channelId, interaction.guildId, lockTime)

    const resolvedEmbed = new EmbedBuilder()
      .setTitle('✅ Thread Marked as Resolved')
      .setDescription(
        `This thread will automatically lock <t:${Math.floor(
          lockTime / 1000
        )}:R> at <t:${Math.floor(lockTime / 1000)}:t>.`
      )
      .setColor(0x10b981)
      .setTimestamp()
      .setFooter({ text: 'Impulse Bot • Auto-lock scheduled' })

    const reply = await interaction.reply({
      embeds: [resolvedEmbed],
      fetchReply: true
    })

    logAction(
      interaction.guildId,
      'RESOLVED',
      `Marked thread for locking (30m): ${interaction.channel.name}`,
      userId,
      userName,
      userAvatar,
      '/resolved',
      interaction.channelId,
      reply.id
    )

    await logToDiscord(
      interaction.guildId,
      'RESOLVED',
      `Thread marked resolved by <@${userId}>: **${interaction.channel.name}**`,
      userId
    )
  }

  if (interaction.commandName === 'cancel') {
    if (!interaction.channel?.isThread()) {
      return interaction.reply({
        content: '❌ This command can only be used inside a forum thread.',
        ephemeral: true
      })
    }

    const settings = getSettings(interaction.guildId)
    if (!settings)
      return interaction.reply({
        content: '❌ Not configured.',
        ephemeral: true
      })

    const isOwner = interaction.user.id === interaction.channel.ownerId
    const isAdmin = interaction.member.permissions.has(
      PermissionFlagsBits.Administrator
    )
    const isHelper = hasHelperRole(interaction.member, settings)

    if (!isOwner && !isAdmin && !isHelper) {
      return interaction.reply({
        content:
          '❌ **Access Denied:** Only the thread creator or staff/helpers can cancel timers.',
        ephemeral: true
      })
    }

    const existing = db
      .prepare('SELECT * FROM pending_locks WHERE thread_id = ?')
      .get(interaction.channelId)

    if (existing) {
      db.prepare('DELETE FROM pending_locks WHERE thread_id = ?').run(
        interaction.channelId
      )

      const reply = await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle('🔓 Lock Timer Cancelled')
            .setDescription(
              `The automatic lock has been cancelled. Thread renewed <t:${Math.floor(
                Date.now() / 1000
              )}:R>.`
            )
            .setColor(0xf59e0b)
        ],
        fetchReply: true
      })

      logAction(
        interaction.guildId,
        'CANCEL',
        `Cancelled lock timer: ${interaction.channel.name}`,
        userId,
        userName,
        userAvatar,
        '/cancel',
        interaction.channelId,
        reply.id
      )
      return // Exit after handling
    }

    const tracked = db
      .prepare('SELECT * FROM thread_tracking WHERE thread_id = ?')
      .get(interaction.channelId)

    if (tracked && tracked.stale_warning_sent === 1) {
      db.prepare(
        'UPDATE thread_tracking SET stale_warning_sent = 0, last_renewed_at = ? WHERE thread_id = ?'
      ).run(Date.now(), interaction.channelId)

      const reply = await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle('♻️ Thread Renewed')
            .setDescription(
              `The inactivity timer has been reset as of <t:${Math.floor(
                Date.now() / 1000
              )}:F>. No further warnings will be sent for 30 days.`
            )
            .setColor(0x10b981)
        ],
        fetchReply: true
      })

      logAction(
        interaction.guildId,
        'THREAD_RENEWED',
        `Thread renewed: ${interaction.channel.name}`,
        userId,
        userName,
        userAvatar,
        '/cancel',
        interaction.channelId,
        reply.id
      )
    } else {
      return interaction.reply({
        content:
          '❌ There is no pending lock timer or stale warning for this thread.',
        ephemeral: true
      })
    }
  }

  if (interaction.commandName === 'duplicate') {
    if (!interaction.channel?.isThread()) {
      return interaction.reply({
        content: '❌ This command can only be used inside a forum thread.',
        ephemeral: true
      })
    }

    const isAdmin = interaction.member.permissions.has(
      PermissionFlagsBits.Administrator
    )
    const isHelper = hasHelperRole(interaction.member, settings)

    if (!isAdmin && !isHelper) {
      return interaction.reply({
        content: '❌ **Access Denied**',
        ephemeral: true
      })
    }

    const link = interaction.options.getString('link')

    try {
      const currentTags = interaction.channel.appliedTags || []
      const filteredTags = currentTags.filter(
        t => t !== settings.unanswered_tag && t !== settings.duplicate_tag
      )
      const newTags = [...filteredTags.slice(0, 4), settings.duplicate_tag]
      await interaction.channel.setAppliedTags(newTags)

      const duplicateEmbed = new EmbedBuilder()
        .setTitle('🔄 Thread Closed: Duplicate')
        .setDescription(`Original Thread: ${link}`)
        .setColor(0x0ea5e9)

      const reply = await interaction.reply({
        embeds: [duplicateEmbed],
        fetchReply: true
      })
      await interaction.channel.setLocked(true)
      db.prepare('UPDATE thread_tracking SET closed = 1 WHERE thread_id = ?').run(
        interaction.channelId
      )

      logAction(
        interaction.guildId,
        'DUPLICATE',
        `Closed duplicate: ${interaction.channel.name}`,
        userId,
        userName,
        userAvatar,
        `/duplicate link:${link}`,
        interaction.channelId,
        reply.id
      )
    } catch (e) {
      console.error(e)
      if (!interaction.replied)
        await interaction.reply({
          content: '⚠️ Permission error.',
          ephemeral: true
        })
    }
  }

  if (interaction.commandName === 'snippet') {
    const userId = interaction.user.id
    const userName = interaction.user.username
    const userAvatar = `https://cdn.discordapp.com/avatars/${userId}/${interaction.user.avatar}.png`

    const name = interaction.options.getString('name')
    const snippet = db
      .prepare(
        `SELECT * FROM snippets WHERE guild_id = ? AND name = ? AND enabled = 1`
      )
      .get(interaction.guildId, name.toLowerCase())

    if (!snippet) {
      return interaction.reply({
        content:
          "❌ We couldn't find the snippet you're looking for. It may have been deleted.",
        ephemeral: true
      })
    }

    try {
      const parsedTitle = parseVars(snippet.title, interaction)
      const parsedDesc = parseVars(snippet.description, interaction)
      const embed = new EmbedBuilder()
        .setColor(snippet.color || '#FFAA00')
        .setTimestamp()

      if (parsedTitle) embed.setTitle(parsedTitle)
      if (snippet.url && snippet.url.startsWith('http')) embed.setURL(snippet.url)
      if (parsedDesc) embed.setDescription(parsedDesc)

      if (snippet.image_url && snippet.image_url.startsWith('http'))
        embed.setImage(snippet.image_url)
      if (snippet.thumbnail_url && snippet.thumbnail_url.startsWith('http'))
        embed.setThumbnail(snippet.thumbnail_url)
      if (snippet.footer)
        embed.setFooter({ text: parseVars(snippet.footer, interaction) })

      // Parse Fields
      try {
        const fields = JSON.parse(snippet.fields || '[]')
        if (fields.length > 0) {
          embed.addFields(
            fields.map(f => ({
              name: parseVars(f.name, interaction),
              value: parseVars(f.value, interaction),
              inline: f.inline
            }))
          )
        }
      } catch (e) {
        /* silent fail on fields */
      }

      logAction(
        interaction.guildId,
        'SNIPPET',
        `Used snippet: ${name}`,
        userId,
        userName,
        userAvatar,
        `/snippet name:${name}`,
        interaction.channelId,
        null
      )

      return interaction.reply({ embeds: [embed] })
    } catch (error) {
      console.error('Snippet Command Error:', error)
      return interaction.reply({
        content: '❌ There was an error rendering this snippet.',
        ephemeral: true
      })
    }
  }

  if (interaction.commandName === 'link') {
    if (!interaction.channel.isThread()) {
      return interaction.reply({
        content: '❌ This command can only be used in threads.',
        ephemeral: true
      })
    }

    if (interaction.user.id !== interaction.channel.ownerId) {
      return interaction.reply({
        content: '❌ Only the thread owner can add links to their thread.',
        ephemeral: true
      })
    }

    const url = interaction.options.getString('url')

    try {
      new URL(url)
    } catch (e) {
      return interaction.reply({
        content:
          '❌ Invalid URL format. Please provide a valid URL (e.g., https://example.com)',
        ephemeral: true
      })
    }

    const existing = db
      .prepare('SELECT * FROM thread_links WHERE thread_id = ?')
      .get(interaction.channelId)

    if (existing) {
      return interaction.reply({
        content:
          '❌ This thread already has a link attached. Use `/removelink` to remove it first.',
        ephemeral: true
      })
    }

    // Save to database
    db.prepare(
      `INSERT OR REPLACE INTO thread_links (thread_id, guild_id, url, created_by, created_at) VALUES (?, ?, ?, ?, ?)`
    ).run(
      interaction.channelId,
      interaction.guildId,
      url,
      interaction.user.id,
      Date.now()
    )

    // Send embed message
    const linkEmbed = new EmbedBuilder()
      .setTitle('🔗 Link Attached to Thread')
      .setDescription(
        `A link has been attached to this thread by <@${interaction.user.id}>.\n\n` +
          `**React with 🔗 on the thread's starter message to receive the link via DM.**\n\n` +
          `⚠️ **Warning:** The bot is not responsible for where this link leads. ` +
          `Only click if you trust the thread owner.\n\n` +
          `*Moderators can use \`/removelink\` to remove this link.*`
      )
      .setColor(0x3b82f6)
      .setTimestamp()
      .setFooter({ text: 'Impulse Bot • Link System' })

    await interaction.reply({ embeds: [linkEmbed] })

    try {
      const starterMessage = await interaction.channel.fetchStarterMessage()
      if (starterMessage) {
        await starterMessage.react('🔗')
      }
    } catch (error) {
      console.error('Error reacting to starter message:', error)
      await interaction.followUp({
        content:
          '⚠️ Link added but could not add reaction to thread starter message.',
        ephemeral: true
      })
    }

    logAction(
      interaction.guildId,
      'LINK_ADDED',
      `Link added to thread: ${interaction.channel.name}`,
      interaction.user.id,
      interaction.user.username,
      interaction.user.displayAvatarURL(),
      `/link url:${url}`,
      interaction.channelId,
      null
    )
  }

  if (interaction.commandName === 'removelink') {
    const settings = getSettings(interaction.guildId)
    if (!settings)
      return interaction.reply({
        content: '❌ Not configured.',
        ephemeral: true
      })
    if (!interaction.channel.isThread())
      return interaction.reply({
        content: '❌ Threads only.',
        ephemeral: true
      })

    const isOwner = interaction.user.id === interaction.channel.ownerId
    const isAdmin = interaction.member.permissions.has(
      PermissionFlagsBits.Administrator
    )
    const isHelper = hasHelperRole(interaction.member, settings)

    if (!isOwner && !isAdmin && !isHelper) {
      return interaction.reply({
        content:
          "❌ You don't have permission. Only the thread owner or staff can remove links.",
        ephemeral: true
      })
    }

    const link = db
      .prepare('SELECT * FROM thread_links WHERE thread_id = ?')
      .get(interaction.channelId)
    if (!link)
      return interaction.reply({
        content: '❌ No link attached to this thread.',
        ephemeral: true
      })

    db.prepare('DELETE FROM thread_links WHERE thread_id = ?').run(
      interaction.channelId
    )

    // Remove the system reaction from the starter message
    try {
      const starterMessage = await interaction.channel.fetchStarterMessage()
      const reaction = starterMessage.reactions.cache.get('🔗')
      if (reaction) await reaction.remove()
    } catch (e) {
      /* ignore cleanup errors */
    }

    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle('🔗 Link Removed')
          .setDescription(
            `The link has been removed by ${
              isOwner ? 'the thread owner' : 'staff'
            }.`
          )
          .setColor(0xef4444)
      ]
    })
  }

  if (interaction.commandName === 'reactmessage') {
    const isAdmin = interaction.member.permissions.has(
      PermissionFlagsBits.Administrator
    )
    const canManage = interaction.member.permissions.has(
      PermissionFlagsBits.ManageMessages
    )
    const isHelper = hasHelperRole(interaction.member, settings)

    if (!isAdmin && !canManage && !isHelper) {
      return interaction.reply({
        content:
          '❌ **Access Denied:** Manage Messages or Helper role required.',
        ephemeral: true
      })
    }

    const targetUser = interaction.options.getUser('user')
    const count = interaction.options.getInteger('count')
    const rawReaction = interaction.options.getString('reaction').trim()
    const customEmojiMatch = rawReaction.match(/^<a?:[^:]+:(\d+)>$/)
    const reaction = customEmojiMatch ? customEmojiMatch[1] : rawReaction
    const text = interaction.options.getString('message')

    if (count < 1) {
      return interaction.reply({
        content: '❌ Reaction count must be at least 1.',
        ephemeral: true
      })
    }

    db.prepare(
      `INSERT INTO reaction_triggers (guild_id, target_user_id, reaction_id, trigger_count, response_text) VALUES (?, ?, ?, ?, ?)`
    ).run(interaction.guildId, targetUser.id, reaction, count, text)

    logAction(
      interaction.guildId,
      'TRIGGER_CREATE',
      `Reaction trigger set for ${targetUser.username}: ${count}x ${reaction} → "${text}"`,
      interaction.user.id,
      interaction.user.username,
      interaction.user.displayAvatarURL(),
      `/reactmessage`,
      null,
      null
    )
    return interaction.reply({
      content: `✅ Trigger set! When **${targetUser.username}**'s message gets ${count}x ${reaction}, I'll reply: "${text}"`,
      ephemeral: true
    })
  }

  if (interaction.commandName === 'blockuser') {
    const target = interaction.options.getUser('user')
    const reason = interaction.options.getString('reason') || null
    const isAdmin = interaction.member.permissions.has(
      PermissionFlagsBits.Administrator
    )
    const isHelper = hasHelperRole(interaction.member, settings)
    if (!isAdmin && !isHelper)
      return interaction.reply({
        content: '❌ Access Denied.',
        ephemeral: true
      })

    db.prepare(
      'INSERT OR REPLACE INTO blocked_users (guild_id, user_id, reason, blocked_by, blocked_at) VALUES (?, ?, ?, ?, ?)'
    ).run(interaction.guildId, target.id, reason, userId, Date.now())
    logAction(
      interaction.guildId,
      'USER_BLOCKED',
      `${target.username} blocked${reason ? `: ${reason}` : ''}`,
      userId,
      userName,
      userAvatar,
      `/blockuser`,
      null,
      null
    )
    await logToDiscord(
      interaction.guildId,
      'USER_BLOCKED',
      `**${target.username}** blocked by <@${userId}>${
        reason ? `\nReason: ${reason}` : ''
      }`,
      userId
    )
    return interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle('🚫 User Blocked')
          .setDescription(
            `**${
              target.username
            }** has been blocked from using bot commands in this server.${
              reason ? `\n**Reason:** ${reason}` : ''
            }`
          )
          .setColor(0xef4444)
          .setTimestamp()
      ],
      ephemeral: true
    })
  }

  if (interaction.commandName === 'unblockuser') {
    const target = interaction.options.getUser('user')
    const isAdmin = interaction.member.permissions.has(
      PermissionFlagsBits.Administrator
    )
    const isHelper = hasHelperRole(interaction.member, settings)
    if (!isAdmin && !isHelper)
      return interaction.reply({
        content: '❌ Access Denied.',
        ephemeral: true
      })

    db.prepare(
      'DELETE FROM blocked_users WHERE guild_id = ? AND user_id = ?'
    ).run(interaction.guildId, target.id)
    db.prepare(
      'DELETE FROM suspended_users WHERE guild_id = ? AND user_id = ?'
    ).run(interaction.guildId, target.id)
    logAction(
      interaction.guildId,
      'USER_UNBLOCKED',
      `${target.username} unblocked`,
      userId,
      userName,
      userAvatar,
      `/unblockuser`,
      null,
      null
    )
    return interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle('✅ User Unblocked')
          .setDescription(
            `**${target.username}** can now use bot commands again.`
          )
          .setColor(0x10b981)
          .setTimestamp()
      ],
      ephemeral: true
    })
  }

  if (interaction.commandName === 'globalban') {
    if (userId !== process.env.ADMIN_DISCORD_ID) {
      return interaction.reply({
        content: '❌ This command is restricted to the bot owner.',
        ephemeral: true
      })
    }
    const target = interaction.options.getUser('user')
    const reason = interaction.options.getString('reason') || null

    if (target.id === process.env.ADMIN_DISCORD_ID) {
      return interaction.reply({
        content: '❌ Cannot blacklist yourself.',
        ephemeral: true
      })
    }

    db.prepare(
      'INSERT OR REPLACE INTO banned_users (user_id, reason, banned_by, banned_at) VALUES (?, ?, ?, ?)'
    ).run(target.id, reason, userId, Date.now())
    logAction(
      interaction.guildId,
      'USER_BANNED',
      `${target.username} globally blacklisted${reason ? `: ${reason}` : ''}`,
      userId,
      userName,
      userAvatar,
      `/globalban`,
      null,
      null
    )
    await logToDiscord(
      interaction.guildId,
      'USER_BANNED',
      `**${target.username}** (\`${
        target.id
      }\`) globally blacklisted by <@${userId}>${
        reason ? `\nReason: ${reason}` : ''
      }`,
      userId
    )
    return interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle('🔨 User Globally Blacklisted')
          .setDescription(
            `**${target.username}** (\`${
              target.id
            }\`) is now blacklisted from Impulse across all servers.${
              reason ? `\n**Reason:** ${reason}` : ''
            }`
          )
          .setColor(0x7f1d1d)
          .setTimestamp()
          .setFooter({ text: 'Impulse Bot • Global Blacklist' })
      ],
      ephemeral: true
    })
  }

  if (interaction.commandName === 'globalunban') {
    if (userId !== process.env.ADMIN_DISCORD_ID) {
      return interaction.reply({
        content: '❌ This command is restricted to the bot owner.',
        ephemeral: true
      })
    }
    const target = interaction.options.getUser('user')
    const existing = db
      .prepare('SELECT 1 FROM banned_users WHERE user_id = ?')
      .get(target.id)
    if (!existing) {
      return interaction.reply({
        content: `❌ **${target.username}** is not globally blacklisted.`,
        ephemeral: true
      })
    }

    db.prepare('DELETE FROM banned_users WHERE user_id = ?').run(target.id)
    logAction(
      interaction.guildId,
      'USER_UNBANNED',
      `${target.username} removed from global blacklist`,
      userId,
      userName,
      userAvatar,
      `/globalunban`,
      null,
      null
    )
    return interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle('✅ Global Blacklist Removed')
          .setDescription(
            `**${target.username}** can now use Impulse Bot again.`
          )
          .setColor(0x10b981)
          .setTimestamp()
      ],
      ephemeral: true
    })
  }

  if (interaction.commandName === 'suspend') {
    const isGuildAdmin = interaction.member.permissions.has(
      PermissionFlagsBits.ManageGuild
    )
    const isHelper = hasHelperRole(interaction.member, settings)
    if (!isGuildAdmin && !isHelper) {
      return interaction.reply({
        content: '❌ Manage Server permission required.',
        ephemeral: true
      })
    }

    const target = interaction.options.getUser('user')
    const durationStr = interaction.options.getString('duration')
    const reason = interaction.options.getString('reason') || null

    if (target.id === userId) {
      return interaction.reply({
        content: '❌ You cannot suspend yourself.',
        ephemeral: true
      })
    }
    if (target.id === process.env.ADMIN_DISCORD_ID) {
      return interaction.reply({
        content: '❌ Cannot suspend the bot owner.',
        ephemeral: true
      })
    }

    const expiresAt = parseDuration(durationStr)
    if (expiresAt === undefined) {
      return interaction.reply({
        content:
          '❌ Invalid duration format. Use `30m`, `2h`, `7d`, `1w`, or `permanent`.',
        ephemeral: true
      })
    }

    db.prepare(
      'INSERT OR REPLACE INTO suspended_users (guild_id, user_id, reason, suspended_at, expires_at) VALUES (?, ?, ?, ?, ?)'
    ).run(interaction.guildId, target.id, reason, Date.now(), expiresAt)

    const durationDisplay = expiresAt
      ? `until <t:${Math.floor(expiresAt / 1000)}:F> (<t:${Math.floor(
          expiresAt / 1000
        )}:R>)`
      : '**permanently**'

    logAction(
      interaction.guildId,
      'AUTO_SUSPEND',
      `${target.username} manually suspended${reason ? `: ${reason}` : ''}`,
      userId,
      userName,
      userAvatar,
      `/suspend`,
      null,
      null
    )
    await logToDiscord(
      interaction.guildId,
      'AUTO_SUSPEND',
      `**${target.username}** suspended by <@${userId}> ${durationDisplay}${
        reason ? `\nReason: ${reason}` : ''
      }`,
      userId
    )

    return interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle('⏸ User Suspended')
          .setDescription(
            `**${
              target.username
            }** has been suspended from using bot commands ${durationDisplay}.${
              reason ? `\n**Reason:** ${reason}` : ''
            }`
          )
          .setColor(0xf97316)
          .setTimestamp()
          .setFooter({ text: 'Impulse Bot • Server Suspension' })
      ],
      ephemeral: true
    })
  }

  if (interaction.commandName === 'unsuspend') {
    const isGuildAdmin = interaction.member.permissions.has(
      PermissionFlagsBits.ManageGuild
    )
    const isHelper = hasHelperRole(interaction.member, settings)
    if (!isGuildAdmin && !isHelper) {
      return interaction.reply({
        content: '❌ Manage Server permission required.',
        ephemeral: true
      })
    }

    const target = interaction.options.getUser('user')
    const existing = db
      .prepare(
        'SELECT 1 FROM suspended_users WHERE guild_id = ? AND user_id = ?'
      )
      .get(interaction.guildId, target.id)
    if (!existing) {
      return interaction.reply({
        content: `❌ **${target.username}** is not suspended in this server.`,
        ephemeral: true
      })
    }

    db.prepare(
      'DELETE FROM suspended_users WHERE guild_id = ? AND user_id = ?'
    ).run(interaction.guildId, target.id)
    logAction(
      interaction.guildId,
      'USER_UNBLOCKED',
      `${target.username} suspension lifted`,
      userId,
      userName,
      userAvatar,
      `/unsuspend`,
      null,
      null
    )

    return interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle('✅ Suspension Lifted')
          .setDescription(
            `**${target.username}** can now use bot commands again in this server.`
          )
          .setColor(0x10b981)
          .setTimestamp()
      ],
      ephemeral: true
    })
  }

  if (interaction.commandName === 'closethreads') {
    if (
      !interaction.member.permissions.has(PermissionFlagsBits.Administrator)
    ) {
      return interaction.reply({
        content: '❌ Administrator only.',
        ephemeral: true
      })
    }
    if (!settings) {
      return interaction.reply({
        content: '❌ Run `/setup` first.',
        ephemeral: true
      })
    }

    const days = interaction.options.getInteger('days')
    const sendWarn = interaction.options.getBoolean('warn') ?? false
    const dryRun = interaction.options.getBoolean('dry_run') ?? false
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000

    try {
      const forumChannel = await client.channels
        .fetch(settings.forum_id)
        .catch(() => null)
      if (!forumChannel)
        return interaction.reply({
          content:
            '❌ Could not fetch the configured forum channel. Has `/setup` been run?',
          ephemeral: true
        })

      await interaction.deferReply({ ephemeral: true })
      if (!forumChannel) {
        return interaction.editReply(
          '❌ Could not fetch the configured forum channel.'
        )
      }

      // Fetch all active threads from Discord directly
      const fetchedThreads = await forumChannel.threads.fetchActive()
      const candidates = []

      for (const [, thread] of fetchedThreads.threads) {
        if (!thread.createdTimestamp || thread.createdTimestamp > cutoff)
          continue
        if (thread.locked || thread.archived) continue
        if (thread.appliedTags.includes(settings.resolved_tag)) continue
        candidates.push(thread)
      }

      if (dryRun) {
        const embed = new EmbedBuilder()
          .setTitle('🔍 Dry Run — Bulk Close Preview')
          .setDescription(
            `**${candidates.length}** threads would be closed.\n\n` +
              `**Parameters:**\n` +
              `• Older than: **${days} days**\n` +
              `• Send warning message: **${sendWarn ? 'Yes' : 'No'}**\n\n` +
              `Run the command again without \`dry_run\` to execute.`
          )
          .setColor(0x3b82f6)
          .setTimestamp()
          .setFooter({ text: 'Impulse Bot • Dry Run' })

        if (candidates.length > 0 && candidates.length <= 20) {
          embed.addFields({
            name: 'Affected Threads',
            value: candidates.map(t => `• ${t.name}`).join('\n')
          })
        } else if (candidates.length > 20) {
          embed.addFields({
            name: 'Sample (first 20)',
            value: candidates
              .slice(0, 20)
              .map(t => `• ${t.name}`)
              .join('\n')
          })
        }

        return interaction.editReply({ embeds: [embed] })
      }

      if (candidates.length === 0) {
        return interaction.editReply(
          `✅ No threads found older than **${days} days**. Nothing to close.`
        )
      }

      // Acknowledge immediately so the interaction doesn't time out
      await interaction.editReply(
        `⏳ Processing **${candidates.length}** threads in chunks. This may take a while — you'll get a follow-up when done.`
      )

      let closed = 0,
        warned = 0,
        failed = 0

      await processInChunks(
        candidates,
        async thread => {
          try {
            if (sendWarn) {
              const warnEmbed = new EmbedBuilder()
                .setTitle('⚠️ Thread Being Closed by Staff')
                .setDescription(
                  `Hey <@${
                    thread.ownerId
                  }>! This thread (opened <t:${Math.floor(
                    thread.createdTimestamp / 1000
                  )}:D>) is being closed by a moderator as part of a cleanup of threads older than **${days} days**.\n\n` +
                    `If you still need help, please create a new thread.`
                )
                .setColor(0xf59e0b)
                .setTimestamp()
                .setFooter({ text: 'Impulse Bot • Staff Bulk Close' })

              await thread.send({
                content: `<@${thread.ownerId}>`,
                embeds: [warnEmbed]
              })
              warned++
              await sleep(500) // small extra delay after warning before locking
            }

            await thread.setLocked(true)

            const closeEmbed = new EmbedBuilder()
              .setTitle('🔒 Thread Closed')
              .setDescription(
                sendWarn
                  ? 'This thread has been closed as part of a staff cleanup. Create a new thread if you still need help.'
                  : `This thread has been closed by staff — it was older than **${days} days** with no activity.`
              )
              .setColor(0x6b7280)
              .setTimestamp()
              .setFooter({
                text: `Impulse Bot • Bulk Close by ${interaction.user.username}`
              })

            await thread.send({ embeds: [closeEmbed] })

            // Mark closed in tracking if present so historical metrics stay intact
            db.prepare('UPDATE thread_tracking SET closed = 1 WHERE thread_id = ?').run(
              thread.id
            )
            logAction(
              interaction.guildId,
              'BULK_CLOSE',
              `Bulk closed: ${thread.name} (${days}d cutoff)`,
              userId,
              userName,
              userAvatar,
              `/closethreads days:${days} warn:${sendWarn}`,
              thread.id,
              null
            )
            closed++
          } catch (e) {
            console.error(`Failed to close thread ${thread.name}:`, e.message)
            failed++
          }
        },
        3,
        2000
      ) // 3 at a time, 2s between chunks

      if (closed > 0) {
        await logToDiscord(
          interaction.guildId,
          'BULK_CLOSE',
          `Bulk close executed by <@${userId}>: **${closed}** thread${closed === 1 ? '' : 's'} closed (${days}d cutoff)`
        )
      }

      const resultEmbed = new EmbedBuilder()
        .setTitle('✅ Bulk Close Complete')
        .addFields(
          { name: 'Closed', value: closed.toString(), inline: true },
          {
            name: sendWarn ? 'Warned' : 'Silent',
            value: (sendWarn ? warned : closed).toString(),
            inline: true
          },
          { name: 'Failed', value: failed.toString(), inline: true },
          { name: 'Cutoff', value: `${days} days`, inline: true }
        )
        .setColor(failed > 0 ? 0xf59e0b : 0x10b981)
        .setTimestamp()
        .setFooter({
          text: `Impulse Bot • Executed by ${interaction.user.username}`
        })

      await interaction.followUp({ embeds: [resultEmbed], ephemeral: true })
    } catch (err) {
      console.error('closethreads error:', err)
      await interaction.editReply(
        '❌ An error occurred during bulk close. Check the logs.'
      )
    }
  }

  if (interaction.commandName === 'icr') {
    if (settings.fun_features_enabled === 0) {
      return interaction.reply({
        content: '❌ Fun mini-games are currently disabled in this server.',
        ephemeral: true
      })
    }

    const opponent = interaction.options.getUser('opponent')
    if (opponent.bot) {
      return interaction.reply({
        content: '❌ You cannot challenge a bot! Pick another server member.',
        ephemeral: true
      })
    }
    if (opponent.id === interaction.user.id) {
      return interaction.reply({
        content: '❌ You cannot challenge yourself!',
        ephemeral: true
      })
    }

    const gameId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    icrGames.set(gameId, {
      p1: interaction.user.id,
      p2: opponent.id,
      choices: {}
    })
    setTimeout(() => icrGames.delete(gameId), 5 * 60 * 1000)

    const embed = new EmbedBuilder()
      .setTitle('⚡ Impulse • Chain • Repeat')
      .setDescription(
        `<@${interaction.user.id}> challenged <@${opponent.id}>!\n\n` +
          `**Rules:**\n` +
          `• 🔁 **Repeat** beats ⚡ **Impulse** *(overwhelms a single pulse)*\n` +
          `• ⚡ **Impulse** beats 🔗 **Chain** *(chain needs an impulse to fire)*\n` +
          `• 🔗 **Chain** beats 🔁 **Repeat** *(redirects an infinite loop)*\n\n` +
          `*Both players: click a button below to lock in your hidden choice!*`
      )
      .setColor(IMPULSE_COLOR)
      .setFooter({ text: 'Impulse Mini-Games • Expires in 5m' })
      .setTimestamp()

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`icr_${gameId}_impulse`)
        .setLabel('⚡ Impulse')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`icr_${gameId}_chain`)
        .setLabel('🔗 Chain')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`icr_${gameId}_repeat`)
        .setLabel('🔁 Repeat')
        .setStyle(ButtonStyle.Danger)
    )

    return interaction.reply({
      content: `<@${opponent.id}>`,
      embeds: [embed],
      components: [row]
    })
  }

  if (interaction.commandName === 'hangman') {
    if (settings.fun_features_enabled === 0) {
      return interaction.reply({
        content: '❌ Fun mini-games are currently disabled in this server.',
        ephemeral: true
      })
    }

    const pick =
      BEDROCK_COMMANDS[Math.floor(Math.random() * BEDROCK_COMMANDS.length)]
    const gameId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    const game = {
      word: pick.word,
      clue: pick.clue,
      hintRevealed: false,
      guessed: new Set(),
      wrongCount: 0,
      maxWrong: 6,
      status: 'playing',
      winnerId: null,
      hostName: interaction.user.username
    }
    hangmanGames.set(gameId, game)
    setTimeout(() => hangmanGames.delete(gameId), 10 * 60 * 1000)

    return interaction.reply({
      embeds: [buildHangmanEmbed(game)],
      components: buildHangmanRows(game, gameId)
    })
  }
})

client.login(process.env.DISCORD_TOKEN)
