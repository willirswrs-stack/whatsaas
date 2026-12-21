import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AsaasService } from './asaas.service';

/**
 * P1-10: billing (pagamentos Asaas) nao tinha NENHUM teste. Mock do fetch
 * global — nenhum teste chama a API real.
 */
describe('AsaasService (billing)', () => {
  let service: AsaasService;
  const fetchMock = jest.fn();

  beforeEach(() => {
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'ASAAS_API_KEY') return 'asaas-key-de-teste';
        if (key === 'ASAAS_BASE_URL') return 'https://sandbox.asaas.com/api/v3';
        return undefined;
      }),
    } as unknown as ConfigService;
    service = new AsaasService(config);
    (global as any).fetch = fetchMock;
    fetchMock.mockReset();
  });

  it('createCustomer posta para /customers com o header de acesso e devolve o id', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'cus_123', name: 'Loja Teste' }),
    });

    const result = await service.createCustomer({
      name: 'Loja Teste',
      email: 'loja@example.com',
    });

    expect(result.id).toBe('cus_123');
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://sandbox.asaas.com/api/v3/customers');
    expect(options.method).toBe('POST');
    expect(options.headers.access_token).toBe('asaas-key-de-teste');
  });

  it('createCustomer traduz erro da API em HttpException com a descricao', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      json: async () => ({
        errors: [{ description: 'CPF inválido' }],
      }),
    });

    await expect(
      service.createCustomer({ name: 'X', email: 'x@example.com' }),
    ).rejects.toThrow(HttpException);
    await expect(
      service.createCustomer({ name: 'X', email: 'x@example.com' }),
    ).rejects.toThrow('CPF inválido');
  });

  it('createSubscription monta o payload mensal padrao', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'sub_9', status: 'ACTIVE' }),
    });

    const result = await service.createSubscription({
      customerId: 'cus_123',
      planValue: 97,
      description: 'Plano Starter',
    });

    expect(result.id).toBe('sub_9');
    const [, options] = fetchMock.mock.calls[0];
    const body = JSON.parse(options.body);
    expect(body.customer).toBe('cus_123');
    expect(body.value).toBe(97);
    expect(body.billingType).toBe('UNDEFINED');
  });
});
