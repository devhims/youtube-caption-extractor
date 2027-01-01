export const CAPTION_PORT = 8080;
export const CAPTION_IDLE_MINUTES = 30;

export function captionContainerEnv(env) {
  return {
    NODE_ENV: 'production',
    OUTBOUND_PROXY_URL: env.OUTBOUND_PROXY_URL || '',
    CACHE_TTL_SECONDS: env.CACHE_TTL_SECONDS || '21600',
    EXTRACTION_ATTEMPTS: env.EXTRACTION_ATTEMPTS || '4',
    EXTRACTION_RETRY_BASE_DELAY_MS: env.EXTRACTION_RETRY_BASE_DELAY_MS || '300',
    ALLOWED_ORIGINS: env.ALLOWED_ORIGINS || '*',
  };
}
