import { randomUUID } from "node:crypto";

/**
 * In-memory stand-in for the Microsoft Graph endpoints the provisioning
 * adapter and file store use. Hand `fake.fetch` to GraphClient. Used by tests
 * and the synthetic demo; it models only the behaviour those rely on.
 */

interface FakeItem {
  id: string;
  name: string;
  folder: boolean;
  children: Map<string, FakeItem>;
  content?: Uint8Array;
  fields: Record<string, unknown>;
  webUrl: string;
}
interface FakeList {
  id: string;
  displayName: string;
  description?: string;
  template: string;
  columns: { id: string; name: string; definition: Record<string, unknown> }[];
  driveId?: string;
  webUrl: string;
}
interface FakeSite {
  id: string;
  path: string;
  name: string;
  template: string;
  webUrl: string;
  lists: FakeList[];
}
interface Upload {
  driveId: string;
  path: string;
  total: number;
  received: Uint8Array[];
}

export interface RecordedRequest {
  method: string;
  url: string;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const notFound = (what: string) => json(404, { error: { code: "itemNotFound", message: `${what} not found` } });

export class FakeGraph {
  readonly sites = new Map<string, FakeSite>();
  readonly drives = new Map<string, FakeItem>();
  readonly requests: RecordedRequest[] = [];
  private readonly uploads = new Map<string, Upload>();
  private readonly failures: { match: RegExp; status: number; times: number }[] = [];
  /** Sites a test pre-creates are found; others need POST /beta/sites. */
  operationPolls = 1;

  constructor(readonly hostname = "contoso-demo.example") {}

  /** Make the next `times` requests whose "METHOD url" matches fail with `status`. */
  failNext(match: RegExp, status: number, times = 1): void {
    this.failures.push({ match, status, times });
  }

  addSite(slug: string, name = slug): FakeSite {
    const site: FakeSite = {
      id: `${this.hostname},${randomUUID()},${randomUUID()}`,
      path: `sites/${slug}`,
      name,
      template: "sts",
      webUrl: `https://${this.hostname}/sites/${slug}`,
      lists: [],
    };
    this.sites.set(site.path, site);
    return site;
  }

  site(slug: string): FakeSite | undefined {
    return this.sites.get(`sites/${slug}`);
  }

  /** Item at a path inside a drive, e.g. "Folder/Sub/file.txt". */
  item(driveId: string, path: string): FakeItem | undefined {
    let node = this.drives.get(driveId);
    for (const part of path.split("/").filter(Boolean)) node = node?.children.get(part.toLowerCase());
    return node;
  }

  fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const method = (init.method ?? "GET").toUpperCase();
    this.requests.push({ method, url });
    const failure = this.failures.find((f) => f.times > 0 && f.match.test(`${method} ${url}`));
    if (failure) {
      failure.times -= 1;
      return json(failure.status, { error: { code: "injected", message: "Injected failure" } }, failure.status === 429 ? { "retry-after": "0" } : {});
    }
    const u = new URL(url);
    if (u.pathname.startsWith("/upload/")) return this.uploadChunk(u.pathname.slice("/upload/".length), init);
    const path = decodeURIComponent(u.pathname);
    const m = /^\/(v1\.0|beta)(\/.*)$/.exec(path);
    if (!m) return notFound(path);
    const [, version, rest] = m as unknown as [string, string, string];
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    return this.route(method, version, rest, u, body, init);
  };

