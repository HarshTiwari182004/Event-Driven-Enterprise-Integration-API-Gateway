module.exports = {
  apps: [
    {
      name: 'pulsegate-gateway',
      script: 'src/server.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '512M',
      env_production: {
        NODE_ENV: 'production',
        HOST: '0.0.0.0',
        PORT: 4000,
        QUEUE_DRIVER: 'bullmq',
        REDIS_URL: 'redis://127.0.0.1:6379',
        LOG_LEVEL: 'info',
      },
    },
  ],
};
