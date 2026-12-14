/* global __ENV, __VU, __ITER */
import http from 'k6/http';
import { check, sleep } from 'k6';
import crypto from 'k6/crypto';

/**
 * HisabAI Load Test (SPEC 10)
 *
 * Targets:
 *  - 50 concurrent VUs hitting POST /api/webhooks/whatsapp (verifying dedup + fast 200 ACK)
 *  - Ledger write throughput (when BEARER_TOKEN, BUSINESS_ID, CUSTOMER_ID are supplied)
 *
 * Usage:
 *   BASE_URL=http://localhost:3001 WHATSAPP_APP_SECRET=hisabai-dev-app-secret k6 run loadtests/webhook-and-ledger.js
 */
export const options = {
  scenarios: {
    webhook_burst: {
      executor: 'constant-vus',
      vus: 50,
      duration: '20s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3001';
const APP_SECRET = __ENV.WHATSAPP_APP_SECRET || 'hisabai-dev-app-secret';
const BEARER_TOKEN = __ENV.BEARER_TOKEN || '';
const BUSINESS_ID = __ENV.BUSINESS_ID || '';
const CUSTOMER_ID = __ENV.CUSTOMER_ID || '';

export default function () {
  // Use shared message IDs across iterations to exercise webhook idempotency under 50x concurrency
  const msgId = `wamid.k6.${__VU}.${__ITER % 5}`;
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-loadtest',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              messages: [
                {
                  from: '919800009999',
                  id: msgId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: 'menu' },
                },
              ],
            },
          },
        ],
      },
    ],
  });

  const sig = `sha256=${crypto.hmac('sha256', APP_SECRET, payload, 'hex')}`;
  const webhookRes = http.post(`${BASE_URL}/api/webhooks/whatsapp`, payload, {
    headers: {
      'Content-Type': 'application/json',
      'x-hub-signature-256': sig,
    },
  });

  check(webhookRes, {
    'webhook returns 200': (r) => r.status === 200,
  });

  if (BEARER_TOKEN && BUSINESS_ID && CUSTOMER_ID) {
    const txBody = JSON.stringify({
      customer_id: CUSTOMER_ID,
      transaction_type: 'CREDIT',
      amount: '10.00',
      description: 'k6 load test entry',
      idempotency_key: `k6-tx-${__VU}-${__ITER}`,
    });

    const txRes = http.post(`${BASE_URL}/api/transactions`, txBody, {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${BEARER_TOKEN}`,
        'X-Business-Id': BUSINESS_ID,
      },
    });

    check(txRes, {
      'ledger write returns 200 or 201': (r) => r.status === 200 || r.status === 201,
    });
  }

  sleep(0.1);
}
