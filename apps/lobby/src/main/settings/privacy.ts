// The Privacy page's calls (widget board plan Task 113): clear Lobby's own session list and record of opens, list the
// agent settings backups that exist, and show them or Lobby's folder in Finder. Every path is the caller's, never the
// page's, and nothing here deletes, moves or writes a backup or a harness settings file.
import { statSync } from "node:fs";
import { clearOpens } from "../opens";
import type { SessionsService } from "../sessions";

// How Finder is reached: the real one is given in index.ts, and tests give a fake.
export interface FinderSeam { reveal(path: string): void; open(dir: string): void }

export function createPrivacy(deps: {
  dir: string; sessions: SessionsService; backups(): string[]; finder: FinderSeam; today(): string;
}): {
  clearSessions(): Promise<void>;
  clearOpens(): Promise<void>;
  backups(): string[];
  showBackups(): void;
  showFolder(): void;
} {
  // Each candidate that is a file now, in the order given.
  function backups(): string[] {
    return deps.backups().filter((path) => {
      try {
        return statSync(path).isFile();
      } catch {
        return false;
      }
    });
  }

  return {
    clearSessions: () => deps.sessions.clear(),
    clearOpens: () => clearOpens(deps.dir, deps.today()),
    backups,
    showBackups() {
      for (const path of backups()) deps.finder.reveal(path);
    },
    showFolder() {
      deps.finder.open(deps.dir);
    },
  };
}
