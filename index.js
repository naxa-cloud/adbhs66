// ============================================
// HAYAMUSIC - Complete Discord Music Bot
// ============================================

const { Client, GatewayIntentBits, EmbedBuilder, Events, Collection, ActionRowBuilder, ButtonBuilder, ButtonStyle, ActivityType } = require('discord.js');
const { joinVoiceChannel, createAudioPlayer, createAudioResource, StreamType, AudioPlayerStatus, VoiceConnectionStatus, entersState } = require('@discordjs/voice');
const { spawn } = require('child_process');
// Get token from environment variable
const token = process.env.TOKEN;
if (!token) {
    console.error('Error: No token provided in TOKEN environment variable');
    process.exit(1);
}
const fs = require('node:fs');
const path = require('node:path');

// ============================================
// CLIENT SETUP
// ============================================

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.MessageContent,
    ]
});

client.commands = new Collection();

// Load slash commands (if you have any in /commands folder)
const commandsPath = path.join(__dirname, 'commands');
if (fs.existsSync(commandsPath)) {
    const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));
    for (const file of commandFiles) {
        const filePath = path.join(commandsPath, file);
        try {
            const command = require(filePath);
            if ('data' in command && 'execute' in command) {
                client.commands.set(command.data.name, command);
                console.log(`✅ Loaded command: ${command.data.name}`);
            }
        } catch (error) {
            console.error(`❌ Error loading command ${filePath}:`, error);
        }
    }
}

// ============================================
// CONFIGURATION
// ============================================

const prefix = '?';
const queue = new Map();

// ============================================
// HELPER FUNCTIONS
// ============================================

// Get song info using yt-dlp (WITH COOKIES for bot detection fix)
async function getSongInfo(urlOrQuery) {
    return new Promise((resolve, reject) => {
        const args = [
            '--dump-json',
            '--no-warnings',
            '--default-search', 'ytsearch',
            '--extractor-args', 'youtube:player_client=web,default',
            '--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            urlOrQuery
        ];

        const ytDlpProcess = spawn('yt-dlp', args);
        let data = '';
        let errorData = '';

        ytDlpProcess.stdout.on('data', chunk => data += chunk);
        ytDlpProcess.stderr.on('data', chunk => errorData += chunk);
        
        ytDlpProcess.on('error', (err) => {
            console.error('❌ yt-dlp spawn error:', err.message);
            reject(new Error('yt-dlp is not installed. Install: https://github.com/yt-dlp/yt-dlp/releases'));
        });
        
        ytDlpProcess.on('close', code => {
            if (code !== 0) {
                console.error('╔═══════════════════════════════════════╗');
                console.error('║       YT-DLP ERROR DETAILS            ║');
                console.error('╚═══════════════════════════════════════╝');
                console.error('Exit Code:', code);
                console.error('Error Message:', errorData || 'No error message');
                console.error('═══════════════════════════════════════');
                
                if (errorData.includes('Sign in to confirm')) {
                    return reject(new Error('YouTube bot detection. Try playing a different video or wait a few minutes.'));
                } else if (errorData.includes('HTTP Error 429')) {
                    return reject(new Error('Too many requests. Please wait a few minutes.'));
                } else {
                    return reject(new Error(`yt-dlp error: ${errorData || 'Unknown error'}`));
                }
            }
            
            try {
                const info = JSON.parse(data);
                resolve({
                    title: info.title || 'Unknown Track',
                    url: info.url || info.webpage_url || urlOrQuery,
                    duration: info.duration ? formatDuration(info.duration) : 'Live',
                    durationSeconds: info.duration || 0,
                    thumbnail: info.thumbnail || null,
                    platform: info.extractor_key || 'YouTube',
                    webpage_url: info.webpage_url || urlOrQuery
                });
            } catch (err) {
                console.error('JSON parse error:', err);
                console.error('Raw data received:', data.substring(0, 200));
                reject(new Error('Failed to parse video info'));
            }
        });
    });
}

