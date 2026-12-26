import type { ElectronApplication, Page } from "@playwright/test";

export function smokeCommand(app: ElectronApplication, page: Page, home: string, options?: { extra?: Record<string, string>; tools?: boolean }):
  Promise<{ button: string; detail: string; code: string | null }>;
