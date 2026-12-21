import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  ChipAgentProfile,
  ChipAgentPersona,
  ChipAgentActivityWindow,
} from './entities/chip-agent-profile.entity';
import { Instance } from '../instances/entities/instance.entity';
import { SettingsService } from '../settings/settings.service';

/**
 * PersonaService — gera e mantém a persona fixa de cada agente de chip.
 *
 * A persona é gerada UMA única vez (combinação de listas brasileiras com
 * variação aleatória) e reutilizada em todas as conversas do número.
 * Não usa IA para gerar a persona: é determinística o bastante, barata
 * e não repete combinações óbvias (nome+cidade+profissão) entre números.
 */
@Injectable()
export class PersonaService {
  private readonly logger = new Logger(PersonaService.name);

  constructor(
    @InjectRepository(ChipAgentProfile)
    private profileRepo: Repository<ChipAgentProfile>,
    @InjectRepository(Instance)
    private instanceRepo: Repository<Instance>,
    private settingsService: SettingsService,
  ) {}

  // =========================================================================
  // GERAÇÃO
  // =========================================================================

  async generatePersona(instanceId: string): Promise<ChipAgentProfile> {
    const instance = await this.instanceRepo.findOne({
      where: { id: instanceId },
    });
    if (!instance) {
      throw new NotFoundException(`Instância ${instanceId} não encontrada`);
    }

    const existing = await this.profileRepo.findOne({
      where: { instanceId },
    });
    if (existing) {
      return existing;
    }

    // Evita repetições óbvias entre os números já existentes
    const allProfiles = await this.profileRepo.find();
    const usedCombos = new Set(
      allProfiles.map(
        (p) =>
          `${p.persona?.nome}|${p.persona?.cidade}|${p.persona?.profissao}`,
      ),
    );

    let persona: ChipAgentPersona | null = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      const candidate = this.buildRandomPersona();
      const combo = `${candidate.nome}|${candidate.cidade}|${candidate.profissao}`;
      if (!usedCombos.has(combo)) {
        persona = candidate;
        break;
      }
      persona = candidate; // fallback: aceita a última tentativa
    }

    const usedVoiceIds = new Set(
      allProfiles
        .map((p) => p.elevenlabsVoiceId)
        .filter((v): v is string => !!v),
    );
    const voiceId = await this.pickVoiceId(usedVoiceIds);
    const janelas = this.buildActivityWindows(persona!.profissao);

    const profile = this.profileRepo.create({
      instanceId,
      persona: persona!,
      elevenlabsVoiceId: voiceId,
      janelasAtividade: janelas,
      timezone: 'America/Sao_Paulo',
      active: false,
    });

