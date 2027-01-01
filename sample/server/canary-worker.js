import { Container, getContainer } from '@cloudflare/containers';
import { env as workerEnv } from 'cloudflare:workers';
import { Hono } from 'hono';
import { CAPTION_IDLE_MINUTES, CAPTION_PORT, captionContainerEnv } from './container-settings.mjs';
import { requireApiToken } from './worker.js';

export { NativeCaptionApiContainer } from './native-caption-container.js';

export class CaptionApiContainer extends Container {
  defaultPort = CAPTION_PORT;
  sleepAfter = `${CAPTION_IDLE_MINUTES}m`;
  enableInternet = true;
  envVars = captionContainerEnv(workerEnv);
}

const app = new Hono();

async function forward(c) {
  const arm = c.req.param('arm');
  let container;
  if (arm === 'control') {
    container = getContainer(c.env.CAPTION_CONTROL, 'canary');
  } else if (arm === 'native') {
    container = c.env.CAPTION_NATIVE.getByName('canary');
  } else {
    return c.notFound();
  }

  const url = new URL(c.req.url);
  url.pathname = url.pathname.slice(arm.length + 1);
  const request = new Request(url, c.req.raw);
  request.headers.delete('authorization');
  request.headers.delete('host');

  try {
    const upstream = await container.fetch(request);
    const response = new Response(upstream.body, upstream);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) {
    console.error('Captions canary container request failed', arm, error);
    return c.json({ code: 'canary_container_unavailable' }, 502, { 'Cache-Control': 'no-store' });
  }
}

app.get('/:arm/health', requireApiToken, forward);
app.get('/:arm/api/subtitles', requireApiToken, forward);
app.get('/:arm/api/videoDetails', requireApiToken, forward);

export default app;
