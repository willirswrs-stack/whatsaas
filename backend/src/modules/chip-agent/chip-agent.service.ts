import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { v4 as uuidv4 } from 'uuid';
import { ChipAgentProfile } from './entities/chip-agent-profile.entity';
import { ChipAgentMemory } from './entities/chip-agent-memory.entity';
import { ChipAgentLog } from './entities/chip-agent-log.entity';
import { Instance } from '../instances/entities/instance.entity';
import { InstanceStatus } from '../../common/enums/instance-status.enum';
import { ChipHealthService } from '../anti-ban/chip-health.service';
import { WarmupService } from '../anti-ban/warmup.service';
import { AgentConversationService } from './agent-conversation.service';
import { SettingsService } from '../settings/settings.service';

/** Subconjunto do ioredis usado pela camada (facilita mock em testes). */
export interface ChipAgentRedis {
  set(
    key: string,
    value: string,
    mode?: string,
    ttl?: number,
    flag?: string,
  ): Promise<string | null>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<number>;
  incr(key: string): Promise<number>;
  decr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  eval(script: string, numKeys: number, ...args: string[]): Promise<any>;
}

export type AgentAction =
  | 'start_conversation'
  | 'reply'
  | 'group_interact'
  | 'rest';

export interface AgentIntent {
  action: AgentAction;
  partnerInstanceId?: string;
  reason: string;
}

/**
 * ChipAgentService — o "cérebro" do agente por número.
 *
 * Decide (planNextAction) e executa (runOnce) a próxima ação de cada
 * número com agente ativo, respeitando, nesta ordem: teto diário,
 * saúde do chip, janelas de atividade da persona e a curva de
 * parceiros do dia. Ele NÃO envia mensagens diretamente: entrega a
 * execução ao WarmupService, que usa a fila e os tempos do
 * HumanBehaviorService como sempre fez.
 *
 * Toda decisão — inclusive 'rest' — é gravada em ChipAgentLog.
 */
@Injectable()
export class ChipAgentService implements OnModuleInit {
  private readonly logger = new Logger(ChipAgentService.name);

  private redisClient: ChipAgentRedis | null = null;

  constructor(
    @InjectRepository(ChipAgentProfile)
    private profileRepo: Repository<ChipAgentProfile>,
    @InjectRepository(ChipAgentMemory)
    private memoryRepo: Repository<ChipAgentMemory>,
    @InjectRepository(ChipAgentLog)
    private logRepo: Repository<ChipAgentLog>,
    @InjectRepository(Instance)
    private instanceRepo: Repository<Instance>,
    private chipHealthService: ChipHealthService,
    private warmupService: WarmupService,
    private agentConversationService: AgentConversationService,
    private settingsService: SettingsService,
    private configService: ConfigService,
  ) {}

  /** Permite injetar um cliente Redis alternativo (usado em testes). */
  setRedisClient(client: ChipAgentRedis | null): void {
    this.redisClient = client;
  }

  private getRedis(): ChipAgentRedis | null {
    if (this.redisClient) return this.redisClient;
    try {
      const redis = new Redis({
        host: this.configService.get<string>('REDIS_HOST', '127.0.0.1'),
        port: parseInt(this.configService.get<string>('REDIS_PORT') || '6379', 10),
        password: this.configService.get<string>('REDIS_PASSWORD') || undefined,
        lazyConnect: true,
        maxRetriesPerRequest: 2,
      });
      redis.on('error', (e) =>
        this.logger.warn(`[ChipAgent] Redis indisponível: ${e.message}`),
      );
      this.redisClient = redis as unknown as ChipAgentRedis;
      return this.redisClient;
    } catch (e: any) {
      this.logger.warn(
        `[ChipAgent] Não foi possível criar cliente Redis: ${e.message}`,
      );
      return null;
    }
  }

