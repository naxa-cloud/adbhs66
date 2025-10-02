const { REST, Routes, SlashCommandBuilder } = require('discord.js');
// Get token and client ID from environment variables
const token = process.env.TOKEN;
const clientId = process.env.CLIENT_ID;

if (!token) {
    console.error('Error: No token provided in TOKEN environment variable');
    process.exit(1);
}

if (!clientId) {
    console.error('Error: No client ID provided in CLIENT_ID environment variable');
    process.exit(1);
}

const commands = [
    // Play command
    new SlashCommandBuilder()
        .setName('play')
        .setDescription('Play a song or add it to the queue')
        .addStringOption(option =>
            option.setName('query')
                .setDescription('Song name or URL')
                .setRequired(true)),
    
    // Skip command
    new SlashCommandBuilder()
        .setName('skip')
        .setDescription('Skip the current song'),
    
    // Stop command
    new SlashCommandBuilder()
        .setName('stop')
        .setDescription('Stop the player and clear the queue'),
    
    // Queue command
    new SlashCommandBuilder()
        .setName('queue')
        .setDescription('Show the current queue')
        .addIntegerOption(option =>
            option.setName('page')
                .setDescription('Page number')
                .setRequired(false)),
    
    // Volume command
    new SlashCommandBuilder()
        .setName('volume')
        .setDescription('Set the volume (1-200)')
        .addIntegerOption(option =>
            option.setName('level')
                .setDescription('Volume level (1-200)')
                .setRequired(true)
                .setMinValue(1)
                .setMaxValue(200)),
    
    // Now playing command
    new SlashCommandBuilder()
        .setName('nowplaying')
        .setDescription('Show the currently playing song'),
    
    // Pause command
    new SlashCommandBuilder()
        .setName('pause')
        .setDescription('Pause the current song'),
    
    // Resume command
    new SlashCommandBuilder()
        .setName('resume')
        .setDescription('Resume the current song'),
    
    // Loop command
    new SlashCommandBuilder()
        .setName('loop')
        .setDescription('Set the loop mode')
        .addStringOption(option =>
            option.setName('mode')
                .setDescription('Loop mode')
                .addChoices(
                    { name: 'Off', value: 'off' },
                    { name: 'Song', value: 'song' },
                    { name: 'Queue', value: 'queue' }
                )
                .setRequired(false))
].map(command => command.toJSON());

const rest = new REST({ version: '10' }).setToken(token);

(async () => {
    try {
        console.log('Started refreshing application (/) commands.');

        // The put method is used to fully refresh all commands in the guild with the current set
        const data = await rest.put(
            Routes.applicationCommands(clientId),
            { body: commands },
        );

        console.log(`Successfully reloaded ${data.length} application (/) commands.`);
    } catch (error) {
        console.error(error);
    }
})();
