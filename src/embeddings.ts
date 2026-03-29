import { incrementCounter, logWarn } from './telemetry.js';

// Local embedding generation via Ollama + mxbai-embed-large

const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const EMBED_MODEL = process.env.EMBED_MODEL || 'mxbai-embed-large';
const EMBED_TIMEOUT_MS = 30000; // 30 second timeout for embedding generation

export async function generateEmbedding(text: string): Promise<number[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), EMBED_TIMEOUT_MS);

  try {
    const response = await fetch(`${OLLAMA_URL}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: EMBED_MODEL,
        input: text,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => 'unknown');
      throw new Error(`Ollama embedding failed: ${response.status} ${body}`);
    }

    const data = await response.json() as { embeddings: number[][] };

    if (!data.embeddings || !data.embeddings[0] || data.embeddings[0].length === 0) {
      throw new Error('Ollama returned empty embedding');
    }

    return data.embeddings[0];
  } catch (err) {
    incrementCounter('embedding_failures');
    if ((err as Error).name === 'AbortError') {
      logWarn('embedding.timeout', { timeout_ms: EMBED_TIMEOUT_MS, url: OLLAMA_URL, model: EMBED_MODEL });
      throw new Error(`Embedding generation timed out after ${EMBED_TIMEOUT_MS}ms`);
    }
    logWarn('embedding.failed', { message: (err as Error).message, url: OLLAMA_URL, model: EMBED_MODEL });
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  if (a.length !== b.length) return 0; // Dimension mismatch — return 0 instead of throwing

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  if (denominator === 0) return 0;

  return dotProduct / denominator;
}
