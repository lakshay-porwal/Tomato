import { createServer, type Server } from 'node:http';
import { app } from './app';
import { connectDatabase, disconnectDatabase } from './config/db';
import { env } from './config/env';
import { connectRedis, disconnectRedis } from './config/redis';
import { closeLiveSyncSubscriber } from './modules/orders/live-sync.service';
import { closeTrackingSubscriber } from './modules/orders/tracking.service';
import { startRiderCleanupJob, stopRiderCleanupJob } from './modules/riders/riders.service';
import {
  closeDispatchQueue,
  startOutboxPublisherJob,
  stopOutboxPublisherJob,
} from './queues/dispatch.queue';
import { closeSocketServer, initSocketServer } from './realtime/socket';

let server: Server | undefined;
let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  console.log(`Received ${signal}. Starting graceful shutdown...`);

  try {
    stopRiderCleanupJob();
    stopOutboxPublisherJob();
    await Promise.all([closeTrackingSubscriber(), closeLiveSyncSubscriber(), closeSocketServer()]);

    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => {
        server!.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    }

    await closeDispatchQueue();
    await Promise.all([disconnectDatabase(), disconnectRedis()]);
    console.log('Graceful shutdown completed.');
    process.exit(0);
  } catch (error) {
    console.error('Error during graceful shutdown:', error);
    process.exit(1);
  }
}

async function bootstrap(): Promise<void> {
  try {
    await connectDatabase();
    console.log('PostgreSQL connected.');

    const pingResult = await connectRedis();
    console.log(`Redis connected (PING: ${pingResult}).`);

    startRiderCleanupJob();
    startOutboxPublisherJob();

    const httpServer = createServer(app);
    initSocketServer(httpServer);
    server = httpServer;

    httpServer.listen(env.PORT, () => {
      console.log(`Tomato server running on port ${env.PORT} (${env.NODE_ENV}) with Socket.IO.`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    await Promise.allSettled([disconnectDatabase(), disconnectRedis()]);
    process.exit(1);
  }
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

void bootstrap();
