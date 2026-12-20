/**
 * Proporções de mídia das conversas de warmup (função pura, testável).
 *
 * Regras:
 * - Conversa do agente marcada `agentTextOnly` (primeiros dias de
 *   aquecimento) sai 100% texto — nenhuma mídia é injetada e qualquer
 *   mídia presente é rebaixada para texto (mediaUrl removida).
 * - Conversa do agente sem mídia NÃO recebe mídia injetada: o agente
 *   decidiu texto (teto de mídia / dia / contexto) e isso é respeitado.
 * - Teto de mídia: no máximo 40% dos turnos (mín. 1), com tetos por
 *   tipo (áudio ≤ 20% arredondado p/ cima, imagem ≤ 1 a cada ~10,
 *   sticker ≤ 1 a cada ~10). Mídia excedente é rebaixada para texto,
 *   mantendo as primeiras ocorrências.
 * - Conversa padrão (sem agente) sem mídia continua recebendo a
 *   injeção histórica (áudio/imagem/sticker), agora dentro do teto.
 *
 * Limite conhecido: o pool de imagem/sticker padrão é pequeno
 * (2 imagens, 1 sticker) — repetições entre conversas diferentes
 * continuam possíveis até existir uma biblioteca de mídia. Dentro de
 * uma conversa, os tetos por tipo evitam repetir o mesmo padrão.
 */

export interface MediaConversationMessage {
  role: string;
  content: string;
  isAudio?: boolean;
  msgType?: 'text' | 'audio' | 'image' | 'sticker';
  mediaUrl?: string;
  agentProfileId?: string;
  agentGuardProfileIds?: string[];
  agentTextOnly?: boolean;
  [key: string]: any;
}

export const DEFAULT_WARMUP_IMAGES = [
  'https://images.unsplash.com/photo-1579546929518-9e396f3cc809?w=600&auto=format&fit=crop',
  'https://images.unsplash.com/photo-1518770660439-4636190af475?w=600&auto=format&fit=crop',
];

export const DEFAULT_WARMUP_STICKERS = [
  'https://raw.githubusercontent.com/wppconnect-team/wppconnect/main/templates/sticker.webp',
];

/** Escolha determinística (por seed) para espalhar o uso do pool padrão. */
export function pickDefaultMedia(
  pool: string[],
  seed: string,
): string {
  let hash = 0;
  const str = seed || '';
  for (let i = 0; i < str.length; i++) {
    hash = (Math.imul(31, hash) + str.charCodeAt(i)) | 0;
  }
  return pool[Math.abs(hash) % pool.length];
}

export function mediaCaps(total: number): {
  maxMedia: number;
  maxAudio: number;
  maxImage: number;
  maxSticker: number;
} {
  return {
    maxMedia: Math.max(1, Math.floor(total * 0.4)),
    maxAudio: Math.max(1, Math.ceil(total * 0.2)),
    maxImage: Math.max(1, Math.ceil(total * 0.1)),
    maxSticker: Math.max(1, Math.ceil(total * 0.1)),
  };
}

function toText<T extends MediaConversationMessage>(msg: T): T {
  const { mediaUrl, ...rest } = msg as any;
  return { ...rest, msgType: 'text', isAudio: false };
}

export function enforceMediaProportions<T extends MediaConversationMessage>(
  conversation: T[],
): T[] {
  if (!conversation || conversation.length === 0) return conversation;

  const total = conversation.length;
  const caps = mediaCaps(total);
  const isAgentConversation = conversation.some(
    (m) =>
      !!m.agentProfileId ||
      (Array.isArray(m.agentGuardProfileIds) &&
        m.agentGuardProfileIds.length > 0),
  );
  const textOnly = conversation.some((m) => m.agentTextOnly);

  // Primeiros dias do agente: só texto, sem exceção.
  if (textOnly) {
    return conversation.map((msg) => toText(msg));
  }

  const normalized = conversation.map((msg) => ({
    ...msg,
    msgType: msg.msgType || (msg.isAudio ? 'audio' : 'text'),
    isAudio: msg.msgType === 'audio' || !!msg.isAudio,
  })) as T[];

  const hasMedia = normalized.some((m) => m.msgType !== 'text');

  if (!hasMedia) {
    // Agente decidiu texto: respeitar. Padrão: injetar dentro do teto.
    if (isAgentConversation) return normalized;

    let mediaAssigned = 0;
    let audioAssigned = 0;
    let imageAssigned = 0;
    let stickerAssigned = 0;

    return normalized.map((msg, index) => {
      let msgType: 'text' | 'audio' | 'image' | 'sticker' = 'text';
      if (index >= 2 && mediaAssigned < caps.maxMedia) {
        if (
          audioAssigned < caps.maxAudio &&
          (msg.isAudio || index % 3 === 0)
        ) {
          msgType = 'audio';
          audioAssigned++;
        } else if (
          imageAssigned < caps.maxImage &&
          index === Math.floor(total * 0.5)
        ) {
          msgType = 'image';
          imageAssigned++;
        } else if (
          stickerAssigned < caps.maxSticker &&
          index === total - 2
        ) {
          msgType = 'sticker';
          stickerAssigned++;
        }
        if (msgType !== 'text') mediaAssigned++;
      }
      return { ...msg, msgType, isAudio: msgType === 'audio' };
    });
  }

  // Já tem mídia (agente ou IA padrão): impor tetos rebaixando o excesso.
  let mediaKept = 0;
  let audioKept = 0;
  let imageKept = 0;
  let stickerKept = 0;

  return normalized.map((msg) => {
    if (msg.msgType === 'text') return msg;
    const typeCapOk =
      msg.msgType === 'audio'
        ? audioKept < caps.maxAudio
        : msg.msgType === 'image'
          ? imageKept < caps.maxImage
          : stickerKept < caps.maxSticker;
    if (mediaKept >= caps.maxMedia || !typeCapOk) {
      return toText(msg);
    }
    mediaKept++;
    if (msg.msgType === 'audio') audioKept++;
    else if (msg.msgType === 'image') imageKept++;
    else stickerKept++;
    return msg;
  });
}