  private route(method: string, version: string, p: string, u: URL, body: Record<string, unknown> | undefined, init: RequestInit): Response {
    let m: RegExpExecArray | null;
    if (version === "beta") {
      if (method === "POST" && p === "/sites") return this.createSite(body ?? {});
      if (method === "GET" && /^\/sites\/getOperationStatus/.test(p)) {
        this.operationPolls -= 1;
        return json(200, { status: this.operationPolls >= 0 ? "running" : "succeeded" });
      }
      return notFound(p);
    }
    if ((m = /^\/sites\/([^:/]+):\/(.+)$/.exec(p)) && method === "GET") {
      const site = this.sites.get(m[2]!);
      return site && m[1] === this.hostname ? json(200, { id: site.id, webUrl: site.webUrl, displayName: site.name }) : notFound("site");
    }
    if ((m = /^\/sites\/([^/]+)\/lists$/.exec(p))) {
      const site = this.siteById(m[1]!);
      if (!site) return notFound("site");
      if (method === "GET") return json(200, { value: site.lists.map((l) => ({ id: l.id, displayName: l.displayName, webUrl: l.webUrl })) });
      if (method === "POST") return this.createList(site, body ?? {});
    }
    if ((m = /^\/sites\/([^/]+)\/lists\/([^/]+)\/columns$/.exec(p))) {
      const list = this.siteById(m[1]!)?.lists.find((l) => l.id === m![2]);
      if (!list) return notFound("list");
      if (method === "GET") return json(200, { value: list.columns.map((c) => ({ id: c.id, name: c.name })) });
      if (method === "POST") {
        const name = String(body?.name ?? "");
        if (list.columns.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
          return json(409, { error: { code: "nameAlreadyExists", message: "Column exists" } });
        }
        const col = { id: randomUUID(), name, definition: body ?? {} };
        list.columns.push(col);
        return json(201, { id: col.id, name });
      }
    }
    if ((m = /^\/sites\/([^/]+)\/lists\/([^/]+)\/drive$/.exec(p)) && method === "GET") {
      const list = this.siteById(m[1]!)?.lists.find((l) => l.id === m![2]);
      return list?.driveId ? json(200, { id: list.driveId }) : notFound("drive");
    }
    if ((m = /^\/drives\/([^/]+)\/root\/children$/.exec(p)) && method === "POST") return this.createChild(m[1]!, "", body ?? {});
    if ((m = /^\/drives\/([^/]+)\/root:\/(.+):\/children$/.exec(p)) && method === "POST") return this.createChild(m[1]!, m[2]!, body ?? {});
    if ((m = /^\/drives\/([^/]+)\/root:\/(.+):\/content$/.exec(p)) && method === "PUT") {
      return this.writeFile(m[1]!, m[2]!, toBytes(init.body), u.searchParams.get("@microsoft.graph.conflictBehavior") ?? "replace");
    }
    if ((m = /^\/drives\/([^/]+)\/root:\/(.+):\/createUploadSession$/.exec(p)) && method === "POST") {
      const id = randomUUID();
      this.uploads.set(id, { driveId: m[1]!, path: m[2]!, total: -1, received: [] });
      return json(200, { uploadUrl: `https://upload.${this.hostname}/upload/${id}` });
    }
    if ((m = /^\/drives\/([^/]+)\/root:\/(.+)$/.exec(p)) && method === "GET") {
      const item = this.item(m[1]!, m[2]!);
      return item ? json(200, view(item)) : notFound("item");
    }
    if ((m = /^\/drives\/([^/]+)\/items\/([^/]+)\/listItem\/fields$/.exec(p)) && method === "PATCH") {
      const item = this.findById(m[1]!, m[2]!);
      if (!item) return notFound("item");
      Object.assign(item.fields, body);
      return json(200, item.fields);
    }
    return json(400, { error: { code: "unsupported", message: `${method} ${p} is not modelled by FakeGraph` } });
  }

  private siteById(id: string): FakeSite | undefined {
    return [...this.sites.values()].find((s) => s.id === id);
  }

