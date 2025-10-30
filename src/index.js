const { Client, GatewayIntentBits, Partials, PermissionsBitField } = require('discord.js');
require('dotenv').config();
const fs = require('fs');
const path = require('path');

// Persistence file for member join timestamps
const DATA_FILE = path.join(__dirname, '..', 'data', 'members.json');
let saveTimeout = null;

async function loadPersistedData() {
    try {
        const raw = await fs.promises.readFile(DATA_FILE, 'utf8');
        const obj = JSON.parse(raw);
        for (const [id, ts] of Object.entries(obj)) {
            // ensure numeric timestamps
            const n = Number(ts);
            if (!Number.isNaN(n)) memberJoinDates.set(id, n);
        }
        console.log(`Loaded persisted member data (${memberJoinDates.size} entries)`);
    } catch (err) {
        if (err.code !== 'ENOENT') console.error('Failed to load persisted data:', err);
    }
}

async function savePersistedData() {
    try {
        await fs.promises.mkdir(path.dirname(DATA_FILE), { recursive: true });
        const obj = Object.fromEntries(Array.from(memberJoinDates.entries()));
        await fs.promises.writeFile(DATA_FILE, JSON.stringify(obj, null, 2), 'utf8');
        // console.log('Persisted member data');
    } catch (err) {
        console.error('Failed to save persisted data:', err);
    }
}

function scheduleSave(delay = 1000) {
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => {
        saveTimeout = null;
        savePersistedData().catch(console.error);
    }, delay);
}

// Global error handlers
process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (err) => {
    console.error('Uncaught Exception thrown:', err);
});

// Suppress a specific deprecation warning from libraries we can't change
process.on('warning', (warning) => {
    try {
        if (warning && warning.name === 'DeprecationWarning' && String(warning.message).includes('ready event has been renamed to clientReady')) {
            // ignore this specific deprecation (coming from dependency internals)
            return;
        }
    } catch (e) {
        // fall through
    }
    console.warn(warning);
});

// Create a new client instance
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ],
    partials: [Partials.Channel]
});

// Store member join dates
const memberJoinDates = new Map();

// Configurable expiry time
const PROD_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const TEST_EXPIRY_MS = 2 * 60 * 1000; // 2 minutes
let expiryTimeMs = PROD_EXPIRY_MS; // Default to production mode
let isTestMode = false; // Default to showing days

// Function to format time remaining
function formatTimeRemaining(ms) {
    if (isTestMode) {
        return `${Math.max(0, Math.round(ms / (60 * 1000)))} minutes`;
    }
    return `${Math.max(0, Math.round(ms / (24 * 60 * 60 * 1000)))} days`;
}

// Check for members to kick
const checkMembersToKick = async (guild) => {
    const now = Date.now();
    // get bot's member object to compare role positions
    const botMember = guild.members.cache.get(client.user.id) || await guild.members.fetch(client.user.id).catch(() => null);
    for (const [memberId, joinDate] of memberJoinDates.entries()) {
        if (now - joinDate >= expiryTimeMs) {
            const member = await guild.members.fetch(memberId).catch(() => null);
            if (!member) continue;

            // never kick the server owner
            if (member.id === guild.ownerId) {
                console.log(`Skipping guild owner ${member.user.tag}`);
                continue;
            }

            // if we can't determine botMember or member roles, be conservative and skip
            if (!botMember || !member.roles || !botMember.roles) {
                console.log(`Skipping ${member.user.tag} because role comparison is not available`);
                continue;
            }

            // don't kick members with higher or equal highest role than the bot
            if (member.roles.highest.position >= botMember.roles.highest.position) {
                console.log(`Skipping ${member.user.tag} because their role is higher or equal to the bot`);
                continue;
            }

            try {
                const timeStr = formatTimeRemaining(expiryTimeMs);
                await member.kick(`Member has been inactive for ${timeStr}`);
                console.log(`Kicked member ${member.user.tag} due to ${timeStr} inactivity`);
                memberJoinDates.delete(memberId);
                // persist change
                scheduleSave();
            } catch (error) {
                console.error(`Failed to kick member ${member.user.tag}:`, error);
            }
        }
    }
};