    const saved = await this.profileRepo.save(profile);
    this.logger.log(
      `[Persona] Gerada para instância ${instanceId}: ${persona!.nome}, ${persona!.idade} anos, ${persona!.profissao} em ${persona!.cidade}/${persona!.uf}`,
    );
    return saved;
  }

  // =========================================================================
  // LEITURA / EDIÇÃO
  // =========================================================================

  async getProfile(instanceId: string): Promise<ChipAgentProfile | null> {
    return this.profileRepo.findOne({ where: { instanceId } });
  }

  async getProfileById(profileId: string): Promise<ChipAgentProfile | null> {
    return this.profileRepo.findOne({ where: { id: profileId } });
  }

  // =========================================================================
  // VALIDAÇÃO (edição e ativação)
  // =========================================================================

  /** Lança BadRequestException se janelas/timezone/persona forem inválidos. */
  validateProfileData(partial: {
    persona?: Partial<ChipAgentPersona>;
    elevenlabsVoiceId?: string | null;
    janelasAtividade?: ChipAgentActivityWindow[];
    timezone?: string;
  }): void {
    if (partial.janelasAtividade !== undefined) {
      const janelas = partial.janelasAtividade;
      if (!Array.isArray(janelas) || janelas.length === 0 || janelas.length > 6) {
        throw new BadRequestException(
          'janelasAtividade deve ter entre 1 e 6 janelas.',
        );
      }
      for (const janela of janelas) {
        for (const campo of ['inicio', 'fim'] as const) {
          const valor = janela?.[campo];
          if (
            typeof valor !== 'string' ||
            !/^([01]\d|2[0-3]):[0-5]\d$/.test(valor)
          ) {
            throw new BadRequestException(
              `Janela de atividade inválida: ${campo}="${valor}" (esperado HH:mm entre 00:00 e 23:59).`,
            );
          }
        }
        if (janela.inicio === janela.fim) {
          throw new BadRequestException(
            `Janela de atividade inválida: início igual ao fim (${janela.inicio}).`,
          );
        }
      }
    }

    if (partial.timezone !== undefined) {
      if (typeof partial.timezone !== 'string' || !partial.timezone.trim()) {
        throw new BadRequestException('timezone inválido.');
      }
      try {
        new Intl.DateTimeFormat('en-GB', { timeZone: partial.timezone });
      } catch {
        throw new BadRequestException(
          `timezone inválido: "${partial.timezone}" (esperado um fuso IANA, ex.: America/Sao_Paulo).`,
        );
      }
    }

    if (partial.elevenlabsVoiceId !== undefined && partial.elevenlabsVoiceId !== null) {
      if (
        typeof partial.elevenlabsVoiceId !== 'string' ||
        partial.elevenlabsVoiceId.trim().length === 0 ||
        partial.elevenlabsVoiceId.length > 100
      ) {
        throw new BadRequestException('elevenlabsVoiceId inválido.');
      }
    }

    const persona = partial.persona;
    if (persona !== undefined) {
      if (!persona || typeof persona !== 'object') {
        throw new BadRequestException('persona inválida.');
      }
      for (const campo of ['nome', 'cidade', 'profissao'] as const) {
        const valor = persona[campo];
        if (
          valor !== undefined &&
          (typeof valor !== 'string' ||
            valor.trim().length === 0 ||
            valor.length > 80)
        ) {
          throw new BadRequestException(`persona.${campo} inválido.`);
        }
      }
      if (
        persona.uf !== undefined &&
        (typeof persona.uf !== 'string' || !/^[A-Za-z]{2}$/.test(persona.uf))
      ) {
        throw new BadRequestException('persona.uf inválido (2 letras).');
      }
      if (
        persona.idade !== undefined &&
        (!Number.isInteger(persona.idade) ||
          persona.idade < 18 ||
          persona.idade > 90)
      ) {
        throw new BadRequestException(
          'persona.idade inválida (inteiro entre 18 e 90).',
        );
      }
      if (persona.interesses !== undefined) {
        if (
          !Array.isArray(persona.interesses) ||
          persona.interesses.length > 10 ||
          persona.interesses.some(
            (i) => typeof i !== 'string' || i.trim().length === 0 || i.length > 40,
          )
        ) {
          throw new BadRequestException(
            'persona.interesses inválido (até 10 itens de texto curto).',
          );
        }
      }
      const tom = persona.tomEscrita;
      if (tom !== undefined) {
        if (
          tom.formalidade !== undefined &&
          !['formal', 'informal'].includes(tom.formalidade)
        ) {
          throw new BadRequestException('persona.tomEscrita.formalidade inválido.');
        }
        if (tom.girias !== undefined && typeof tom.girias !== 'boolean') {
          throw new BadRequestException('persona.tomEscrita.girias inválido.');
        }
        if (
          tom.emoji !== undefined &&
          !['nunca', 'as_vezes', 'frequente'].includes(tom.emoji)
        ) {
          throw new BadRequestException('persona.tomEscrita.emoji inválido.');
        }
      }
    }
  }

  async updateProfile(
    instanceId: string,
    partial: {
      persona?: Partial<ChipAgentPersona>;
      elevenlabsVoiceId?: string | null;
      janelasAtividade?: ChipAgentActivityWindow[];
      timezone?: string;
    },
  ): Promise<ChipAgentProfile> {
    const profile = await this.profileRepo.findOne({
      where: { instanceId },
    });
    if (!profile) {
      throw new NotFoundException(
        `Perfil de agente não encontrado para a instância ${instanceId}. Gere a persona primeiro.`,
      );
    }

    this.validateProfileData(partial || {});

    if (partial.persona) {
      profile.persona = {
        ...profile.persona,
        ...partial.persona,
        tomEscrita: {
          ...profile.persona?.tomEscrita,
          ...(partial.persona.tomEscrita || {}),
        },
      };
    }
    if (partial.elevenlabsVoiceId !== undefined) {
      profile.elevenlabsVoiceId = partial.elevenlabsVoiceId;
    }
    if (partial.janelasAtividade) {
      profile.janelasAtividade = partial.janelasAtividade;
    }
    if (partial.timezone) {
      profile.timezone = partial.timezone;
    }

    return this.profileRepo.save(profile);
  }

  // =========================================================================
  // ATIVAÇÃO
  // =========================================================================

  async setActive(
    instanceId: string,
    active: boolean,
  ): Promise<ChipAgentProfile> {
    const profile = await this.profileRepo.findOne({
      where: { instanceId },
    });
    if (!profile) {
      throw new NotFoundException(
        `Perfil de agente não encontrado para a instância ${instanceId}. Gere a persona antes de ativar.`,
      );
    }

    if (active) {
      const instance = await this.instanceRepo.findOne({
        where: { id: instanceId },
      });
      if (!instance) {
        throw new NotFoundException(`Instância ${instanceId} não encontrada`);
      }
      if (!instance.proxyId) {
        throw new BadRequestException(
          'Não é possível ativar o agente: a instância está sem proxy vinculado (proxyId nulo). Vincule 1 proxy ao número antes de ativar.',
        );
      }
      if (!instance.warmupEnabled) {
        throw new BadRequestException(
          'Não é possível ativar o agente: o aquecimento (warmupEnabled) está desligado nesta instância.',
        );
      }
      // Persona/janelas/timezone precisam estar íntegros para ativar —
      // dado inválido no banco não pode virar agente falando fora da janela.
      this.validateProfileData({
        persona: profile.persona,
        elevenlabsVoiceId: profile.elevenlabsVoiceId,
        janelasAtividade: profile.janelasAtividade,
        timezone: profile.timezone,
      });
      if (!profile.persona?.nome || !profile.persona?.cidade) {
        throw new BadRequestException(
          'Não é possível ativar o agente: persona incompleta (nome/cidade). Gere ou edite a persona antes.',
        );
      }
      // Proxy exclusivo: 1 proxy por número. Se outra instância usa o
      // mesmo proxy, ativar criaria dois chips no mesmo IP.
      const sharingProxy = await this.instanceRepo.find({
        where: { proxyId: instance.proxyId },
      });
      const others = (sharingProxy || []).filter((i) => i.id !== instanceId);
      if (others.length > 0) {
        throw new BadRequestException(
          `Não é possível ativar o agente: o proxy vinculado também está em uso por ${others.length} outra(s) instância(s). Vincule um proxy exclusivo a este número.`,
        );
      }
    }

    profile.active = active;
    const saved = await this.profileRepo.save(profile);
    this.logger.log(
      `[Persona] Agente da instância ${instanceId} ${active ? 'ATIVADO' : 'DESATIVADO'}`,
    );
    return saved;
  }

  // =========================================================================
  // HELPERS DE GERAÇÃO
  // =========================================================================

  private buildRandomPersona(): ChipAgentPersona {
    const nome = `${this.pick(FIRST_NAMES)} ${this.pick(LAST_NAMES)}`;
    const [cidade, uf] = this.pick(CITIES);
    const profissao = this.pick(PROFESSIONS);
    const interesses = this.pickMany(INTERESTS, 3 + Math.floor(Math.random() * 3));
    const formal = FORMAL_PROFESSIONS.includes(profissao) && Math.random() < 0.7;

    return {
      nome,
      idade: 21 + Math.floor(Math.random() * 38), // 21–58
      cidade,
      uf,
      profissao,
      interesses,
      tomEscrita: {
        formalidade: formal ? 'formal' : 'informal',
        girias: !formal,
        emoji: this.pick(['nunca', 'as_vezes', 'as_vezes', 'frequente'] as const),
      },
    };
  }

  private buildActivityWindows(
    profissao: string,
  ): ChipAgentActivityWindow[] {
    const template = PROFESSION_WINDOWS[profissao] || DEFAULT_WINDOWS;
    // Pequena variação de ±15min nas bordas para não sincronizar os números
    return template.map(([inicio, fim]) => ({
      inicio: this.shiftTime(inicio, this.randomInt(-15, 15)),
      fim: this.shiftTime(fim, this.randomInt(-15, 15)),
    }));
  }

  private async pickVoiceId(
    usedVoiceIds: Set<string> = new Set(),
  ): Promise<string | null> {
    try {
      const globalSettings: any =
        await this.settingsService.getGlobalSettings();
      const voices: string[] = Array.isArray(
        globalSettings?.chipAgentElevenLabsVoiceIds,
      )
        ? globalSettings.chipAgentElevenLabsVoiceIds.filter(
            (v: any) => typeof v === 'string' && v.trim().length > 0,
          )
        : [];
      if (voices.length === 0) return null;
      // Voz fixa não deve repetir entre números enquanto houver voz livre.
      const unused = voices.filter((v) => !usedVoiceIds.has(v));
      return this.pick(unused.length > 0 ? unused : voices);
    } catch {
      return null;
    }
  }

  private pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  private pickMany<T>(arr: readonly T[], count: number): T[] {
    const copy = [...arr];
    const out: T[] = [];
    while (copy.length > 0 && out.length < count) {
      out.push(copy.splice(Math.floor(Math.random() * copy.length), 1)[0]);
    }
    return out;
  }

  private randomInt(min: number, max: number): number {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  private shiftTime(hhmm: string, deltaMinutes: number): string {
    const [h, m] = hhmm.split(':').map((n) => parseInt(n, 10));
    let total = h * 60 + m + deltaMinutes;
    if (total < 0) total = 0;
    if (total > 23 * 60 + 59) total = 23 * 60 + 59;
    const hh = String(Math.floor(total / 60)).padStart(2, '0');
    const mm = String(total % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  }
}

// ===========================================================================
// BANCOS DE DADOS LOCAIS (personas brasileiras)
// ===========================================================================

const FIRST_NAMES = [
  'Lucas', 'Mariana', 'Rafael', 'Juliana', 'Fernando', 'Camila', 'Bruno',
  'Aline', 'Thiago', 'Patrícia', 'Rodrigo', 'Fernanda', 'Gustavo', 'Larissa',
  'Diego', 'Amanda', 'Felipe', 'Beatriz', 'Vinícius', 'Carla', 'André',
  'Vanessa', 'Marcos', 'Tatiane', 'Leonardo', 'Renata', 'Paulo', 'Débora',
  'Ricardo', 'Simone', 'Eduardo', 'Priscila', 'Gabriel', 'Michele', 'Caio',
  'Natália', 'Henrique', 'Sandra', 'Alex', 'Cristiane',
] as const;

const LAST_NAMES = [
  'Silva', 'Santos', 'Oliveira', 'Souza', 'Costa', 'Pereira', 'Almeida',
  'Ferreira', 'Rodrigues', 'Gomes', 'Martins', 'Araújo', 'Ribeiro',
  'Carvalho', 'Barbosa', 'Rocha', 'Dias', 'Teixeira', 'Moreira', 'Correia',
  'Cardoso', 'Ramos', 'Freitas', 'Mendes', 'Barros', 'Pinto', 'Cavalcanti',
  'Monteiro', 'Fernandes', 'Vieira',
] as const;

const CITIES: ReadonlyArray<readonly [string, string]> = [
  ['São Paulo', 'SP'], ['Campinas', 'SP'], ['Santos', 'SP'],
  ['Rio de Janeiro', 'RJ'], ['Niterói', 'RJ'], ['Belo Horizonte', 'MG'],
  ['Uberlândia', 'MG'], ['Curitiba', 'PR'], ['Londrina', 'PR'],
  ['Porto Alegre', 'RS'], ['Florianópolis', 'SC'], ['Joinville', 'SC'],
  ['Salvador', 'BA'], ['Fortaleza', 'CE'], ['Recife', 'PE'],
  ['Goiânia', 'GO'], ['Brasília', 'DF'], ['Manaus', 'AM'],
  ['Belém', 'PA'], ['Vitória', 'ES'], ['Cuiabá', 'MT'],
  ['Campo Grande', 'MS'], ['Natal', 'RN'], ['João Pessoa', 'PB'],
  ['Maceió', 'AL'], ['São Luís', 'MA'], ['Teresina', 'PI'],
  ['Aracaju', 'SE'], ['Palmas', 'TO'], ['Rio Branco', 'AC'],
] as const;

const PROFESSIONS = [
  'vendedor', 'auxiliar administrativo', 'motorista de aplicativo',
  'cabeleireira', 'manicure', 'pedreiro', 'eletricista', 'encanador',
  'professora', 'enfermeira', 'técnico de enfermagem', 'farmacêutico',
  'contador', 'advogado', 'corretor de imóveis', 'lojista',
  'representante comercial', 'designer gráfico', 'programador',
  'analista de suporte', 'gerente de loja', 'atendente', 'recepcionista',
  'personal trainer', 'nutricionista', 'dentista', 'arquiteto',
  'engenheiro civil', 'mecânico', 'borracheiro', 'padeiro', 'confeiteira',
  'costureira', 'marceneiro', 'fotógrafo', 'social media', 'entregador',
  'porteiro', 'zelador', 'agricultor',
] as const;

const FORMAL_PROFESSIONS: readonly string[] = [
  'contador', 'advogado', 'farmacêutico', 'dentista', 'arquiteto',
  'engenheiro civil', 'gerente de loja', 'analista de suporte',
];

const INTERESTS = [
  'futebol', 'novela', 'série', 'filmes', 'música sertaneja', 'pagode',
  'rock', 'receitas', 'culinária', 'churrasco', 'academia', 'corrida',
  'bicicleta', 'pesca', 'viagem', 'praia', 'tecnologia', 'celular',
  'games', 'carros', 'motos', 'pets', 'cachorro', 'gato', 'jardinagem',
  'notícias', 'política', 'economia', 'investimentos', 'criptomoedas',
  'religião', 'família', 'fotografia', 'dança', 'forró', 'moda',
  'maquiagem', 'futebol americano', 'basquete', 'UFC', 'fórmula 1',
] as const;

/** Janelas [inicio, fim] plausíveis por profissão (HH:mm) */
const DEFAULT_WINDOWS: ReadonlyArray<readonly [string, string]> = [
  ['07:30', '08:30'],
  ['12:00', '13:00'],
  ['19:00', '22:30'],
];

const PROFESSION_WINDOWS: Record<
  string,
  ReadonlyArray<readonly [string, string]>
> = {
  'motorista de aplicativo': [['06:30', '08:00'], ['11:30', '13:00'], ['21:00', '23:00']],
  entregador: [['08:00', '09:00'], ['14:00', '15:30'], ['20:00', '22:00']],
  professora: [['06:45', '07:30'], ['12:15', '13:00'], ['18:30', '22:00']],
  enfermeira: [['06:00', '07:00'], ['13:00', '14:30'], ['20:30', '23:00']],
  'técnico de enfermagem': [['06:00', '07:00'], ['13:00', '14:30'], ['20:30', '23:00']],
  pedreiro: [['06:30', '07:15'], ['11:45', '12:45'], ['18:00', '21:30']],
  eletricista: [['07:00', '08:00'], ['12:00', '13:00'], ['18:30', '22:00']],
  encanador: [['07:00', '08:00'], ['12:00', '13:00'], ['18:30', '22:00']],
  porteiro: [['05:45', '06:45'], ['14:00', '15:00'], ['22:00', '23:30']],
  zelador: [['06:00', '07:00'], ['12:00', '13:00'], ['19:00', '21:30']],
  agricultor: [['05:30', '06:30'], ['11:30', '12:30'], ['18:30', '21:00']],
  programador: [['09:00', '10:00'], ['13:00', '14:00'], ['20:00', '23:30']],
  'analista de suporte': [['08:30', '09:30'], ['12:30', '13:30'], ['19:30', '23:00']],
  'social media': [['09:30', '11:00'], ['15:00', '16:30'], ['20:00', '23:00']],
  cabeleireira: [['08:30', '09:30'], ['13:30', '14:30'], ['19:30', '22:30']],
  manicure: [['08:30', '09:30'], ['13:30', '14:30'], ['19:30', '22:30']],
};
