/** Auth headers by server origin, for example `https://mcp.example.com`. */
export type McpCredentials = Record<string, Record<string, string>>;

/**
 * Parses the Action's `mcp-credentials` input: one `<url> <Header>: <value>` per
 * line. Credentials are tied to an address here, in the workflow file, so a
 * change to the repo config can't send one anywhere else. Errors never
 * include the line, which may hold a secret.
 */
export function parseMcpCredentials(text: string): McpCredentials {
  const credentials: McpCredentials = {};
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    const [, url, header, value] = /^(\S+)\s+([A-Za-z0-9-]+):(.*)$/.exec(line.trim()) ?? [];
    if (!url || !header || !URL.canParse(url)) {
      throw new Error(
        `mcp-credentials line ${i + 1} must look like: https://mcp.example.com Authorization: Bearer <token>`,
      );
    }
    if (/^(bearer|basic|token)?$/i.test(value!.trim())) {
      throw new Error(`mcp-credentials line ${i + 1} has no value. Is its secret set in this repository?`);
    }
    credentials[new URL(url).origin] = { ...credentials[new URL(url).origin], [header]: value!.trim() };
  });
  return credentials;
}
