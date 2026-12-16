/** One chat message as the operator panel sees it. */
export interface ChatLogLine {
  /** Server time (ms). */
  at: number;
  channel: string;
  mapId: string;
  characterId: number;
  name: string;
  text: string;
  /** Whispers: the recipient's name. */
  to?: string;
}

const MAX_LINES = 1000;
const lines: ChatLogLine[] = [];

/**
 * The latest chat messages sent by the players of this process (every channel and whispers), kept in memory for the
 * operator panel's chat page. Nothing is written to the database; a restart starts it empty. With several server
 * processes each one keeps the messages of its own players.
 */
export const ChatLog = {
  add(line: ChatLogLine) {
    lines.push(line);
    if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
  },

  /** Newest first. */
  list(filter: { channel?: string; characterId?: number; search?: string; limit?: number } = {}): ChatLogLine[] {
    const limit = Math.min(MAX_LINES, Math.max(1, filter.limit ?? 200));
    const search = filter.search?.toLowerCase() ?? "";
    const out: ChatLogLine[] = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      const line = lines[i];
      if (filter.channel && line.channel !== filter.channel) continue;
      if (filter.characterId && line.characterId !== filter.characterId) continue;
      if (search && !line.text.toLowerCase().includes(search) && !line.name.toLowerCase().includes(search)) continue;
      out.push(line);
    }
    return out;
  },

  size() {
    return lines.length;
  },
};
