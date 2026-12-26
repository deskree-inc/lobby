import type { ElectronApplication, Page } from "@playwright/test";

export function smokeCommand(app: ElectronApplication, page: Page, home: string, options: { probe?: string; extra?: Record<string, string> }):
  Promise<{ button: string; detail: string; code: string | null }>;
