/**
 * WarmupService - Intelligent Warmup Engine
 *
 * Manages the lifecycle of new chips, gradually increasing their load capacity
 * to avoid bans. Implements a progressive maturity curve.
 *
 * @principle "Slow is smooth, smooth is fast"
 */

import { Injectable, Logger, Inject, forwardRef } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Instance } from '../instances/entities/instance.entity';
import { WARMUP_QUEUE } from '../../config/bull.config';
import { InstancesService } from '../instances/instances.service';
import {
  AiService,
  WarmupConversation,
  AgentSessionPayload,
} from '../ai/ai.service';
import {
  enforceMediaProportions,
  pickDefaultMedia,
  DEFAULT_WARMUP_IMAGES,
  DEFAULT_WARMUP_STICKERS,
} from './media-proportions';
import { InstanceStatus } from '../../common/enums/instance-status.enum';
import { HumanBehaviorService } from './human-behavior.service';
import { EventsGateway } from '../events/events.gateway';
import { ElevenLabsService } from '../ai/elevenlabs.service';
import { WhatsAppProviderFactory } from '../whatsapp/whatsapp-provider.factory';
import { GroupWarmupService } from './group-warmup.service';
import { v4 as uuidv4 } from 'uuid';
import * as fs from 'fs';
import * as path from 'path';

// Dynamic limits calculation inside the service based on warmupProfile

// Max limit for mature chips
export const MATURE_LIMIT = 5000;

/**
 * Gancho OPCIONAL da camada de agente por número (módulo chip-agent).
 * Se um provider for registrado via registerAgentTurnProvider(), as
 * sessões entre pares passam a usar os turnos gerados pelo agente
 * (persona + memória) quando uma das instâncias tiver agente ativo.
 * Sem provider registrado — ou quando ele retorna null — o fluxo
 * atual de geração de conversa é usado sem nenhuma alteração.
 */
export interface AgentTurnProvider {
  getAgentConversation(
    tenantId: string,
    instA: Instance,
    instB: Instance,
  ): Promise<WarmupConversation[] | null>;
  /** Revalida as travas do agente no momento do envio (fail-closed). */
  canSendAgentMessage?(guardProfileIds: string[]): Promise<boolean>;
  /** Registra memória/log da sessão após o primeiro envio real. */
  recordAgentSessionSent?(session: AgentSessionPayload): Promise<void>;
}

@Injectable()
export class WarmupService {
  private readonly logger = new Logger(WarmupService.name);

  private agentTurnProvider: AgentTurnProvider | null = null;

  /** Registra o provider de turnos do agente (chip-agent). Opcional. */
  registerAgentTurnProvider(provider: AgentTurnProvider): void {
    this.agentTurnProvider = provider;
    this.logger.log(
      '[Warmup] AgentTurnProvider registrado (camada chip-agent ativa)',
    );
  }

  /** Tenta obter a conversa do agente; null = usar o fluxo padrão. */
  private async tryAgentConversation(
    tenantId: string,
    instA: Instance,
    instB: Instance,
  ): Promise<WarmupConversation[] | null> {
    if (!this.agentTurnProvider) return null;
    try {
      const conversation = await this.agentTurnProvider.getAgentConversation(
        tenantId,
        instA,
        instB,
      );
      return conversation && conversation.length > 0 ? conversation : null;
    } catch (e: any) {
      this.logger.warn(
        `[Warmup] AgentTurnProvider falhou, usando fluxo padrão: ${e.message}`,
      );
      return null;
    }
  }

  /**
   * Revalidação das travas do agente antes de enviar uma mensagem
   * enfileirada/live. Mensagem sem guard = warmup padrão (liberada).
   * Mensagem de agente sem provider capaz de revalidar = bloqueada
   * (fail-closed); erro na revalidação também bloqueia.
   */
  async validateAgentMessageBeforeSend(
    guardProfileIds?: string[] | null,
  ): Promise<boolean> {
    if (!guardProfileIds || guardProfileIds.length === 0) return true;
    if (!this.agentTurnProvider?.canSendAgentMessage) {
      this.logger.warn(
        '[Warmup] Mensagem de agente sem provider de revalidação; bloqueando envio (fail-closed).',
      );
      return false;
    }
    try {
      return await this.agentTurnProvider.canSendAgentMessage(
        guardProfileIds,
      );
    } catch (e: any) {
      this.logger.warn(
        `[Warmup] Revalidação do agente falhou: ${e.message}. Bloqueando envio (fail-closed).`,
      );
      return false;
    }
  }

  /** Notifica o agente que a sessão começou a ser enviada (memória/log). */
  async notifyAgentMessageSent(
    session?: AgentSessionPayload | null,
  ): Promise<void> {
    if (!session || !this.agentTurnProvider?.recordAgentSessionSent) return;
    try {
      await this.agentTurnProvider.recordAgentSessionSent(session);
    } catch (e: any) {
      this.logger.warn(
        `[Warmup] Falha ao registrar sessão do agente enviada: ${e.message}`,
      );
    }
  }

  constructor(
    @InjectRepository(Instance)
    private instanceRepo: Repository<Instance>,
    @InjectQueue(WARMUP_QUEUE) private warmupQueue: Queue,
    @Inject(forwardRef(() => InstancesService))
    private instancesService: InstancesService,
    private aiService: AiService,
    private elevenLabs: ElevenLabsService,
    private humanBehavior: HumanBehaviorService,
    private eventsGateway: EventsGateway,
    private whatsappFactory: WhatsAppProviderFactory,
    private groupWarmupService: GroupWarmupService,
  ) {}

