import { Module, MiddlewareConsumer, NestModule, Logger } from '@nestjs/common';
import { BullModule, InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import {
  DISPATCH_QUEUE,
  WARMUP_QUEUE,
  PROXY_HEALTH_QUEUE,
  RECONNECTION_QUEUE,
} from '../../config/bull.config';
import { BullBoardAuthMiddleware } from './bull-board-auth.middleware';

@Module({
  imports: [
    BullModule.registerQueue(
      { name: DISPATCH_QUEUE },
      { name: WARMUP_QUEUE },
      { name: PROXY_HEALTH_QUEUE },
      { name: RECONNECTION_QUEUE },
    ),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('JWT_SECRET'),
      }),
    }),
  ],
  providers: [BullBoardAuthMiddleware],
})
export class BullBoardModule implements NestModule {
  private readonly logger = new Logger(BullBoardModule.name);

  constructor(
    @InjectQueue(DISPATCH_QUEUE) private dispatchQueue: Queue,
    @InjectQueue(WARMUP_QUEUE) private warmupQueue: Queue,
    @InjectQueue(PROXY_HEALTH_QUEUE) private proxyQueue: Queue,
    @InjectQueue(RECONNECTION_QUEUE) private reconnectionQueue: Queue,
  ) {}

  configure(consumer: MiddlewareConsumer) {
    const serverAdapter = new ExpressAdapter();
    const path = '/queues';
    serverAdapter.setBasePath(`/api/v1${path}`);

    createBullBoard({
      queues: [
        new BullMQAdapter(this.dispatchQueue),
        new BullMQAdapter(this.warmupQueue),
        new BullMQAdapter(this.proxyQueue),
        new BullMQAdapter(this.reconnectionQueue),
      ],
      serverAdapter,
    });

    this.logger.log(`Bull Board initialized at /api/v1${path} (auth required)`);

    // P0-4: autenticacao ANTES do router do Bull Board.
    consumer.apply(BullBoardAuthMiddleware).forRoutes(path);
    consumer.apply(serverAdapter.getRouter()).forRoutes(path);
  }
}
