import { createHash } from "node:crypto";
import type { RawLead } from "./searches.js";

/**
 * Deterministic lead scoring. A lead is a person publicly asking for design
 * help DreamBerry sells (logo / brand kit, landing page, Instagram pack, AI
 * video ads). Outreach angles are DRAFTS for the owner — ReplyRadar never
 * contacts anyone (account-safety rule).
 */

export interface ScoredLead extends RawLead {
  score: number;
  service: string;
  angle: string;
}

const HIRE_INTENT: Array<[RegExp, number]> = [
  [/\b(looking for|looking to hire|need|needed|want|wanted)\b/i, 3],
  [/\b(hire|hiring|freelancer|freelance)\b/i, 3],
  [/\b(budget|paid|pay|price|quote|dm me|contact)\b/i, 2],
  [/\b(recommend|recommendations|suggestions)\b/i, 1],
  [/\b(logo|brand|landing page|website|web designer|video ad|thumbnail|instagram)\b/i, 2],
];

const SERVICES: Array<{ match: RegExp; service: string; angle: string }> = [
  {
    match: /logo|brand(ing)?|identity/i,
    service: "Logo & Mini Brand Kit (Fiverr from $15 / Contra)",
    angle:
      "Offer the $15 logo + mini brand kit with 2 concepts and source files; link the portfolio and the Fiverr/Contra listing. Draft only.",
  },
  {
    match: /landing page|website|web ?design|site redesign/i,
    service: "Landing Page Design (Fiverr from $80 / Contra)",
    angle:
      "Offer a conversion-focused landing page with a 24h first draft; link the portfolio's landing-page work. Draft only.",
  },
  {
    match: /video ad|ugc|reels|tiktok|shorts/i,
    service: "AI UGC Video Ads (Fiverr from $50 / Contra)",
    angle: "Offer a short AI UGC ad sample matched to their product niche. Draft only.",
  },
  {
    match: /instagram|social media|posts pack/i,
    service: "Instagram Design Pack (Fiverr from $20 / Contra)",
    angle: "Offer the 10-post Instagram pack with captions. Draft only.",
  },
];

const NOISE = /(job alert|we are hiring for|salary|full[- ]time position|apply now|job opening at)/i;

export function scoreLeads(leads: RawLead[]): ScoredLead[] {
  const byKey = new Map<string, ScoredLead>();
  for (const lead of leads) {
    if (NOISE.test(lead.text)) continue;
    let score = 0;
    for (const [re, pts] of HIRE_INTENT) if (re.test(lead.text)) score += pts;
    const svc = SERVICES.find((s) => s.match.test(lead.text)) ?? {
      service: "General design help",
      angle: "Ask what they need and route to the matching Fiverr/Contra service. Draft only.",
    };
    const scored: ScoredLead = { ...lead, score, service: svc.service, angle: svc.angle };
    const key = createHash("sha256")
      .update((lead.url || `${lead.platform}:${lead.author}:${lead.text.slice(0, 120)}`).toLowerCase())
      .digest("hex");
    const prev = byKey.get(key);
    if (!prev || scored.score > prev.score) byKey.set(key, scored);
  }
  return [...byKey.values()].filter((l) => l.score >= 3).sort((a, b) => b.score - a.score);
}
