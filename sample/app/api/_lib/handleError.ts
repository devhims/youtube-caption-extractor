import { NextResponse } from 'next/server';
import { getVideoAccessError, isYouTubeBotChallenge } from '../../../server/video-access.cjs';

/**
 * Maps explicit access restrictions and unavailable videos to permanent errors
 * before handling bot challenges as transient 503 responses. Both can arrive inside
 * the library's generic "Video not playable on any client" error.
 */
export function handleApiError(error: unknown): NextResponse {
  const accessError = getVideoAccessError(error);
  if (accessError) {
    return NextResponse.json(accessError.body, {
      status: accessError.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const message = error instanceof Error ? error.message : String(error);

  if (isYouTubeBotChallenge(message)) {
    return NextResponse.json(
      {
        code: 'youtube_blocked_datacenter_ip',
        message:
          'YouTube is blocking this server egress. Cloud/container hosts often use shared datacenter IP ranges that YouTube gates with a bot challenge. If this persists on Cloudflare Containers, route outbound YouTube requests through the library `fetch` option using a trusted proxy.',
        debug: message,
      },
      { status: 503 }
    );
  }

  if (/LOGIN_REQUIRED|no longer supported|Video not playable on any client/i.test(message)) {
    return NextResponse.json({ code: 'caption_extraction_failed', message }, { status: 503 });
  }

  return NextResponse.json(
    { code: 'unknown_error', message },
    { status: 500 }
  );
}
