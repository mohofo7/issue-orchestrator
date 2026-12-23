import { describe, expect, it } from "vitest";
import { makeIgnoreMatcher, pickRelevantFiles } from "../src/core/repo-context.js";

describe("makeIgnoreMatcher", () => {
  it("always hides secrets, vendored files and its own settings", () => {
    const ignored = makeIgnoreMatcher([]);
    for (const p of [
      ".env",
      ".env.local",
      "apps/web/.env",
      "keys/server.pem",
      "node_modules/x/index.js",
      ".git/config",
      ".orchestrator/config.yml",
      ".orchestrator/skills/tests/SKILL.md",
    ]) {
      expect(ignored(p), p).toBe(true);
    }
    expect(ignored("src/index.ts")).toBe(false);
  });

  it("adds the repo's own patterns", () => {
    const ignored = makeIgnoreMatcher(["docs/**", "*.lock"]);
    expect(ignored("docs/guide.md")).toBe(true);
    expect(ignored("yarn.lock")).toBe(true);
    expect(ignored("src/docs.ts")).toBe(false);
  });
});

describe("pickRelevantFiles", () => {
  const paths = ["README.md", "package.json", "src/auth/login.ts", "src/auth/logout.ts", "src/billing/invoice.ts"];

  it("puts mentioned paths first, then overview files, then word matches", () => {
    const picked = pickRelevantFiles(
      { number: 1, title: "Login fails", body: "See src/billing/invoice.ts too", author: "a" },
      paths,
    );
    expect(picked.slice(0, 3)).toEqual(["src/billing/invoice.ts", "README.md", "package.json"]);
    expect(picked).toContain("src/auth/login.ts");
    expect(picked).not.toContain("src/auth/logout.ts");
  });
});
