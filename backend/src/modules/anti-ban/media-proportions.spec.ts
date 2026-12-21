import { enforceMediaProportions, mediaCaps } from './media-proportions';

function msg(overrides: any = {}): any {
  return { role: 'A', content: 'oi', isAudio: false, msgType: 'text', ...overrides };
}

describe('enforceMediaProportions (regressão conferência cega)', () => {
  it('agentTextOnly: força 100% texto e remove mediaUrl (primeiros dias)', () => {
    const conversation = [
      msg({ agentTextOnly: true, agentGuardProfileIds: ['p1'] }),
      msg({
        agentTextOnly: true,
        agentGuardProfileIds: ['p1'],
        msgType: 'audio',
        isAudio: true,
        mediaUrl: '/uploads/temp_warmup/agent_voice_x.mp3',
      }),
      msg({ agentTextOnly: true, agentGuardProfileIds: ['p1'] }),
      msg({ agentTextOnly: true, agentGuardProfileIds: ['p1'] }),
    ];
    const result = enforceMediaProportions(conversation);
    expect(result.every((m) => m.msgType === 'text' && !m.isAudio)).toBe(true);
    expect(result.every((m) => !m.mediaUrl)).toBe(true);
  });

  it('conversa do agente 100% texto NÃO recebe mídia injetada', () => {
    const conversation = Array.from({ length: 6 }, () =>
      msg({ agentGuardProfileIds: ['p1'] }),
    );
    const result = enforceMediaProportions(conversation);
    expect(result.every((m) => m.msgType === 'text')).toBe(true);
  });

  it('teto de mídia: excesso é rebaixado para texto mantendo as primeiras', () => {
    const conversation = Array.from({ length: 6 }, (_, i) =>
      msg({
        agentGuardProfileIds: ['p1'],
        msgType: i % 2 === 0 ? 'audio' : 'image',
        isAudio: i % 2 === 0,
        mediaUrl: i % 2 === 0 ? `/uploads/temp_warmup/a${i}.mp3` : undefined,
      }),
    );
    const result = enforceMediaProportions(conversation);
    const media = result.filter((m) => m.msgType !== 'text');
    expect(media.length).toBeLessThanOrEqual(mediaCaps(6).maxMedia);
    expect(result.filter((m) => m.msgType === 'image').length).toBeLessThanOrEqual(
      mediaCaps(6).maxImage,
    );
    // mediaUrl só permanece em turno que continuou áudio
    for (const m of result) {
      if (m.msgType === 'text') expect(m.mediaUrl).toBeUndefined();
    }
  });

  it('conversa padrão sem mídia continua recebendo injeção, dentro do teto', () => {
    const conversation = Array.from({ length: 6 }, () => msg());
    const result = enforceMediaProportions(conversation);
    const media = result.filter((m) => m.msgType !== 'text');
    expect(media.length).toBeGreaterThan(0);
    expect(media.length).toBeLessThanOrEqual(mediaCaps(6).maxMedia);
  });

  it('conversa padrão curta não estoura o teto (antes injetava 3 mídias em 4 msgs)', () => {
    const conversation = Array.from({ length: 4 }, () => msg());
    const result = enforceMediaProportions(conversation);
    const media = result.filter((m) => m.msgType !== 'text');
    expect(media.length).toBeLessThanOrEqual(mediaCaps(4).maxMedia);
  });
});
