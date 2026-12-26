import { Queue, type JobsOptions } from 'bullmq';
import Redis from 'ioredis';
import { prisma } from '../config/db';
import { env } from '../config/env';

export const DISPATCH_QUEUE_NAME = 'order-dispatch';
export const OUTBOX_EVENT_ORDER_READY = 'ORDER_READY';
export const OFFER_TIMEOUT_MS = 30_000;
export const DISPATCH_RETRY_DELAY_MS = 10_000;

export interface OrderDispatchJobData {
  orderId: string;
  outboxEventId?: string;
}

export interface OfferTimeoutJobData {
  offerId: string;
  orderId: string;
}

export type DispatchQueueJobData = OrderDispatchJobData | OfferTimeoutJobData;

export interface PublishOutboxResult {
  publishedCount: number;
  failedCount: number;
}

const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: {
    type: 'exponential',
    delay: 1000,
  },
  removeOnComplete: {
    count: 1000,
  },
  removeOnFail: {
    count: 1000,
  },
};

/** Create a dedicated ioredis connection configured for BullMQ (`maxRetriesPerRequest: null`). */
export function createBullMqConnection(): Redis {
  const connection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });

  connection.on('error', (err) => {
    console.error('BullMQ Redis connection error:', err.message);
  });

  return connection;
}

let queueInstance: Queue<DispatchQueueJobData> | undefined;
let queueConnection: Redis | undefined;

/** Return the singleton BullMQ `order-dispatch` queue instance. */
export function getDispatchQueue(): Queue<DispatchQueueJobData> {
  if (!queueInstance) {
    queueConnection = createBullMqConnection();
    queueInstance = new Queue<DispatchQueueJobData>(DISPATCH_QUEUE_NAME, {
      connection: queueConnection,
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    });

    queueInstance.on('error', (err) => {
      console.error('Dispatch queue error:', err.message);
    });
  }

  return queueInstance;
}

/** Build deterministic BullMQ job ID per order to prevent duplicate dispatch jobs. */
export function buildDispatchJobId(orderId: string): string {
  return `order-dispatch-${orderId}`;
}

/** Build deterministic BullMQ job ID per offer timeout. */
export function buildOfferTimeoutJobId(offerId: string): string {
  return `offer-timeout-${offerId}`;
}

/** Enqueue an idempotent dispatch job for a READY order. */
export async function enqueueOrderDispatch(
  orderId: string,
  outboxEventId?: string,
): Promise<string> {
  const queue = getDispatchQueue();
  const jobId = buildDispatchJobId(orderId);
  const job = await queue.add(
    'dispatch-order',
    { orderId, outboxEventId },
    { jobId },
  );
  return job.id ?? jobId;
}

/** Schedule a delayed BullMQ timeout check for a newly created DispatchOffer. */
export async function scheduleOfferTimeout(
  offerId: string,
  orderId: string,
  delayMs = OFFER_TIMEOUT_MS,
): Promise<string> {
  const queue = getDispatchQueue();
  const jobId = buildOfferTimeoutJobId(offerId);
  const job = await queue.add(
    'offer-timeout',
    { offerId, orderId },
    { jobId, delay: delayMs },
  );
  return job.id ?? jobId;
}

/** Schedule a delayed dispatch retry when no eligible rider is currently available. */
export async function scheduleOrderDispatchRetry(
  orderId: string,
  delayMs = DISPATCH_RETRY_DELAY_MS,
): Promise<string> {
  const queue = getDispatchQueue();
  const jobId = `order-dispatch-retry-${orderId}-${Date.now()}`;
  const job = await queue.add(
    'dispatch-retry',
    { orderId },
    { jobId, delay: delayMs },
  );
  return job.id ?? jobId;
}

/**
 * Publish pending `OutboxEvent` rows to BullMQ and mark them processed only after
 * successful enqueue so Redis outages never lose dispatch jobs.
 */
export async function publishPendingOutboxEvents(batchSize = 50): Promise<PublishOutboxResult> {
  const pendingEvents = await prisma.outboxEvent.findMany({
    where: { processedAt: null },
    orderBy: { createdAt: 'asc' },
    take: batchSize,
  });

  let publishedCount = 0;
  let failedCount = 0;

  for (const event of pendingEvents) {
    if (event.eventType !== OUTBOX_EVENT_ORDER_READY) {
      await prisma.outboxEvent.updateMany({
        where: { id: event.id, processedAt: null },
        data: { processedAt: new Date() },
      });
      publishedCount += 1;
      continue;
    }

    const payload = event.payload as { orderId?: unknown } | null;
    const orderId = typeof payload?.orderId === 'string' ? payload.orderId : null;
    if (!orderId) {
      console.error(`OutboxEvent ${event.id} missing valid orderId in payload`);
      failedCount += 1;
      continue;
    }

    try {
      await enqueueOrderDispatch(orderId, event.id);
      await prisma.outboxEvent.updateMany({
        where: { id: event.id, processedAt: null },
        data: { processedAt: new Date() },
      });
      publishedCount += 1;
    } catch (error) {
      failedCount += 1;
      console.error(
        `Failed to publish outbox event ${event.id} for order ${orderId}:`,
        error instanceof Error ? error.message : 'Unknown error',
      );
    }
  }

  return { publishedCount, failedCount };
}

let publisherTimer: NodeJS.Timeout | undefined;
let publishInProgress = false;

/** Start background polling that publishes pending outbox events to BullMQ. */
export function startOutboxPublisherJob(intervalMs = 500): void {
  if (publisherTimer) {
    return;
  }

  publisherTimer = setInterval(() => {
    if (publishInProgress) {
      return;
    }
    publishInProgress = true;
    void publishPendingOutboxEvents()
      .catch((error) => {
        console.error(
          'Outbox publisher loop error:',
          error instanceof Error ? error.message : 'Unknown error',
        );
      })
      .finally(() => {
        publishInProgress = false;
      });
  }, intervalMs);

  publisherTimer.unref();
}

/** Stop the outbox publisher interval. */
export function stopOutboxPublisherJob(): void {
  if (publisherTimer) {
    clearInterval(publisherTimer);
    publisherTimer = undefined;
  }
}

/** Close the dispatch queue and its dedicated Redis connection cleanly. */
export async function closeDispatchQueue(): Promise<void> {
  if (queueInstance) {
    await queueInstance.close();
    queueInstance = undefined;
  }
  if (queueConnection) {
    if (queueConnection.status !== 'end' && queueConnection.status !== 'wait') {
      await queueConnection.quit();
    }
    queueConnection = undefined;
  }
}
