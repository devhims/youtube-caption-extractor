import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { containerSlotOrderForUrl } from './worker-routing.mjs';

const cloudflareStub = `data:text/javascript,${encodeURIComponent(`
  export const env = {};
  export class DurableObject {
    constructor(ctx, env) { this.ctx = ctx; this.env = env; }
  }
`)}`;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return { url: cloudflareStub, shortCircuit: true };
    if (context.parentURL?.includes('/@cloudflare/containers/dist/') && specifier.startsWith('.') && !specifier.endsWith('.js')) {
      return nextResolve(`${specifier}.js`, context);
    }
    return nextResolve(specifier, context);
  },
});
const { default: canary, NativeCaptionApiContainer } = await import('./canary-worker.js');
const { default: production, CaptionApiContainer } = await import('./worker.js');
hooks.deregister();

test('canary requires auth and sends each arm to its own fixed container', async () => {
  const contacts = [];
  const stub = (arm, name) => ({
    async fetch(request) {
      contacts.push({ arm, name, url: new URL(request.url), auth: request.headers.get('authorization') });
      return Response.json({ status: 'ok' }, { headers: { 'Cache-Control': 'public, max-age=60' } });
    },
  });
  const env = {
    CAPTION_API_TOKEN: 'test',
    CAPTION_CONTROL: { idFromName: name => name, get: name => stub('control', name) },
    CAPTION_NATIVE: { getByName: name => stub('native', name) },
  };
  const headers = { Authorization: 'Bearer test' };
  assert.equal((await canary.request('/native/health', {}, env)).status, 401);
  assert.equal((await canary.request('/production/health', { headers }, env)).status, 404);
  assert.equal((await canary.request('/native/api/unknown', { headers }, env)).status, 404);
  assert.equal(contacts.length, 0);

  for (const arm of ['native', 'control']) {
    const response = await canary.request(`/${arm}/api/videoDetails?videoID=example`, { headers }, env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
  assert.deepEqual(contacts.map(contact => [contact.arm, contact.name]), [
    ['native', 'canary'], ['control', 'canary'],
  ]);
  for (const contact of contacts) {
    assert.equal(contact.url.pathname, '/api/videoDetails');
    assert.equal(contact.url.searchParams.get('videoID'), 'example');
    assert.equal(contact.auth, null);
  }
});

test('native container shares startup, forwards once ready and restores the 30-minute timeout', async () => {
  const starts = [];
  const timeouts = [];
  const forwarded = [];
  let probes = 0;
  const container = {
    running: false,
    start(options) { starts.push(options); this.running = true; },
    async setInactivityTimeout(ms) { timeouts.push(ms); },
    getTcpPort(port) {
      assert.equal(port, 8080);
      return { async fetch(request) {
        if (typeof request === 'string') {
          assert.equal(request, 'http://container/health');
          probes += 1;
        } else {
          forwarded.push(request.url);
        }
        return Response.json({ status: 'ok' });
      } };
    },
  };
  let initialization;
  const ctx = {
    container,
    blockConcurrencyWhile(callback) {
      initialization = callback();
      return initialization;
    },
  };
  const env = { CACHE_TTL_SECONDS: '3600' };
  const object = new NativeCaptionApiContainer(ctx, env);
  const request = () => new Request('https://example.com/api/subtitles?lang=en');
  await Promise.all([object.fetch(request()), object.fetch(request())]);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].enableInternet, true);
  assert.equal(starts[0].env.CACHE_TTL_SECONDS, '3600');
  assert.equal(probes, 1);
  assert.deepEqual(forwarded, ['http://container/api/subtitles?lang=en', 'http://container/api/subtitles?lang=en']);
  assert.deepEqual(timeouts, [1_800_000]);

  const rehydrated = new NativeCaptionApiContainer(ctx, env);
  await initialization;
  await rehydrated.fetch(request());
  assert.deepEqual(timeouts, [1_800_000, 1_800_000]);
  assert.equal(starts.length, 1);

  container.running = false;
  await rehydrated.fetch(request());
  assert.equal(starts.length, 2);
  assert.deepEqual(timeouts, [1_800_000, 1_800_000, 1_800_000]);
});

test('production uses native inactivity under the existing class and slot names', async () => {
  const calls = [];
  const env = {
    CAPTION_API_TOKEN: 'test',
    API_INSTANCE_COUNT: '2',
    CONTAINER_VERSION: 'server-v2',
    CAPTION_API: {
      getByName(name) {
        calls.push(name);
        return { fetch: () => Response.json({}, { status: calls.length === 1 ? 503 : 200 }) };
      },
    },
  };
  const url = 'https://example.com/api/videoDetails?videoID=55pTFVoclvE&lang=en';
  const response = await production.request(url, { headers: { Authorization: 'Bearer test' } }, env);
  assert.equal(response.status, 200);
  assert.deepEqual(calls, containerSlotOrderForUrl(url, 2).map(slot => `server-v2-${slot}`));

  // The old SDK may have left one scheduled alarm in the existing namespace.
  const object = new CaptionApiContainer({}, {});
  assert.ok(object instanceof NativeCaptionApiContainer);
  await object.alarm();
});