  // =========================================================================
  // SCHEDULING
  // =========================================================================

  /**
   * Initializes the background scheduler
   */
  async onModuleInit() {
    await this.scheduleDailyJob();
    await this.scheduleContinuousJob();
  }

  /**
   * Schedules the daily repeatable job
   */
  async scheduleDailyJob() {
    // Remove existing repeatable jobs to avoid duplicates on restart
    const repeatableJobs = await this.warmupQueue.getRepeatableJobs();
    for (const job of repeatableJobs) {
      if (job.name === 'daily-warmup-routine') {
        await this.warmupQueue.removeRepeatableByKey(job.key);
      }
    }

    // Add daily job (runs at 04:00 AM)
    await this.warmupQueue.add(
      'daily-warmup-routine',
      {},
      {
        repeat: {
          pattern: '0 4 * * *', // Every day at 4am
        },
        jobId: 'daily-warmup-routine-job',
      },
    );

    this.logger.log('⏰ Daily Warmup Routine scheduled for 04:00 AM');
  }

  async scheduleContinuousJob() {
    const repeatableJobs = await this.warmupQueue.getRepeatableJobs();
    for (const job of repeatableJobs) {
      if (job.name === 'continuous-warmup-routine') {
        await this.warmupQueue.removeRepeatableByKey(job.key);
      }
    }

    // Add continuous job (runs every 15 minutes)
    // NOTA: Reduzido de 5min → 15min para evitar stream:error 515.
    // Muitas sessões simultâneas em curto espaço de tempo fazem o WhatsApp
    // detectar automação em escala e derrubar as sessões (código 515).
    await this.warmupQueue.add(
      'continuous-warmup-routine',
      {},
      {
        repeat: {
          pattern: '*/15 * * * *', // Every 15 minutes (was 5)
        },
        jobId: 'continuous-warmup-routine-job',
      },
    );

    this.logger.log(
      '⏰ Continuous Warmup Routine scheduled for every 15 minutes (anti-ban protection)',
    );
  }

  // =========================================================================
  // CORE LOGIC
  // =========================================================================

  /**
   * Executes the daily warmup routine for all tenants
   * Should be called once per day (e.g., via Cron or BullMQ)
   */
  async executeDailyWarmupRoutine(): Promise<{
    advanced: number;
    completed: number;
    sessions: number;
  }> {
    this.logger.log('🔥 Executing Daily Warmup Routine...');

    // Find all instances with warmup enabled
    const instances = await this.instanceRepo.find({
      where: { warmupEnabled: true },
    });

    let advancedCount = 0;
    let completedCount = 0;
    const tenantIds = new Set<string>();

    for (const instance of instances) {
      const result = await this.advanceInstanceWarmup(instance);
      if (result === 'advanced') advancedCount++;
      if (result === 'completed') completedCount++;

      // Collect tenant IDs for session generation
      if (instance.status === 'connected') {
        tenantIds.add(instance.tenantId);

        // 🚀 GATILHO DE GRUPOS: Executar rotina de caça e entrada em grupos
        this.groupWarmupService
          .processGroupWarmupForInstance(instance)
          .then((res) => {
            if (res.success)
              this.logger.log(
                `[WarmupRoutine] Grupos para ${instance.instanceName}: ${res.message}`,
              );
          })
          .catch((e) =>
            this.logger.warn(
              `[WarmupRoutine] Falha no aquecimento de grupos de ${instance.instanceName}: ${e.message}`,
            ),
          );
      }
    }

    this.logger.log(
      `✅ Warmup Routine Finished: ${advancedCount} advanced, ${completedCount} completed.`,
    );
    return { advanced: advancedCount, completed: completedCount, sessions: 0 };
  }

  /**
   * Executes the continuous warmup routine (every 5 mins).
   * Distributes messages evenly throughout the day based on remaining limit.
   */
  async executeContinuousWarmupRoutine(): Promise<{
    sessionsTriggered: number;
  }> {
    this.logger.log('🔥 Executing Continuous Warmup Routing (Gota a Gota)...');

    let sessionsTriggered = 0;
    try {
      // Re-using the same global session creation logic, but we'll apply it more frequently.
      // The createGlobalWarmupSessions now needs to respect the daily limits.
      const sessionResults = await this.createGlobalWarmupSessions();
      sessionsTriggered = sessionResults.sessionsCreated;
      this.logger.log(
        `💬 ${sessionsTriggered} Global Warmup Sessions triggered dynamically`,
      );
    } catch (err) {
      this.logger.error(`Failed to trigger global sessions: ${err.message}`);
    }

    return { sessionsTriggered };
  }

