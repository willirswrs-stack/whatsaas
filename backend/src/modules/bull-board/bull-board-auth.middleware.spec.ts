import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { BullBoardAuthMiddleware } from './bull-board-auth.middleware';

/**
 * P0-4 — o Bull Board (/api/v1/queues) nao pode ser acessivel sem
 * autenticacao. Acesso valido: JWT de super_admin OU Basic Auth das
 * variaveis BULL_BOARD_USERNAME/BULL_BOARD_PASSWORD.
 */
describe('P0-4: BullBoardAuthMiddleware', () => {
  const JWT_SECRET = 'test-jwt-secret';
  const jwtService = new JwtService({ secret: JWT_SECRET });

  const makeMiddleware = (env: Record<string, string | undefined>) => {
    const config = {
      get: jest.fn((key: string) => env[key]),
    } as unknown as ConfigService;
    return new BullBoardAuthMiddleware(jwtService, config);
  };

  const makeReqRes = (headers: Record<string, string> = {}) => {
    const req: any = { headers, method: 'GET', url: '/queues', originalUrl: '/api/v1/queues' };
    const res: any = {
      setHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    const next = jest.fn();
    return { req, res, next };
  };

  const basic = (u: string, p: string) =>
    'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');

  it('rejects requests without any credentials (401, next not called)', () => {
    const mw = makeMiddleware({});
    const { req, res, next } = makeReqRes();
    mw.use(req, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('accepts Basic Auth matching BULL_BOARD_USERNAME/BULL_BOARD_PASSWORD', () => {
    const mw = makeMiddleware({
      BULL_BOARD_USERNAME: 'board-admin',
      BULL_BOARD_PASSWORD: 'board-secret-123',
    });
    const { req, res, next } = makeReqRes({
      authorization: basic('board-admin', 'board-secret-123'),
    });
    mw.use(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('rejects Basic Auth with the wrong password', () => {
    const mw = makeMiddleware({
      BULL_BOARD_USERNAME: 'board-admin',
      BULL_BOARD_PASSWORD: 'board-secret-123',
    });
    const { req, res, next } = makeReqRes({
      authorization: basic('board-admin', 'wrong-password'),
    });
    mw.use(req, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects Basic Auth when the board credentials are not configured', () => {
    const mw = makeMiddleware({});
    const { req, res, next } = makeReqRes({
      authorization: basic('board-admin', 'board-secret-123'),
    });
    mw.use(req, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('accepts a Bearer JWT with role super_admin', () => {
    const mw = makeMiddleware({});
    const token = jwtService.sign({ sub: 'u1', role: 'super_admin' });
    const { req, res, next } = makeReqRes({
      authorization: `Bearer ${token}`,
    });
    mw.use(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it('rejects a Bearer JWT without the super_admin role', () => {
    const mw = makeMiddleware({});
    const token = jwtService.sign({ sub: 'u2', role: 'owner' });
    const { req, res, next } = makeReqRes({
      authorization: `Bearer ${token}`,
    });
    mw.use(req, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects a garbage Bearer token', () => {
    const mw = makeMiddleware({});
    const { req, res, next } = makeReqRes({
      authorization: 'Bearer not-a-real-token',
    });
    mw.use(req, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });
});
