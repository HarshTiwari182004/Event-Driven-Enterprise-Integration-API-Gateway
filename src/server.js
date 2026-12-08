import { createGatewayApp } from './app.js';

const { app, config, context, close } = await createGatewayApp();

const server = app.listen(config.PORT, config.HOST, () => {
  context.logger.info(
    {
      host: config.HOST,
      port: config.PORT,
      queueDriver: context.queueEngine.activeDriver,
      env: config.NODE_ENV,
    },
    `Enterprise Integration & API Gateway listening on http://${config.HOST}:${config.PORT}`,
  );
});

async function shutdown(signal) {
  context.logger.info({ signal }, 'Shutting down gateway gracefully');
  server.close(async () => {
    await close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
