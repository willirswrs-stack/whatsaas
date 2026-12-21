import { ConfigService } from '@nestjs/config';
import { EvolutionApiService } from './evolution-api.service';

/**
 * P1-10: o cliente HTTP da Evolution/WAHA nao tinha testes. Mock do fetch
 * global — prova o contrato de chamada (URL, header, erro) sem rede real.
 */
describe('EvolutionApiService', () => {
  let service: EvolutionApiService;
  const fetchMock = jest.fn();

  beforeEach(() => {
    const config = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'WAHA_API_URL') return 'http://waha:8080';
        if (key === 'WAHA_API_KEY') return 'waha-key-de-teste';
        return def;
      }),
    } as unknown as ConfigService;
    service = new EvolutionApiService(config);
    (global as any).fetch = fetchMock;
    fetchMock.mockReset();
  });

  it('sendText monta o JID e posta em /api/sendText com X-Api-Key', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'wamid.x' }),
    });

    await service.sendText('default', '+55 11 98765-4321', 'ola');

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('http://waha:8080/api/sendText');
    expect(options.headers['X-Api-Key']).toBe('waha-key-de-teste');
    const body = JSON.parse(options.body);
    // formatJid so limpa os digitos (nao adiciona DDI) — comportamento atual
    expect(body.chatId).toBe('5511987654321@s.whatsapp.net');
    expect(body.text).toBe('ola');
    expect(body.session).toBe('default');
  });

  it('propaga erro HTTP da API como excecao com o status', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => 'boom',
    });

    await expect(
      service.sendText('default', '11987654321', 'ola'),
    ).rejects.toThrow('Evolution API error: 500');
  });

  it('isOnWhatsApp interpreta a resposta da API', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => [{ exists: true }],
    });

    await expect(
      service.isOnWhatsApp('default', '11987654321'),
    ).resolves.toBe(true);
  });
});
