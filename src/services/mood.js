// FR-11: auto-tag moods. This is a keyword-based stand-in so the app works without ML.
// To use a real model, replace autoTagMoods() with a call to your vision service
// (or run it in a background worker) and keep the same return type: string[] of mood slugs.
const KEYWORDS = {
  calm: ['calm', 'peace', 'zen', 'quiet', 'serene', 'ocean', 'lake', 'meditation', 'minimal', 'sunrise'],
  cozy: ['cozy', 'cosy', 'warm', 'blanket', 'candle', 'cafe', 'coffee', 'tea', 'fireplace', 'rain'],
  energetic: ['energy', 'workout', 'gym', 'dance', 'party', 'neon', 'run', 'vibrant', 'festival', 'sport'],
  nostalgic: ['retro', 'vintage', 'nostalgia', 'childhood', 'old', 'film', 'polaroid', '90s', 'memory'],
  focused: ['study', 'desk', 'work', 'productivity', 'focus', 'library', 'notes', 'planner', 'coding'],
  adventurous: ['travel', 'trek', 'hike', 'mountain', 'adventure', 'road', 'camping', 'explore', 'wild'],
};

function autoTagMoods({ title = '', description = '', tags = [] }) {
  const text = `${title} ${description} ${tags.join(' ')}`.toLowerCase();
  const scored = Object.entries(KEYWORDS)
    .map(([mood, words]) => [mood, words.filter((w) => text.includes(w)).length])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  return scored.slice(0, 2).map(([mood]) => mood);
}

module.exports = { autoTagMoods };
