// Keep in the menu bar (widget board plan Task 112): an icon in the menu bar, titled with the number of sessions waiting
// on the person when that is above zero, the count the glance shows. Its menu opens Lobby or quits. The icon is reached
// only through the seam index.ts gives, so nothing here imports Electron and the tests use a fake. The icon is not a
// window, so Lobby still has one window of its own (ADR 0020).

export interface TraySeam { show(icon: string, title: string, menu: { label: string; click(): void }[]): void; hide(): void }

// The template image's file name in Lobby's resources folder; index.ts joins it onto that folder. It is drawn from
// icon/tray.svg by `pnpm --filter lobby icon`, the app icon's arrows in black.
const ICON = "trayTemplate.png";

export function createMenuBar(deps: { tray: TraySeam; waiting(): number; onWaiting(cb: (n: number) => void): () => void; openLobby(): void; quit(): void }): {
  set(on: boolean): void;
} {
  const { tray } = deps;
  const menu = [{ label: "Open Lobby", click: deps.openLobby }, { label: "Quit", click: deps.quit }];
  let on = false;
  let count = deps.waiting();

  const show = () => tray.show(ICON, count > 0 ? String(count) : "", menu);
  deps.onWaiting((n) => {
    count = n;
    if (on) show();
  });

  return {
    set(next) {
      if (next === on) return;
      on = next;
      if (on) show();
      else tray.hide();
    },
  };
}
