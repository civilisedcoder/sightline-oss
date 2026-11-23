/**
 * Create-or-update the single Sightline cost comment on a GitHub pull
 * request or Bitbucket Cloud pull request. Comment-only: the only write calls
 * are "create comment" and "edit our own comment". Nothing else is touched.
 *   GitHub token:    pull-requests: write (issues comments API), contents: read
 *   Bitbucket token: repository access token with Pull requests: Read (`pullrequest`), which
 *                    Bitbucket's API scope reference lists as allowing comments (see docs/terraform-pr-cost.md)
 */

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export interface GitHubTarget {
  host: "github";
  apiUrl: string; // https://api.github.com or GHES https://ghe.example.com/api/v3
  repo: string; // owner/name
  prNumber: number;
  token: string;
}

export interface BitbucketTarget {
  host: "bitbucket";
  apiUrl: string; // https://api.bitbucket.org/2.0
  workspace: string;
  repoSlug: string;
  prId: number;
  token: string;
}

export type CommentTarget = GitHubTarget | BitbucketTarget;

async function call(fetchFn: FetchLike, url: string, method: string, headers: Record<string, string>, body?: unknown) {
  const res = await fetchFn(url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`${method} ${url.replace(/\?.*$/, "")} → HTTP ${res.status}${text ? `: ${text}` : ""}`);
  }
  return res.status === 204 ? undefined : res.json();
}

/** Returns "created" or "updated". */
export async function upsertComment(target: CommentTarget, body: string, fetchFn: FetchLike): Promise<"created" | "updated"> {
  // The first line is the marker (see commentMarker); match on the whole line so titled roots keep separate comments.
  const marker = body.split("\n", 1)[0];
  if (!/^\[\/\/\]: # \(sightline:terraform-plan-cost(:[a-z0-9-]+)?\)$/.test(marker)) throw new Error("comment body is missing the Sightline marker");
  const isMine = (text: string | undefined) => (text ?? "").split("\n", 1)[0] === marker;
  if (target.host === "github") {
    const h = { authorization: `Bearer ${target.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "sightline-terraform-plan-cost" };
    const base = `${target.apiUrl.replace(/\/$/, "")}/repos/${target.repo}`;
    for (let page = 1; page <= 20; page++) {
      const list = (await call(fetchFn, `${base}/issues/${target.prNumber}/comments?per_page=100&page=${page}`, "GET", h)) as { id: number; body?: string }[];
      const mine = list.find((c) => isMine(c.body));
      if (mine) {
        await call(fetchFn, `${base}/issues/comments/${mine.id}`, "PATCH", h, { body });
        return "updated";
      }
      if (list.length < 100) break;
    }
    await call(fetchFn, `${base}/issues/${target.prNumber}/comments`, "POST", h, { body });
    return "created";
  }
  const h = { authorization: `Bearer ${target.token}`, accept: "application/json", "user-agent": "sightline-terraform-plan-cost" };
  const base = `${target.apiUrl.replace(/\/$/, "")}/repositories/${encodeURIComponent(target.workspace)}/${encodeURIComponent(target.repoSlug)}/pullrequests/${target.prId}/comments`;
  let next: string | undefined = `${base}?pagelen=100`;
  for (let i = 0; next && i < 20; i++) {
    const page = (await call(fetchFn, next, "GET", h)) as { values?: { id: number; deleted?: boolean; content?: { raw?: string } }[]; next?: string };
    const mine = (page.values ?? []).find((c) => !c.deleted && isMine(c.content?.raw));
    if (mine) {
      await call(fetchFn, `${base}/${mine.id}`, "PUT", h, { content: { raw: body } });
      return "updated";
    }
    // Only follow pagination links on the same API host, so the token never goes elsewhere.
    next = page.next && page.next.startsWith(target.apiUrl.replace(/\/$/, "") + "/") ? page.next : undefined;
  }
  await call(fetchFn, base, "POST", h, { content: { raw: body } });
  return "created";
}
