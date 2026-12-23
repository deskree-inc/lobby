// The link of a Claude artifact, as claude.ai's address bar and Share give it (ADR 0087). Only the artifact's own id is
// kept: a query, an anchor, or anything else around it is dropped, so what reaches Claude Code is an address of this
// one shape and nothing the text it was pasted with could add.
export const NOT_A_LINK = "Paste an artifact's link, like https://claude.ai/artifact/…";

export function artifactLink(text: string): string | undefined {
  try {
    const url = new URL(text.trim());
    if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return undefined;
    if (url.hostname !== "claude.ai" && url.hostname !== "www.claude.ai") return undefined;
    const path = /^\/(?:code\/)?artifact\/[A-Za-z0-9_-]{8,64}(?=\/?$)/.exec(url.pathname);
    return path === null ? undefined : `https://claude.ai${path[0]}`;
  } catch {
    return undefined;
  }
}
