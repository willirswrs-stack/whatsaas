import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tabelas do chip-agent. Idempotente (IF NOT EXISTS / duplicate_object)
 * porque em ambiente não-produção o TypeORM synchronize pode já ter
 * criado as tabelas a partir das entidades — rodar a migration depois
 * não pode quebrar o deploy.
 */
export class CreateChipAgentTables1782600000000 implements MigrationInterface {
  name = 'CreateChipAgentTables1782600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "chip_agent_profiles" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "instance_id" uuid NOT NULL,
                "persona" jsonb NOT NULL DEFAULT '{}',
                "elevenlabs_voice_id" character varying,
                "janelas_atividade" jsonb NOT NULL DEFAULT '[]',
                "timezone" character varying NOT NULL DEFAULT 'America/Sao_Paulo',
                "active" boolean NOT NULL DEFAULT false,
                "created_at" TIMESTAMP NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "UQ_chip_agent_profiles_instance_id" UNIQUE ("instance_id"),
                CONSTRAINT "PK_chip_agent_profiles_id" PRIMARY KEY ("id")
            )
        `);

    await queryRunner.query(`
            DO $$ BEGIN
                ALTER TABLE "chip_agent_profiles"
                ADD CONSTRAINT "FK_chip_agent_profiles_instance_id"
                FOREIGN KEY ("instance_id") REFERENCES "instances"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
            EXCEPTION WHEN duplicate_object THEN NULL;
            END $$;
        `);

    await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "chip_agent_memories" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "agent_profile_id" uuid NOT NULL,
                "contact_instance_id" uuid NOT NULL,
                "summary" text NOT NULL DEFAULT '',
                "intimacy_level" integer NOT NULL DEFAULT 1,
                "session_count" integer NOT NULL DEFAULT 0,
                "last_interaction_at" TIMESTAMP,
                "created_at" TIMESTAMP NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_chip_agent_memories_id" PRIMARY KEY ("id")
            )
        `);

    await queryRunner.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS "IDX_chip_agent_memories_pair"
            ON "chip_agent_memories" ("agent_profile_id", "contact_instance_id")
        `);

    await queryRunner.query(`
            DO $$ BEGIN
                ALTER TABLE "chip_agent_memories"
                ADD CONSTRAINT "FK_chip_agent_memories_agent_profile_id"
                FOREIGN KEY ("agent_profile_id") REFERENCES "chip_agent_profiles"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
            EXCEPTION WHEN duplicate_object THEN NULL;
            END $$;
        `);

    await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "chip_agent_logs" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "agent_profile_id" uuid NOT NULL,
                "action" character varying NOT NULL,
                "reason" text,
                "metadata" jsonb NOT NULL DEFAULT '{}',
                "created_at" TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_chip_agent_logs_id" PRIMARY KEY ("id")
            )
        `);

    await queryRunner.query(`
            CREATE INDEX IF NOT EXISTS "IDX_chip_agent_logs_profile_created"
            ON "chip_agent_logs" ("agent_profile_id", "created_at")
        `);

    await queryRunner.query(`
            DO $$ BEGIN
                ALTER TABLE "chip_agent_logs"
                ADD CONSTRAINT "FK_chip_agent_logs_agent_profile_id"
                FOREIGN KEY ("agent_profile_id") REFERENCES "chip_agent_profiles"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
            EXCEPTION WHEN duplicate_object THEN NULL;
            END $$;
        `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "chip_agent_logs" DROP CONSTRAINT IF EXISTS "FK_chip_agent_logs_agent_profile_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "chip_agent_logs"`);
    await queryRunner.query(
      `ALTER TABLE "chip_agent_memories" DROP CONSTRAINT IF EXISTS "FK_chip_agent_memories_agent_profile_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "chip_agent_memories"`);
    await queryRunner.query(
      `ALTER TABLE "chip_agent_profiles" DROP CONSTRAINT IF EXISTS "FK_chip_agent_profiles_instance_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "chip_agent_profiles"`);
  }
}
