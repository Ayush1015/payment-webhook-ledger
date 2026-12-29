import { beforeEach, afterEach, it, expect } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Database } from '../src/db.js';
import { database } from './helpers.js';
import { createApp } from '../src/app.js';
import { signature } from '../src/signature.js';

let db: Database; let server: Server; let url: string;
const secret = 'local-test-secret-longer-than-24';
const admin = 'local-test-admin-longer-than-24';
const now = 1790750000;
const event = {
  event_id: 'evt_race',
  payment_id: 'pay_race',
  amount_minor: 149900,
  currency: 'INR',
  status: 'captured',
  occurred_at: '2026-09-01T00:00:00Z',
};

beforeEach(async () => {
  db = await database();
  server = createApp(db, { webhookSecret: secret, adminKey: admin, graceSeconds: 0, clock: () => now * 1000 }).listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.on('listening', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 30000);

afterEach(async () => {
  await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
  await db.close();
});

function send(key = 'key_race') {
  const body = JSON.stringify(event);
  return fetch(`${url}/webhooks/payments`, {
    method: 'POST',
    body,
    headers: {
      'content-type': 'application/json',
      'idempotency-key': key,
      'x-webhook-signature': `t=${now},v1=${signature(Buffer.from(body), secret, now)}`,
    },
  });
}

it('stores one row when 32 identical deliveries arrive at the same moment', async () => {
  const responses = await Promise.all(Array.from({ length: 32 }, () => send()));

  const statuses = responses.map((r) => r.status).sort();
  const created = statuses.filter((s) => s === 201).length;
  const duplicates = statuses.filter((s) => s === 200).length;

  expect(created).toBe(1);
  expect(duplicates).toBe(31);
  expect(statuses.filter((s) => s !== 201 && s !== 200)).toEqual([]);

  const events = await db.query('SELECT * FROM webhook_events');
  expect(events.rows).toHaveLength(1);

  const stored = (await db.query('SELECT payment_id, amount_minor FROM webhook_events')).rows[0] as { payment_id: string; amount_minor: string };
  expect(stored.payment_id).toBe('pay_race');
  expect(Number(stored.amount_minor)).toBe(149900);
});

it('replays the same 32 deliveries a second time without adding rows', async () => {
  await Promise.all(Array.from({ length: 32 }, () => send()));
  const second = await Promise.all(Array.from({ length: 32 }, () => send()));

  expect(second.every((r) => r.status === 200)).toBe(true);
  expect((await db.query('SELECT * FROM webhook_events')).rows).toHaveLength(1);
});
