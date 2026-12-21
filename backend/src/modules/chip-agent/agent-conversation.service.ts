import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { ChipAgentProfile } from './entities/chip-agent-profile.entity';
import { ChipAgentMemory } from './entities/chip-agent-memory.entity';
import { ChipAgentLog } from './entities/chip-agent-log.entity';
import { Instance } from '../instances/entities/instance.entity';
import {
  AiService,
  WarmupConversation,
  AgentSessionPayload,
} from '../ai/ai.service';
import { ElevenLabsService } from '../ai/elevenlabs.service';
import { WARMUP_CONVERSATION_SYSTEM_PROMPT } from '../ai/prompts/ai.prompts';
import { PersonaService } from './persona.service';
import { SettingsService } from '../settings/settings.service';
import { ChipHealthService } from '../anti-ban/chip-health.service';
import { mediaCaps } from '../anti-ban/media-proportions';
import type { AgentTurnProvider } from '../anti-ban/warmup.service';

export type AgentTurnType = 'text' | 'audio' | 'image' | 'sticker';

export interface AgentTurn {
  type: AgentTurnType;
  content: string;
  mediaUrl?: string;
}

export interface RecentMessage {
  /** 'agent' = o próprio agente; 'contact' = a outra ponta */
  role: 'agent' | 'contact';
  content: string;
}

const VALID_TYPES: AgentTurnType[] = ['text', 'audio', 'image', 'sticker'];

/** Dias iniciais de aquecimento em que o agente só manda texto. */
export const AGENT_TEXT_ONLY_MAX_DAY = 3;

const SUMMARY_SYSTEM_PROMPT = `
Você resume conversas de WhatsApp para a memória de longo prazo de um dos participantes.
Escreva um resumo curto e factual, em português, em terceira pessoa, com no máximo 600 caracteres.
Inclua: assuntos falados, informações pessoais mencionadas (cidade, trabalho, família, gostos),
combinados ou promessas, e o clima da conversa. Não invente nada que não esteja na conversa.
Retorne APENAS o texto do resumo, sem títulos nem markdown.`;

export interface AgentGuardResult {
  ok: boolean;
  reason?: string;
}

/**
 * AgentConversationService — produz o conteúdo das conversas do agente.
 *
 * NÃO envia mensagens e NÃO agenda nada: só gera turnos (texto/áudio/
 * imagem/sticker) a partir da persona + memória + histórico curto, e
 * mantém a memória rolante do par agente↔contato atualizada.
 * Quem executa o envio é o WarmupService, pela fila existente.
 *
 * Travas (fail-closed): o gancho getAgentConversation só gera conversa
 * do agente se TODOS os agentes ativos do par passarem em kill switch
 * do tenant, profile.active, warmupEnabled, proxy presente, janela de
 * atividade, teto diário e saúde do chip — lidos frescos do banco.
 * Qualquer erro de leitura dessas travas => retorna null e o
 * WarmupService usa o warmup padrão (o agente não fala). Par de outro
 * tenant também retorna null: memória/log/custo nunca cruzam tenants.
 * As mesmas travas são revalidadas no envio (canSendAgentMessage),
 * porque mensagens enfileiradas podem sair minutos depois.
 *
 * Memória e log `conversation_generated` só são registrados após o
 * primeiro envio real da sessão (recordAgentSessionSent), não na
 * geração — conversa gerada e nunca enviada não conta.
 */
@Injectable()
export class AgentConversationService implements AgentTurnProvider {
  private readonly logger = new Logger(AgentConversationService.name);

  /** Sessões já registradas neste processo (dedupe do pós-envio). */
  private readonly recordedSessions = new Set<string>();

  constructor(
    @InjectRepository(ChipAgentMemory)
    private memoryRepo: Repository<ChipAgentMemory>,
    @InjectRepository(ChipAgentLog)
    private logRepo: Repository<ChipAgentLog>,
    @InjectRepository(Instance)
    private instanceRepo: Repository<Instance>,
    private aiService: AiService,
    private elevenLabsService: ElevenLabsService,
    private personaService: PersonaService,
    private settingsService: SettingsService,
    private chipHealthService: ChipHealthService,
  ) {}

  // =========================================================================
  // TRAVAS (fail-closed)
  // =========================================================================

