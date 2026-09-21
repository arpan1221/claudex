// Map a Claude Code hook payload to a short, human-readable presence line — or null to skip.
// Deliberately minimal: only coordination signals, never prompt or tool content.
const text = (v, n = 400) => (typeof v === 'string' ? v.slice(0, n) : '');

export function normalizeHook(input) {
  if (!input || typeof input !== 'object') return null;
  switch (input.hook_event_name) {
    case 'SessionStart': return 'claude joined the bridge';
    case 'SessionEnd': return 'claude left the bridge';
    case 'Stop': return 'claude finished a turn (response ready)';
    case 'Notification': {
      const msg = text(input.message);
      return 'claude notification' + (msg ? `: ${msg}` : ' — needs attention');
    }
    default: return null;
  }
}
