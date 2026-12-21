// Local embedding model on this computer (embed_server.py) behind the same call the job and the Worker use: `embed(texts)`.

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { EMBED_DIMS } from "../catalog-shared/vector.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/** `{ device, tokens(), embed(texts) → number[][], close() }`. `python` and `model` are paths. */
export async function localEmbedder({ python, model }) {
  const child = spawn(python, ["-I", "-X", "utf8", join(here, "embed_server.py"), model], { stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const read = async () => {
    const { value, done } = await lines.next();
    if (done) throw new Error(`The embedder stopped: ${stderr}`);
    return JSON.parse(value);
  };
  const { device, dims } = await read();
  if (dims !== EMBED_DIMS) {
    child.kill();
    throw new Error(`Model produces ${dims}-dim vectors, but catalog-shared/vector.mjs expects EMBED_DIMS=${EMBED_DIMS}.`);
  }
  let tokens = 0;
  let queue = Promise.resolve();
  const ask = async (texts) => {
    child.stdin.write(`${JSON.stringify({ texts })}\n`);
    const answer = await read();
    if (answer.dims !== EMBED_DIMS) throw new Error(`Expected ${EMBED_DIMS}-dim vectors, got ${answer.dims}.`);
    tokens += answer.tokens;
    const bytes = Buffer.from(answer.data, "base64");
    const all = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    if (all.length !== texts.length * EMBED_DIMS) {
      throw new Error(`Expected ${texts.length * EMBED_DIMS} floats for ${texts.length} texts, got ${all.length}.`);
    }
    return texts.map((_, i) => Array.from(all.subarray(i * EMBED_DIMS, (i + 1) * EMBED_DIMS)));
  };
  return {
    device,
    tokens: () => tokens,
    // One question at a time: answers come back in the order they were asked.
    embed(texts) {
      const answer = queue.then(() => ask(texts));
      queue = answer.catch(() => {});
      return answer;
    },
    async close() {
      const gone = new Promise((r) => { child.once("exit", r); });
      child.stdin.end();
      await gone;
    },
  };
}