  /**
   * Avalia se o agente pode falar agora. Qualquer erro de leitura
   * (settings/saúde/janela) resulta em ok=false — nunca fail-open.
   */
  async evaluateAgentGuard(
    profile: ChipAgentProfile,
    instance: Instance,
  ): Promise<AgentGuardResult> {
    try {
      if (!profile || !profile.active) {
        return { ok: false, reason: 'Agente inativo' };
      }
      if (!instance || profile.instanceId !== instance.id) {
        return { ok: false, reason: 'Instância do agente não confere' };
      }
      if (!instance.tenantId) {
        return { ok: false, reason: 'Instância sem tenant (fail-closed)' };
      }
      if (!instance.warmupEnabled) {
        return { ok: false, reason: 'warmupEnabled desligado' };
      }
      if (!instance.proxyId) {
        return { ok: false, reason: 'Sem proxy vinculado' };
      }
      if (!this.isWithinActivityWindow(profile)) {
        return { ok: false, reason: 'Fora das janelas de atividade da persona' };
      }
      const limit = instance.dailyLimit || 0;
      if (limit <= 0 || (instance.dailySent || 0) >= limit) {
        return {
          ok: false,
          reason: `Teto diário atingido (${instance.dailySent || 0}/${limit})`,
        };
      }

      // Kill switch do tenant — erro de leitura fecha, não abre.
      const settings: any = await this.settingsService.getSettings(
        instance.tenantId,
      );
      if (settings?.extraSettings?.agentGlobalEnabled === false) {
        return {
          ok: false,
          reason:
            'Kill switch: agentes desligados globalmente para este tenant (agentGlobalEnabled=false)',
        };
      }

      // Saúde do chip — erro de leitura fecha, não abre.
      const health = await this.chipHealthService.getHealthStatus(instance.id);
      if (
        !health ||
        !health.canSendMessages ||
        health.status === 'poor' ||
        health.status === 'critical'
      ) {
        return {
          ok: false,
          reason: `Saúde do chip em risco (${health?.status}, score ${health?.score})`,
        };
      }

      return { ok: true };
    } catch (e: any) {
      this.logger.warn(
        `[AgentConversation] Falha ao avaliar travas do perfil ${profile?.id}: ${e.message}. Fail-closed (agente não fala).`,
      );
      return { ok: false, reason: `Erro ao ler travas (fail-closed): ${e.message}` };
    }
  }

  /**
   * Revalidação no momento do envio (fila/live): relê perfil e
   * instância frescos e reaplica todas as travas. Lista vazia = não é
   * mensagem de agente. Qualquer erro/ausência = false.
   */
  async canSendAgentMessage(guardProfileIds: string[]): Promise<boolean> {
    if (!guardProfileIds || guardProfileIds.length === 0) return true;
    try {
      for (const profileId of guardProfileIds) {
        const profile = await this.personaService.getProfileById(profileId);
        if (!profile) return false;
        const instance = await this.instanceRepo.findOne({
          where: { id: profile.instanceId },
        });
        if (!instance) return false;
        const guard = await this.evaluateAgentGuard(profile, instance);
        if (!guard.ok) {
          this.logger.warn(
            `[AgentConversation] Envio do agente bloqueado na revalidação (perfil ${profileId}): ${guard.reason}`,
          );
          return false;
        }
      }
      return true;
    } catch (e: any) {
      this.logger.warn(
        `[AgentConversation] Revalidação de envio falhou: ${e.message}. Fail-closed.`,
      );
      return false;
    }
  }

  private isWithinActivityWindow(
    profile: ChipAgentProfile,
    now: Date = new Date(),
  ): boolean {
    const windows = profile.janelasAtividade || [];
    if (windows.length === 0) return true; // sem janelas = sem restrição

    const tz = profile.timezone || 'America/Sao_Paulo';
    // Intl lança em timezone inválido => evaluateAgentGuard fecha.
    const current = this.timeInTimezone(now, tz);

    return windows.some(({ inicio, fim }) => {
      if (!/^\d{2}:\d{2}$/.test(inicio) || !/^\d{2}:\d{2}$/.test(fim)) {
        throw new Error(`Janela de atividade inválida: ${inicio}-${fim}`);
      }
      if (fim > inicio) {
        return current >= inicio && current < fim;
      }
      // Janela que cruza a meia-noite (ex.: 22:00–01:00)
      return current >= inicio || current < fim;
    });
  }

  private timeInTimezone(date: Date, tz: string): string {
    const formatted = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
    return formatted.startsWith('24') ? `00${formatted.slice(2)}` : formatted;
  }

