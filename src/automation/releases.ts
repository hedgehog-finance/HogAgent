/** Pinned official release metadata verified 2026-11-02. Never resolve latest at runtime. */
export const CUA_VERSION = "0.38.0";
export const PLAYWRIGHT_MCP_VERSION = "0.0.84";
export const PLAYWRIGHT_VERSION = "1.65.0-alpha-2026-10-30";
export interface ReleaseArchive { url: string; integrity: string }
const cuaBase = `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${CUA_VERSION}/`;
function cua(name: string, hash: string): ReleaseArchive {
  return { url: `${cuaBase}cua-driver-rs-${CUA_VERSION}-${name}`, integrity: `sha256:${hash}` };
}
export const CUA_ARCHIVES: Record<string, ReleaseArchive> = {
  "darwin-arm64": cua("darwin-universal.tar.gz", "121cf20cafd2cfa69dd720e8967350c6406b22e558be6889de7a1ae3343b6d4b"),
  "darwin-x64": cua("darwin-universal.tar.gz", "121cf20cafd2cfa69dd720e8967350c6406b22e558be6889de7a1ae3343b6d4b"),
  "linux-arm64": cua("linux-arm64.tar.gz", "ed8a51125ade8807c7717c3dde13d62bd31e6275e6b5e2446cf018d0b01d93b3"),
  "linux-x64": cua("linux-x86_64.tar.gz", "a305cbd531f94d6413c5db300c33df68e3adbe8b92b9604cf8e645c5f6cb1fa3"),
  "win32-arm64": cua("windows-arm64.zip", "c442872360cbb819e288b9f30daa7e3d2693d5945495d1400bcd90af5bd16402"),
  "win32-x64": cua("windows-x86_64.zip", "997f20114ad3db227a854e1e5a886234f76405b155f4af70605d4b7ca4a436a1"),
};
export const PLAYWRIGHT_ARCHIVES: Array<ReleaseArchive & { name: string }> = [
  { name: "@playwright/mcp", url: `https://registry.npmjs.org/@playwright/mcp/-/mcp-${PLAYWRIGHT_MCP_VERSION}.tgz`, integrity: "sha512-weqLrA7/D8MJzNV9/t3Hnjp100tS2sxFXKeb2gH6Nhktqmdfvx5qRA9AZ5Mhjnre1jY0wltsrRK5VZS5NBgcvw==" },
  { name: "playwright", url: `https://registry.npmjs.org/playwright/-/playwright-${PLAYWRIGHT_VERSION}.tgz`, integrity: "sha512-dmAJMVHKzHvMQjn+XDcaq/pxaZ0W6n8i78rwTM+VGRtQ3WBF5ZiSdB1yL/cyoYUGUMwg3jxN65KqC9cERaCbIg==" },
  { name: "playwright-core", url: `https://registry.npmjs.org/playwright-core/-/playwright-core-${PLAYWRIGHT_VERSION}.tgz`, integrity: "sha512-LPMw8B/HRQKMcJeXTqWSrkB/AfCKKmbDQMbu0p7zg8MgibOWaKMjZWR/StAtrQkOxvOmZEju1o1TnPgdoOCwrg==" },
];