test('Agent37 canary keeps auth at the Worker and forwards only captions inputs', async (t) => {
  const outbound = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.href, 'https://pilot.agent37.app/api/subtitles?videoID=example&lang=en');
    assert.equal(init.headers.get('X-Agent37-Key'), 'pilot-key');
    assert.equal(init.headers.has('Authorization'), false);
    assert.equal(init.redirect, 'manual');
    return Response.json({ subtitles: [{}] }, { headers: { 'X-Cache': 'MISS' } });
  });
  t.mock.method(console, 'log', () => {});
  const env = {
    CAPTION_API_TOKEN: 'test',
    AGENT37_API_KEY: 'pilot-key',
    AGENT37_CANARY_ORIGIN: 'https://pilot.agent37.app',
    AGENT37_CANARY_UNTIL: new Date(Date.now() + 60000).toISOString(),
  };
  const url = '/api/subtitles?videoID=example&lang=en&extra=private';
  assert.equal((await production.request(url, {}, env)).status, 401);
  const response = await production.request(url, { headers: { Authorization: 'Bearer test' } }, env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Cache'), 'MISS');
  assert.deepEqual(await response.json(), { subtitles: [{}] });
  assert.equal(outbound.mock.callCount(), 1);
});

test('Agent37 canary falls back on an upstream error and stops forwarding at expiry', async (t) => {
  const outbound = t.mock.method(globalThis, 'fetch', async () => new Response('busy', { status: 503 }));
  const log = t.mock.method(console, 'log', () => {});
  const backend = t.mock.fn(() => Response.json({ subtitles: [{ text: 'fallback' }] }));
  const env = {
    CAPTION_API_TOKEN: 'test',
    AGENT37_API_KEY: 'pilot-key',
    AGENT37_CANARY_ORIGIN: 'https://pilot.agent37.app',
    AGENT37_CANARY_UNTIL: new Date(Date.now() + 60000).toISOString(),
    CAPTION_API: { getByName: () => ({ fetch: backend }) },
  };
  const url = '/api/subtitles?videoID=example';
  const headers = { Authorization: 'Bearer test' };
  const response = await production.request(url, { headers }, env);
  assert.deepEqual(await response.json(), { subtitles: [{ text: 'fallback' }] });
  assert.equal(log.mock.calls[0].arguments[0].status, 503);
  assert.equal((await production.request(url, { headers }, { ...env, AGENT37_CANARY_UNTIL: '2000-01-01' })).status, 200);
  assert.equal(backend.mock.callCount(), 2);
  assert.equal(outbound.mock.callCount(), 1);
});

for (const { status, code } of [
  { status: 403, code: 'video_access_restricted' },
  { status: 404, code: 'video_unavailable' },
]) {
  test(`captions Worker forwards ${code} from either backend without retrying`, async (t) => {
    const terminalResponse = () => Response.json({ code }, { status });
    const outbound = t.mock.method(globalThis, 'fetch', async () => terminalResponse());
    const cloudflare = t.mock.fn(terminalResponse);
    const log = t.mock.method(console, 'log', () => {});
    const baseline = {
      CAPTION_API_TOKEN: 'test',
      API_INSTANCE_COUNT: '2',
      CAPTION_API: { getByName: () => ({ fetch: cloudflare }) },
    };
    const canaryEnv = {
      ...baseline,
      AGENT37_API_KEY: 'pilot-key',
      AGENT37_CANARY_ORIGIN: 'https://pilot.agent37.app',
      AGENT37_CANARY_UNTIL: new Date(Date.now() + 60000).toISOString(),
    };
    const url = '/api/subtitles?videoID=example';
    const options = { headers: { Authorization: 'Bearer test' } };
    const direct = await production.request(url, options, baseline);
    assert.equal(direct.status, status);
    const routed = await production.request(url, options, canaryEnv);
    assert.equal(routed.status, status);
    assert.deepEqual(await routed.json(), { code });
    assert.equal(routed.headers.get('cache-control'), 'no-store');
    assert.equal(log.mock.calls[0].arguments[0].result, 'video_access');
    assert.equal(outbound.mock.callCount(), 1);
    assert.equal(cloudflare.mock.callCount(), 1);
  });
}

test('an Agent37 gateway 403 still uses the Cloudflare fallback', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 'forbidden' }, { status: 403 }));
  t.mock.method(console, 'log', () => {});
  const baseline = t.mock.fn(() => Response.json({ subtitles: [{}] }));
  const env = {
    CAPTION_API_TOKEN: 'test',
    AGENT37_API_KEY: 'pilot-key',
    AGENT37_CANARY_ORIGIN: 'https://pilot.agent37.app',
    AGENT37_CANARY_UNTIL: new Date(Date.now() + 60000).toISOString(),
    CAPTION_API: { getByName: () => ({ fetch: baseline }) },
  };
  const response = await production.request('/api/subtitles?videoID=example', {
    headers: { Authorization: 'Bearer test' },
  }, env);
  assert.equal(response.status, 200);
  assert.equal(baseline.mock.callCount(), 1);
});