  // =========================================================================
  // MEMÓRIA
  // =========================================================================

  async getOrCreateMemory(
    agentProfileId: string,
    contactInstanceId: string,
  ): Promise<ChipAgentMemory> {
    let memory = await this.memoryRepo.findOne({
      where: { agentProfileId, contactInstanceId },
    });
    if (!memory) {
      memory = await this.memoryRepo.save(
        this.memoryRepo.create({
          agentProfileId,
          contactInstanceId,
          summary: '',
          intimacyLevel: 1,
          sessionCount: 0,
          lastInteractionAt: null,
        }),
      );
    }
    return memory;
  }

  async getMemory(
    agentProfileId: string,
    contactInstanceId: string,
  ): Promise<ChipAgentMemory | null> {
    return this.memoryRepo.findOne({
      where: { agentProfileId, contactInstanceId },
    });
  }

  /**
   * Tenant dono da persona — é ele que paga a geração e guarda
   * memória/log. Nunca o tenant do contato. Sem tenant conhecido ou
   * contato de outro tenant => erro (fail-closed, sem vazar custo).
   */
  private async resolveOwnerTenantId(
    agentProfile: ChipAgentProfile,
    contactInstance: Instance,
    explicitOwnerTenantId?: string,
  ): Promise<string> {
    let ownerTenantId =
      explicitOwnerTenantId || agentProfile.instance?.tenantId || '';
    if (!ownerTenantId) {
      const owner = await this.instanceRepo.findOne({
        where: { id: agentProfile.instanceId },
      });
      ownerTenantId = owner?.tenantId || '';
    }
    if (!ownerTenantId) {
      throw new Error(
        `Tenant dono da persona ${agentProfile.id} desconhecido (fail-closed)`,
      );
    }
    if (contactInstance.tenantId && contactInstance.tenantId !== ownerTenantId) {
      throw new Error(
        'Par cross-tenant bloqueado para o agente (memória/custo não cruzam tenants)',
      );
    }
    return ownerTenantId;
  }

  // =========================================================================
  // GERAÇÃO DE TURNO
  // =========================================================================

  async buildTurn(
    agentProfile: ChipAgentProfile,
    contactInstance: Instance,
    recentMessages: RecentMessage[],
    options?: { allowMedia?: boolean; ownerTenantId?: string },
  ): Promise<AgentTurn> {
    const allowMedia = options?.allowMedia ?? true;
    const tenantId = await this.resolveOwnerTenantId(
      agentProfile,
      contactInstance,
      options?.ownerTenantId,
    );
    const memory = await this.getOrCreateMemory(
      agentProfile.id,
      contactInstance.id,
    );

    const persona = agentProfile.persona;
    const systemPrompt = `${WARMUP_CONVERSATION_SYSTEM_PROMPT}

## MODO TURNO ÚNICO (sobrepõe o formato acima):
Desta vez você NÃO gera a conversa inteira. Você é APENAS o Personagem A, com a persona abaixo,
e deve gerar SOMENTE a próxima mensagem dele(a) na conversa em andamento.

## PERSONA DE QUEM ESCREVE (Personagem A):
- Nome: ${persona.nome}, ${persona.idade} anos, de ${persona.cidade}/${persona.uf}
- Profissão: ${persona.profissao}
- Interesses: ${(persona.interesses || []).join(', ')}
- Tom de escrita: ${persona.tomEscrita?.formalidade || 'informal'}${persona.tomEscrita?.girias ? ', usa gírias leves' : ', sem gírias'}; emoji: ${persona.tomEscrita?.emoji || 'as_vezes'}
Escreva SEMPRE como essa pessoa, com continuidade de identidade.

## FORMATO DE SAÍDA DESTA VEZ (JSON único, sem markdown):
{ "type": "text" | "audio" | "image" | "sticker", "content": "..." }
- "audio": content é o texto falado, exatamente como será lido em voz alta.
- "image": content é a legenda natural da foto.
- "sticker": content é a emoção/reação da figurinha.
${allowMedia ? '- Pode usar mídia (audio/image/sticker) com moderação, como no roteiro.' : '- Desta vez, responda SOMENTE com "text".'}`;

    const historyLines = (recentMessages || [])
      .slice(-6)
      .map(
        (m) =>
          `${m.role === 'agent' ? persona.nome : 'Contato'}: ${m.content}`,
      )
      .join('\n');

    const userPrompt = `## MEMÓRIA DESTA RELAÇÃO (resumo das conversas anteriores):
${memory.summary ? memory.summary : '(primeira conversa ou sem histórico relevante)'}
Nível de intimidade atual: ${memory.intimacyLevel} de 5.

## ÚLTIMAS MENSAGENS DA CONVERSA:
${historyLines || '(nenhuma — você inicia a conversa)'}

Gere agora a próxima mensagem de ${persona.nome}, natural e coerente com a memória e com o histórico. Retome assuntos antigos quando fizer sentido. Retorne APENAS o JSON do turno.`;

    const raw = await this.aiService.generateAgentText(
      tenantId,
      systemPrompt,
      userPrompt,
      { temperature: 0.95, maxTokens: 300 },
    );

    const turn = this.parseTurn(raw);

    if (!allowMedia && turn.type !== 'text') {
      turn.type = 'text';
    }

    if (turn.type === 'audio') {
      const mediaUrl = await this.trySynthesizeAudio(
        turn.content,
        agentProfile,
        tenantId,
      );
      if (mediaUrl) {
        turn.mediaUrl = mediaUrl;
      }
      // Sem mediaUrl: o envio (processor/live) sintetiza pelo caminho
      // padrão, com voz determinística por instância. Sem custo duplo.
    }

    return turn;
  }

