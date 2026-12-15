// window.lobby.openLink(url): a web page in the person's default browser, opened by Lobby on their click. Only an
// https address with no name or password in it goes out; anything else (http, file:, a custom app's scheme, javascript:)
// is refused, so a microapp cannot use the call to start another program or open a file. The preload sends the call
// only right after the person clicked or pressed a key in the frame.

// The address to open, or null when it is not one Lobby opens.
export function webAddress(url: unknown): string | null {
  if (typeof url !== "string" || url.length > 2048) return null;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") return null;
  return parsed.href;
}

// The browser is passed in so this file needs no Electron to read. False when the address was refused or did not open.
export async function openLink(url: unknown, open: (href: string) => Promise<void>): Promise<boolean> {
  const href = webAddress(url);
  if (href === null) return false;
  try { await open(href); return true; } catch { return false; }
}
