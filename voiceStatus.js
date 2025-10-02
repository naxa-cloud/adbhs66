// Function to update voice channel status with current song
exports.updateVoiceChannelStatus = async function(serverQueue, action = 'update') {
    if (!serverQueue?.voiceChannel) return;
    
    try {
        const channel = serverQueue.voiceChannel;
        let status = '';
        
        if (action === 'clear') {
            status = '🎵 No song playing';
        } else if (serverQueue.songs.length > 0) {
            const song = serverQueue.songs[0];
            // Truncate long song titles
            const title = song.title.length > 30 
                ? song.title.substring(0, 27) + '...' 
                : song.title;
            status = `🎵 ${title}`;
            
            // Add loop status if enabled
            if (serverQueue.loop === 'song') status += ' 🔄';
            else if (serverQueue.loop === 'queue') status += ' 🔁';
            
            // Add volume if not default
            if (serverQueue.volume !== 100) status += ` 🔊${serverQueue.volume}%`;
            
            // Add active filters if any
            if (serverQueue.filters?.length > 0) {
                status += ' 🎛️' + serverQueue.filters.map(f => 
                    f[0].toUpperCase() + f.slice(1)
                ).join(',');
            }
        } else {
            status = '🎵 No songs in queue';
        }
        
        // Update channel name (limited to 100 characters by Discord)
        const newName = status.length > 100 ? status.substring(0, 97) + '...' : status;
        
        // Only update if the name has changed to avoid rate limits
        if (channel.name !== newName) {
            await channel.setName(newName, 'Update music status');
        }
    } catch (error) {
        console.error('Error updating voice channel status:', error);
    }
};
