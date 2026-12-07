// Addresses are personal data. The activity feed keeps only enough to tell networks apart: an IPv4 address loses its
// last number (203.0.113.57 -> 203.0.113.0), an IPv6 address keeps its first three groups.
export function truncateIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  let value = ip.trim();
  if (value.startsWith('::ffff:') && value.includes('.')) value = value.slice(7);
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(value);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0`;
  if (value.includes(':') && /^[0-9a-fA-F:]+$/.test(value)) {
    const head = value.split(':').slice(0, 3);
    return head.every((g) => /^[0-9a-fA-F]{0,4}$/.test(g)) ? `${head.join(':')}::` : null;
  }
  return null;
}

export function platformOf(headerPlatform: string | string[] | undefined): 'web' | 'app' {
  return typeof headerPlatform === 'string' && headerPlatform.trim() !== '' ? 'app' : 'web';
}
