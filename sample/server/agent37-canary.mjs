const RESPONSE_HEADERS = [
  'content-type', 'cache-control', 'x-cache', 'vary',
  'access-control-allow-origin', 'access-control-allow-methods', 'access-control-allow-headers',
];
const CANARY_TIMEOUT_MS = 8_000;

export async function tryAgent37Caption(request, env) {
  if (!env.AGENT37_API_KEY || !(Date.now() < Date.parse(env.AGENT37_CANARY_UNTIL))) return null;
  const incoming = new URL(request.url);
  const { pathname, searchParams } = incoming;
  if (pathname !== '/api/subtitles' && pathname !== '/api/videoDetails') return null;
  const videoID = searchParams.get('videoID');
  if (!videoID || !URL.canParse(env.AGENT37_CANARY_ORIGIN)) return null;
  const origin = new URL(env.AGENT37_CANARY_ORIGIN);
  if (origin.protocol !== 'https:' || origin.origin !== env.AGENT37_CANARY_ORIGIN ||
      !/^[a-z0-9-]+\.agent37\.app$/.test(origin.hostname)) return null;

  const url = new URL(pathname, origin);
  url.searchParams.set('videoID', videoID);
  if (searchParams.has('lang')) url.searchParams.set('lang', searchParams.get('lang'));
  const headers = new Headers({ 'X-Agent37-Key': env.AGENT37_API_KEY });
  const callerOrigin = request.headers.get('origin');
  if (callerOrigin) headers.set('Origin', callerOrigin);

  const started = performance.now();
  let status;
  let cache;
  let result = 'upstream_error';
  try {
    const response = await fetch(url, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(CANARY_TIMEOUT_MS),
    });
    status = response.status;
    const cacheHeader = response.headers.get('x-cache');
    if (cacheHeader === 'HIT' || cacheHeader === 'MISS') cache = cacheHeader;
    if (status !== 200 && status !== 403 && status !== 404) {
      await response.body?.cancel();
      return null;
    }
    const body = await response.text();
    const payload = JSON.parse(body);
    if (status === 200) {
      const captions = pathname === '/api/subtitles' ? payload?.subtitles : payload?.videoDetails?.subtitles;
      if (!Array.isArray(captions) || captions.length === 0) {
        result = 'empty_captions';
        return null;
      }
      result = 'success';
    } else {
      // A gateway may also return 403 or 404. Only trust our API's terminal errors.
      const expectedCode = status === 403 ? 'video_access_restricted' : 'video_unavailable';
      if (payload?.code !== expectedCode) return null;
      result = 'video_access';
    }
    const responseHeaders = new Headers();
    for (const name of RESPONSE_HEADERS) {
      const value = response.headers.get(name);
      if (value !== null) responseHeaders.set(name, value);
    }
    if (result === 'video_access') responseHeaders.set('Cache-Control', 'no-store');
    return new Response(body, { status, headers: responseHeaders });
  } catch (error) {
    if (error instanceof SyntaxError) result = 'invalid_response';
    else if (error?.name === 'TimeoutError' || error?.name === 'AbortError') result = 'timeout';
    return null;
  } finally {
    console.log({
      event: 'captions_agent37_canary', pathname, status, cache, result,
      latencyMs: Math.round(performance.now() - started),
    });
  }
}