  /**
   * Advances a single instance's warmup stage
   */
  async advanceInstanceWarmup(
    instance: Instance,
  ): Promise<'advanced' | 'completed' | 'no-change'> {
    // Validation: If disconnected or banned, do not advance
    if (instance.status !== 'connected') {
      this.logger.warn(
        `Skipping warmup advance for ${instance.instanceName} (Status: ${instance.status})`,
      );
      return 'no-change';
    }

    // Initialize if null
    if (!instance.warmupDay) instance.warmupDay = 0;

    // Increment day
    const nextDay = instance.warmupDay + 1;
    const schedule = this.getScheduleForInstance(instance, nextDay);

    if (!schedule) {
      // Reached end of schedule -> Graduate but keep it warm
      this.logger.log(
        `🎓 Instance ${instance.instanceName} has graduated from warmup (but keeping it warm)!`,
      );
    }

    let baseLimit = schedule ? schedule.limit : MATURE_LIMIT;

    // Se o usuário definiu um limite customizado, ele se torna a base
    if (instance.metaConfig && instance.metaConfig.customDailyLimit) {
      const customLimit = Number(instance.metaConfig.customDailyLimit);
      if (!isNaN(customLimit) && customLimit > 0) {
        baseLimit = customLimit;
      }
    }

    // Aleatorização ±15% (Para quebrar o padrão robótico exato)
    const variation = Math.random() * 0.3 - 0.15; // -0.15 a 0.15
    let randomizedLimit = Math.round(baseLimit * (1 + variation));

    // Garante limite mínimo razoável
    if (randomizedLimit < 5) randomizedLimit = 5;

    // Advance to next stage (or stay on graduate stage but reset daily)
    await this.instanceRepo.update(instance.id, {
      warmupDay: nextDay,
      dailyLimit: randomizedLimit,
      dailySent: 0,
    });

    this.logger.log(
      `📈 Instance ${instance.instanceName} advanced to Day ${nextDay} ` +
        `(Limit: ${randomizedLimit} [Base: ${baseLimit}], Interval: ${schedule?.interval || 5}s)`,
    );

    return schedule ? 'advanced' : 'completed';
  }

  /**
   * Cria sessões de warmup globalmente.
   * Isola instâncias do mesmo tenant (Cliente A não fala com Cliente A).
   * Usa o Trust Ratio para priorizar o SeedPool caso a rede de clientes seja pequena.
   */
  async createGlobalWarmupSessions() {
    // Buscar todas as instâncias habilitadas globalmente
    const allInstances = await this.instanceRepo.find({
      where: { warmupEnabled: true },
    });

    const candidates = allInstances.filter(
      (i) =>
        (i.status === InstanceStatus.CONNECTED ||
          i.status === ('connected' as any)) &&
        i.phone &&
        i.dailySent < (i.dailyLimit || 50), // ONLY pick chips that haven't reached their daily limit
    );

    if (candidates.length < 2) {
      this.logger.log(
        `Not enough candidates for global warmup right now (Found ${candidates.length} under limit)`,
      );
      return { sessionsCreated: 0, reason: 'min_instances' };
    }

    // --- FILTRO DE MADRUGADA (EFEITO SONO) ---
    // Calcula horário de dormir único por chip baseado no ID
    const now = new Date();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();

    const getSleepSchedule = (id: string) => {
      // Usa o ID para gerar um número determinístico
      let hash = 0;
      for (let i = 0; i < id.length; i++)
        hash = (Math.imul(31, hash) + id.charCodeAt(i)) | 0;
      hash = Math.abs(hash);

      // Dormir entre 22:00 (1320m) e 23:50 (1430m) = 110 min window
      const sleepStart = 1320 + (hash % 110);

      // Acordar entre 07:00 (420m) e 08:30 (510m) = 90 min window
      // Usa uma variação do hash para não ser exatamente o mesmo do dormir
      const wakeUp = 420 + ((hash >> 2) % 90);

      return { sleepStart, wakeUp };
    };

    const activeCandidates = candidates.filter((i) => {
      const { sleepStart, wakeUp } = getSleepSchedule(i.id);
      // Verifica se está no período de sono
      // (currentMinutes >= sleepStart) OU (currentMinutes < wakeUp)
      const isSleeping =
        currentMinutes >= sleepStart || currentMinutes < wakeUp;
      return !isSleeping;
    });

    if (activeCandidates.length < 2) {
      this.logger.log(
        `A maioria das instâncias está dormindo. Ativas: ${activeCandidates.length}`,
      );
      return { sessionsCreated: 0, reason: 'sleeping' };
    }

    const clientChips = activeCandidates.filter((i) => !i.isSystemSeed);
    const seedChips = activeCandidates.filter((i) => i.isSystemSeed);

    this.logger.log(
      `🔄 Gerando rede de conversação global: ${clientChips.length} Clientes, ${seedChips.length} Sementes (Total ativas: ${activeCandidates.length})`,
    );

    const pairKeys = new Set<string>();
    const selectedPairs: [Instance, Instance][] = [];

    // Embaralha todas as instâncias ativas (clientes e sementes) como potenciais iniciadoras
    const initiators = activeCandidates.sort(() => 0.5 - Math.random());

    let crossTenantCount = 0;
    let intraTenantCount = 0;

    for (const chip of initiators) {
      const schedule = this.getScheduleForInstance(chip, chip.warmupDay || 1);
      const maxPartners = schedule ? schedule.maxPartners : 1;

      let partnersSelected = 0;
      let attempts = 0;

      // Todos os parceiros possíveis para este chip (exceto ele mesmo)
      const otherCandidates = activeCandidates.filter((c) => c.id !== chip.id);

      // Priorização Cross-Tenant: Separa em parceiros de OUTROS tenants vs MESMO tenant
      const crossTenantPartners = otherCandidates
        .filter((c) => c.tenantId !== chip.tenantId)
        .sort(() => 0.5 - Math.random());

      const intraTenantPartners = otherCandidates
        .filter((c) => c.tenantId === chip.tenantId)
        .sort(() => 0.5 - Math.random());

      while (partnersSelected < maxPartners && attempts < maxPartners * 10) {
        attempts++;
        let partner: Instance | null = null;

        // Prioridade 1: Tentar um parceiro CROSS-TENANT (de outra conta/tenant)
        if (crossTenantPartners.length > 0) {
          partner = crossTenantPartners.shift() as Instance;
        } else if (intraTenantPartners.length > 0) {
          // Prioridade 2: Fallback para INTRA-TENANT se não houver parceiros de outras contas disponíveis
          partner = intraTenantPartners.shift() as Instance;
        }

        if (partner) {
          const key = [chip.id, partner.id].sort().join(':');

          // We also need a probability check to distribute messages across the day.
          const remainingLimit = Math.max(
            0,
            (chip.dailyLimit || 50) - (chip.dailySent || 0),
          );

          // Se o limite restante for nulo, pular
          if (remainingLimit <= 0) continue;

          // Assumindo sessões curtas de em média 4 mensagens
          const messagesPerSession = 4;
          const sessionsNeeded = remainingLimit / messagesPerSession;

          // 16 horas de atividade por dia divididas em slots de 5 minutos = 192 slots
          const slotsInDay = 192;

          // Limitar a probabilidade de entrar em sessão em cada slot a um máximo (ex: 20%)
          // para evitar filas contínuas e envio sem parar.
          const rawProbability = sessionsNeeded / slotsInDay;
          let probability = Math.min(0.2, rawProbability);

          // 🚀 IMPULSO CROSS-TENANT: Se for pareamento entre contas diferentes (Cross-Tenant),
          // impulsiona a probabilidade para no mínimo 60% para garantir que os chips dos clientes
          // conversem imediatamente com as sementes sem ter que esperar horas pelo sorteio estatístico!
          if (chip.tenantId !== partner.tenantId) {
            probability = Math.max(0.6, probability);
          }

          if (Math.random() > probability) {
            // Skip this pair for now to distribute traffic
            continue;
          }

          if (!pairKeys.has(key)) {
            pairKeys.add(key);
            selectedPairs.push([chip, partner]);
            partnersSelected++;
            if (chip.tenantId !== partner.tenantId) {
              crossTenantCount++;
            } else {
              intraTenantCount++;
            }
          } else {
            // Devolver para a lista apropriada para não perder o partner se houver rejeição de chave
            if (partner.tenantId !== chip.tenantId) {
              crossTenantPartners.push(partner);
            } else {
              intraTenantPartners.push(partner);
            }
          }
        } else {
          break;
        }
      }
    }

    this.logger.log(
      `🔗 Gerados ${selectedPairs.length} pares únicos globalmente (Cross-Tenant: ${crossTenantCount}, Intra-Tenant: ${intraTenantCount})`,
    );

    // ⚠️ LIMITE DE SEGURANÇA ANTI-BAN: Máximo de 10 pares por ciclo de 15 minutos.
    // Exceder isso gera tráfego de sessão que o WhatsApp interpreta como automação
    // em escala e responde com stream:error 515 (derruba as sessões).
    const MAX_PAIRS_PER_CYCLE = 10;
    const limitedPairs = selectedPairs.slice(0, MAX_PAIRS_PER_CYCLE);
    if (selectedPairs.length > MAX_PAIRS_PER_CYCLE) {
      this.logger.warn(
        `⚠️ [ANTI-BAN] Limitando pares de ${selectedPairs.length} → ${MAX_PAIRS_PER_CYCLE} por ciclo para segurança`,
      );
    }

    let sessionsCreated = 0;
    let baseDelay = 0;

    for (const [instA, instB] of limitedPairs) {
      try {
        // Use the tenantId of instA for the context (or default to 'system' if somehow missing)
        const result = await this.createWarmupSession(
          instA.tenantId || 'system',
          instA,
          instB,
          baseDelay,
        );
        if (result.success) {
          sessionsCreated++;
          baseDelay += Math.floor(Math.random() * 120000) + 60000; // 1-3 min gap
        }
      } catch (err) {
        this.logger.error(
          `Session error ${instA.instanceName}↔${instB.instanceName}: ${err.message}`,
        );
      }
    }

    return { sessionsCreated, totalPairs: limitedPairs.length };
  }

