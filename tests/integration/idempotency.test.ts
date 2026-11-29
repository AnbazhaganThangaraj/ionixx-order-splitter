import request from 'supertest';
import type { Order } from '../../src/types/order.types';
import { InMemoryOrderRepository } from '../../src/repositories/in-memory-order.repository';
import { briefExampleRequest } from '../fixtures/orders';
import { buildTestApp } from '../helpers/test-app';

const ORDERS = '/api/v1/orders';

describe('Idempotency-Key', () => {
  it('replays the original response for a retried request instead of creating a new order', async () => {
    const { app } = buildTestApp();

    const first = await request(app)
      .post(ORDERS)
      .set('Idempotency-Key', 'order-123')
      .send(briefExampleRequest);
    const retry = await request(app)
      .post(ORDERS)
      .set('Idempotency-Key', 'order-123')
      .send(briefExampleRequest);

    expect(first.status).toBe(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.headers.location).toBe(first.headers.location);
    expect(retry.body).toEqual(first.body);

    const history = await request(app).get(ORDERS);
    expect(history.body.pagination.total).toBe(1);
  });

  it('treats a body with the same content in a different key order as the same request', async () => {
    const { app } = buildTestApp();
    const reordered = {
      portfolio: briefExampleRequest.portfolio,
      currency: 'USD',
      totalAmount: '100',
      orderType: 'BUY',
    };

    await request(app).post(ORDERS).set('Idempotency-Key', 'k').send(briefExampleRequest);
    const retry = await request(app).post(ORDERS).set('Idempotency-Key', 'k').send(reordered);
    expect(retry.headers['idempotent-replayed']).toBe('true');
  });

  it('treats the same amount written differently ("100", "100.00", 100) as the same request', async () => {
    const { app } = buildTestApp();
    const send = (totalAmount: string | number) =>
      request(app)
        .post(ORDERS)
        .set('Idempotency-Key', 'k')
        .send({ ...briefExampleRequest, totalAmount });

    const first = await send('100');
    const asDecimal = await send('100.00');
    const asNumber = await send(100);

    expect(asDecimal.headers['idempotent-replayed']).toBe('true');
    expect(asNumber.headers['idempotent-replayed']).toBe('true');
    expect(asNumber.body.orderId).toBe(first.body.orderId);
  });

  it('rejects reusing a key with a different body (422)', async () => {
    const { app } = buildTestApp();
    await request(app).post(ORDERS).set('Idempotency-Key', 'k').send(briefExampleRequest);

    const response = await request(app)
      .post(ORDERS)
      .set('Idempotency-Key', 'k')
      .send({ ...briefExampleRequest, totalAmount: '200' });

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('returns 409 while the first request with the key is still running', async () => {
    let releaseSave: () => void = () => undefined;
    let signalSaveStarted: () => void = () => undefined;
    const saveStarted = new Promise<void>((resolve) => {
      signalSaveStarted = resolve;
    });
    const repository = new InMemoryOrderRepository();
    const slowRepository = {
      findById: repository.findById.bind(repository),
      list: repository.list.bind(repository),
      save: (order: Order) =>
        new Promise<void>((resolve) => {
          releaseSave = () => {
            void repository.save(order).then(resolve);
          };
          signalSaveStarted();
        }),
    };
    const { app } = buildTestApp({}, { repository: slowRepository });

    const firstPending = request(app)
      .post(ORDERS)
      .set('Idempotency-Key', 'slow')
      .send(briefExampleRequest)
      .then((r) => r);
    // Wait until the first request is provably in flight (inside save), not a fixed delay.
    await saveStarted;

    const concurrent = await request(app)
      .post(ORDERS)
      .set('Idempotency-Key', 'slow')
      .send(briefExampleRequest);
    expect(concurrent.status).toBe(409);
    expect(concurrent.body.error.code).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');

    releaseSave();
    expect((await firstPending).status).toBe(201);
  });

  it('does not store failed requests, so the key can be reused after fixing the body', async () => {
    const { app } = buildTestApp();
    const invalid = await request(app)
      .post(ORDERS)
      .set('Idempotency-Key', 'k')
      .send({ ...briefExampleRequest, totalAmount: '-1' });
    const fixed = await request(app)
      .post(ORDERS)
      .set('Idempotency-Key', 'k')
      .send(briefExampleRequest);

    expect(invalid.status).toBe(400);
    expect(fixed.status).toBe(201);
    expect(fixed.headers['idempotent-replayed']).toBeUndefined();
  });

  it('scopes keys per partner', async () => {
    const keyA = 'key-for-partner-a-0123456789abcdef';
    const keyB = 'key-for-partner-b-0123456789abcdef';
    const { app } = buildTestApp({ API_KEYS: `a:${keyA},b:${keyB}` });

    const fromA = await request(app)
      .post(ORDERS)
      .set('X-API-Key', keyA)
      .set('Idempotency-Key', 'shared')
      .send(briefExampleRequest);
    const fromB = await request(app)
      .post(ORDERS)
      .set('X-API-Key', keyB)
      .set('Idempotency-Key', 'shared')
      .send({ ...briefExampleRequest, totalAmount: '500' });

    expect(fromB.status).toBe(201);
    expect(fromB.body.orderId).not.toBe(fromA.body.orderId);
  });

  it('creates separate orders when no key is sent', async () => {
    const { app } = buildTestApp();
    await request(app).post(ORDERS).send(briefExampleRequest);
    await request(app).post(ORDERS).send(briefExampleRequest);
    expect((await request(app).get(ORDERS)).body.pagination.total).toBe(2);
  });

  it('logs (and survives) a failing idempotency store after the response is sent', async () => {
    const failingStore = {
      begin: () => Promise.resolve({ kind: 'started' as const }),
      complete: () => Promise.reject(new Error('store unavailable')),
      release: () => Promise.reject(new Error('store unavailable')),
    };
    const { app, logs } = buildTestApp({}, { idempotencyStore: failingStore });

    const response = await request(app)
      .post(ORDERS)
      .set('Idempotency-Key', 'k-fail')
      .send(briefExampleRequest);
    await new Promise((resolve) => setImmediate(resolve));

    expect(response.status).toBe(201);
    expect(logs.find((l) => l.msg === 'Idempotency store update failed')).toMatchObject({
      idempotencyKey: 'k-fail',
      partnerId: 'anonymous',
    });
  });

  it('rejects a malformed key', async () => {
    const { app } = buildTestApp();
    const response = await request(app)
      .post(ORDERS)
      .set('Idempotency-Key', 'has spaces and /slashes')
      .send(briefExampleRequest);

    expect(response.status).toBe(400);
    expect(response.body.error.details[0].path).toBe('headers.idempotency-key');
  });
});
