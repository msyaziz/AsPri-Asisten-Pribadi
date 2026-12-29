export function normalizeJid(jid) {
  if (!jid || typeof jid !== 'string') return '';
  const trimmed = jid.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx === -1) return trimmed;

  const user = trimmed.slice(0, atIdx);
  const server = trimmed.slice(atIdx + 1);
  const colonIdx = user.indexOf(':');
  const cleanUser = colonIdx !== -1 ? user.slice(0, colonIdx) : user;

  return `${cleanUser}@${server}`;
}

export function isGroup(jid) {
  if (!jid || typeof jid !== 'string') return false;
  return normalizeJid(jid).endsWith('@g.us');
}

export function isIndividual(jid) {
  if (!jid || typeof jid !== 'string') return false;
  const normalized = normalizeJid(jid);
  return normalized.endsWith('@s.whatsapp.net') || normalized.endsWith('@lid');
}
