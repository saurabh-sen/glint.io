import type { ModelManifest } from "@glint/shared";

type ModelEntry = ModelManifest["models"][number];

/** Used when the manifest endpoint is unreachable. Sizes are indicative (placeholder). */
export const FALLBACK_MODELS: ModelEntry[] = [
  { id: "qwen-4b", name: "Glint Small (~4B)", minRamGb: 8, sizeBytes: 2_600_000_000, url: "placeholder://qwen-4b", sha256: "placeholder" },
  { id: "qwen-8b", name: "Glint Standard (~8B)", minRamGb: 16, sizeBytes: 5_200_000_000, url: "placeholder://qwen-8b", sha256: "placeholder" },
];

export type TierChoice =
  | { kind: "model"; model: ModelEntry; ramGb: number }
  | { kind: "byok_recommended"; reason: string; ramGb: number };

/**
 * Tier rules (design): Intel → steer to BYOK; < 8 GB → BYOK; 8–15 GB → ~4B; 16 GB+ → ~8–9B.
 * With a manifest, picks the largest model whose minRamGb fits.
 */
export function chooseTier(sys: { ramGb: number; appleSilicon: boolean }, models: ModelEntry[] = FALLBACK_MODELS): TierChoice {
  if (!sys.appleSilicon)
    return { kind: "byok_recommended", reason: "On-device models need Apple Silicon. Use your own key instead.", ramGb: sys.ramGb };
  const fitting = models.filter((m) => m.minRamGb <= sys.ramGb).sort((a, b) => b.minRamGb - a.minRamGb || b.sizeBytes - a.sizeBytes);
  if (fitting.length === 0)
    return { kind: "byok_recommended", reason: `Your Mac has ${sys.ramGb} GB of memory; on-device needs at least 8 GB.`, ramGb: sys.ramGb };
  return { kind: "model", model: fitting[0], ramGb: sys.ramGb };
}

export interface DownloadProgress {
  received: number;
  total: number;
  fraction: number;
}

/**
 * Simulated model download (no real multi-GB transfer in Beta).
 * TODO(model-download): stream from the manifest URL, verify sha256, store under app data, resume support.
 */
export function simulateDownload(
  model: ModelEntry,
  onProgress: (p: DownloadProgress) => void,
  opts: { durationMs?: number; tickMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  const duration = opts.durationMs ?? 6000;
  const tick = opts.tickMs ?? 100;
  const steps = Math.max(1, Math.ceil(duration / tick));
  return new Promise((resolve, reject) => {
    let i = 0;
    const timer = setInterval(() => {
      if (opts.signal?.aborted) {
        clearInterval(timer);
        reject(new Error("Download cancelled"));
        return;
      }
      i++;
      const fraction = Math.min(1, i / steps);
      onProgress({ received: Math.round(model.sizeBytes * fraction), total: model.sizeBytes, fraction });
      if (fraction >= 1) {
        clearInterval(timer);
        resolve();
      }
    }, tick);
  });
}

export const formatBytes = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(0)} MB` : `${Math.round(n / 1e3)} KB`;
