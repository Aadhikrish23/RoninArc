import { get } from "../../../shared/config";
import { overridable } from "../../../shared/overridable";

// Every value is read when it is used, so whoever starts the backend can set the configuration source first. Nothing here
// throws: an installation with no AI provider configured at all (e.g. a fresh packaged install before the user has set
// anything up) still needs auth/library/launcher/etc. to work. Missing config is logged by `warnIfAIConfigIncomplete()`
// at startup and surfaces as a normal, catchable error only when an actual chat request uses the misconfigured provider
// (see OllamaClient / NvidiaNimClient).
const aiProvider = () => get("AI_PROVIDER") || "ollama";
const milliseconds = (key: string, fallback: number) => {
  const raw = get(key);
  return raw ? parseInt(raw, 10) : fallback;
};

export function warnIfAIConfigIncomplete(): void {
  const provider = aiProvider();
  if (provider !== "ollama" && provider !== "nvidia") {
    console.warn(
      `[AIConfig] AI_PROVIDER must be "ollama" or "nvidia", got "${provider}" -- AI features will be unavailable.`,
    );
  }
  if (provider === "ollama" && (!get("OLLAMA_BASE_URL") || !get("OLLAMA_MODEL"))) {
    console.warn(
      "[AIConfig] OLLAMA_BASE_URL/OLLAMA_MODEL are not set -- AI chat will fail until they're configured.",
    );
  }
  if (provider === "nvidia" && (!get("NVIDIA_API_KEY") || !get("NVIDIA_MODEL"))) {
    console.warn(
      "[AIConfig] NVIDIA_API_KEY/NVIDIA_MODEL are not set -- AI chat will fail until they're configured.",
    );
  }
}

export const AIConfig = overridable({
  get aiProvider() {
    return aiProvider() as "ollama" | "nvidia";
  },

  get ollamaBaseUrl() {
    return get("OLLAMA_BASE_URL") as string;
  },
  get ollamaModel() {
    return get("OLLAMA_MODEL") as string;
  },
  get ollamaTimeout() {
    return milliseconds("OLLAMA_TIMEOUT", 90000);
  },
  get nvidiaApiKey() {
    return get("NVIDIA_API_KEY") as string;
  },
  get nvidiaModel() {
    return get("NVIDIA_MODEL") as string;
  },
  get nvidiaBaseUrl() {
    return get("NVIDIA_BASE_URL") || "https://integrate.api.nvidia.com/v1";
  },
  // 30s: the packaged app has no .env, and a 60s default once left a tester waiting a full minute.
  get nvidiaTimeout() {
    return milliseconds("NVIDIA_TIMEOUT", 30000);
  },
  /**
   * The plain-text answer call. There's already a short reply from the planner to fall back on,
   * so it isn't worth a long wait.
   */
  get nvidiaAnswerTimeout() {
    return milliseconds("NVIDIA_ANSWER_TIMEOUT", 20000);
  },
  /** Tried in order when the main model is slow or failing (same key and endpoint). */
  get nvidiaFallbackModels() {
    return (get("NVIDIA_FALLBACK_MODELS") ?? "nvidia/nemotron-3-ultra-550b-a55b,nvidia/nemotron-3.5-lightning-30b-a3b")
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean);
  },
  /** How long the first model gets before the next one is tried (healthy replies take 1-5s). */
  get nvidiaPrimaryTimeout() {
    return milliseconds("NVIDIA_PRIMARY_TIMEOUT", 6000);
  },
});

export default AIConfig;