client.once('clientReady', async () => {
    console.log(`Logged in as ${client.user.tag}`);

    // Get the specified channel
    const targetChannelId = process.env.CHANNEL_ID;
    const channel = client.channels.cache.get(targetChannelId);

    if (!channel) {
        console.error('Target channel not found!');
        return;
    }

    // Load persisted data first, then populate any missing members from guild
    await loadPersistedData();
    try {
        const members = await channel.guild.members.fetch();
        members.forEach(member => {
            if (!member.user.bot) {
                // don't overwrite persisted values — keep persisted timestamps if present
                if (!memberJoinDates.has(member.id)) {
                    memberJoinDates.set(member.id, member.joinedTimestamp || Date.now());
                }
            }
        });
        // persist merged view
        scheduleSave(500);
    } catch (err) {
        console.error(err);
    }

    // Set up periodic check for members to kick (every 2 minutes for testing)
    const checkIntervalMs = 2 * 60 * 1000; // 2 minutes
    setInterval(() => {
        if (channel && channel.guild) {
            checkMembersToKick(channel.guild);
        }
    }, checkIntervalMs);
});

// Handle new members joining
client.on('guildMemberAdd', (member) => {
    if (!member.user.bot) {
        // Prefer the provided joinedTimestamp when available
        const joined = member.joinedTimestamp || Date.now();
        memberJoinDates.set(member.id, joined);
        console.log(`New member joined: ${member.user.tag} (${new Date(joined).toISOString()})`);
        // persist new join
        scheduleSave();
    }
});

