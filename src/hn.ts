/**
 * Hacker News status via the public Firebase API (read-only, no credentials).
 * The Vault sign-in session (vault.ts / hn-session in run.ts) is the track
 * evidence that the agent signed in through Agent Vault; this module provides
 * the structured reply data for the brief.
 */

const API = "https://hacker-news.firebaseio.com/v0";

export interface HnItem {
  id: number;
  type?: string;
  by?: string;
  text?: string;
  time?: number;
  kids?: number[];
  dead?: boolean;
  deleted?: boolean;
  title?: string;
  url?: string;
}

export interface HnReply {
  id: number;
  by: string;
  text: string;
  timeIso: string;
  url: string;
}

export interface HnStatus {
  commentId: number;
  commentUrl: string;
  commentBy: string;
  commentTimeIso: string;
  descendantCount: number;
  directReplyCount: number;
  replies: HnReply[];
  userKarma?: number;
  userSubmissionsChecked: number;
  newerSubmissions: Array<{ id: number; type: string; title?: string; timeIso: string; url: string }>;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HN API ${res.status} for ${url}`);
  return (await res.json()) as T;
}

function stripHtml(html: string): string {
  return html
    .replace(/<p>/g, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&")
    .trim();
}

export async function fetchHnStatus(username: string, commentId: number, maxWalk = 300): Promise<HnStatus> {
  const root = await getJson<HnItem | null>(`${API}/item/${commentId}.json`);
  if (!root) throw new Error(`HN comment ${commentId} not found`);
  const replies: HnReply[] = [];
  let walked = 0;
  const queue: Array<{ id: number; depth: number }> = (root.kids ?? []).map((id) => ({ id, depth: 1 }));
  let directReplyCount = 0;
  while (queue.length && walked < maxWalk) {
    const { id, depth } = queue.shift()!;
    walked++;
    const item = await getJson<HnItem | null>(`${API}/item/${id}.json`).catch(() => null);
    if (!item || item.deleted || item.dead) continue;
    if (depth === 1) directReplyCount++;
    if (item.by && item.by !== username) {
      replies.push({
        id: item.id,
        by: item.by,
        text: stripHtml(item.text ?? "").slice(0, 500),
        timeIso: new Date((item.time ?? 0) * 1000).toISOString(),
        url: `https://news.ycombinator.com/item?id=${item.id}`,
      });
    }
    for (const kid of item.kids ?? []) queue.push({ id: kid, depth: depth + 1 });
  }

  const user = await getJson<{ karma?: number; submitted?: number[] } | null>(
    `${API}/user/${username}.json`,
  ).catch(() => null);
  const submitted = user?.submitted ?? [];
  const newer: HnStatus["newerSubmissions"] = [];
  for (const id of submitted.slice(0, 25)) {
    if (id === commentId) continue;
    const item = await getJson<HnItem | null>(`${API}/item/${id}.json`).catch(() => null);
    if (item && (item.time ?? 0) > (root.time ?? 0)) {
      newer.push({
        id: item.id,
        type: item.type ?? "item",
        title: item.title,
        timeIso: new Date((item.time ?? 0) * 1000).toISOString(),
        url: `https://news.ycombinator.com/item?id=${item.id}`,
      });
    }
  }

  return {
    commentId,
    commentUrl: `https://news.ycombinator.com/item?id=${commentId}`,
    commentBy: root.by ?? username,
    commentTimeIso: new Date((root.time ?? 0) * 1000).toISOString(),
    descendantCount: replies.length,
    directReplyCount,
    replies,
    userKarma: user?.karma,
    userSubmissionsChecked: Math.min(submitted.length, 25),
    newerSubmissions: newer,
  };
}