// Format duration (seconds to MM:SS)
function formatDuration(seconds) {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

// Get audio stream using yt-dlp (SIMPLE VERSION - NO COOKIES)
async function getAudioStream(url) {
    return new Promise((resolve, reject) => {
        const args = [
            '-f', 'bestaudio/best',
            '-o', '-',
            url
        ];

        const audioStream = spawn('yt-dlp', args, {
            stdio: ['ignore', 'pipe', 'ignore']
        });

        audioStream.on('error', reject);
        resolve(audioStream.stdout);
    });
}

// Create progress bar
function createProgressBar(serverQueue) {
    if (!serverQueue.startTime) return null;
    
    const currentTime = Date.now() - serverQueue.startTime;
    const duration = serverQueue.songs[0].durationSeconds * 1000;
    
    if (duration === 0) return '🔴 **LIVE**';
    
    const progress = Math.min(currentTime / duration, 1);
    
    const barLength = 20;
    const filledLength = Math.floor(barLength * progress);
    const bar = '▬'.repeat(filledLength) + '🔘' + '▬'.repeat(barLength - filledLength);
    
    const currentMinutes = Math.floor(currentTime / 60000);
    const currentSeconds = Math.floor((currentTime % 60000) / 1000);
    const totalMinutes = Math.floor(duration / 60000);
    const totalSeconds = Math.floor((duration % 60000) / 1000);
    
    return `${bar}\n\`${currentMinutes}:${currentSeconds.toString().padStart(2, '0')}\` / \`${totalMinutes}:${totalSeconds.toString().padStart(2, '0')}\``;
}

// ============================================
// PLAYBACK FUNCTION
// ============================================

async function playSong(guildId, voiceChannel) {
    const serverQueue = queue.get(guildId);
    if (!serverQueue || serverQueue.songs.length === 0) {
        if (serverQueue?.connection) {
            setTimeout(() => {
                const sq = queue.get(guildId);
                if (sq && !sq.songs.length) {
                    sq.connection.destroy();
                    queue.delete(guildId);
                }
            }, 300_000);
        }
        return;
    }

    const song = serverQueue.songs[0];
    
    try {
        const audioStream = await getAudioStream(song.url);
        const resource = createAudioResource(audioStream, {
            inputType: StreamType.Arbitrary,
            inlineVolume: true
        });

        if (serverQueue.volume) {
            resource.volume.setVolume(serverQueue.volume / 100);
        }

        serverQueue.audioPlayer.play(resource);
        serverQueue.startTime = Date.now();
        
        // Clean and minimalist embed
        const embed = new EmbedBuilder()
            .setColor('#5865F2')
            .setTitle('🎵 Now Playing')
            .setDescription(`**[${song.title}](${song.webpage_url})**\n\n` +
                `⏱️ ${song.duration}  •  📊 ${serverQueue.volume}%  •  📝 ${serverQueue.songs.length} in queue` +
                (serverQueue.loop ? `  •  ${serverQueue.loop === 'song' ? '🔂' : '🔁'}` : ''))
            .setFooter({ text: `Requested by ${song.requestedBy}` })
            .setTimestamp();

        if (song.thumbnail) {
            embed.setImage(song.thumbnail); // Use setImage instead of setThumbnail for bigger display
        }

        // Simplified button layout - single row
        const buttons = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId('music_playpause')
                    .setEmoji('⏸️')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('music_skip')
                    .setEmoji('⏭️')
                    .setStyle(ButtonStyle.Secondary)
                    .setDisabled(serverQueue.songs.length < 2),
                new ButtonBuilder()
                    .setCustomId('music_loop')
                    .setEmoji(serverQueue.loop === 'song' ? '🔂' : serverQueue.loop === 'queue' ? '🔁' : '🔁')
                    .setStyle(serverQueue.loop ? ButtonStyle.Primary : ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('music_queue')
                    .setEmoji('📜')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('music_stop')
                    .setEmoji('⏹️')
                    .setStyle(ButtonStyle.Danger)
            );

        await serverQueue.textChannel.send({ 
            embeds: [embed], 
            components: [buttons] 
        });

    } catch (error) {
        console.error('Playback error:', error);
        serverQueue.textChannel.send('❌ Unable to play this song. Skipping...');
        serverQueue.songs.shift();
        playSong(guildId, voiceChannel);
    }
}

// ============================================
// BOT READY EVENT
// ============================================

client.once('ready', () => {
    console.log('╔═══════════════════════════════════════╗');
    console.log('║     🎵 HayaMusic Bot Online 🎵      ║');
    console.log('╚═══════════════════════════════════════╝');
    console.log(`✅ Logged in as ${client.user.tag}`);
    console.log(`📊 Serving ${client.guilds.cache.size} servers`);
    console.log(`⚙️  Prefix: ${prefix}`);
    
    client.user.setActivity(`${prefix}help | Music Bot`, { type: ActivityType.Listening });
});

// ============================================
// INTERACTION HANDLER (Slash Commands & Buttons)
// ============================================

client.on(Events.InteractionCreate, async interaction => {
    // Handle slash commands
    if (interaction.isChatInputCommand()) {
        const command = interaction.client.commands.get(interaction.commandName);
        if (!command) return;

        try {
            await command.execute(interaction);
        } catch (error) {
            console.error(error);
            const errorEmbed = new EmbedBuilder()
                .setColor('#ED4245')
                .setDescription('❌ **Error:** Something went wrong!')
                .setTimestamp();
            
            await interaction.reply({ embeds: [errorEmbed], ephemeral: true });
        }
    }
    
    // Handle button interactions
    else if (interaction.isButton()) {
        const [type, action, ...params] = interaction.customId.split('_');
        
        if (type !== 'music') return;
        
        const serverQueue = queue.get(interaction.guild.id);
        
        if (!serverQueue && action !== 'queue') {
            const errorEmbed = new EmbedBuilder()
                .setColor('#ED4245')
                .setDescription('❌ **Error:** No music is playing right now!')
                .setTimestamp();
            
            return interaction.reply({ embeds: [errorEmbed], ephemeral: true });
        }
        
        try {
            await interaction.deferUpdate();
            
            switch (action) {
                case 'previous':
                    await interaction.followUp({ 
                        content: '⏮️ **Previous track** feature coming soon!', 
                        ephemeral: true 
                    });
                    break;
                    
                case 'playpause':
                    if (serverQueue.audioPlayer.state.status === AudioPlayerStatus.Playing) {
                        serverQueue.audioPlayer.pause();
                        const pauseEmbed = new EmbedBuilder()
                            .setColor('#FEE75C')
                            .setDescription('⏸️ **Paused** the music!')
                            .setTimestamp();
                        await interaction.followUp({ embeds: [pauseEmbed], ephemeral: true });
                    } else {
                        serverQueue.audioPlayer.unpause();
                        const resumeEmbed = new EmbedBuilder()
                            .setColor('#57F287')
                            .setDescription('▶️ **Resumed** the music!')
                            .setTimestamp();
                        await interaction.followUp({ embeds: [resumeEmbed], ephemeral: true });
                    }
                    break;
                    
                case 'skip':
                    const skippedSong = serverQueue.songs[0];
                    serverQueue.audioPlayer.stop();
                    const skipEmbed = new EmbedBuilder()
                        .setColor('#5865F2')
                        .setDescription(`⏭️ **Skipped:** ${skippedSong.title}`)
                        .setTimestamp();
                    await interaction.followUp({ embeds: [skipEmbed], ephemeral: true });
                    break;
                    
                case 'stop':
                    serverQueue.songs = [];
                    serverQueue.audioPlayer.stop();
                    serverQueue.connection.destroy();
                    queue.delete(interaction.guild.id);
                    
                    const stopEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('⏹️ **Stopped** playback and cleared the queue!')
                        .setTimestamp();
                    
                    await interaction.followUp({ embeds: [stopEmbed], ephemeral: true });
                    break;
                    
                case 'shuffle':
                    if (serverQueue.songs.length < 3) {
                        return interaction.followUp({ 
                            content: '❌ **Error:** Need at least 3 songs to shuffle!', 
                            ephemeral: true 
                        });
                    }
                    
                    const currentSong = serverQueue.songs.shift();
                    for (let i = serverQueue.songs.length - 1; i > 0; i--) {
                        const j = Math.floor(Math.random() * (i + 1));
                        [serverQueue.songs[i], serverQueue.songs[j]] = [serverQueue.songs[j], serverQueue.songs[i]];
                    }
                    serverQueue.songs.unshift(currentSong);
                    
                    const shuffleEmbed = new EmbedBuilder()
                        .setColor('#5865F2')
                        .setDescription(`🔀 **Shuffled** ${serverQueue.songs.length - 1} songs!`)
                        .setTimestamp();
                    
                    await interaction.followUp({ embeds: [shuffleEmbed], ephemeral: true });
                    break;
                    
                case 'loop':
                    let loopEmbed = new EmbedBuilder().setColor('#57F287').setTimestamp();
                    
                    if (!serverQueue.loop) {
                        serverQueue.loop = 'song';
                        loopEmbed.setDescription('🔂 **Loop:** Now repeating current song!');
                    } else if (serverQueue.loop === 'song') {
                        serverQueue.loop = 'queue';
                        loopEmbed.setDescription('🔁 **Loop:** Now repeating entire queue!');
                    } else {
                        serverQueue.loop = false;
                        loopEmbed.setDescription('➡️ **Loop:** Disabled!').setColor('#99AAB5');
                    }
                    
                    await interaction.followUp({ embeds: [loopEmbed], ephemeral: true });
                    break;
                    
                case 'volume':
                    let volumeEmbed = new EmbedBuilder().setColor('#5865F2').setTimestamp();
                    
                    if (params[0] === 'up') {
                        const newVolumeUp = Math.min(200, serverQueue.volume + 10);
                        serverQueue.volume = newVolumeUp;
                        if (serverQueue.audioPlayer.state.resource) {
                            serverQueue.audioPlayer.state.resource.volume.setVolume(newVolumeUp / 100);
                        }
                        volumeEmbed.setDescription(`🔊 **Volume:** ${newVolumeUp}%`);
                    } else if (params[0] === 'down') {
                        const newVolumeDown = Math.max(0, serverQueue.volume - 10);
                        serverQueue.volume = newVolumeDown;
                        if (serverQueue.audioPlayer.state.resource) {
                            serverQueue.audioPlayer.state.resource.volume.setVolume(newVolumeDown / 100);
                        }
                        volumeEmbed.setDescription(`🔉 **Volume:** ${newVolumeDown}%`);
                    }
                    
                    await interaction.followUp({ embeds: [volumeEmbed], ephemeral: true });
                    break;
                    
                case 'queue':
                    if (!serverQueue || !serverQueue.songs.length) {
                        const emptyEmbed = new EmbedBuilder()
                            .setColor('#ED4245')
                            .setDescription('❌ **Error:** The queue is empty!')
                            .setTimestamp();
                        return interaction.followUp({ embeds: [emptyEmbed], ephemeral: true });
                    }
                    
                    const queueEmbed = new EmbedBuilder()
                        .setColor('#5865F2')
                        .setAuthor({ name: 'Music Queue', iconURL: 'https://i.imgur.com/xvpfIEe.png' })
                        .setDescription(`**Now Playing:**\n🎵 [${serverQueue.songs[0].title}](${serverQueue.songs[0].webpage_url})\n\`${serverQueue.songs[0].duration}\``)
                        .setTimestamp()
                        .setFooter({ text: `${serverQueue.songs.length} song(s) in queue • Volume: ${serverQueue.volume}%` });
                    
                    if (serverQueue.songs.length > 1) {
                        const upNext = serverQueue.songs.slice(1, 11).map((song, i) => 
                            `\`${i + 1}.\` [${song.title}](${song.webpage_url}) \`${song.duration}\``
                        ).join('\n');
                        
                        queueEmbed.addFields({ name: '📜 Up Next', value: upNext || 'No more songs' });
                        
                        if (serverQueue.songs.length > 11) {
                            queueEmbed.addFields({ 
                                name: '\u200b', 
                                value: `*...and ${serverQueue.songs.length - 11} more*` 
                            });
                        }
                    }
                    
                    await interaction.followUp({ embeds: [queueEmbed], ephemeral: true });
                    break;
            }
        } catch (error) {
            console.error('Button interaction error:', error);
            const errorEmbed = new EmbedBuilder()
                .setColor('#ED4245')
                .setDescription('❌ **Error:** Something went wrong!')
                .setTimestamp();
            await interaction.followUp({ embeds: [errorEmbed], ephemeral: true });
        }
    }
});

// ============================================
// MESSAGE COMMAND HANDLER
// ============================================

client.on('messageCreate', async message => {
    if (message.author.bot || !message.content.startsWith(prefix)) return;
    
    const args = message.content.slice(prefix.length).trim().split(/ +/);
    const command = args.shift().toLowerCase();
    
    const voiceChannel = message.member.voice.channel;
    const guildId = message.guild.id;
    
    try {
        switch (command) {
            // ===== PLAY COMMAND =====
            case 'play':
            case 'p': {
                if (!voiceChannel) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** You need to join a voice channel first!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const permissions = voiceChannel.permissionsFor(message.client.user);
                if (!permissions.has('Connect') || !permissions.has('Speak')) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** I need permissions to join and speak in your voice channel!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const query = args.join(' ');
                if (!query) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** Please provide a song name or URL!')
                        .addFields({ name: 'Usage', value: `\`${prefix}play <song name or URL>\`` })
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const searchEmbed = new EmbedBuilder()
                    .setColor('#FEE75C')
                    .setDescription('🔍 **Searching...**')
                    .setTimestamp();
                
                const msg = await message.reply({ embeds: [searchEmbed] });
                
                try {
                    const song = await getSongInfo(query);
                    song.requestedBy = message.author.tag;
                    
                    let serverQueue = queue.get(guildId);
                    
                    if (!serverQueue) {
                        const audioPlayer = createAudioPlayer();
                        
                        audioPlayer.on('error', error => {
                            console.error('Audio player error:', error);
                            const sq = queue.get(guildId);
                            if (sq) {
                                const errorEmbed = new EmbedBuilder()
                                    .setColor('#ED4245')
                                    .setDescription('❌ **Error:** An error occurred during playback. Skipping...')
                                    .setTimestamp();
                                sq.textChannel.send({ embeds: [errorEmbed] });
                                sq.songs.shift();
                                playSong(guildId, voiceChannel);
                            }
                        });

                        audioPlayer.on(AudioPlayerStatus.Idle, () => {
                            const sq = queue.get(guildId);
                            if (sq) {
                                if (sq.loop === 'song') {
                                    playSong(guildId, voiceChannel);
                                } else if (sq.loop === 'queue') {
                                    const currentSong = sq.songs.shift();
                                    sq.songs.push(currentSong);
                                    playSong(guildId, voiceChannel);
                                } else {
                                    sq.songs.shift();
                                    playSong(guildId, voiceChannel);
                                }
                            }
                        });
                        
                        serverQueue = {
                            textChannel: message.channel,
                            voiceChannel: voiceChannel,
                            connection: null,
                            audioPlayer: audioPlayer,
                            songs: [],
                            volume: 100,
                            playing: true,
                            loop: false,
                            startTime: null
                        };
                        
                        queue.set(guildId, serverQueue);
                        serverQueue.songs.push(song);
                        
                        const connection = joinVoiceChannel({
                            channelId: voiceChannel.id,
                            guildId: guildId,
                            adapterCreator: voiceChannel.guild.voiceAdapterCreator,
                        });
                        
                        serverQueue.connection = connection;
                        connection.subscribe(serverQueue.audioPlayer);
                        
                        const playEmbed = new EmbedBuilder()
                            .setColor('#57F287')
                            .setAuthor({ name: 'Added to Queue', iconURL: message.author.displayAvatarURL() })
                            .setTitle(song.title)
                            .setURL(song.webpage_url)
                            .setDescription('▶️ **Now playing** in voice channel!')
                            .addFields(
                                { name: '⏱️ Duration', value: `\`${song.duration}\``, inline: true },
                                { name: '👤 Requested by', value: message.author.toString(), inline: true }
                            )
                            .setTimestamp();
                        
                        if (song.thumbnail) {
                            playEmbed.setThumbnail(song.thumbnail);
                        }
                        
                        await msg.edit({ embeds: [playEmbed] });
                        playSong(guildId, voiceChannel);
                    } else {
                        serverQueue.songs.push(song);
                        
                        const queueEmbed = new EmbedBuilder()
                            .setColor('#5865F2')
                            .setAuthor({ name: 'Added to Queue', iconURL: message.author.displayAvatarURL() })
                            .setTitle(song.title)
                            .setURL(song.webpage_url)
                            .setDescription(`📝 **Position:** \`${serverQueue.songs.length}\` in queue`)
                            .addFields(
                                { name: '⏱️ Duration', value: `\`${song.duration}\``, inline: true },
                                { name: '👤 Requested by', value: message.author.toString(), inline: true }
                            )
                            .setTimestamp();
                        
                        if (song.thumbnail) {
                            queueEmbed.setThumbnail(song.thumbnail);
                        }
                        
                        await msg.edit({ embeds: [queueEmbed] });
                    }
                } catch (error) {
                    console.error('Play command error:', error);
                    
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setTitle('❌ Error')
                        .setDescription('Unable to play this song. Please try again!')
                        .setTimestamp();
                    
                    await msg.edit({ embeds: [errorEmbed] });
                }
                break;
            }

            // ===== SKIP COMMAND =====
            case 'skip':
            case 's': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue || !serverQueue.songs.length) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** There is no song playing!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const skipped = serverQueue.songs[0];
                serverQueue.audioPlayer.stop();
                
                const skipEmbed = new EmbedBuilder()
                    .setColor('#5865F2')
                    .setDescription(`⏭️ **Skipped:** ${skipped.title}`)
                    .setTimestamp();
                
                await message.reply({ embeds: [skipEmbed] });
                break;
            }

            // ===== STOP COMMAND =====
            case 'stop': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** There is nothing playing!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                serverQueue.songs = [];
                serverQueue.audioPlayer.stop();
                serverQueue.connection.destroy();
                queue.delete(guildId);
                
                const stopEmbed = new EmbedBuilder()
                    .setColor('#ED4245')
                    .setDescription('⏹️ **Stopped** playback and cleared the queue!')
                    .setTimestamp();
                
                await message.reply({ embeds: [stopEmbed] });
                break;
            }

            // ===== QUEUE COMMAND =====
            case 'queue':
            case 'q': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue || !serverQueue.songs.length) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** The queue is empty!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const queueEmbed = new EmbedBuilder()
                    .setColor('#5865F2')
                    .setAuthor({ name: 'Music Queue', iconURL: 'https://i.imgur.com/xvpfIEe.png' })
                    .setDescription(`**Now Playing:**\n🎵 [${serverQueue.songs[0].title}](${serverQueue.songs[0].webpage_url})\n\`${serverQueue.songs[0].duration}\``)
                    .setTimestamp()
                    .setFooter({ text: `${serverQueue.songs.length} song(s) in queue • Volume: ${serverQueue.volume}%` });
                
                if (serverQueue.loop) {
                    queueEmbed.addFields({ 
                        name: 'Loop Mode', 
                        value: serverQueue.loop === 'song' ? '🔂 Song' : '🔁 Queue', 
                        inline: true 
                    });
                }
                
                if (serverQueue.songs.length > 1) {
                    const upNext = serverQueue.songs.slice(1, 11).map((song, i) => 
                        `\`${i + 1}.\` [${song.title}](${song.webpage_url}) \`${song.duration}\``
                    ).join('\n');
                    
                    queueEmbed.addFields({ name: '📜 Up Next', value: upNext || 'No more songs' });
                    
                    if (serverQueue.songs.length > 11) {
                        queueEmbed.addFields({ 
                            name: '\u200b', 
                            value: `*...and ${serverQueue.songs.length - 11} more*` 
                        });
                    }
                }
                
                await message.reply({ embeds: [queueEmbed] });
                break;
            }

            // ===== PAUSE COMMAND =====
            case 'pause': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** There is nothing playing!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                if (serverQueue.audioPlayer.state.status === AudioPlayerStatus.Playing) {
                    serverQueue.audioPlayer.pause();
                    const pauseEmbed = new EmbedBuilder()
                        .setColor('#FEE75C')
                        .setDescription('⏸️ **Paused** the music!')
                        .setTimestamp();
                    await message.reply({ embeds: [pauseEmbed] });
                } else {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** Already paused!')
                        .setTimestamp();
                    await message.reply({ embeds: [errorEmbed] });
                }
                break;
            }

            // ===== RESUME COMMAND =====
            case 'resume':
            case 'r': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** There is nothing playing!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                if (serverQueue.audioPlayer.state.status === AudioPlayerStatus.Paused) {
                    serverQueue.audioPlayer.unpause();
                    const resumeEmbed = new EmbedBuilder()
                        .setColor('#57F287')
                        .setDescription('▶️ **Resumed** the music!')
                        .setTimestamp();
                    await message.reply({ embeds: [resumeEmbed] });
                } else {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** Not paused!')
                        .setTimestamp();
                    await message.reply({ embeds: [errorEmbed] });
                }
                break;
            }

            // ===== VOLUME COMMAND =====
            case 'volume':
            case 'v': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** There is nothing playing!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const volume = parseInt(args[0]);
                if (isNaN(volume) || volume < 1 || volume > 200) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** Please provide a volume between 1 and 200!')
                        .addFields({ name: 'Usage', value: `\`${prefix}volume <1-200>\`` })
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                serverQueue.volume = volume;
                if (serverQueue.audioPlayer.state.resource) {
                    serverQueue.audioPlayer.state.resource.volume.setVolume(volume / 100);
                }
                
                const volumeEmbed = new EmbedBuilder()
                    .setColor('#5865F2')
                    .setDescription(`🔊 **Volume:** Set to ${volume}%`)
                    .setTimestamp();
                
                await message.reply({ embeds: [volumeEmbed] });
                break;
            }

            // ===== LOOP COMMAND =====
            case 'loop':
            case 'repeat': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** There is nothing playing!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                let loopEmbed = new EmbedBuilder().setColor('#57F287').setTimestamp();
                
                if (!serverQueue.loop) {
                    serverQueue.loop = 'song';
                    loopEmbed.setDescription('🔂 **Loop:** Now repeating current song!');
                } else if (serverQueue.loop === 'song') {
                    serverQueue.loop = 'queue';
                    loopEmbed.setDescription('🔁 **Loop:** Now repeating entire queue!');
                } else {
                    serverQueue.loop = false;
                    loopEmbed.setDescription('➡️ **Loop:** Disabled!').setColor('#99AAB5');
                }
                
                await message.reply({ embeds: [loopEmbed] });
                break;
            }

            // ===== SHUFFLE COMMAND =====
            case 'shuffle': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue || serverQueue.songs.length < 3) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** Need at least 3 songs to shuffle!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const currentSong = serverQueue.songs.shift();
                
                for (let i = serverQueue.songs.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    [serverQueue.songs[i], serverQueue.songs[j]] = [serverQueue.songs[j], serverQueue.songs[i]];
                }
                
                serverQueue.songs.unshift(currentSong);
                
                const shuffleEmbed = new EmbedBuilder()
                    .setColor('#5865F2')
                    .setDescription(`🔀 **Shuffled** ${serverQueue.songs.length - 1} songs!`)
                    .setTimestamp();
                
                await message.reply({ embeds: [shuffleEmbed] });
                break;
            }

            // ===== NOW PLAYING COMMAND =====
            case 'nowplaying':
            case 'np': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue || !serverQueue.songs[0]) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** Nothing is playing!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const song = serverQueue.songs[0];
                const progressBar = createProgressBar(serverQueue);
                
                const npEmbed = new EmbedBuilder()
                    .setColor('#5865F2')
                    .setAuthor({ name: 'Now Playing', iconURL: 'https://i.imgur.com/xvpfIEe.png' })
                    .setTitle(song.title)
                    .setURL(song.webpage_url)
                    .setDescription(`🎵 Playing in **${serverQueue.voiceChannel.name}**`)
                    .addFields(
                        { name: '⏱️ Duration', value: `\`${song.duration}\``, inline: true },
                        { name: '📊 Volume', value: `\`${serverQueue.volume}%\``, inline: true },
                        { name: '📝 Queue', value: `\`${serverQueue.songs.length} song(s)\``, inline: true },
                        { name: '👤 Requested by', value: song.requestedBy, inline: true }
                    )
                    .setTimestamp();
                
                if (progressBar) {
                    npEmbed.addFields({ name: 'Progress', value: progressBar, inline: false });
                }
                
                if (serverQueue.loop) {
                    npEmbed.addFields({ 
                        name: 'Loop Mode', 
                        value: serverQueue.loop === 'song' ? '🔂 Song' : '🔁 Queue', 
                        inline: true 
                    });
                }
                
                if (song.thumbnail) {
                    npEmbed.setThumbnail(song.thumbnail);
                }
                
                await message.reply({ embeds: [npEmbed] });
                break;
            }

            // ===== REMOVE COMMAND =====
            case 'remove': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue || serverQueue.songs.length < 2) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** Queue is empty or has only the current song!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const position = parseInt(args[0]);
                if (isNaN(position) || position < 2 || position > serverQueue.songs.length) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription(`❌ **Error:** Please provide a valid position (2-${serverQueue.songs.length})!`)
                        .addFields({ name: 'Usage', value: `\`${prefix}remove <position>\`` })
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const removed = serverQueue.songs.splice(position - 1, 1)[0];
                
                const removeEmbed = new EmbedBuilder()
                    .setColor('#5865F2')
                    .setDescription(`🗑️ **Removed:** ${removed.title}`)
                    .setTimestamp();
                
                await message.reply({ embeds: [removeEmbed] });
                break;
            }

            // ===== CLEAR COMMAND =====
            case 'clear': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue || serverQueue.songs.length < 2) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** Queue is already empty!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const currentSong = serverQueue.songs[0];
                const clearedCount = serverQueue.songs.length - 1;
                serverQueue.songs = [currentSong];
                
                const clearEmbed = new EmbedBuilder()
                    .setColor('#5865F2')
                    .setDescription(`🧹 **Cleared** ${clearedCount} songs from queue!`)
                    .setTimestamp();
                
                await message.reply({ embeds: [clearEmbed] });
                break;
            }

            // ===== MOVE COMMAND =====
            case 'move': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue || serverQueue.songs.length < 3) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** Not enough songs to move!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const from = parseInt(args[0]);
                const to = parseInt(args[1]);
                
                if (isNaN(from) || isNaN(to) || from < 2 || to < 2 || 
                    from > serverQueue.songs.length || to > serverQueue.songs.length) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** Invalid positions!')
                        .addFields({ name: 'Usage', value: `\`${prefix}move <from> <to>\`` })
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const song = serverQueue.songs.splice(from - 1, 1)[0];
                serverQueue.songs.splice(to - 1, 0, song);
                
                const moveEmbed = new EmbedBuilder()
                    .setColor('#5865F2')
                    .setDescription(`↔️ **Moved:** ${song.title}\nFrom position \`${from}\` to \`${to}\``)
                    .setTimestamp();
                
                await message.reply({ embeds: [moveEmbed] });
                break;
            }

            // ===== JUMP COMMAND =====
            case 'jump':
            case 'skipto': {
                const serverQueue = queue.get(guildId);
                if (!serverQueue) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** Nothing is playing!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                const position = parseInt(args[0]);
                if (isNaN(position) || position < 1 || position > serverQueue.songs.length) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription(`❌ **Error:** Invalid position! Choose 1-${serverQueue.songs.length}`)
                        .addFields({ name: 'Usage', value: `\`${prefix}jump <position>\`` })
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                if (position === 1) {
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#ED4245')
                        .setDescription('❌ **Error:** Already playing this song!')
                        .setTimestamp();
                    return message.reply({ embeds: [errorEmbed] });
                }
                
                serverQueue.songs.splice(0, position - 1);
                serverQueue.audioPlayer.stop();
                
                const jumpEmbed = new EmbedBuilder()
                    .setColor('#5865F2')
                    .setDescription(`⏭️ **Jumping to:** ${serverQueue.songs[0].title}`)
                    .setTimestamp();
                
                await message.reply({ embeds: [jumpEmbed] });
                break;
            }

            // ===== HELP COMMAND =====
            case 'help': {
                const helpEmbed = new EmbedBuilder()
                    .setColor('#5865F2')
                    .setAuthor({ 
                        name: 'HayaMusic Commands', 
                        iconURL: client.user.displayAvatarURL() 
                    })
                    .setDescription(`Use prefix: \`${prefix}\` for all commands\n\u200b`)
                    .addFields(
                        { 
                            name: '🎵 Playback', 
                            value: 
                                `\`play\` or \`p\` - Play a song\n` +
                                `\`skip\` or \`s\` - Skip current song\n` +
                                `\`pause\` - Pause playback\n` +
                                `\`resume\` or \`r\` - Resume playback\n` +
                                `\`stop\` - Stop and disconnect\n` +
                                `\`nowplaying\` or \`np\` - Current song info\n\u200b`,
                            inline: false 
                        },
                        { 
                            name: '📜 Queue Management', 
                            value:
                                `\`queue\` or \`q\` - View queue\n` +
                                `\`shuffle\` - Shuffle queue\n` +
                                `\`loop\` - Toggle loop modes\n` +
                                `\`clear\` - Clear queue\n` +
                                `\`remove [#]\` - Remove song\n` +
                                `\`move [from] [to]\` - Move song position\n` +
                                `\`jump [#]\` - Jump to song\n\u200b`,
                            inline: false 
                        },
                        { 
                            name: '⚙️ Settings', 
                            value:
                                `\`volume [1-200]\` or \`v\` - Set volume\n\u200b`,
                            inline: false 
                        }
                    )
                    .setFooter({ 
                        text: '💡 Tip: Use the buttons below songs for quick controls!',
                        iconURL: 'https://i.imgur.com/AfFp7pu.png'
                    })
                    .setTimestamp();
                
                await message.reply({ embeds: [helpEmbed] });
                break;
            }

            // ===== UNKNOWN COMMAND =====
            default: {
                const errorEmbed = new EmbedBuilder()
                    .setColor('#ED4245')
                    .setDescription(`❌ **Error:** Unknown command! Use \`${prefix}help\` for available commands.`)
                    .setTimestamp();
                await message.reply({ embeds: [errorEmbed] });
            }
        }
    } catch (error) {
        console.error('Command execution error:', error);
        const errorEmbed = new EmbedBuilder()
            .setColor('#ED4245')
            .setDescription('❌ **Error:** Something went wrong!')
            .setTimestamp();
        await message.reply({ embeds: [errorEmbed] });
    }
});

// ============================================
// LOGIN
// ============================================

client.login(token);
