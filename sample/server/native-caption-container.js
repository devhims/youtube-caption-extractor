import { DurableObject } from 'cloudflare:workers';
import { CAPTION_IDLE_MINUTES, CAPTION_PORT, captionContainerEnv } from './container-settings.mjs';

const IDLE_TIMEOUT_MS = CAPTION_IDLE_MINUTES * 60_000;
const READINESS_TIMEOUT_MS = 20_000;

export class NativeCaptionApiContainer extends DurableObject {
  #ready = false;
  #starting;
  #inactivityConfigured = false;

  constructor(ctx, env) {
    super(ctx, env);

    if (ctx.container?.running) {
      void ctx.blockConcurrencyWhile(() => this.#configureInactivity(ctx.container));
    }
  }

  async fetch(request) {
    const container = this.ctx.container;
    if (!container) throw new Error('Native captions container is not bound');

    if (!container.running || !this.#ready) {
      this.#starting ??= this.#startAndWait(container).finally(() => {
        this.#starting = undefined;
      });
      await this.#starting;
    }

    const url = new URL(request.url);
    url.protocol = 'http:';
    url.host = 'container';
    const forwarded = new Request(url, request);
    forwarded.headers.delete('host');

    try {
      return await container.getTcpPort(CAPTION_PORT).fetch(forwarded);
    } catch (error) {
      this.#ready = false;
      throw error;
    }
  }

  async #startAndWait(container) {
    this.#ready = false;
    if (!container.running) {
      this.#inactivityConfigured = false;
      container.start({ enableInternet: true, env: captionContainerEnv(this.env) });
    }
    if (!this.#inactivityConfigured) await this.#configureInactivity(container);

    const port = container.getTcpPort(CAPTION_PORT);
    const deadline = Date.now() + READINESS_TIMEOUT_MS;
    let lastError;
    while (Date.now() < deadline) {
      try {
        const signal = AbortSignal.timeout(Math.min(1000, Math.max(1, deadline - Date.now())));
        const response = await port.fetch('http://container/health', { signal });
        await response.body?.cancel();
        if (response.ok) {
          this.#ready = true;
          return;
        }
        lastError = new Error(`Container health check returned ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      const remaining = deadline - Date.now();
      if (remaining > 0) await scheduler.wait(Math.min(300, remaining));
    }
    throw new Error('Captions container did not become ready', { cause: lastError });
  }

  async #configureInactivity(container) {
    // The object can sleep while the platform keeps the container warm.
    await container.setInactivityTimeout(IDLE_TIMEOUT_MS);
    this.#inactivityConfigured = true;
  }
}
