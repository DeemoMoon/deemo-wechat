export const MAX_OUTBOUND_CHUNK_CHARS = 2000;

export function chunkText(text: string, maxLength = MAX_OUTBOUND_CHUNK_CHARS): string[] {
  if (maxLength <= 0) throw new Error('maxLength 必须大于 0');
  if (text.length === 0) return [];
  if (text.length <= maxLength) return [text];

  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLength) {
    let end = maxLength;
    const code = remaining.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff && end > 1) end -= 1;
    chunks.push(remaining.slice(0, end));
    remaining = remaining.slice(end);
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}
