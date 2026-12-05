/**
 * The paid searches one ReplyRadar run makes on Buy (via Agent Vault
 * pay_request). Each route's price is quoted by the gateway at call time;
 * the budget guard caps every call at $0.01 and the day at $0.05, so the
 * run's worst case is 4 x $0.01 = $0.04.
 *
 * Routes verified against Buy's public catalog
 * (https://gateway.usebuy.ai/v1/catalog) on 2026-12-05.
 */

export interface SearchSpec {
  id: string;
  routeId: string;
  url: string;
  platform: "x" | "reddit";
  body: Record<string, unknown>;
}

export const SEARCHES: SearchSpec[] = [
  {
    id: "x-logo-hire",
    routeId: "x.posts.search",
    url: "https://gateway.usebuy.ai/v1/social/x/posts/search",
    platform: "x",
    body: {
      query: '("logo designer" OR "brand designer") ("looking for" OR "need" OR "hiring") -"job alert" within_time:7d',
      type: "latest",
    },
  },
  {
    id: "x-landing-hire",
    routeId: "x.posts.search",
    url: "https://gateway.usebuy.ai/v1/social/x/posts/search",
    platform: "x",
    body: {
      query: '("landing page" OR "website designer") ("looking for" OR "need a" OR "hire") freelancer within_time:7d',
      type: "latest",
    },
  },
  {
    id: "reddit-logo-hire",
    routeId: "reddit.posts.search",
    url: "https://gateway.usebuy.ai/v1/social/reddit/posts/search",
    platform: "reddit",
    body: { query: "looking to hire a logo designer", type: "posts", sort: "new", timeRange: "week" },
  },
  {
    id: "reddit-landing-hire",
    routeId: "reddit.posts.search",
    url: "https://gateway.usebuy.ai/v1/social/reddit/posts/search",
    platform: "reddit",
    body: { query: "need a landing page designer for my business", type: "posts", sort: "new", timeRange: "week" },
  },
];

export interface RawLead {
  platform: string;
  author: string;
  text: string;
  url: string;
  timeIso?: string;
}

/**
 * Route answers differ in shape (X returns {output:{items:[...]}}; Reddit
 * routes vary by provider). Walk the JSON and collect anything that looks
 * like a post: an object with text/title plus an author or a URL.
 */
export function extractLeads(payload: unknown, platform: string): RawLead[] {
  const leads: RawLead[] = [];
  const seen = new Set<unknown>();
  const pick = (obj: Record<string, unknown>, ...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === "string" && v.trim()) return v;
      if (typeof v === "number") return String(v);
    }
    return undefined;
  };
  const walk = (v: unknown): void => {
    if (!v || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const child of v) walk(child);
      return;
    }
    const obj = v as Record<string, unknown>;
    const text = pick(obj, "text", "full_text", "title", "body", "selftext", "content");
    const author = pick(obj, "author", "username", "userName", "screen_name", "authorName", "by");
    const url = pick(obj, "url", "permalink", "link", "tweetUrl", "postUrl");
    if (text && (author || url) && text.length >= 25) {
      const id = pick(obj, "id", "id_str", "postId");
      leads.push({
        platform,
        author: author ?? "unknown",
        text: text.replace(/\s+/g, " ").trim().slice(0, 600),
        url: url ?? (platform === "x" && id ? `https://x.com/i/web/status/${id}` : ""),
        timeIso: pick(obj, "createdAt", "created_at", "time", "timestamp", "date"),
      });
    }
    for (const child of Object.values(obj)) walk(child);
  };
  walk(payload);
  return leads;
}
