import { readFileSync } from "node:fs";
import { publish } from "./publish.mjs";

const {
  GITHUB_EVENT_NAME,
  GITHUB_EVENT_PATH,
  GITHUB_REPOSITORY,
  GITHUB_API_URL,
  GITHUB_ACTOR,
  GH_TOKEN,
  TARE_COMMENT_DATA
} = process.env;
if (GITHUB_EVENT_NAME === "pull_request" && TARE_COMMENT_DATA && GH_TOKEN) {
  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"));
  const request = async (method, path, body) => {
    const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: `Bearer ${GH_TOKEN}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json"
      },
      body: body ? JSON.stringify({ body }) : undefined
    });
    if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
    return method === "GET" ? response.json() : undefined;
  };
  try {
    await publish(event.pull_request, GITHUB_REPOSITORY, GITHUB_ACTOR, TARE_COMMENT_DATA, request);
  } catch {
    console.log(
      "::warning::Could not publish tare-mcp comment. Check permissions and the read-only job summary."
    );
  }
}
