const { CAPTION_CANARY_BASE_URL, CAPTION_CANARY_TOKEN, CAPTION_CANARY_PHASE = 'smoke' } = process.env;
if (!CAPTION_CANARY_BASE_URL || !CAPTION_CANARY_TOKEN) {
  throw new Error('Set CAPTION_CANARY_BASE_URL and CAPTION_CANARY_TOKEN');
}

const base = new URL(CAPTION_CANARY_BASE_URL);
if (base.protocol !== 'https:' && !(base.protocol === 'http:' && base.hostname === 'localhost')) {
  throw new Error('Use an HTTPS canary URL or http://localhost for local testing');
}

const videoIds = process.argv.slice(2);
if (videoIds.some(videoId => !/^[A-Za-z0-9_-]{11}$/.test(videoId))) {
  throw new Error('Pass YouTube video IDs as arguments, or no arguments for a health check');
}

const arms = ['control', 'native'];
const samples = { control: [], native: [] };

for (const videoId of videoIds.length ? videoIds : [null]) {
  const pair = await Promise.all(arms.map(arm => probe(arm, videoId)));
  for (const result of pair) {
    samples[result.arm].push(result);
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  }
}

for (const arm of arms) {
  const results = samples[arm];
  const durations = results.filter(result => result.ok).map(result => result.latencyMs).sort((a, b) => a - b);
  const percentile = fraction => durations[Math.ceil(fraction * durations.length) - 1] ?? null;
  console.log(JSON.stringify({
    arm, phase: CAPTION_CANARY_PHASE, samples: results.length, successes: durations.length,
    p50Ms: percentile(0.5), p95Ms: percentile(0.95),
  }));
}

async function probe(arm, videoId) {
  const url = new URL(videoId ? `/${arm}/api/videoDetails` : `/${arm}/health`, base);
  if (videoId) url.search = new URLSearchParams({ videoID: videoId, lang: 'en' });
  const sample = { phase: CAPTION_CANARY_PHASE, arm, videoId, startedAt: new Date().toISOString() };
  const start = performance.now();

  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${CAPTION_CANARY_TOKEN}` },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(90_000),
    });
    const payload = await response.json().catch(() => null);
    const valid = videoId ? payload?.videoDetails?.subtitles?.length > 0 : payload?.status === 'ok';
    return {
      ...sample, latencyMs: Math.round(performance.now() - start), status: response.status,
      ok: response.ok && valid, cache: response.headers.get('x-cache'), code: payload?.code,
    };
  } catch (error) {
    return { ...sample, latencyMs: Math.round(performance.now() - start), ok: false, code: error.name };
  }
}
