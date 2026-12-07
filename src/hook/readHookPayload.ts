import type { Readable } from "node:stream";

const DEFAULT_STDIN_TIMEOUT_MS = 1000;
const DEFAULT_MAX_PAYLOAD_BYTES = 1024 * 1024;

type StopHookPayload = {
  session_id?: unknown;
};

export type HookPayload = {
  sessionId: string;
};

export type ReadHookPayloadOptions = {
  timeoutMs?: number;
  maxBytes?: number;
};

export async function readHookPayload(
  stdin: Readable = process.stdin as unknown as Readable,
  options: ReadHookPayloadOptions = {}
): Promise<HookPayload> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_STDIN_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;

  try {
    const raw = await drainStream(stdin, timeoutMs, maxBytes);
    if (!raw.trim()) return { sessionId: "" };
    const parsed = JSON.parse(raw) as StopHookPayload;
    return {
      sessionId: typeof parsed.session_id === "string" ? parsed.session_id : ""
    };
  } catch {
    return { sessionId: "" };
  }
}

function drainStream(stream: Readable, timeoutMs: number, maxBytes: number): Promise<string> {
  return new Promise((resolve) => {
    if ((stream as NodeJS.ReadStream).isTTY) {
      resolve("");
      return;
    }

    let settled = false;
    let totalBytes = 0;
    let data = "";

    const finish = (value: string) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onError);
      stream.pause();
      resolve(value);
    };

    const onData = (chunk: string | Buffer) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      totalBytes += Buffer.byteLength(text, "utf8");
      if (totalBytes > maxBytes) {
        finish("");
        return;
      }
      data += text;
    };

    const onEnd = () => finish(data);
    const onError = () => finish("");

    const timer = setTimeout(() => finish(""), timeoutMs);
    timer.unref?.();

    stream.setEncoding("utf8");
    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("error", onError);
  });
}
