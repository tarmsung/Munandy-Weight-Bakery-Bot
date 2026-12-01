module.exports = {
    apps: [
        {
            name: 'munandy-weight-bot',
            script: 'index.js',
            instances: 1,
            autorestart: true,
            watch: false,       // Do not watch for file changes in production
            max_memory_restart: '500M',
            // Give the process 5s to flush credentials before PM2 force-kills it.
            // Without this, abrupt kills can corrupt auth_info_baileys/.
            kill_timeout: 5000,
            // Wait 5s before restarting after a crash — prevents PM2 from racing
            // against the bot's own exponential backoff reconnect loop.
            restart_delay: 5000,
            env: {
                NODE_ENV: 'production',
            },
        },
    ],
};