  // =========================================================================
  // REGISTRO DE SESSÃO (atualiza a memória)
  // =========================================================================

  async recordSession(
    agentProfile: ChipAgentProfile,
    contactInstance: Instance,
    turns: RecentMessage[],
    options?: { ownerTenantId?: string },
  ): Promise<ChipAgentMemory> {
    const tenantId = await this.resolveOwnerTenantId(
      agentProfile,
      contactInstance,
      options?.ownerTenantId,
    );
    const memory = await this.getOrCreateMemory(
      agentProfile.id,
      contactInstance.id,
    );

    const persona = agentProfile.persona;
    const dialogue = (turns || [])
      .map(
        (t) =>
          `${t.role === 'agent' ? persona.nome : 'Contato'}: ${t.content}`,
      )
      .join('\n');

    let newSummary = memory.summary || '';
    try {
      const aiSummary = await this.aiService.generateAgentText(
        tenantId,
        SUMMARY_SYSTEM_PROMPT,
        `Resumo anterior da relação:\n${memory.summary || '(vazio)'}\n\nNova sessão de conversa entre ${persona.nome} e o contato:\n${dialogue}\n\nProduza o resumo atualizado (máx. 600 caracteres).`,
        { temperature: 0.4, maxTokens: 300 },
      );
      if (aiSummary && aiSummary.trim().length > 0) {
        newSummary = aiSummary.trim().slice(0, 600);
      }
    } catch (error: any) {
      this.logger.warn(
        `[AgentConversation] Falha ao resumir sessão (${agentProfile.id} ↔ ${contactInstance.id}): ${error.message}. Mantendo resumo anterior.`,
      );
    }

    memory.summary = newSummary;
    memory.sessionCount = (memory.sessionCount || 0) + 1;
    memory.intimacyLevel = Math.min(
      5,
      1 + Math.floor(memory.sessionCount / 3),
    );
    memory.lastInteractionAt = new Date();

    return this.memoryRepo.save(memory);
  }

