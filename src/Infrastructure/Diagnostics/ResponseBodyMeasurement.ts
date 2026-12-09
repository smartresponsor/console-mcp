import type { ServerResponse } from "node:http";

/**
 * Counts UTF-8 / selected-encoding response body bytes passed to write/end.
 * Not HTTP wire bytes: headers, chunk framing, TLS and compression are excluded.
 * On aborted requests this is an attempted-byte count, not delivered bytes.
 *
 * Leave the original ServerResponse method signatures, return values and callbacks
 * untouched. Do not store, log or retain decoded body content.
 */
export function measureResponseBodyBytes(response: ServerResponse): { readonly attemptedBytes: number } {
  let attemptedBytes = 0;

  const count = (args: unknown[]): void => {
    const chunk = args[0];
    const encoding = typeof args[1] === "string" ? args[1] as BufferEncoding : undefined;
    if (typeof chunk === "string") {
      // byteLength falls back to UTF-8 on unknown encodings, but the writer rejects them.
      if (encoding && !Buffer.isEncoding(encoding)) return;
      const normalizedEncoding = encoding?.toLowerCase();
      if (normalizedEncoding === "base64" || normalizedEncoding === "base64url") {
        attemptedBytes += decodedBase64ByteLength(chunk);
      } else {
        try { attemptedBytes += Buffer.byteLength(chunk, encoding); } catch { /* original method owns validation */ }
      }
    } else if (chunk instanceof Uint8Array) {
      attemptedBytes += chunk.byteLength;
    }
  };

  response.write = new Proxy(response.write, {
    apply(target, thisArg, args: unknown[]) {
      count(args);
      return Reflect.apply(target, thisArg, args);
    },
  });

  response.end = new Proxy(response.end, {
    apply(target, thisArg, args: unknown[]) {
      count(args);
      return Reflect.apply(target, thisArg, args);
    },
  });

  return {
    get attemptedBytes() { return attemptedBytes; },
  };
}

// Node accepts either Base64 alphabet and skips whitespace. Count complete
// decoded bytes without allocating a second body buffer.
function decodedBase64ByteLength(chunk: string): number {
  let symbols = 0;
  for (let i = 0; i < chunk.length; i++) {
    const code = chunk.charCodeAt(i);
    if (code === 61) break; // padding starts with "="
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)
        || (code >= 48 && code <= 57) || code === 43 || code === 47 || code === 45 || code === 95) {
      symbols++;
    }
  }
  return Math.floor(symbols * 3 / 4);
}
