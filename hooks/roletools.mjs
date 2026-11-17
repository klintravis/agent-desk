// The MCP contract's tracker and wiki tools and its write tools (lib/adapter.mjs ROLES and WRITE_TOOLS; a hook may not import
// lib/, so test/adapter.test.mjs keeps this copy equal). Each sends the model's words to a channel, a tracker or a wiki.
export const ROLE_TOOLS = new Set(['tracker_search', 'tracker_get', 'tracker_create', 'tracker_comment', 'tracker_transitions', 'tracker_transition',
  'wiki_search', 'wiki_get', 'wiki_publish', 'comms_post'])
