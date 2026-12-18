// The end-to-end tests' outside network: a resolver rule that maps made-up names to a local server, and the one
// certificate that server uses. A packaged app never has it, whatever its environment holds.
export function testNetwork(isPackaged: boolean, env: NodeJS.ProcessEnv): { hostRules: string; certFile: string } | undefined {
  if (isPackaged) return undefined;
  const hostRules = env.LOBBY_TEST_HOST_RULES;
  const certFile = env.LOBBY_TEST_CERT;
  if (!hostRules || !certFile) return undefined;
  return { hostRules, certFile };
}

// The end-to-end tests' Community (ADR 0079): a local .tar.gz, as `git archive` makes it, served in place of GitHub's
// archive a second after it is asked for, so a test sees the fetch. A packaged app never has it.
export function testCommunityArchive(isPackaged: boolean, env: NodeJS.ProcessEnv): string | undefined {
  if (isPackaged) return undefined;
  return env.LOBBY_TEST_COMMUNITY_ARCHIVE || undefined;
}
