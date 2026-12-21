import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  // Server
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().default(3333),

  // Database (PostgreSQL)
  DATABASE_HOST: Joi.string().required(),
  DATABASE_PORT: Joi.number().default(5432),
  DATABASE_USER: Joi.string().required(),
  DATABASE_PASSWORD: Joi.string().required(),
  DATABASE_NAME: Joi.string().required(),

  // Redis (Queue & Cache)
  REDIS_HOST: Joi.string().required(),
  REDIS_PORT: Joi.number().default(6379),
  REDIS_PASSWORD: Joi.string().allow('').optional(),

  // Auth
  JWT_SECRET: Joi.string().required().min(10),
  JWT_EXPIRATION: Joi.string().default('7h'),

  // Evolution API (WhatsApp Provider)
  EVOLUTION_API_URL: Joi.string().uri().required(),
  EVOLUTION_API_KEY: Joi.string().required(),

  // Webhook Configuration (External access for Evolution callbacks)
  WEBHOOK_URL: Joi.string()
    .uri()
    .required()
    .description('Public URL for this backend to receive webhooks'),

  // CORS
  CORS_ORIGINS: Joi.string().default('http://localhost:3000'),

  // Admin / seguranca (P0-5, P0-4, P0-6) — opcionais no schema, mas os
  // fluxos que dependem deles FALHAM sem as variaveis (sem fallback):
  ADMIN_DEFAULT_PASSWORD: Joi.string().min(8).optional(),
  ADMIN_RESET_TOKEN: Joi.string().min(16).optional(),
  BULL_BOARD_USERNAME: Joi.string().optional(),
  BULL_BOARD_PASSWORD: Joi.string().min(8).optional(),
  EVOLUTION_WEBHOOK_SECRET: Joi.string().min(16).optional(),

  // Criptografia (P2-1) — obrigatoria em producao; o CryptoService tambem
  // falha na construcao sem ela, em qualquer ambiente (sem chave efemera).
  ENCRYPTION_KEY: Joi.string()
    .min(16)
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.required(),
      otherwise: Joi.optional(),
    }),
  ENCRYPTION_SALT: Joi.string().optional(),

  // Meta / WhatsApp oficial (P1-3, P1-7) — sem fallback no codigo: os
  // fluxos de webhook FALHAM (fail closed) sem estas variaveis.
  META_VERIFY_TOKEN: Joi.string().min(8).optional(),
  META_APP_SECRET: Joi.string().min(8).optional(),

  // Uploads (P1-2) — assinatura das URLs de midia.
  UPLOADS_BASE_URL: Joi.string().uri().optional(),
  UPLOADS_SIGNING_SECRET: Joi.string().min(16).optional(),
  UPLOADS_URL_TTL_SECONDS: Joi.number().positive().optional(),

  // Swagger (P1-1)
  ENABLE_SWAGGER: Joi.string().valid('true', 'false').optional(),
  SWAGGER_USER: Joi.string().optional(),
  SWAGGER_PASSWORD: Joi.string().optional(),
});
