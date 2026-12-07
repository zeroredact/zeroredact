/** Lowercase 64-character hex SHA-256 digest via Web Crypto (`crypto.subtle.digest`). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const source: Uint8Array<ArrayBuffer> =
    bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes)
  const digest = await crypto.subtle.digest('SHA-256', source)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
