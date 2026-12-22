import { z } from "zod";
import { splitList } from "../config/app-config.js";

const dashboardConfigSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string("Set GITHUB_CLIENT_SECRET to use the dashboard."),
  secret: z
    .string("Set ISSUEORCHESTRATOR_SECRET to use the dashboard.")
    .min(32, "ISSUEORCHESTRATOR_SECRET must have at least 32 characters. Try: openssl rand -hex 32"),
  databaseUrl: z.string().default("sqlite:data/issueorchestrator.db"),
  /** GitHub logins, in lower case, that manage shared settings and MCP servers. */
  admins: z.array(z.string()),
});

export type DashboardConfig = z.infer<typeof dashboardConfigSchema>;

/** The dashboard is on when GITHUB_CLIENT_ID is set, and then the other settings must be right. */
export function dashboardConfigFromEnv(env: NodeJS.ProcessEnv = process.env): DashboardConfig | null {
  const read = (name: string) => env[name]?.trim() || undefined;
  const clientId = read("GITHUB_CLIENT_ID");
  if (!clientId) return null;
  const result = dashboardConfigSchema.safeParse({
    clientId,
    clientSecret: read("GITHUB_CLIENT_SECRET"),
    secret: read("ISSUEORCHESTRATOR_SECRET"),
    databaseUrl: read("ISSUEORCHESTRATOR_DATABASE_URL"),
    admins: splitList(env.ISSUEORCHESTRATOR_ADMINS?.toLowerCase()),
  });
  if (!result.success) throw new Error(result.error.issues.map((i) => i.message).join(" "));
  return result.data;
}