  /**
   * Registra memória + log da sessão DEPOIS do primeiro envio real
   * (chamado pelo processor/live via WarmupService). Dedupe por
   * sessionId neste processo; conversa nunca enviada não conta.
   * Residual: restart entre envio e registro pode perder o registro
   * (não duplica) — preferível a contar conversa que não saiu.
   */
  async recordAgentSessionSent(session: AgentSessionPayload): Promise<void> {
    if (!session?.sessionId || !session.profileId) return;
    if (this.recordedSessions.has(session.sessionId)) return;
    this.recordedSessions.add(session.sessionId);

    try {
      const profile = await this.personaService.getProfileById(
        session.profileId,
      );
      if (!profile) return;
      const contact = await this.instanceRepo.findOne({
        where: { id: session.contactInstanceId },
      });
      if (!contact) return;
      // Cross-tenant nunca registra memória/log no tenant errado.
      if (
        !session.ownerTenantId ||
        contact.tenantId !== session.ownerTenantId
      ) {
        this.logger.warn(
          `[AgentConversation] Sessão ${session.sessionId} ignorada: tenant do contato não confere com o dono da persona.`,
        );
        return;
      }

      await this.recordSession(
        profile,
        contact,
        session.turns.map((t) => ({ role: t.role, content: t.content })),
        { ownerTenantId: session.ownerTenantId },
      );

      const ownTurns = session.turns.filter((t) => t.role === 'agent');
      await this.logRepo.save(
        this.logRepo.create({
          agentProfileId: profile.id,
          action: 'conversation_generated',
          reason: `Conversa enviada com ${session.partnerLabel || contact.instanceName || contact.phone}`,
          metadata: {
            sessionId: session.sessionId,
            partnerInstanceId: contact.id,
            countedAt: 'first_send',
            turns: ownTurns.length,
            textCount: ownTurns.filter((t) => t.type === 'text').length,
            audioCount: ownTurns.filter((t) => t.type === 'audio').length,
            imageCount: ownTurns.filter((t) => t.type === 'image').length,
            stickerCount: ownTurns.filter((t) => t.type === 'sticker')
              .length,
          },
        }),
      );
    } catch (e: any) {
      // Mantém o sessionId no dedupe: retry não pode contar 2x a memória.
      this.logger.warn(
        `[AgentConversation] Falha ao registrar sessão enviada ${session.sessionId}: ${e.message}`,
      );
    }
  }

  // =========================================================================
  // PROVIDER DO WARMUP (gancho opcional do WarmupService)
  // =========================================================================