  /** Kill switch + tetos configuráveis por tenant (extraSettings). */
  private async getTenantAgentConfig(tenantId: string): Promise<{
    globalEnabled: boolean;
    maxConcurrentSessions: number;
  }> {
    try {
      const settings: any = await this.settingsService.getSettings(tenantId);
      const extra = settings?.extraSettings || {};
      return {
        globalEnabled: extra.agentGlobalEnabled !== false,
        maxConcurrentSessions:
          typeof extra.chipAgentMaxConcurrentSessions === 'number' &&
          extra.chipAgentMaxConcurrentSessions > 0
            ? extra.chipAgentMaxConcurrentSessions
            : 5,
      };
    } catch (e: any) {
      // Fail-closed: sem ler o kill switch, agente não planeja/executa.
      this.logger.warn(
        `[ChipAgent] Falha ao ler config do tenant ${tenantId}: ${e.message}. Fail-closed.`,
      );
      return { globalEnabled: false, maxConcurrentSessions: 5 };
    }
  }

  /**
   * Registra o gancho opcional no WarmupService: sessões entre pares
   * com agente ativo passam a usar os turnos do agente (persona+memória).
   * Sem este registro, o WarmupService se comportaria como antes.
   */
  onModuleInit(): void {
    this.warmupService.registerAgentTurnProvider(
      this.agentConversationService,
    );
  }

  // =========================================================================
  // PLANEJAMENTO
  // =========================================================================

  async planNextAction(instanceId: string): Promise<AgentIntent> {
    const profile = await this.profileRepo.findOne({
      where: { instanceId },
    });
    if (!profile || !profile.active) {
      // Sem perfil não há onde gravar o log — apenas retorna a intenção.
      return {
        action: 'rest',
        reason: 'Agente inexistente ou inativo para esta instância',
      };
    }

    const instance = await this.instanceRepo.findOne({
      where: { id: instanceId },
    });
    if (!instance) {
      return this.decide(profile, {
        action: 'rest',
        reason: 'Instância não encontrada',
      });
    }

    // 0) Kill switch do tenant: nenhum agente planeja ação nova
    const tenantConfig = await this.getTenantAgentConfig(instance.tenantId);
    if (!tenantConfig.globalEnabled) {
      return this.decide(profile, {
        action: 'rest',
        reason:
          'Kill switch: agentes desligados globalmente para este tenant (agentGlobalEnabled=false)',
      });
    }

    // 0.1) Pré-condições do número (mesmas da ativação, relidas frescas)
    if (!instance.warmupEnabled) {
      return this.decide(profile, {
        action: 'rest',
        reason: 'warmupEnabled desligado nesta instância',
      });
    }
    if (!instance.proxyId) {
      return this.decide(profile, {
        action: 'rest',
        reason: 'Sem proxy vinculado (proxy removido após a ativação?)',
      });
    }

    // 1) Teto diário (dailyLimit/dailySent da Instance mandam)
    if (
      (instance.dailyLimit || 0) <= 0 ||
      (instance.dailySent || 0) >= (instance.dailyLimit || 0)
    ) {
      return this.decide(profile, {
        action: 'rest',
        reason: `Teto diário atingido (${instance.dailySent}/${instance.dailyLimit})`,
      });
    }

    // 2) Freio de saúde do chip — erro de leitura fecha (fail-closed)
    try {
      const health = await this.chipHealthService.getHealthStatus(instanceId);
      if (
        !health ||
        !health.canSendMessages ||
        health.status === 'poor' ||
        health.status === 'critical'
      ) {
        return this.decide(
          profile,
          {
            action: 'rest',
            reason: `Saúde do chip em risco (${health?.status}, score ${health?.score}): ${health?.recommendation}`,
          },
          { healthScore: health?.score, healthStatus: health?.status },
        );
      }
    } catch (e: any) {
      this.logger.warn(
        `[ChipAgent] Falha ao consultar saúde de ${instanceId}: ${e.message}. Fail-closed.`,
      );
      return this.decide(profile, {
        action: 'rest',
        reason: `Erro ao consultar saúde do chip (fail-closed): ${e.message}`,
      });
    }

    // 3) Janela de atividade da persona (no fuso dela) — timezone/
    // janela inválida fecha em vez de lançar (fail-closed).
    let withinWindow = false;
    try {
      withinWindow = this.isWithinActivityWindow(profile);
    } catch (e: any) {
      return this.decide(profile, {
        action: 'rest',
        reason: `Janela/timezone inválido (fail-closed): ${e.message}`,
      });
    }
    if (!withinWindow) {
      return this.decide(profile, {
        action: 'rest',
        reason: 'Fora das janelas de atividade da persona',
      });
    }

    // 4) Escolha de parceiro
    const partner = await this.choosePartner(profile, instance);
    if (!partner) {
      return this.decide(profile, {
        action: 'rest',
        reason: 'Sem parceiro disponível (ninguém conectado ou limite de parceiros do dia atingido)',
      });
    }

    // 5) Iniciar assunto novo ou retomar conversa existente
    const memory = await this.memoryRepo.findOne({
      where: {
        agentProfileId: profile.id,
        contactInstanceId: partner.id,
      },
    });
    const action: AgentAction =
      memory && memory.sessionCount > 0 ? 'reply' : 'start_conversation';

    return this.decide(
      profile,
      {
        action,
        partnerInstanceId: partner.id,
        reason:
          action === 'reply'
            ? `Retomar conversa com ${partner.instanceName || partner.phone} (intimidade ${memory!.intimacyLevel}, ${memory!.sessionCount} sessões)`
            : `Iniciar conversa com ${partner.instanceName || partner.phone}`,
      },
      {
        partnerInstanceId: partner.id,
        intimacyLevel: memory?.intimacyLevel ?? 1,
        warmupDay: instance.warmupDay,
      },
    );
  }

