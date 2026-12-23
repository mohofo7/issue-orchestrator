/**
 * Auth headers by server origin, for example `https://mcp.example.com`, and
 * environment variables by command line, for example `npx -y docs-mcp@1.2.3`.
 */
export type McpCredentials = Record<string, Record<string, string>>;

/**
 * Parses the Action's `mcp-credentials` input: one `<url> <Header>: <value>` or
 * `<command line> <VARIABLE>=<value>` per line. Credentials are tied to an
 * address or a command here, in the workflow file, so a change to the repo
 * config can't give one to anything else. Errors never include the line, which
 * may hold a secret.
 */
export function parseMcpCredentials(text: string): McpCredentials {
  const credentials: McpCredentials = {};
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    const [, url, header, value] = /^(\S+)\s+([A-Za-z0-9-]+):(.*)$/.exec(line.trim()) ?? [];
    const add = (key: string, name: string, secret: string) => {
      if (/^(bearer|basic|token)?$/i.test(secret.trim())) {
        throw new Error(`mcp-credentials line ${i + 1} has no value. Is its secret set in this repository?`);
      }
      credentials[key] = { ...credentials[key], [name]: secret.trim() };
    };
    if (url && header && URL.canParse(url)) return add(new URL(url).origin, header, value!);
    const [, command, variable, secret] = /^(.+?)\s+([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim()) ?? [];
    if (command && variable && !command.includes("://")) return add(commandKey(command), variable, secret!);
    throw new Error(
      `mcp-credentials line ${i + 1} must look like: https://mcp.example.com Authorization: Bearer <token>, ` +
        "or for a server with a command: npx -y docs-mcp@1.2.3 API_KEY=<token>",
    );
  });
  return credentials;
}

/** A command line as it appears in the credentials, whatever its spacing. */
export const commandKey = (commandLine: string) => commandLine.trim().split(/\s+/).join(" ");