  /**
   * Creates a single warmup session (conversation) between two specific instances
   */
  async createWarmupSession(
    tenantId: string,
    instA?: any,
    instB?: any,
    startDelayMs: number = 0,
  ) {
    let resolvedA = typeof instA === 'object' ? instA : null;
    let resolvedB = typeof instB === 'object' ? instB : null;

    // If specific IDs were requested, fetch them
    if (typeof instA === 'string' && typeof instB === 'string') {
      const instances = await this.instancesService.findAll(tenantId);
      resolvedA = instances.find((i) => i.id === instA);
      resolvedB = instances.find((i) => i.id === instB);
    }

    // If no specific instances provided or not found, find candidates (backward compat)
    if (!resolvedA || !resolvedB) {
      const instances = await this.instancesService.findAll(tenantId);
      const candidates = instances.filter(
        (i) =>
          (i.status === InstanceStatus.CONNECTED ||
            i.status === ('connected' as any)) &&
          i.warmupEnabled &&
          i.phone,
      );

      if (candidates.length < 2) {
        this.logger.warn(
          `Not enough candidates for warmup session (Found ${candidates.length}, need 2)`,
        );
        return {
          success: false,
          reason: 'min_instances',
          count: candidates.length,
          totalDurationMs: 0,
        };
      }

      // Pick 2 random instances
      const shuffled = candidates.sort(() => 0.5 - Math.random());
      resolvedA = shuffled[0];
      resolvedB = shuffled[1];
    }

    instA = resolvedA;
    instB = resolvedB;

    if (!instA.phone || !instB.phone) {
      this.logger.warn(
        `Instances missing phone numbers: A=${instA.phone}, B=${instB.phone}`,
      );
      return { success: false, reason: 'missing_phones', totalDurationMs: 0 };
    }

    console.log(
      `[Warmup] 💬 Generating conversation: ${instA.instanceName} (${instA.phone}) ↔ ${instB.instanceName} (${instB.phone})`,
    );

    // Topics pool for natural conversations
    const allTopics = [
      'futebol',
      'clima',
      'filmes',
      'trabalho',
      'fim de semana',
      'viagem',
      'tecnologia',
      'música',
      'série',
      'receitas',
      'exercício',
      'pets',
    ];
    const randomTopics = allTopics.sort(() => 0.5 - Math.random()).slice(0, 3);

    const niche =
      instA.metaConfig?.warmupNiche || instB.metaConfig?.warmupNiche || null;

    let conversation;
    try {
      conversation = await this.tryAgentConversation(tenantId, instA, instB);
      if (!conversation) {
        conversation = await this.aiService.generateWarmupConversation(
          tenantId,
          {
            messageCount: Math.floor(Math.random() * 3) + 4,
            topics: randomTopics,
            niche: niche || undefined,
          },
        );
      }

      if (!conversation || !Array.isArray(conversation)) {
        this.logger.error(
          `AI generated invalid conversation: ${JSON.stringify(conversation)}`,
        );
        return {
          success: false,
          reason: 'ai_error_invalid_response',
          totalDurationMs: 0,
        };
      }
    } catch (error) {
      this.logger.error(
        `Failed to generate warmup conversation: ${error.message}`,
      );
      return {
        success: false,
        reason: 'ai_exception',
        error: error.message,
        totalDurationMs: 0,
      };
    }

    conversation = enforceMediaProportions(conversation);

    // Schedule messages
    let accumulatedDelay = startDelayMs;
    let messagesScheduled = 0;

    for (const msg of conversation) {
      try {
        if (!msg || typeof msg.content !== 'string') {
          this.logger.warn(
            `Skipping invalid message object: ${JSON.stringify(msg)}`,
          );
          continue;
        }

        const sender = msg.role === 'A' ? instA : instB;
        const receiver = msg.role === 'A' ? instB : instA;

        // Fallback: instâncias antigas podem não ter 'provider' salvo
        const resolvedProvider = sender.provider || 'evolution';

        if (!sender.instanceName) {
          this.logger.warn(`Skipping message: sender has no instanceName`);
          continue;
        }

        // Use Human Behavior Service for realistic timing
        const timing = this.humanBehavior.generateTimingMetadata(msg.content);
        accumulatedDelay += timing.totalWaitMs;

        // Add extra buffer (random 30-90s) for more natural pacing and to break robotic patterns
        accumulatedDelay += Math.floor(Math.random() * 60000) + 30000;

        await this.warmupQueue.add(
          'execute-warmup-message',
          {
            instanceId: sender.id,
            instanceName: sender.instanceName,
            toPhone: receiver.phone,
            content: msg.content,
            tenantId: sender.tenantId,
            provider: resolvedProvider,
            msgType: msg.msgType || (msg.isAudio ? 'audio' : 'text'),
            isAudio: msg.msgType === 'audio' || !!msg.isAudio,
            mediaUrl: msg.mediaUrl,
            agentProfileId: msg.agentProfileId,
            agentGuardProfileIds: msg.agentGuardProfileIds,
            agentTextOnly: msg.agentTextOnly,
            agentSession: msg.agentSession,
          },
          {
            delay: accumulatedDelay,
            removeOnComplete: true,
            attempts: 3,
            backoff: {
              type: 'exponential',
              delay: 30000, // retry após 30s, 60s, 120s
            },
          },
        );
        messagesScheduled++;
      } catch (loopError) {
        this.logger.error(`Error in scheduling message: ${loopError.message}`);
      }
    }

    const minutes = Math.round(accumulatedDelay / 1000 / 60);
    console.log(
      `[Warmup] ✅ Scheduled ${messagesScheduled} messages for ${instA.instanceName}↔${instB.instanceName}. Duration: ~${minutes} min.`,
    );
    return {
      success: true,
      messages: messagesScheduled,
      totalDurationMs: accumulatedDelay,
      conversation,
      instA: {
        id: instA.id,
        name: instA.instanceName,
        phone: instA.phone,
        provider: instA.provider,
      },
      instB: {
        id: instB.id,
        name: instB.instanceName,
        phone: instB.phone,
        provider: instB.provider,
      },
    };
  }

