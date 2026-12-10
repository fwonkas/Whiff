/** A request body that is too big, before or after unzipping. */
export class BodyTooLarge extends Error {}

async function readStream(stream: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * A request's JSON, gunzipped when the app says it gzipped it. Both sizes are
 * capped as they stream, so a small upload can't unpack into gigabytes.
 */
export async function readJsonBody(req: Request, limits: { compressed: number; expanded: number }): Promise<unknown> {
  if (!req.body) throw new SyntaxError("empty body");
  const gz = req.headers.get("content-encoding")?.toLowerCase() === "gzip";
  const raw = await readStream(req.body, gz ? limits.compressed : limits.expanded);
  const bytes = gz ? await readStream(new Blob([raw as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip")), limits.expanded) : raw;
  return JSON.parse(new TextDecoder().decode(bytes));
}