  private createSite(body: Record<string, unknown>): Response {
    const webUrl = new URL(String(body.webUrl));
    if (webUrl.hostname !== this.hostname) return json(400, { error: { code: "invalidRequest", message: "Wrong host" } });
    const slug = webUrl.pathname.replace(/^\/sites\//, "");
    if (this.site(slug)) return json(409, { error: { code: "nameAlreadyExists", message: "Site exists" } });
    const site = this.addSite(slug, String(body.name));
    site.template = String(body.template ?? "sts");
    return json(202, { id: site.id }, { location: `https://graph.microsoft.com/beta/sites/getOperationStatus(operationId='${randomUUID()}')` });
  }

  private createList(site: FakeSite, body: Record<string, unknown>): Response {
    const displayName = String(body.displayName ?? "");
    if (site.lists.some((l) => l.displayName.toLowerCase() === displayName.toLowerCase())) {
      return json(409, { error: { code: "nameAlreadyExists", message: "List exists" } });
    }
    const template = String((body.list as { template?: string } | undefined)?.template ?? "genericList");
    const list: FakeList = {
      id: randomUUID(),
      displayName,
      template,
      columns: [],
      webUrl: `${site.webUrl}/${encodeURIComponent(displayName)}`,
      ...(body.description ? { description: String(body.description) } : {}),
    };
    if (template === "documentLibrary") {
      list.driveId = `b!${randomUUID()}`;
      this.drives.set(list.driveId, { id: randomUUID(), name: "root", folder: true, children: new Map(), fields: {}, webUrl: list.webUrl });
    }
    site.lists.push(list);
    return json(201, { id: list.id, displayName, webUrl: list.webUrl });
  }

  private createChild(driveId: string, parentPath: string, body: Record<string, unknown>): Response {
    const parent = this.item(driveId, parentPath);
    if (!parent?.folder) return notFound("parent");
    const name = String(body.name ?? "");
    if (parent.children.has(name.toLowerCase())) return json(409, { error: { code: "nameAlreadyExists", message: "Item exists" } });
    const child: FakeItem = { id: randomUUID(), name, folder: true, children: new Map(), fields: {}, webUrl: `${parent.webUrl}/${encodeURIComponent(name)}` };
    parent.children.set(name.toLowerCase(), child);
    return json(201, view(child));
  }

  private writeFile(driveId: string, path: string, content: Uint8Array, conflict: string): Response {
    const parts = path.split("/").filter(Boolean);
    const name = parts.pop()!;
    const parent = this.item(driveId, parts.join("/"));
    if (!parent?.folder) return notFound("parent");
    const existing = parent.children.get(name.toLowerCase());
    if (existing && conflict === "fail") return json(409, { error: { code: "nameAlreadyExists", message: "File exists" } });
    const file: FakeItem = existing ?? { id: randomUUID(), name, folder: false, children: new Map(), fields: {}, webUrl: `${parent.webUrl}/${encodeURIComponent(name)}` };
    file.content = content;
    parent.children.set(name.toLowerCase(), file);
    return json(existing ? 200 : 201, view(file));
  }

  private uploadChunk(id: string, init: RequestInit): Response {
    const upload = this.uploads.get(id);
    if (!upload) return notFound("upload session");
    if (new Headers(init.headers).has("authorization")) return json(401, { error: { code: "unauthenticated", message: "Upload URLs take no token" } });
    const range = /bytes (\d+)-(\d+)\/(\d+)/.exec(new Headers(init.headers).get("content-range") ?? "");
    if (!range) return json(400, { error: { code: "invalidRange", message: "Content-Range required" } });
    upload.total = Number(range[3]);
    upload.received.push(toBytes(init.body));
    const got = upload.received.reduce((n, c) => n + c.byteLength, 0);
    if (got < upload.total) return json(202, { nextExpectedRanges: [`${got}-`] });
    this.uploads.delete(id);
    const all = new Uint8Array(got);
    let off = 0;
    for (const c of upload.received) {
      all.set(c, off);
      off += c.byteLength;
    }
    return this.writeFile(upload.driveId, decodeURIComponent(upload.path), all, "fail");
  }

  private findById(driveId: string, id: string): FakeItem | undefined {
    const walk = (n: FakeItem | undefined): FakeItem | undefined => {
      if (!n) return undefined;
      if (n.id === id) return n;
      for (const c of n.children.values()) {
        const f = walk(c);
        if (f) return f;
      }
      return undefined;
    };
    return walk(this.drives.get(driveId));
  }
}

function view(item: FakeItem): Record<string, unknown> {
  return {
    id: item.id,
    name: item.name,
    webUrl: item.webUrl,
    ...(item.folder ? { folder: { childCount: item.children.size } } : { file: {}, size: item.content?.byteLength ?? 0 }),
  };
}

function toBytes(body: unknown): Uint8Array {
  if (body instanceof Uint8Array) return body;
  if (typeof body === "string") return new TextEncoder().encode(body);
  return new Uint8Array();
}
