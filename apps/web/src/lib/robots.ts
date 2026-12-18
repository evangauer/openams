export const ROBOTS_HEADER = "noindex, nofollow, noarchive";

export const WORKSPACE_ROBOTS_METADATA = {
  index: false,
  follow: false,
  noarchive: true,
} as const;

/**
 * AI answer, grounding and training tokens disallowed across every path of a
 * deployed workspace. Standard web search crawlers fall under `*` (`Disallow: /api/`)
 * so they can read `X-Robots-Tag: noindex, nofollow, noarchive` on externally linked
 * workspace or `/f/<link>` hosted-form URLs instead of indexing bare blocked URLs.
 */
export const DISALLOWED_AI_ROBOT_AGENTS = [
  "OAI-SearchBot",
  "ChatGPT-User",
  "GPTBot",
  "Claude-SearchBot",
  "Claude-User",
  "ClaudeBot",
  "PerplexityBot",
  "Perplexity-User",
  "Google-Extended",
  "Applebot-Extended",
  "DuckAssistBot",
  "MistralAI-User",
  "Meta-ExternalAgent",
  "Amazonbot",
  "CCBot",
  "Bytespider",
] as const;

export const ROBOTS_TXT =
  [
    "# OpenAMS deployments are agency workspaces, not public websites.",
    ...DISALLOWED_AI_ROBOT_AGENTS.map((agent) => `User-agent: ${agent}`),
    "Disallow: /",
    "",
    "# Allow search crawlers to read X-Robots-Tag: noindex, nofollow, noarchive on page URLs.",
    "User-agent: *",
    "Disallow: /api/",
  ].join("\n") + "\n";
