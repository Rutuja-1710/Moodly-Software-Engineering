// FR-16: automatic scan of uploads. This is a placeholder hook so the "hold for review" flow works.
// Replace scanUpload() with a call to an NSFW/violence classifier or a moderation API.
// Return { flagged: true, reason } to hold the pin for moderator review.
const BLOCKED_WORDS = ['porn', 'nude', 'gore', 'self-harm'];

async function scanUpload({ title = '', description = '', tags = [] }) {
  const text = `${title} ${description} ${tags.join(' ')}`.toLowerCase();
  const hit = BLOCKED_WORDS.find((w) => text.includes(w));
  return hit ? { flagged: true, reason: `Text matched blocked word: ${hit}` } : { flagged: false };
}

module.exports = { scanUpload };
