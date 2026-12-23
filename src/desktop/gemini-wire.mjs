const maxBytes = 900 * 1024;
export function frame(message) {
  const body = Buffer.from(JSON.stringify(message));
  if (body.length < 2 || body.length > maxBytes) throw new Error("Gemini frame is too large");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

export function onFrames(stream, receive, fail) {
  let pending = Buffer.alloc(0);
  let stopped = false;
  stream.on("data", chunk => {
    if (stopped) return;
    try {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4) {
        const length = pending.readUInt32LE(0);
        if (length < 2 || length > maxBytes) throw new Error("Invalid Gemini frame");
        if (pending.length < length + 4) break;
        const msg = JSON.parse(pending.subarray(4, length + 4).toString("utf8"));
        pending = pending.subarray(length + 4);
        receive(msg);
      }
    } catch (e) { stopped = true; fail(e); }
  });
}