// Commands: !listjoined and !forcecheck
client.on('messageCreate', async (message) => {
    if (message.author.bot) return;
    const content = message.content.trim();

    // Only allow users with KickMembers or Administrator permission to run commands
    const member = message.member;
    const hasPermission = member && (member.permissions.has(PermissionsBitField.Flags.KickMembers) || member.permissions.has(PermissionsBitField.Flags.Administrator));
    if (!hasPermission) return;

    if (content === '!testmode' || content === '!prodmode') {
        const switchingToTest = content === '!testmode';
        isTestMode = switchingToTest;
        expiryTimeMs = switchingToTest ? TEST_EXPIRY_MS : PROD_EXPIRY_MS;
        const timeStr = switchingToTest ? '2 minutes' : '30 days';
        return message.reply(`Switched to ${switchingToTest ? 'test' : 'production'} mode. Expiry time is now ${timeStr}. Use !listjoined to see updated times.`);
    }

    if (content.startsWith('!setexpiry')) {
        const parts = content.split(/\s+/);
        if (parts.length < 2) {
            return message.reply(`Usage: !setexpiry <${isTestMode ? 'minutes' : 'days'}> — e.g., ${isTestMode ? '`!setexpiry 2` for 2 minutes' : '`!setexpiry 30` for 30 days'}`);
        }
        const amount = parseFloat(parts[1]);
        if (Number.isNaN(amount) || amount <= 0) {
            return message.reply(`Please provide a positive number of ${isTestMode ? 'minutes' : 'days'}.`);
        }
        expiryTimeMs = amount * (isTestMode ? 60 * 1000 : 24 * 60 * 60 * 1000);
        return message.reply(`Expiry time set to ${amount} ${isTestMode ? 'minutes' : 'days'}. Use !listjoined to see updated times.`);
    }

    if (content === '!listjoined') {
        if (memberJoinDates.size === 0) {
            return message.reply('No tracked members.');
        }

        const lines = [];
        let count = 0;
        for (const [id, ts] of memberJoinDates.entries()) {
            if (count >= 50) break; // limit
            const joinDate = new Date(ts);
            const expiresAt = new Date(ts + expiryTimeMs);
            const remainingMs = (ts + expiryTimeMs) - Date.now();
            const remainingTime = Math.max(0, isTestMode ?
                Math.round(remainingMs / (60 * 1000)) : // minutes
                Math.round(remainingMs / (24 * 60 * 60 * 1000)) // days
            );
            const timeUnit = isTestMode ? 'minutes' : 'days';
            lines.push(`${count + 1}. <@${id}> — joined: ${joinDate.toISOString()} — expires: ${expiresAt.toISOString()} (≈ ${remainingTime} ${timeUnit})`);
            count++;
        }

        // If too long, send as multiple messages
        const text = lines.join('\n') || 'No tracked members.';
        try {
            if (text.length < 1900) {
                await message.reply(`Tracked members (showing up to 50):\n${text}`);
            } else {
                // split into chunks
                for (let i = 0; i < text.length; i += 1900) {
                    await message.reply(text.slice(i, i + 1900));
                }
            }
        } catch (err) {
            console.error('Failed to send listjoined response:', err);
        }
    }

    if (content === '!forcecheck' || content === '!checkexpiry') {
        const isDryRun = content === '!checkexpiry';
        try {
            if (message.guild) {
                if (isDryRun) {
                    // Just check who would be kicked without actually kicking
                    const now = Date.now();
                    const toKick = [];
                    for (const [memberId, joinDate] of memberJoinDates.entries()) {
                        if (now - joinDate >= expiryTimeMs) {
                            const member = await message.guild.members.fetch(memberId).catch(() => null);
                            if (member) {
                                toKick.push(`${member.user.tag} (joined ${new Date(joinDate).toISOString()})`);
                            }
                        }
                    }
                    if (toKick.length === 0) {
                        await message.reply(`No members would be kicked (expiry set to ${expiryTimeMs / (60 * 1000)} minutes)`);
                    } else {
                        await message.reply(`These members would be kicked (expiry: ${expiryTimeMs / (60 * 1000)} minutes):\n${toKick.join('\n')}\n\nUse !forcecheck to actually kick them.`);
                    }
                } else {
                    await checkMembersToKick(message.guild);
                    await message.reply(`Force check completed (expiry set to ${expiryTimeMs / (60 * 1000)} minutes).`);
                }
            } else {
                await message.reply('This command must be used in a guild.');
            }
        } catch (err) {
            console.error('Error running check:', err);
            await message.reply('Error running check; see logs.');
        }
    }

    // Admin-only test helper: !addtest <@user|id> <daysAgo>
    // Adds or updates an entry in the in-memory tracker with a join timestamp of now - daysAgo
    if (content.startsWith('!addtest')) {
        const parts = content.split(/\s+/);
        if (parts.length < 3) {
            return message.reply('Usage: !addtest <@user|userId> <daysAgo> — e.g. `!addtest @User 31`');
        }

        const rawId = parts[1].replace(/[<@!>]/g, '');
        const daysAgo = parseFloat(parts[2]);
        if (!rawId || Number.isNaN(daysAgo)) {
            return message.reply('Invalid arguments. Make sure you mention a user or provide an ID and a number of days.');
        }

        const ts = Date.now() - Math.max(0, daysAgo) * 24 * 60 * 60 * 1000;
        memberJoinDates.set(rawId, ts);
        // persist test injection
        scheduleSave();

        // Attempt to resolve a display name for nicer feedback
        let display = rawId;
        try {
            const fetched = await message.guild.members.fetch(rawId).catch(() => null);
            if (fetched) display = `${fetched.user.tag} (<@${rawId}>)`;
        } catch (e) {
            // ignore
        }

        return message.reply(`Test entry added for ${display}: joined ${new Date(ts).toISOString()} (~${daysAgo} days ago)`);
    }
});

// Log in to Discord with your client's token
client.login(process.env.DISCORD_TOKEN);