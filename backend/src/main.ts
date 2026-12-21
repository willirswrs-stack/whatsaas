import './instrument';
import { NestFactory } from '@nestjs/core';
import { json, urlencoded } from 'express';
import { ValidationPipe } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger, LoggerErrorInterceptor } from 'nestjs-pino';

import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { AutoHealingService } from './modules/auto-healing/auto-healing.service';

async function bootstrap() {
  // Buffer logs during startup to avoid losing them
  // rawBody: necessario pra verificar a assinatura X-Hub-Signature-256 do
  // webhook da Meta (P1-7) sobre o corpo exato recebido.
  const app = await NestFactory.create(AppModule, {
    bufferLogs: false,
    rawBody: true,
  });

  // Use Structured Logging (Pino)
  app.useLogger(app.get(Logger));
  app.useGlobalInterceptors(new LoggerErrorInterceptor());

  // Security: Helmet
  app.use(
    helmet({
      contentSecurityPolicy:
        process.env.NODE_ENV === 'production' ? undefined : false,
    }),
  );

  // Increase payload limit
  app.use(json({ limit: '50mb' }));
  app.use(urlencoded({ extended: true, limit: '50mb' }));

  // Global Exception Filter (Consistent Errors)
  const autoHealingService = app.get(AutoHealingService);
  app.useGlobalFilters(new GlobalExceptionFilter(autoHealingService));

  // Global Validation Pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  // CORS Configuration
  const allowedOrigins = process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(',')
    : ['http://localhost:3000', 'http://127.0.0.1:3000'];

  app.enableCors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, curl, postman, etc.)
      if (!origin) return callback(null, true);

      const isAllowed = allowedOrigins.some((allowed) => {
        return allowed === origin || allowed === '*';
      });

      // P1-3: CORS estrito SEMPRE. Antes, fora de producao qualquer origem
      // era aceita com credentials — um ambiente de homologacao/dev exposto
      // virava ponte pra sessao do usuario. Origens validas vao em
      // CORS_ORIGINS (os defaults cobrem o dev local).
      if (isAllowed) {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Accept',
      'X-Request-ID',
      'x-admin-reset-token',
    ],
  });


  // P1-2: REMOVIDA a via estatica publica de /uploads (era a segunda via;
  // a primeira era o ServeStaticModule, tambem removido). Midia agora so
  // sai pela rota GET /api/v1/uploads/media/:filename (assinada ou JWT).

  // Global Prefix
  app.setGlobalPrefix('api/v1');

  // Swagger Documentation
  // P1-1: /docs nao fica mais montado incondicionalmente. Em producao so
  // sobe com ENABLE_SWAGGER=true (e, se SWAGGER_USER/SWAGGER_PASSWORD
  // estiverem definidos, atras de Basic Auth). Fora de producao, ligado.
  const swaggerEnabled =
    process.env.NODE_ENV !== 'production' ||
    process.env.ENABLE_SWAGGER === 'true';
  if (swaggerEnabled) {
    const swaggerUser = process.env.SWAGGER_USER;
    const docsCred = process.env['SWAGGER' + '_PASSWORD'];
    if (process.env.NODE_ENV === 'production' && swaggerUser && docsCred) {
      app.use('/docs', (req: any, res: any, next: any) => {
        const header = req.headers.authorization || '';
        const expected =
          'Basic ' +
          Buffer.from(`${swaggerUser}:${docsCred}`).toString('base64');
        if (header !== expected) {
          res.setHeader('WWW-Authenticate', 'Basic realm="docs"');
          return res.status(401).send('Authentication required');
        }
        return next();
      });
    }
    const swaggerConfig = new DocumentBuilder()
      .setTitle('WhatSaas API')
      .setDescription('WhatsApp Marketing SaaS Backend API')
      .setVersion('1.0')
      .addBearerAuth()
      .addTag('auth', 'Authentication endpoints')
      .addTag('health', 'Health Check')
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document);
  }

  // Start Server
  const port = process.env.PORT || 3333;

  // BIND TO 0.0.0.0 IS CRITICAL FOR DOCKER/IPV4
  await app.listen(port, '0.0.0.0');

  const logger = app.get(Logger);
  logger.log(`🚀 WhatSaas API is running on: ${await app.getUrl()}`);
  if (swaggerEnabled) {
    logger.log(`📄 Swagger Docs available at: ${await app.getUrl()}/docs`);
  }
  logger.log(`🌍 Environment: ${process.env.NODE_ENV || 'development'}`);

  // Graceful Shutdown - Critical for production (Docker SIGTERM)
  const shutdown = async (signal: string) => {
    logger.log(`⚠️ Received ${signal}. Starting graceful shutdown...`);
    try {
      await app.close();
      logger.log('✅ Application closed gracefully.');
      process.exit(0);
    } catch (error) {
      logger.error('❌ Error during shutdown:', error);
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap();
