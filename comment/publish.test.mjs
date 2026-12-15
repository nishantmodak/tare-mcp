import { it, expect } from "vitest";
import { publish } from "./publish.mjs";
const repo = "example/catalog";
const pr = {
  number: 42,
  user: { login: "owner" },
  head: { sha: "a", repo: { full_name: repo } },
  base: { sha: "b", repo: { full_name: repo } },
  state: "open"
};
function data(tokens = 120) {
  return JSON.stringify({
    tokenizer: "claude",
    profiles: [
      {
        profile: "standard",
        tokens,
        base: 100,
        budget: 105,
        tools: 3,
        failed: tokens > 105,
        changes:
          tokens === 100
            ? []
            : [
                {
                  server: "test",
                  tool: "x@me\n|<link>",
                  path: "/schema/description",
                  base: 10,
                  head: tokens - 90
                }
              ]
      }
    ]
  });
}
it("creates once, ignores repeats, updates the bot comment, and clears stale results after a revert", async () => {
  const comments = [{ id: 19, user: { login: "other" }, body: "<!-- tare-mcp:pr-cost:v1 -->" }];
  const writes = [];
  const api = async (method, path, body) => {
    if (method === "GET") return path.startsWith("pulls/") ? pr : comments;
    writes.push([method, path]);
    if (method === "POST") comments.push({ id: 20, user: { login: "github-actions[bot]" }, body });
    else comments[1].body = body;
  };
  const run = (n) => publish(pr, repo, "author", data(n), api);
  await run(100);
  expect(writes).toEqual([]);
  await run(120);
  await run(120);
  expect(comments[1].body).toContain("Failed");
  expect(comments[1].body).toContain("10 → 30 (+20)");
  expect(comments[1].body).not.toMatch(/@me|<link>/);
  await run(102);
  expect(comments[1].body).toContain("Passed");
  await run(100);
  await run(100);
  expect(comments[1].body).toContain("No remaining");
  expect(writes).toEqual([
    ["POST", "issues/42/comments"],
    ["PATCH", "issues/comments/20"],
    ["PATCH", "issues/comments/20"]
  ]);
});
it("never writes for forks, Dependabot, stale or closed PRs, empty outputs or malformed counts", async () => {
  let reads = 0;
  const api = async (method, path) => {
    expect(method).toBe("GET");
    reads++;
    return path.startsWith("pulls/") ? pr : [];
  };
  await publish(pr, repo, "dependabot[bot]", data(), api);
  await publish({ ...pr, head: { repo: { full_name: "fork" } } }, repo, "author", data(), api);
  await publish(pr, repo, "author", "", api);
  await expect(publish(pr, repo, "author", data(-1), api)).rejects.toThrow();
  expect(reads).toBe(0);
  for (const current of [
    { ...pr, state: "closed" },
    { ...pr, base: { sha: "c" } },
    { ...pr, head: { sha: "c" } }
  ]) {
    await publish(pr, repo, "author", data(), async (method, path) => {
      expect(method).toBe("GET");
      return path.startsWith("pulls/") ? current : [];
    });
  }
});
