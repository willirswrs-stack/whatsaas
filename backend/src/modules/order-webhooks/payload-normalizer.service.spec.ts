import { PayloadNormalizerService } from './payload-normalizer.service';
import { WebhookProvider } from './entities/webhook-integration.entity';

/**
 * P1-10: order-webhooks nao tinha testes. O normalizer e a peca que traduz
 * o payload de cada loja (Shopify, WooCommerce...) pro formato interno —
 * erro aqui vira mensagem de rastreio errada pro cliente final.
 */
describe('PayloadNormalizerService (order-webhooks)', () => {
  const service = new PayloadNormalizerService();

  it('normaliza um pedido Shopify completo', () => {
    const result = service.normalize(WebhookProvider.SHOPIFY, {
      id: 555,
      order_number: 1001,
      financial_status: 'paid',
      customer: {
        first_name: 'Maria',
        last_name: 'Silva',
        email: 'maria@example.com',
        phone: '11987654321',
      },
      total_price: '199.90',
      currency: 'BRL',
      line_items: [{ id: 1 }, { id: 2 }],
      fulfillments: [
        {
          tracking_number: 'BR123456789',
          tracking_url: 'https://rastreio.example.com/BR123456789',
          tracking_company: 'Correios',
        },
      ],
      created_at: '2026-12-01T10:00:00Z',
    });

    expect(result.orderId).toBe('555');
    expect(result.orderNumber).toBe('1001');
    expect(result.orderStatus).toBe('paid');
    expect(result.customerName).toBe('Maria Silva');
    expect(result.customerEmail).toBe('maria@example.com');
    expect(result.phoneE164).toBe('+5511987654321');
    expect(result.trackingCode).toBe('BR123456789');
    expect(result.trackingUrl).toContain('BR123456789');
    expect(result.itemsCount).toBe(2);
    expect(result.totalAmount).toBe(199.9);
    expect(result.currency).toBe('BRL');
  });

  it('normaliza um pedido WooCommerce a partir do billing', () => {
    const result = service.normalize(WebhookProvider.WOOCOMMERCE, {
      id: 77,
      number: '77',
      status: 'processing',
      billing: {
        first_name: 'João',
        last_name: 'Souza',
        email: 'joao@example.com',
        phone: '(11) 91234-5678',
      },
      total: '59.90',
      currency: 'BRL',
      line_items: [{ id: 1 }],
      date_created: '2026-12-02T09:00:00Z',
    });

    expect(result.orderId).toBe('77');
    expect(result.orderStatus).toBe('processing');
    expect(result.customerName).toBe('João Souza');
    expect(result.phoneE164).toBe('+5511912345678');
    expect(result.totalAmount).toBe(59.9);
  });

  it('payload vazio nao quebra: devolve estrutura com defaults', () => {
    const result = service.normalize(WebhookProvider.SHOPIFY, {});
    expect(result.orderId).toBe('');
    expect(result.totalAmount).toBe(0);
    expect(result.phoneE164).toBe('');
    expect(result.occurredAt).toBeInstanceOf(Date);
  });

  it('formatPhoneE164 prefixa +55 em numero nacional e preserva internacional', () => {
    expect(service.formatPhoneE164('11987654321')).toBe('+5511987654321');
    expect(service.formatPhoneE164('+5511987654321')).toBe('+5511987654321');
    expect(service.formatPhoneE164('')).toBe('');
  });
});