  // =========================================================================
  // EXECUÇÃO
  // =========================================================================

  /**
   * Planeja e, se a ação for conversa, entrega a execução ao
   * WarmupService (createWarmupSession), que agenda na fila com os
   * tempos do HumanBehaviorService. Com o gancho registrado, a sessão
   * usa os turnos do agente automaticamente.
   */
  async runOnce(instanceId: string): Promise<{ intent: AgentIntent; result?: any }> {
    const intent = await this.planNextAction(instanceId);

    if (
      intent.action !== 'start_conversation' &&
      intent.action !== 'reply'
    ) {
      return { intent };
    }

    const instance = await this.instanceRepo.findOne({
      where: { id: instanceId },
    });
    if (!instance || !intent.partnerInstanceId) {
      return { intent };
    }

    const profile = await this.profileRepo.findOne({
      where: { instanceId },
    });

    // ─── Lock por par + teto de sessões por tenant ───
    // Fail-closed: sem Redis não executa sessão do agente (o warmup
    // padrão, que não passa por aqui, segue intacto). O lock do par
    // NÃO é liberado no enqueue: a sessão enfileirada dura minutos,
    // então o TTL é estendido para cobrir a duração agendada + margem
    // e expira sozinho. Residual: o slot de concorrência do tenant é
    // liberado no enqueue (contador simples não tem expiração por
    // sessão sem redesenho) — teto vale para criações simultâneas.
    const redis = this.getRedis();
    const pairKey = this.pairLockKey(instanceId, intent.partnerInstanceId);
    const tenantKey = `chip-agent:tenant:${instance.tenantId}:active-sessions`;
    const lockToken = uuidv4();
    let lockAcquired = false;
    let slotAcquired = false;
    let sessionScheduled = false;

    if (!redis) {
      if (profile) {
        await this.writeLog(
          profile.id,
          'rest',
          'Redis indisponível: sessão do agente não executada (fail-closed)',
          { partnerInstanceId: intent.partnerInstanceId },
        );
      }
      return {
        intent,
        result: { success: false, reason: 'lock_unavailable' },
      };
    }

    try {
      const tenantConfig = await this.getTenantAgentConfig(instance.tenantId);
      if (!tenantConfig.globalEnabled) {
        return {
          intent,
          result: { success: false, reason: 'kill_switch' },
        };
      }

      const current = await redis.incr(tenantKey);
      await redis.expire(tenantKey, 3600);
      if (current > tenantConfig.maxConcurrentSessions) {
        await redis.decr(tenantKey);
        if (profile) {
          await this.writeLog(
            profile.id,
            'rest',
            `Teto de sessões simultâneas do tenant atingido (${tenantConfig.maxConcurrentSessions})`,
            { partnerInstanceId: intent.partnerInstanceId },
          );
        }
        return {
          intent,
          result: { success: false, reason: 'tenant_concurrency_limit' },
        };
      }
      slotAcquired = true;

      const locked = await redis.set(
        pairKey,
        lockToken,
        'PX',
        10 * 60 * 1000,
        'NX',
      );
      if (locked !== 'OK') {
        await redis.decr(tenantKey);
        slotAcquired = false;
        if (profile) {
          await this.writeLog(
            profile.id,
            'rest',
            'Par já está em conversa com outro agente (lock de par)',
            { partnerInstanceId: intent.partnerInstanceId },
          );
        }
        return {
          intent,
          result: { success: false, reason: 'pair_lock_conflict' },
        };
      }
      lockAcquired = true;
    } catch (e: any) {
      this.logger.warn(
        `[ChipAgent] Lock de par indisponível (${e.message}). Sessão do agente não executada (fail-closed).`,
      );
      if (slotAcquired) {
        try { await redis.decr(tenantKey); } catch { /* TTL limpa */ }
      }
      if (profile) {
        await this.writeLog(
          profile.id,
          'rest',
          `Lock indisponível (fail-closed): ${e.message}`,
          { partnerInstanceId: intent.partnerInstanceId },
        );
      }
      return {
        intent,
        result: { success: false, reason: 'lock_unavailable' },
      };
    }

    try {
      const result = await this.warmupService.createWarmupSession(
        instance.tenantId,
        instanceId,
        intent.partnerInstanceId,
      );

      if (result?.success) {
        sessionScheduled = true;
        // Mantém o lock durante toda a sessão agendada (+5min margem).
        const durationSec = Math.ceil((result.totalDurationMs || 0) / 1000);
        try {
          await redis.expire(pairKey, Math.max(600, durationSec + 300));
        } catch {
          /* lock expira pelo TTL inicial de 10min */
        }
      }

      if (profile) {
        await this.writeLog(profile.id, 'session_executed', intent.reason, {
          partnerInstanceId: intent.partnerInstanceId,
          plannedAction: intent.action,
          success: !!result?.success,
          messages: result?.messages,
          resultReason: result?.reason,
        });
      }

      return { intent, result };
    } finally {
      // Só libera o lock se a sessão NÃO foi agendada; agendada, ele
      // expira sozinho ao fim da duração (ver acima).
      if (redis && lockAcquired && !sessionScheduled) {
        try {
          await redis.eval(
            `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`,
            1,
            pairKey,
            lockToken,
          );
        } catch {
          /* lock expira sozinho pelo TTL */
        }
      }
      if (redis && slotAcquired) {
        try {
          await redis.decr(tenantKey);
        } catch {
          /* contador expira pelo TTL */
        }
      }
    }
  }

