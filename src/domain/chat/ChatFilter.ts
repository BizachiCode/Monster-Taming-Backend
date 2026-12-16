/**
 * Chat filter: strips control characters and rich-text tags, masks banned words
 * (case-insensitive, also when written with separators such as "b.a.d") and links.
 * Also used to refuse names that contain a banned word.
 */
export interface ChatFilterConfig {
  bannedWords: string[];
  blockLinks: boolean;
}

const LINK_RE = /\b(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|net|org|io|gg|xyz|ru|br|me|ly|co)\b(?:\/\S*)?/gi;
let cachedFor: string[] | null = null;
let cachedRe: RegExp | null = null;

function bannedRe(words: string[]): RegExp | null {
  if (words === cachedFor) return cachedRe;
  cachedFor = words;
  const parts = words
    .map(word => word.trim().toLowerCase())
    .filter(word => word.length > 0)
    .map(word => [...word].map(ch => ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\W_]*"));
  cachedRe = parts.length ? new RegExp(`(${parts.join("|")})`, "gi") : null;
  return cachedRe;
}

export function sanitizeText(raw: string, maxLength: number) {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, "") // eslint-disable-line no-control-regex -- control characters are stripped
    .replace(/<[^>]*>/g, "")
    .trim()
    .slice(0, maxLength);
}

/** Sanitized and masked text, or "" when nothing is left. */
export function filterChat(raw: string, maxLength: number, cfg: ChatFilterConfig) {
  let text = sanitizeText(raw, maxLength);
  if (cfg.blockLinks) text = text.replace(LINK_RE, "***");
  const re = bannedRe(cfg.bannedWords);
  if (re) text = text.replace(re, msg => "*".repeat(Math.max(3, msg.replace(/[\W_]/g, "").length)));
  return text.trim();
}

/** True when a name (character, pet, guild) contains a banned word. */
export function isNameBanned(name: string, cfg: ChatFilterConfig) {
  const re = bannedRe(cfg.bannedWords);
  if (!re) return false;
  re.lastIndex = 0;
  const hit = re.test(name);
  re.lastIndex = 0;
  return hit;
}