  /**
   * Implementa o AgentTurnProvider do WarmupService.
   * Retorna null (warmup padrão) quando: nenhum agente ativo, par
   * cross-tenant, tenant divergente, qualquer trava fechada ou erro
   * de leitura/geração. Nunca gera conversa do agente "no escuro".
   */
  async getAgentConversation(
    tenantId: string,
    instA: Instance,
    instB: Instance,
  ): Promise<WarmupConversation[] | null> {
    const synthesizedFiles: string[] = [];
    try {
      if (!instA?.id || !instB?.id || instA.id === instB.id) return null;

      // Estado fresco: o objeto recebido pode estar velho (teto/proxy).
      const [freshA, freshB] = await Promise.all([
        this.instanceRepo.findOne({ where: { id: instA.id } }),
        this.instanceRepo.findOne({ where: { id: instB.id } }),
      ]);
      if (!freshA || !freshB) return null;

      // Cross-tenant: agente não fala com par de outro tenant.
      if (
        !freshA.tenantId ||
        !freshB.tenantId ||
        freshA.tenantId !== freshB.tenantId
      ) {
        return null;
      }
      const ownerTenantId = freshA.tenantId;
      if (tenantId && tenantId !== ownerTenantId) return null;

      const [profileA, profileB] = await Promise.all([
        this.personaService.getProfile(freshA.id),
        this.personaService.getProfile(freshB.id),
      ]);
      const activeA = !!(profileA && profileA.active);
      const activeB = !!(profileB && profileB.active);
      if (!activeA && !activeB) return null;

      // warmupEnabled dos dois lados: agente não arrasta chip desligado.
      if (!freshA.warmupEnabled || !freshB.warmupEnabled) return null;

      // Travas de cada agente ativo; um fechado fecha a conversa toda
      // (senão ele falaria como "genérico" furando a trava).
      const sides = [
        { instance: freshA, profile: profileA, active: activeA },
        { instance: freshB, profile: profileB, active: activeB },
      ];
      for (const side of sides) {
        if (!side.active || !side.profile) continue;
        const guard = await this.evaluateAgentGuard(side.profile, side.instance);
        if (!guard.ok) {
          await this.writeRestLog(side.profile.id, guard.reason!, {
            partnerInstanceId:
              side.instance.id === freshA.id ? freshB.id : freshA.id,
            source: 'warmup_hook',
          });
          return null;
        }
      }

      const first = activeA ? sides[0] : sides[1];
      const second = first.instance.id === freshA.id ? sides[1] : sides[0];
      const guardProfileIds = sides
        .filter((s) => s.active && s.profile)
        .map((s) => s.profile!.id);

      // Primeiros dias de qualquer agente do par: conversa só texto.
      const textOnly = sides.some(
        (s) =>
          s.active &&
          (s.instance.warmupDay || 0) <= AGENT_TEXT_ONLY_MAX_DAY,
      );

      // Turnos limitados pelo teto restante de cada agente (o 1º fala
      // ceil(t/2), o 2º floor(t/2)); genérico não consome teto de agente).
      let turnCount = 4 + Math.floor(Math.random() * 3); // 4–6
      const remaining = (s: (typeof sides)[number]) =>
        (s.instance.dailyLimit || 0) - (s.instance.dailySent || 0);
      if (first.active) turnCount = Math.min(turnCount, remaining(first) * 2);
      if (second.active)
        turnCount = Math.min(turnCount, remaining(second) * 2 + 1);
      if (turnCount < 2) return null;

      const caps = mediaCaps(turnCount);
      let mediaCount = 0;
      const script: Array<{ speakerId: string } & AgentTurn> = [];

      for (let i = 0; i < turnCount; i++) {
        const speaker = i % 2 === 0 ? first : second;
        const listener = i % 2 === 0 ? second : first;
        const perspective: RecentMessage[] = script.map((t) => ({
          role: t.speakerId === speaker.instance.id ? 'agent' : 'contact',
          content: t.content,
        }));

        let turn: AgentTurn;
        if (speaker.profile && speaker.active) {
          const prevWasMedia =
            script.length > 0 && script[script.length - 1].type !== 'text';
          turn = await this.buildTurn(
            speaker.profile,
            listener.instance,
            perspective,
            {
              allowMedia:
                !textOnly && mediaCount < caps.maxMedia && !prevWasMedia,
              ownerTenantId,
            },
          );
        } else {
          turn = await this.buildGenericReply(
            ownerTenantId,
            listener.profile,
            perspective,
          );
        }
        if (turn.type !== 'text') mediaCount++;
        if (turn.mediaUrl) synthesizedFiles.push(turn.mediaUrl);
        script.push({ speakerId: speaker.instance.id, ...turn });
      }

      // Payload de registro pós-envio por agente ativo (memória/log só
      // contam quando a 1ª mensagem do agente realmente sair).
      const sessionByProfileId = new Map<string, AgentSessionPayload>();
      for (const side of sides) {
        if (!side.active || !side.profile) continue;
        const other = side.instance.id === freshA.id ? freshB : freshA;
        sessionByProfileId.set(side.profile.id, {
          sessionId: uuidv4(),
          profileId: side.profile.id,
          contactInstanceId: other.id,
          ownerTenantId,
          partnerLabel: other.instanceName || other.phone,
          turns: script.map((t) => ({
            role:
              t.speakerId === side.instance.id
                ? ('agent' as const)
                : ('contact' as const),
            content: t.content,
            type: t.type,
          })),
        });
      }

      return script.map((t) => {
        const speakerSide =
          t.speakerId === freshA.id ? sides[0] : sides[1];
        const agentProfileId =
          speakerSide.active && speakerSide.profile
            ? speakerSide.profile.id
            : undefined;
        return {
          role: t.speakerId === freshA.id ? 'A' : 'B',
          content: t.content,
          isAudio: t.type === 'audio',
          msgType: t.type,
          mediaUrl: t.mediaUrl,
          agentProfileId,
          agentGuardProfileIds: guardProfileIds,
          agentTextOnly: textOnly,
          agentSession: agentProfileId
            ? sessionByProfileId.get(agentProfileId)
            : undefined,
        };
      });
    } catch (e: any) {
      // Geração falhou no meio: limpa áudios já sintetizados (órfãos)
      // e cai para o warmup padrão.
      this.cleanupSynthesizedFiles(synthesizedFiles);
      this.logger.warn(
        `[AgentConversation] Conversa do agente não gerada (${e.message}). Warmup padrão assume.`,
      );
      return null;
    }
  }

  private async writeRestLog(
    agentProfileId: string,
    reason: string,
    metadata?: Record<string, any>,
  ): Promise<void> {
    try {
      await this.logRepo.save(
        this.logRepo.create({
          agentProfileId,
          action: 'rest',
          reason,
          metadata: metadata || {},
        }),
      );
    } catch (e: any) {
      this.logger.warn(`[AgentConversation] Falha ao gravar log rest: ${e.message}`);
    }
  }