  // =========================================================================
  // LIVE SESSION — mensagens reais em tempo real com WebSocket
  // =========================================================================

  /**
   * Dispara uma conversa real entre dois chips com delay de segundos.
   * Emite eventos WebSocket 'warmup:live-message' em tempo real.
   */
  async createLiveSession(
    tenantId: string,
    instAId: string,
    instBId: string,
    sessionId: string,
  ): Promise<any> {
    const instances = await this.instancesService.findAll(tenantId);
    const instA = instances.find((i) => i.id === instAId);
    const instB = instances.find((i) => i.id === instBId);

    if (!instA || !instB) {
      return { success: false, reason: 'instances_not_found' };
    }

    // 🔥 VALIDAR CONEXÃO REAL
    if (instA.status !== 'connected' || instB.status !== 'connected') {
      const disconnected: string[] = [];
      if (instA.status !== 'connected')
        disconnected.push(instA.instanceName || instA.phone);
      if (instB.status !== 'connected')
        disconnected.push(instB.instanceName || instB.phone);

      this.logger.warn(
        `[LIVE] Tentativa de iniciar conversa com instâncias desconectadas: ${disconnected.join(', ')}`,
      );
      return {
        success: false,
        reason: 'instance_disconnected',
        message: `As seguintes instâncias estão desconectadas: ${disconnected.join(', ')}. Por favor, conecte-as antes de iniciar.`,
      };
    }

    if (!instA.phone || !instB.phone) {
      return { success: false, reason: 'missing_phones' };
    }

    this.logger.log(
      `🔴 [LIVE] Starting live session: ${instA.instanceName} ↔ ${instB.instanceName}`,
    );

    // Generate conversation topics
    const allTopics = [
      'trabalho',
      'futebol',
      'clima',
      'comida',
      'tecnologia',
      'viagem',
      'filmes',
      'música',
      'série',
    ];
    const topics = allTopics.sort(() => 0.5 - Math.random()).slice(0, 3);

    const niche =
      instA.metaConfig?.warmupNiche || instB.metaConfig?.warmupNiche || null;

    let conversation: any[];
    try {
      conversation =
        (await this.tryAgentConversation(tenantId, instA, instB)) ||
        (await this.aiService.generateWarmupConversation(tenantId, {
          messageCount: Math.floor(Math.random() * 6) + 6, // 6-11 msgs
          topics,
          niche: niche || undefined,
        }));
    } catch (e) {
      this.logger.error(`[LIVE] AI error: ${e.message}`);
      return { success: false, reason: 'ai_error' };
    }

    conversation = enforceMediaProportions(conversation);

    // Emit session start
    this.eventsGateway.emitToTenant(tenantId, 'warmup:live-start', {
      sessionId,
      instA: { id: instA.id, name: instA.instanceName, phone: instA.phone },
      instB: { id: instB.id, name: instB.instanceName, phone: instB.phone },
      totalMessages: conversation.length,
    });

    // Fire messages asynchronously — don't block the HTTP response
    this.sendLiveMessagesAsync(tenantId, sessionId, instA, instB, conversation);

    return {
      success: true,
      messageCount: conversation.length,
      sessionId,
      instA: { id: instA.id, name: instA.instanceName, phone: instA.phone },
      instB: { id: instB.id, name: instB.instanceName, phone: instB.phone },
    };
  }