  private pairLockKey(a: string, b: string): string {
    const [first, second] = [a, b].sort();
    return `chip-agent:lock:${first}:${second}`;
  }

  // =========================================================================
  // HELPERS
  // =========================================================================

  private async decide(
    profile: ChipAgentProfile,
    intent: AgentIntent,
    metadata?: Record<string, any>,
  ): Promise<AgentIntent> {
    await this.writeLog(profile.id, intent.action, intent.reason, {
      ...metadata,
      partnerInstanceId: intent.partnerInstanceId,
    });
    return intent;
  }

  private async writeLog(
    agentProfileId: string,
    action: string,
    reason: string,
    metadata?: Record<string, any>,
  ): Promise<void> {
    try {
      await this.logRepo.save(
        this.logRepo.create({
          agentProfileId,
          action,
          reason,
          metadata: metadata || {},
        }),
      );
    } catch (e: any) {
      this.logger.warn(`[ChipAgent] Falha ao gravar log: ${e.message}`);
    }
  }

  /** A persona está dentro de alguma janela de atividade agora? */
  private isWithinActivityWindow(
    profile: ChipAgentProfile,
    now: Date = new Date(),
  ): boolean {
    const windows = profile.janelasAtividade || [];
    if (windows.length === 0) return true; // sem janelas = sem restrição

    const tz = profile.timezone || 'America/Sao_Paulo';
    const current = this.timeInTimezone(now, tz);

    return windows.some(({ inicio, fim }) => {
      if (fim > inicio) {
        return current >= inicio && current < fim;
      }
      // Janela que cruza a meia-noite (ex.: 22:00–01:00)
      return current >= inicio || current < fim;
    });
  }

