import axios from "axios";
import AIConfig from "../config/AIConfig";
import { AIProviderUnavailableError, AIQuotaError, AI_DAILY_LIMIT_MESSAGE, AI_SHARED_LIMIT_MESSAGE, AI_NOT_ENABLED_MESSAGE, isUnreachable } from "../runtime/errors/AIProviderUnavailableError";
import { get } from "../../../shared/config";

/** How long a model that just timed out or failed is skipped. */
const UNHEALTHY_FOR_MS = 5 * 60 * 1000;

/**
 * NVIDIA's hosted API is shared and sometimes queues requests for a minute or more
 * (observed: median 1.5s one day, 18s with 60-90s tails the next). Each call tries the
 * primary model with a short budget, then falls back to other models on the same key.
 * A model that just failed is skipped for a while, so the next messages don't wait on it.
 */
export class NvidiaNimClient {
  private get baseUrl() {
    return AIConfig.nvidiaBaseUrl;
  }
  private get apiKey() {
    return AIConfig.nvidiaApiKey;
  }
  private get models() {
    return [AIConfig.nvidiaModel, ...AIConfig.nvidiaFallbackModels].filter(
      (m, i, all): m is string => !!m && all.indexOf(m) === i,
    );
  }
  /** Total time a call may take, across all models. */
  private get timeout() {
    return AIConfig.nvidiaTimeout;
  }
  /** Time the first model gets before the next one is tried. */
  private get firstTryTimeout() {
    return AIConfig.nvidiaPrimaryTimeout;
  }
  private readonly unhealthyUntil = new Map<string, number>();
  /** Models NVIDIA answered "gone" (404/410): retired, so they are not tried again until a restart. */
  private readonly retired = new Set<string>();

  /**
   * Sends prompt to NVIDIA NIM's OpenAI-compatible chat completions endpoint
   * and returns the raw text output (mirrors OllamaClient.generate's contract).
   */
  async generate(prompt: string, totalTimeoutMs: number = this.timeout): Promise<string> {
    const deadline = Date.now() + totalTimeoutMs;
    // A retired model is dropped for good -- unless that leaves nothing, so the error stays honest.
    const live = this.models.filter((m) => !this.retired.has(m));
    const pool = live.length > 0 ? live : this.models;
    const healthy = pool.filter((m) => (this.unhealthyUntil.get(m) ?? 0) <= Date.now());
    // Everything recently failed: try them all again rather than give up.
    const order = healthy.length > 0 ? healthy : pool;

    let lastError: unknown;
    for (let i = 0; i < order.length; i++) {
      const remaining = deadline - Date.now();
      if (remaining <= 500) break;
      const isLast = i === order.length - 1;
      // The last model may use the whole remaining budget; earlier ones get a short try.
      const budget = isLast ? remaining : Math.min(this.firstTryTimeout, remaining);
      try {
        const content = await this.call(order[i], prompt, budget);
        this.unhealthyUntil.delete(order[i]);
        return content;
      } catch (error) {
        lastError = error;
        // A bad key or rate limit applies to every model; don't hammer the others.
        if (error instanceof AIQuotaError || (error instanceof Error && /401|429/.test(error.message))) throw error;
        this.unhealthyUntil.set(order[i], Date.now() + UNHEALTHY_FOR_MS);
        const reason = error instanceof Error ? error.message : String(error);
        const gone = /non-200 HTTP response status: (404|410)\b/.test(reason);
        if (gone) this.retired.add(order[i]);
        // Shown in production too (it reaches the log files): a dead model in the chain went
        // unnoticed for days when this was only printed in development. At most once per model per
        // 5 minutes, since a failed model is skipped for that long.
        console.warn(`[NvidiaNimClient] ${order[i]} failed (${reason})${gone ? "; it looks retired, so it is dropped until restart" : "; skipping it for 5 minutes"}.`);
      }
    }
    throw lastError ?? new AIProviderUnavailableError("NVIDIA NIM request timed out. Please try again.");
  }

  private async call(model: string, prompt: string, timeout: number): Promise<string> {
    const isDev = get("NODE_ENV") !== "production";
    const startTime = Date.now();

    try {
      const response = await axios.post(
        `${this.baseUrl}/chat/completions`,
        {
          model,
          messages: [{ role: "user", content: prompt }],
          temperature: 0,
          max_tokens: 1024,
          stream: false,
          // Nemotron models have a hybrid reasoning mode that, left on, spends thousands of
          // characters "thinking out loud" before ever emitting JSON -- often exceeding
          // max_tokens before it gets there (observed: 45-60s responses, some truncated
          // to pure reasoning prose with no JSON at all). Structured intent extraction
          // needs the direct answer, not a visible chain of thought, so it's turned off.
          // Models without the switch ignore it.
          chat_template_kwargs: { thinking: false },
        },
        {
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
          },
          timeout,
        },
      );

      const localDuration = Date.now() - startTime;

      if (!response || response.status !== 200 || !response.data) {
        throw new Error("Invalid HTTP response: Empty response from NVIDIA NIM.");
      }

      const content = response.data?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        throw new Error("NVIDIA NIM response did not contain a valid message content field.");
      }

      if (isDev) {
        console.log(`[NvidiaNimClient] Selected Model: ${model}`);
        console.log(`[NvidiaNimClient] Request Duration: ${localDuration}ms`);
        console.log(`[NvidiaNimClient] Response Length: ${content.length}`);
      }

      return content;
    } catch (error: any) {
      if (axios.isAxiosError(error)) {
        if (error.code === "ECONNABORTED") {
          throw new AIProviderUnavailableError("NVIDIA NIM request timed out. Please try again.", error);
        }
        if (isUnreachable(error)) {
          throw new AIProviderUnavailableError(`NVIDIA NIM is unreachable (${error.code}) -- most likely no internet connection.`, error);
        }
        if (error.response) {
          const status = error.response.status;
          // keygate's own refusals (packaged app): say what happened, plainly.
          const gateCode = (error.response.data as { error?: { code?: string } } | undefined)?.error?.code;
          if (gateCode === "daily_limit") throw new AIQuotaError(AI_DAILY_LIMIT_MESSAGE, error);
          if (gateCode === "project_daily_limit") throw new AIQuotaError(AI_SHARED_LIMIT_MESSAGE, error);
          if (gateCode === "bad_token" || gateCode === "no_token") throw new AIQuotaError(AI_NOT_ENABLED_MESSAGE, error);
          if (status === 401) {
            throw new Error("NVIDIA NIM rejected the request (401 Unauthorized). Check that NVIDIA_API_KEY is set and valid.");
          }
          if (status === 429) {
            throw new Error("NVIDIA NIM rate limit exceeded (429 Too Many Requests). Please wait and try again.");
          }
          throw new Error(`NVIDIA NIM returned a non-200 HTTP response status: ${status} for ${model}. Likely caused by an invalid model or request config.`);
        }
        throw new Error(`Failed to communicate with NVIDIA NIM: ${error.message}`);
      }
      throw error;
    }
  }
}

export default new NvidiaNimClient();
