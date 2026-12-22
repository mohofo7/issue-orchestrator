/** Settings managed in the dashboard (server mode only): config, prompts, skills and MCP servers. */
import { z } from "zod";
import type { McpServer } from "../agent/mcp.js";
import type { Skill } from "../agent/skills.js";
import type { RepoConfigInput } from "../config/repo-config.js";
import type { SettingsStore } from "../plugins/types.js";
import { createSecretBox, type SecretBox } from "./secrets.js";

/** Settings that apply to every repo. */
export const GLOBAL_SCOPE = "global";
/** One repo's settings. Keyed by GitHub's repo ID, so they survive a rename and never pass to a new repo of the same name. */
export const repoScope = (repoId: number) => `repo:${repoId}`;

const slug = z
  .string()
  .max(32)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, numbers and single hyphens.");

export const skillSchema = z.object({
  name: slug,
  description: z.string().trim().min(1, "Say when the agent should use this skill.").max(500),
  body: z.string().trim().min(1, "Write the instructions.").max(50_000),
});

export const mcpServerSchema = z.object({
  name: slug,
  url: z.url({ protocol: /^https?$/, error: "Enter an http or https URL." }),
  /** The header that carries the credential. */
  header: z
    .string()
    .regex(/^[A-Za-z0-9-]+$/, "Enter a header name, for example Authorization.")
    .default("Authorization"),
  /** Repos that may use this server. None by default. */
  repos: z.array(z.object({ id: z.number(), name: z.string() })).default([]),
  /** Tools the agent may call. None by default. */
  tools: z.array(z.string()).default([]),
});
export type McpServerInput = z.infer<typeof mcpServerSchema>;

const storedMcpServerSchema = mcpServerSchema.extend({ sealedCredential: z.string().optional() });
export type StoredMcpServer = z.infer<typeof storedMcpServerSchema>;

export interface RepoSettings {
  /** Config layers, lowest priority first. The repo's yml goes on top. */
  config: RepoConfigInput[];
  skills: Skill[];
  mcpServers: McpServer[];
}

export class Settings {
  private readonly box: SecretBox;

  constructor(
    private readonly store: SettingsStore,
    secret: string,
  ) {
    this.box = createSecretBox(secret);
  }

  /** Everything that applies to one repo, with repo skills replacing shared ones of the same name. */
  async forRepo(repoId: number): Promise<RepoSettings> {
    const scopes = [GLOBAL_SCOPE, repoScope(repoId)];
    const [config, skills, servers] = await Promise.all([
      Promise.all(scopes.map((s) => this.getConfig(s))),
      Promise.all(scopes.map((s) => this.listSkills(s))),
      this.listMcpServers(),
    ]);
    return {
      config,
      skills: [...new Map(skills.flat().map((s) => [s.name, s])).values()],
      mcpServers: servers
        .filter((s) => s.tools.length > 0 && s.repos.some((r) => r.id === repoId))
        .map((s) => this.connection(s)),
    };
  }

  async getConfig(scope: string): Promise<RepoConfigInput> {
    const record = (await this.store.list(scope)).find((r) => r.key === "config");
    return record ? (JSON.parse(record.value) as RepoConfigInput) : {};
  }

  /** `config` must already be valid for repoConfigSchema. */
  saveConfig(scope: string, config: RepoConfigInput, updatedBy: string): Promise<void> {
    return this.store.set(scope, "config", JSON.stringify(config), updatedBy);
  }

  async listSkills(scope: string): Promise<Skill[]> {
    return (await this.listPrefix(scope, "skill:")).map((value) => skillSchema.parse(value));
  }

  saveSkill(scope: string, skill: Skill, updatedBy: string): Promise<void> {
    return this.store.set(scope, `skill:${skill.name}`, JSON.stringify(skill), updatedBy);
  }

  deleteSkill(scope: string, name: string): Promise<void> {
    return this.store.delete(scope, `skill:${name}`);
  }

  async listMcpServers(): Promise<StoredMcpServer[]> {
    return (await this.listPrefix(GLOBAL_SCOPE, "mcp:")).map((value) => storedMcpServerSchema.parse(value));
  }

  /** Saves a server. Without a new `credential`, the saved one is kept. */
  async saveMcpServer(server: McpServerInput, credential: string | undefined, updatedBy: string): Promise<void> {
    const existing = (await this.listMcpServers()).find((s) => s.name === server.name);
    const sealedCredential = credential ? this.box.encrypt(credential) : existing?.sealedCredential;
    const stored: StoredMcpServer = { ...server, ...(sealedCredential ? { sealedCredential } : {}) };
    await this.store.set(GLOBAL_SCOPE, `mcp:${server.name}`, JSON.stringify(stored), updatedBy);
  }

  deleteMcpServer(name: string): Promise<void> {
    return this.store.delete(GLOBAL_SCOPE, `mcp:${name}`);
  }

  /** What the agent needs to connect. The credential is only decrypted when `headers()` is called. */
  connection({ name, url, tools, header, sealedCredential }: StoredMcpServer): McpServer {
    return {
      name,
      url,
      tools,
      headers: () => {
        if (!sealedCredential) return {};
        try {
          return { [header]: this.box.decrypt(sealedCredential) };
        } catch {
          throw new Error(
            `Can't read the saved credential for MCP server "${name}". If ISSUEORCHESTRATOR_SECRET changed, enter the credential again in the dashboard.`,
          );
        }
      },
    };
  }

  private async listPrefix(scope: string, prefix: string): Promise<unknown[]> {
    return (await this.store.list(scope)).filter((r) => r.key.startsWith(prefix)).map((r) => JSON.parse(r.value));
  }
}
