/** One changed file in a pull request. `patch` is missing for binary and very large files. */
export interface ChangedFile {
  path: string;
  status: string;
  patch?: string;
}

/**
 * Puts the new file's line number in front of each line of a patch, and collects
 * those numbers: they are the only lines GitHub accepts inline comments on.
 */
export function numberPatch(patch: string): { text: string; lines: Set<number> } {
  const lines = new Set<number>();
  let next = 0;
  const text = patch
    .split("\n")
    .map((line) => {
      const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
      if (hunk) {
        next = Number(hunk[1]);
        return line;
      }
      if (!line.startsWith("+") && !line.startsWith(" ")) return `     ${line}`; // deleted, or "\ No newline"
      lines.add(next);
      return `${String(next++).padStart(4)} ${line}`;
    })
    .join("\n");
  return { text, lines };
}