  private cleanupSynthesizedFiles(mediaUrls: string[]): void {
    for (const mediaUrl of mediaUrls) {
      try {
        if (mediaUrl.startsWith('/uploads/temp_warmup/agent_voice_')) {
          const file = path.join(process.cwd(), mediaUrl);
          if (fs.existsSync(file)) fs.unlinkSync(file);
        }
      } catch {
        /* limpeza best-effort */
      }
    }
  }

  /**
   * Resposta da ponta SEM agente ativo (chip comum de warmup):
   * persona genérica brasileira, só texto, para a conversa fluir.
   * Gerada com o tenant dono do agente (par é sempre mesmo tenant aqui).
   */
  private async buildGenericReply(
    tenantId: string,
    agentProfile: ChipAgentProfile | null,
    perspective: RecentMessage[],
  ): Promise<AgentTurn> {
    const agentName = agentProfile?.persona?.nome || 'a outra pessoa';
    const history =
      perspective
        .slice(-6)
        .map(
          (m) =>
            `${m.role === 'agent' ? 'Você' : agentName}: ${m.content}`,
        )
        .join('\n') || '(início de conversa)';

    const raw = await this.aiService.generateAgentText(
      tenantId,
      `Você é uma pessoa brasileira comum, conversando de forma casual e natural no WhatsApp com ${agentName}. Use português informal, mensagens curtas, gírias leves ocasionais. Responda SOMENTE com a próxima mensagem da conversa, sem aspas, sem explicações, sem JSON.`,
      `Conversa até agora:\n${history}\n\nSua próxima mensagem:`,
      { temperature: 0.95, maxTokens: 200 },
    );

    const content = (raw || '').trim().replace(/^["']|["']$/g, '');
    if (!content) {
      throw new Error('AI retornou resposta vazia para o parceiro sem agente');
    }
    return { type: 'text', content: content.slice(0, 500) };
  }

  // =========================================================================
  // HELPERS
  // =========================================================================

  private parseTurn(raw: string): AgentTurn {
    if (!raw || raw.trim().length === 0) {
      throw new Error('AI retornou turno vazio');
    }
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        const type = VALID_TYPES.includes(parsed.type)
          ? (parsed.type as AgentTurnType)
          : 'text';
        const content =
          typeof parsed.content === 'string' ? parsed.content.trim() : '';
        if (content.length > 0) {
          return { type, content };
        }
      } catch {
        // cai para o fallback de texto puro
      }
    }
    return { type: 'text', content: raw.trim().slice(0, 500) };
  }

  /**
   * Sintetiza o áudio com a VOZ FIXA da persona (ElevenLabs) e devolve
   * a URL do arquivo persistido. O envio (processor/live) usa esse
   * mediaUrl direto, sem re-sintetizar.
   *
   * Fallbacks sem custo duplo e sem arquivo órfão:
   * - sem voiceId fixo: não sintetiza aqui; o envio usa o caminho
   *   padrão (voz determinística por instância);
   * - voiceId sem chave ElevenLabs ou erro de síntese: idem, caminho
   *   padrão no envio (nada é persistido aqui).
   */
  private async trySynthesizeAudio(
    text: string,
    agentProfile: ChipAgentProfile,
    tenantId: string,
  ): Promise<string | undefined> {
    const voiceId = agentProfile.elevenlabsVoiceId;
    if (!voiceId) return undefined;
    try {
      if (!(await this.elevenLabsService.hasKey(tenantId))) {
        this.logger.warn(
          `[AgentConversation] Persona ${agentProfile.id} tem voz fixa mas não há chave ElevenLabs do tenant ${tenantId}; áudio seguirá pelo caminho padrão no envio.`,
        );
        return undefined;
      }
      const buffer = await this.elevenLabsService.synthesizeSpeech(
        text,
        voiceId,
        tenantId,
      );
      if (!buffer || buffer.length === 0) return undefined;
      return await this.persistAudioBuffer(buffer);
    } catch (error: any) {
      this.logger.warn(
        `[AgentConversation] Síntese ElevenLabs falhou para o perfil ${agentProfile.id}: ${error.message}. Áudio seguirá pelo caminho padrão no envio.`,
      );
      return undefined;
    }
  }

  protected async persistAudioBuffer(buffer: Buffer): Promise<string> {
    const uploadsDir = path.join(process.cwd(), 'uploads', 'temp_warmup');
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }
    const filename = `agent_voice_${uuidv4()}.mp3`;
    fs.writeFileSync(path.join(uploadsDir, filename), buffer);
    return `/uploads/temp_warmup/${filename}`;
  }
}
