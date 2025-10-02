const { REST, Routes } = require('discord.js');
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
const fs = require('node:fs');
const path = require('node:path');

const commands = [];
const commandsPath = path.join(__dirname, 'commands');
const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));

for (const file of commandFiles) {
    const filePath = path.join(commandsPath, file);
    try {
        const command = require(filePath);
        if ('data' in command && 'execute' in command) {
            commands.push(command.data.toJSON());
        } else {
            console.log(`[WARNING] The command at ${filePath} is missing a required "data" or "execute" property.`);
        }
    } catch (error) {
        console.error(`Error loading command ${filePath}:`, error);
    }
}

const rest = new REST().setToken(token);

(async () => {
    try {
        console.log('Started removing all application (/) commands.');
        
        // Remove all commands
        await rest.put(
            Routes.applicationCommands(clientId),
            { body: [] },
        );

        console.log('Successfully removed all application (/) commands.');
        
        console.log('Started refreshing application (/) commands.');
        
        // Register new commands
        const data = await rest.put(
            Routes.applicationCommands(clientId),
            { body: commands },
        );

        console.log(`Successfully reloaded ${data.length} application (/) commands.`);
        
        console.log('All commands have been redeployed! You can now start the bot.');
    } catch (error) {
        console.error(error);
    }
})();
