// What the board shows in its bar when something can be updated (ADR 0074): a newer Lobby, ready to restart into or out
// to download, and the installed microapps Community has a newer version of. Main builds it; the board only draws it.
export interface UpdateNotice {
  lobby?: { version: string; action: "restart" | "download" };
  apps: { id: string; name: string; to: string }[];
}

// The bar's words: one short label, and a longer line for its tooltip and a screen reader. Undefined: nothing to show.
export function noticeWords(n: UpdateNotice): { label: string; detail: string } | undefined {
  const apps = n.apps.length;
  const appWords = apps === 1 ? `${n.apps[0]!.name} ${n.apps[0]!.to} is available` : `${apps} app updates are available`;
  if (n.lobby !== undefined) {
    const lobby = n.lobby.action === "restart" ? `Lobby ${n.lobby.version} is ready. Restart to update` : `Lobby ${n.lobby.version} is out`;
    return { label: n.lobby.action === "restart" ? "Restart to update" : "Lobby update",
      detail: apps === 0 ? `${lobby}.` : `${lobby}. ${appWords}.` };
  }
  if (apps === 0) return undefined;
  return { label: apps === 1 ? "App update" : `${apps} app updates`, detail: `${appWords}.` };
}
