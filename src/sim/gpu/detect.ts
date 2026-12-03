/** True when the browser can give us a WebGPU adapter (checked once). */
let cached: Promise<boolean> | null = null;
export function hasWebGpu(timeoutMs = 1500): Promise<boolean> {
  cached ??= (async () => {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    if (!gpu) return false;
    const adapter = await Promise.race([gpu.requestAdapter().catch(() => null), new Promise((r) => setTimeout(() => r(null), timeoutMs))]);
    return !!adapter;
  })();
  return cached;
}