  /**
   * Lê arquivo local de mídia pré-sintetizada (/uploads/temp_warmup/...).
   * Retorna null se não for caminho local válido ou o arquivo não existir
   * (nesse caso o chamador cai para a síntese padrão).
   */
  private readLocalMediaBuffer(mediaUrl: string): Buffer | null {
    try {
      if (!mediaUrl.startsWith('/uploads/')) return null;
      const normalized = path.normalize(mediaUrl).replace(/^([/\\])+/, '');
      if (normalized.includes('..')) return null;
      const filepath = path.join(process.cwd(), normalized);
      if (!fs.existsSync(filepath)) return null;
      const buffer = fs.readFileSync(filepath);
      return buffer.length > 0 ? buffer : null;
    } catch {
      return null;
    }
  }

  /** Sends messages with human-like delays and emits WS events */
  private async sendLiveMessagesAsync(
    tenantId: string,
    sessionId: string,
    instA: Instance,
    instB: Instance,
    conversation: any[],
  ) {
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let index = 0;

    for (const msg of conversation) {
      // REAL-TIME SAFETY CHECK: Verify if both instances are still connected before sending the next message
      const currentA = await this.instanceRepo.findOne({
        where: { id: instA.id },
      });
      const currentB = await this.instanceRepo.findOne({
        where: { id: instB.id },
      });

      if (
        !currentA ||
        currentA.status !== 'connected' ||
        !currentB ||
        currentB.status !== 'connected'
      ) {
        this.logger.warn(
          `[LIVE] Aborting live session mid-way! One of the instances disconnected. A: ${currentA?.status}, B: ${currentB?.status}`,
        );
        this.eventsGateway.emitToTenant(tenantId, 'warmup:live-end', {
          sessionId,
          totalSent: index,
          reason: 'instance_disconnected',
        });
        break;
      }

      const sender = msg.role === 'A' ? instA : instB;
      const receiver = msg.role === 'A' ? instB : instA;
      const provider = sender.provider || 'evolution';

      // Conversa do agente: revalida as travas antes de CADA turno
      // (kill switch/saúde/teto podem ter fechado no meio da sessão).
      if (
        msg.agentGuardProfileIds?.length &&
        !(await this.validateAgentMessageBeforeSend(msg.agentGuardProfileIds))
      ) {
        this.logger.warn(
          '[LIVE] Sessão do agente interrompida: trava fechada na revalidação.',
        );
        this.eventsGateway.emitToTenant(tenantId, 'warmup:live-end', {
          sessionId,
          totalSent: index,
          reason: 'agent_guard_blocked',
        });
        break;
      }

      // Emit 'typing' indicator
      this.eventsGateway.emitToTenant(tenantId, 'warmup:live-typing', {
        sessionId,
        from: sender.instanceName,
        role: msg.role,
      });

      // Realistic typing delay (1.5s min, up to ~5s for longer messages)
      const typingMs = Math.max(1500, Math.min(msg.content.length * 40, 5000));

      let status: 'sent' | 'error' = 'sent';
      let currentMsgType = 'text';
      const currentMsgContent = msg.content;

      try {
        const client = this.whatsappFactory.getProvider(provider);

        // Double check directly with the provider (safeguard if DB is out of sync)
        try {
          const senderStatus = await client.getStatus(sender.instanceName);
          if (senderStatus.status !== 'connected') {
            throw new Error(
              `Provider reports sender ${sender.instanceName} is not connected (${senderStatus.status})`,
            );
          }
        } catch (e) {
          this.logger.warn(`[LIVE] Sender provider check failed: ${e.message}`);
          throw e; // skip this message
        }

        const targetType = msg.msgType || (msg.isAudio ? 'audio' : 'text');

        if (targetType === 'audio') {
          // 🎙️ RITUAL DO ÁUDIO REAL:
          this.logger.log(
            `[LIVE] Generating real voice audio for message index ${index}`,
          );
          currentMsgType = 'audio';

          // 1. Determina o perfil de voz e velocidade com atribuição determinística por chip (evita vozes robóticas idênticas)
          const HUMAN_VOICES = ['nova', 'onyx', 'echo', 'shimmer', 'fable', 'alloy'];
          const getVoiceForInstance = (inst: any) => {
            if (
              inst.metaConfig?.voiceProfile &&
              inst.metaConfig.voiceProfile.trim().length > 0
            ) {
              return inst.metaConfig.voiceProfile;
            }
            let hash = 0;
            const str = inst.id || inst.instanceName || inst.phone || '';
            for (let i = 0; i < str.length; i++) {
              hash = (Math.imul(31, hash) + str.charCodeAt(i)) | 0;
            }
            return HUMAN_VOICES[Math.abs(hash) % HUMAN_VOICES.length];
          };

          const voice = getVoiceForInstance(sender);
          const speed = Number(sender.metaConfig?.voiceSpeed) || 1.0;
          const model = sender.metaConfig?.voiceModel || 'tts-1-hd';
          this.logger.log(
            `[LIVE] Synthesizing voice for ${sender.instanceName} using profile: ${voice}, speed: ${speed}, model: ${model}`,
          );

          let buffer: Buffer | null = null;
          let audioAlreadySent = false;
          // Áudio já sintetizado pelo agente (voz fixa da persona):
          // usa o arquivo direto, sem re-sintetizar com outra voz.
          if (msg.mediaUrl) {
            buffer = this.readLocalMediaBuffer(msg.mediaUrl);
            if (buffer) {
              this.logger.log(
                `[LIVE] Usando áudio pré-sintetizado do agente (${msg.mediaUrl}), sem nova síntese.`,
              );
            } else if (/^https?:\/\//.test(msg.mediaUrl)) {
              await client.sendPresence(
                sender.instanceName,
                receiver.phone,
                'recording',
                3000,
              );
              await client.sendMedia(sender.instanceName, receiver.phone, {
                type: 'audio',
                url: msg.mediaUrl,
                filename: 'audio.mp3',
              });
              audioAlreadySent = true;
              buffer = Buffer.alloc(0);
            }
          }
          if (buffer && buffer.length === 0) {
            // já enviado pela URL remota acima
          } else if (buffer) {
            const base64Audio = buffer.toString('base64');
            await client.sendPresence(
              sender.instanceName,
              receiver.phone,
              'recording',
              3000,
            );
            await client.sendMedia(sender.instanceName, receiver.phone, {
              type: 'audio',
              url: base64Audio,
              filename: 'audio.mp3',
            });
            audioAlreadySent = true;
          } else if (voice.length > 15 && (await this.elevenLabs.hasKey(tenantId))) {
            try {
              this.logger.log(
                `[LIVE] Utilizando ElevenLabs para clonagem/síntese de voz (${voice})`,
              );
              buffer = await this.elevenLabs.synthesizeSpeech(
                msg.content,
                voice,
                tenantId,
              );
            } catch (e) {
              const fallbackVoice = getVoiceForInstance(sender);
              this.logger.warn(
                `ElevenLabs falhou, fallback para OpenAI (${fallbackVoice}): ${e.message}`,
              );
              buffer = await this.aiService.synthesizeSpeech(
                msg.content,
                fallbackVoice,
                speed,
                model,
              );
            }
          } else if (!buffer) {
            buffer = await this.aiService.synthesizeSpeech(
              msg.content,
              voice,
              speed,
              model,
              tenantId,
            );
          }

          if (buffer && buffer.length > 0 && !audioAlreadySent) {
          // 2. Persiste em pasta pública para o provedor puxar
          const uploadsDir = path.join(process.cwd(), 'uploads', 'temp_warmup');
          if (!fs.existsSync(uploadsDir))
            fs.mkdirSync(uploadsDir, { recursive: true });

          const filename = `voice_${uuidv4()}.mp3`;
          const filepath = path.join(uploadsDir, filename);
          fs.writeFileSync(filepath, buffer);

          // 🔥 ESTRATÉGIA NUCLEAR CORRIGIDA: Enviar Base64 PURO!
          const base64Audio = buffer.toString('base64');

          // 4. Indica que está "gravando áudio" (simulação de 3s)
          await client.sendPresence(
            sender.instanceName,
            receiver.phone,
            'recording',
            3000,
          );

          // 5. Envia como Mídia
          await client.sendMedia(sender.instanceName, receiver.phone, {
            type: 'audio',
            url: base64Audio,
            filename: 'audio.mp3',
          });
          }
        } else if (targetType === 'image') {
          currentMsgType = 'image';
          const imgUrl =
            msg.mediaUrl ||
            pickDefaultMedia(
              DEFAULT_WARMUP_IMAGES,
              `${sender.id}:${msg.content}`,
            );
          await client.sendPresence(
            sender.instanceName,
            receiver.phone,
            'composing',
            2000,
          );
          await client.sendMedia(sender.instanceName, receiver.phone, {
            type: 'image',
            url: imgUrl,
            caption: msg.content,
          });
        } else if (targetType === 'sticker') {
          currentMsgType = 'sticker';
          const stickerUrl =
            msg.mediaUrl ||
            pickDefaultMedia(
              DEFAULT_WARMUP_STICKERS,
              `${sender.id}:${msg.content}`,
            );
          await client.sendPresence(
            sender.instanceName,
            receiver.phone,
            'composing',
            1500,
          );
          if (client.sendSticker) {
            await client.sendSticker(sender.instanceName, receiver.phone, {
              url: stickerUrl,
            });
          } else {
            await client.sendMedia(sender.instanceName, receiver.phone, {
              type: 'sticker',
              url: stickerUrl,
            });
          }
        } else {
          // 📝 ENVIO DE TEXTO TRADICIONAL
          await client.sendPresence(
            sender.instanceName,
            receiver.phone,
            'composing',
            typingMs,
          );
          await client.sendText(
            sender.instanceName,
            receiver.phone,
            msg.content,
          );
        }

        // Increment dailySent counter
        await this.instanceRepo
          .increment({ id: sender.id }, 'dailySent', 1)
          .catch(() => {});

        // Sessão do agente: memória/log contam a partir do envio real.
        if (msg.agentSession) {
          await this.notifyAgentMessageSent(msg.agentSession);
        }
      } catch (e) {
        this.logger.error(`[LIVE] Failed to send msg ${index}: ${e.message}`);
        status = 'error';
      }

      // Emit message event
      this.eventsGateway.emitToTenant(tenantId, 'warmup:live-message', {
        sessionId,
        index,
        role: msg.role,
        content: currentMsgContent,
        isAudio: msg.isAudio,
        from: sender.instanceName,
        fromPhone: sender.phone,
        to: receiver.instanceName,
        toPhone: receiver.phone,
        status,
        timestamp: new Date().toISOString(),
      });

      index++;

      // Gap between messages: 2-8 seconds (natural rhythm)
      if (index < conversation.length) {
        await delay(2000 + Math.random() * 6000);
      }
    }

    // Emit session complete
    this.eventsGateway.emitToTenant(tenantId, 'warmup:live-end', {
      sessionId,
      totalSent: index,
    });

    this.logger.log(
      `🔴 [LIVE] Session ${sessionId} complete — ${index} messages sent.`,
    );
  }

