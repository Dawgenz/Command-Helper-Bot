const { REST, Routes, SlashCommandBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');
require('dotenv').config();

const commands = [
    // RESOLVED COMMAND
    new SlashCommandBuilder()
        .setName('resolved')
        .setDescription('Marks this thread as resolved and locks it after 30 minutes'),
    
    // CANCEL COMMAND
    new SlashCommandBuilder()
        .setName('cancel')
        .setDescription('Cancel the automatic lock timer for this thread'),
    
    // INFO COMMAND
    new SlashCommandBuilder()
        .setName('info')
        .setDescription('Display stats about the bot and view active timers, roles, channels, and settings'),

    // DUPLICATE COMMAND
    new SlashCommandBuilder()
        .setName('duplicate')
        .setDescription('Marks this thread as a duplicate')
        .addStringOption(option => 
            option.setName('link')
                .setDescription('Link to the original post')
                .setRequired(true)),

    // REACTMESSAGE COMMAND
    new SlashCommandBuilder()
        .setName('reactmessage')
        .setDescription('Set a reaction trigger that auto-replies on a user\'s message')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addUserOption(option => option.setName('user').setDescription('The user to target').setRequired(true))
        .addIntegerOption(option => option.setName('count').setDescription('Number of reactions required to trigger').setRequired(true))
        .addStringOption(option => option.setName('reaction').setDescription('The emoji to watch for (name or ID)').setRequired(true))
        .addStringOption(option => option.setName('message').setDescription('What the bot will reply with').setRequired(true)),

    // SNIPPET COMMAND
    new SlashCommandBuilder()
        .setName('snippet')
        .setDescription('Send a saved embed snippet')
        .addStringOption(option =>
            option.setName('name')
                .setDescription('Snippet name')
                .setRequired(true)
        ),

    // LINK COMMAND
    new SlashCommandBuilder()
        .setName('link')
        .setDescription('Add a clickable link to your thread (OP only)')
        .addStringOption(option =>
            option.setName('url')
                .setDescription('The URL to attach to this thread')
                .setRequired(true)),
    // CLOSETHREADS COMMAND
    new SlashCommandBuilder()
        .setName('closethreads')
        .setDescription('Bulk close stale threads older than a specified number of days')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addIntegerOption(option =>
            option.setName('days')
                .setDescription('Close threads older than this many days (minimum 1)')
                .setRequired(true)
                .setMinValue(1))
        .addBooleanOption(option =>
            option.setName('warn')
                .setDescription('Send a warning message before closing? (default: false)')
                .setRequired(false))
        .addBooleanOption(option =>
            option.setName('dry_run')
                .setDescription('Preview how many threads would be closed without actually closing them')
                .setRequired(false)),
    // BLOCKUSER COMMAND
    new SlashCommandBuilder()
        .setName('blockuser')
        .setDescription('Block a user from using bot commands in this server')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addUserOption(option => option.setName('user').setDescription('User to block').setRequired(true))
        .addStringOption(option => option.setName('reason').setDescription('Reason for blocking').setRequired(false)),

    // UNBLOCKUSER COMMAND
    new SlashCommandBuilder()
        .setName('unblockuser')
        .setDescription('Unblock a previously blocked user')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addUserOption(option => option.setName('user').setDescription('User to unblock').setRequired(true)),

    // SUSPEND COMMAND (server owners/admins)
    new SlashCommandBuilder()
        .setName('suspend')
        .setDescription('Temporarily suspend a user from using bot commands in this server')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addUserOption(option => option.setName('user').setDescription('User to suspend').setRequired(true))
        .addStringOption(option =>
            option.setName('duration')
                .setDescription('How long to suspend (e.g. 1h, 30m, 7d, permanent)')
                .setRequired(true))
        .addStringOption(option => option.setName('reason').setDescription('Reason for suspension').setRequired(false)),

    // UNSUSPEND COMMAND
    new SlashCommandBuilder()
        .setName('unsuspend')
        .setDescription('Lift a suspension from a user in this server')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addUserOption(option => option.setName('user').setDescription('User to unsuspend').setRequired(true)),

    // GLOBALBAN — only shown to you, hidden from everyone else via defaultMemberPermissions(0)
    new SlashCommandBuilder()
        .setName('globalban')
        .setDescription('Globally blacklist a user from Impulse across all servers')
        .setDefaultMemberPermissions('0')
        .addUserOption(option => option.setName('user').setDescription('User to globally ban').setRequired(true))
        .addStringOption(option => option.setName('reason').setDescription('Reason').setRequired(false)),

    // GLOBALUNBAN
    new SlashCommandBuilder()
        .setName('globalunban')
        .setDescription('Remove a global blacklist entry')
        .setDefaultMemberPermissions('0')
        .addUserOption(option => option.setName('user').setDescription('User to unban').setRequired(true)),

    // REMOVELINK COMMAND (NEW!)
    new SlashCommandBuilder()
        .setName('removelink')
        .setDescription('Remove the link attached to this thread (Owner/Mods only)'),

    // SETUP COMMAND
    new SlashCommandBuilder()
        .setName('setup')
        .setDescription('Configure the bot for this specific server')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addChannelOption(option => 
            option.setName('forum')
                .setDescription('Select the Forum channel')
                .addChannelTypes(ChannelType.GuildForum) 
                .setRequired(true))
        .addStringOption(option => 
            option.setName('helper_roles')
                .setDescription('Paste Role IDs separated by commas (e.g. 123, 456)')
                .setRequired(true))
        .addStringOption(option => 
            option.setName('resolved_tag')
                .setDescription('The ID of the Resolved tag')
                .setRequired(true))
        .addStringOption(option => 
            option.setName('duplicate_tag')
                .setDescription('The ID of the Duplicate tag')
                .setRequired(true))
        .addStringOption(option =>
            option.setName('unanswered_tag')
                .setDescription('The ID of the Unanswered tag (optional)')
                .setRequired(false))
        .addChannelOption(option =>
            option.setName('audit_channel')
                .setDescription('Channel to mirror important bot actions (optional)')
                .setRequired(false)),

    // ICR (Impulse / Chain / Repeat) MINI-GAME
    new SlashCommandBuilder()
        .setName('icr')
        .setDescription('Challenge another member to Impulse / Chain / Repeat (Command Block RPS)')
        .addUserOption(option =>
            option.setName('opponent')
                .setDescription('The member you want to challenge')
                .setRequired(true)),

    // HANGMAN (Bedrock Command Hangman) MINI-GAME
    new SlashCommandBuilder()
        .setName('hangman')
        .setDescription('Play Bedrock Command Hangman with buttons!'),
].map(command => command.toJSON());

const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);

(async () => {
    try {
        console.log('Started refreshing application (/) commands.');
        await rest.put(
            Routes.applicationCommands(process.env.CLIENT_ID),
            { body: commands },
        );

        console.log('Successfully reloaded application (/) commands globally.');
    } catch (error) {
        console.error(error);
    }
})();