  private async choosePartner(
    profile: ChipAgentProfile,
    instance: Instance,
  ): Promise<Instance | null> {
    const candidates = await this.instanceRepo.find({
      where: {
        tenantId: instance.tenantId,
        status: InstanceStatus.CONNECTED,
        warmupEnabled: true,
      },
    });

    const eligible = candidates.filter(
      (c) => c.id !== instance.id && !!c.phone,
    );
    if (eligible.length === 0) return null;

    const memories = await this.memoryRepo.find({
      where: { agentProfileId: profile.id },
    });
    const memoryByContact = new Map(
      memories.map((m) => [m.contactInstanceId, m]),
    );

    // Parceiros distintos já acionados hoje (no fuso da persona)
    const tz = profile.timezone || 'America/Sao_Paulo';
    const todayStr = this.dateInTimezone(new Date(), tz);
    const partnersToday = new Set(
      memories
        .filter(
          (m) =>
            m.lastInteractionAt &&
            this.dateInTimezone(new Date(m.lastInteractionAt), tz) === todayStr,
        )
        .map((m) => m.contactInstanceId),
    );

    const maxPartners = this.maxPartnersForDay(
      instance.warmupDay || 1,
      instance.warmupProfile,
    );
    const freshPartners = eligible.filter((c) => !partnersToday.has(c.id));
    const todayPartners = eligible.filter((c) => partnersToday.has(c.id));

    // Curva de parceiros: no máximo `maxPartners` parceiros DISTINTOS
    // por dia. Atingido o teto, só retoma quem já falou hoje — nunca
    // abre parceiro novo (bug anterior: fresh tinha prioridade sempre).
    let pool: Instance[];
    if (partnersToday.size >= maxPartners) {
      if (todayPartners.length === 0) return null;
      pool = todayPartners;
    } else if (freshPartners.length > 0) {
      pool = freshPartners;
    } else {
      pool = eligible;
    }

    // Preferência: menor intimidade primeiro (variar), depois quem
    // não conversa há mais tempo (lastInteractionAt mais antigo).
    pool.sort((a, b) => {
      const ma = memoryByContact.get(a.id);
      const mb = memoryByContact.get(b.id);
      const intimacyA = ma ? ma.intimacyLevel : 0;
      const intimacyB = mb ? mb.intimacyLevel : 0;
      if (intimacyA !== intimacyB) return intimacyA - intimacyB;
      const lastA = ma?.lastInteractionAt
        ? new Date(ma.lastInteractionAt).getTime()
        : 0;
      const lastB = mb?.lastInteractionAt
        ? new Date(mb.lastInteractionAt).getTime()
        : 0;
      return lastA - lastB;
    });

    return pool[0];
  }

  /**
   * Mesma curva de parceiros/dia do WarmupService.getScheduleForInstance
   * (depende do perfil de aquecimento: cold 60d, warm/groups 30d, demais 14d).
   */
  private maxPartnersForDay(warmupDay: number, warmupProfile?: string): number {
    const profile = warmupProfile || 'cold_outbound';
    let maxDays = 14;
    if (profile === 'cold_outbound') maxDays = 60;
    else if (profile === 'warm_outbound' || profile === 'groups') maxDays = 30;
    const day = Math.max(1, warmupDay || 1);
    const progress = Math.min(1, (day - 1) / Math.max(1, maxDays - 1));
    return Math.floor(1 + Math.pow(progress, 1.5) * (30 - 1));
  }

  private timeInTimezone(date: Date, tz: string): string {
    const formatted = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
    // Alguns ambientes retornam "24:xx" para meia-noite
    return formatted.startsWith('24') ? `00${formatted.slice(2)}` : formatted;
  }

  private dateInTimezone(date: Date, tz: string): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  }
}
