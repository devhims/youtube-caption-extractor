const RESTRICTIONS = [
  {
    pattern: /\bmembers[-\s]+only\b|available to this channel['’]s members\b/i,
    reason: 'members_only',
    message: 'This video is members-only and requires the appropriate channel membership. This API cannot access its captions.',
  },
  {
    pattern: /\bprivate video\b|\bvideo is private\b/i,
    reason: 'private',
    message: 'This video is private. The captions API cannot access it.',
  },
  {
    pattern: /\bage[-\s]+restricted\b|\bconfirm your age\b/i,
    reason: 'age_restricted',
    message: 'This video requires age verification. The captions API cannot access it.',
  },
  {
    pattern: /\b(?:not available|unavailable|not made this video available) in (?:your|this) (?:country|region)\b/i,
    reason: 'region_restricted',
    message: 'This video is unavailable in the region serving the captions request.',
  },
  {
    pattern: /\bsign in to (?:view|watch) this video\b/i,
    reason: 'sign_in_required',
    message: 'YouTube requires sign-in to access this video. The captions API cannot access it.',
  },
];

const PLAYBACK_ATTEMPTS = /^Video not playable on any client\. Attempts:\s*/i;
const VIDEO_UNAVAILABLE = /\bvideo (?:is |was |has been )?(?:unavailable|removed|deleted)\b|\bvideo (?:does not exist|no longer exists|is not available[.!]?\s*$)|\bremoved by the uploader\b/i;
const UNSUPPORTED_CLIENT = /\bno longer supported\b|\b(?:not available|unavailable) on this app\b/i;

function isYouTubeBotChallenge(message) {
  return /\bnot a bot\b|\bunusual traffic\b/i.test(message);
}

function getVideoAccessError(error) {
  const message = error instanceof Error ? error.message : String(error);
  const restriction = RESTRICTIONS.find(({ reason, pattern }) =>
    pattern.test(message) && (reason !== 'sign_in_required' || !isYouTubeBotChallenge(message)));
  if (restriction) {
    return {
      status: 403,
      body: {
        code: 'video_access_restricted',
        reason: restriction.reason,
        message: restriction.message,
      },
    };
  }

  // An unavailable result from one player client cannot rule out recovery
  // when another client encountered a temporary playback or network failure.
  const reasons = PLAYBACK_ATTEMPTS.test(message)
    ? message.replace(PLAYBACK_ATTEMPTS, '').trim().split(/\r?\n/)
    : [message];
  const isUnavailable = reason => VIDEO_UNAVAILABLE.test(reason) && !UNSUPPORTED_CLIENT.test(reason);
  if (!isYouTubeBotChallenge(message) && reasons.some(isUnavailable) &&
      reasons.every(reason => isUnavailable(reason) || UNSUPPORTED_CLIENT.test(reason))) {
    return {
      status: 404,
      body: { code: 'video_unavailable', message: 'This video is unavailable on YouTube.' },
    };
  }
  return null;
}

module.exports = { getVideoAccessError, isYouTubeBotChallenge };
