// Re-use the s5 drivers (read-only import). Playwright engines headless; real Chrome raw CDP --headless=new.
export { CdpChrome, PwEngine, makeDriver, ENGINES, sleep } from '../s5-platform/lib.mjs';
export const BASE = 'http://127.0.0.1:5307';