  /**
   * Get dynamic metadata for a specific warmup day based on profile
   */
  getScheduleForInstance(instance: Instance, day: number) {
    const profile = instance.warmupProfile || 'cold_outbound';
    let maxDays = 14;
    if (profile === 'cold_outbound') maxDays = 60;
    else if (profile === 'warm_outbound' || profile === 'groups') maxDays = 30;

    const clampedProgress = Math.min(1, (day - 1) / Math.max(1, maxDays - 1));
    const limit =
      day > maxDays
        ? MATURE_LIMIT
        : Math.floor(10 + clampedProgress * (3000 - 10));
    const interval = Math.max(5, Math.floor(120 - clampedProgress * (120 - 5)));
    const maxPartners = Math.floor(
      1 + Math.pow(clampedProgress, 1.5) * (30 - 1),
    );

    return { day, limit, interval, maxPartners, maxDays };
  }

  /**
   * Get warmup statistics for a tenant
   */
  async getStats(tenantId: string) {
    const instances = await this.instancesService.findAll(tenantId);
    const warmupInstances = instances.filter((i) => i.warmupEnabled);

    // Self-healing: se alguma instância conectada estiver sem telefone no banco,
    // dispara a sincronização de status em background para recuperá-lo da Evolution/WAHA.
    for (const inst of instances) {
      if (inst.status === 'connected' && !inst.phone) {
        this.logger.log(
          `[SELF-HEALING] Instância conectada "${inst.instanceName}" está sem telefone no banco. Sincronizando em background...`,
        );
        this.instancesService.getStatus(inst.id, tenantId).catch((e) => {
          this.logger.warn(
            `Self-healing status sync falhou para ${inst.instanceName}: ${e.message}`,
          );
        });
      }
    }

    const total = warmupInstances.length;
    const totalMessagesSent = warmupInstances.reduce(
      (acc, curr) => acc + curr.dailySent,
      0,
    );

    // Simple health calculation (mock for now, can be improved based on connection stability)
    const avgHealth =
      total > 0
        ? Math.round(
            warmupInstances.reduce(
              (acc, curr) => acc + (curr.status === 'connected' ? 100 : 50),
              0,
            ) / total,
          )
        : 0;

    return {
      activeChips: total,
      totalMessagesSent,
      avgHealth,
      instances: warmupInstances.map((i) => ({
        id: i.id,
        phone: i.phone,
        day: i.warmupDay,
        dailyLimit: i.dailyLimit,
        sent: i.dailySent,
        status: i.status,
        metaConfig: i.metaConfig,
        health:
          i.status === 'connected' ? 95 + Math.floor(Math.random() * 5) : 50,
      })),
    };
  }

  /**
   * Calculate current progress percentage
   */
  getWarmupProgress(instance: Instance): number {
    const profile = instance.warmupProfile || 'cold_outbound';
    let maxDays = 14;
    if (profile === 'cold_outbound') maxDays = 60;
    else if (profile === 'warm_outbound' || profile === 'groups') maxDays = 30;

    if (instance.warmupDay >= maxDays) return 100;
    return Math.round((instance.warmupDay / maxDays) * 100);
  }
}
