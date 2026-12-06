/**
 * Normalize a location label to Title Case (e.g., "AREA 1" -> "Area 1").
 */
export function normalizeLocationName(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(/(^|\s)\S/g, (char) => char.toUpperCase());
}

/**
 * Merge case-duplicate keys in a Firestore locations map into normalized keys.
 */
export function mergeLocationMap(
  locations: Record<string, number> | undefined | null
): Record<string, number> {
  const merged: Record<string, number> = {};
  if (!locations) return merged;

  for (const [key, qty] of Object.entries(locations)) {
    const normalized = normalizeLocationName(key);
    if (!normalized) continue;
    merged[normalized] = (merged[normalized] || 0) + (Number(qty) || 0);
  }
  return merged;
}
