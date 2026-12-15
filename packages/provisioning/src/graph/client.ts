/** Minimal fetch signature, so tests and other runtimes can supply their own. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Supplies access tokens for a resource scope, e.g. "https://graph.microsoft.com/.default". */
export interface TokenProvider {
  getToken(scope: string): Promise<string>;
}

export class GraphError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "GraphError";
  }
}

export interface GraphClientOptions {
  readonly tokens: TokenProvider;
  readonly fetch?: FetchLike;
  readonly baseUrl?: string;
  /** Retries for throttling (429) and transient errors (502, 503, 504). Default 4. */
  readonly maxRetries?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface GraphRequest {
  readonly version?: "v1.0" | "beta";
  readonly body?: unknown;
  /** Raw bytes body; sent instead of JSON. */
  readonly bytes?: Uint8Array;
  readonly headers?: Readonly<Record<string, string>>;
  /** Absolute URL (e.g. an upload session URL). */
  readonly absolute?: boolean;
  /** Do not send the Authorization header (pre-authenticated URLs). */
  readonly anonymous?: boolean;
}

export interface GraphResponse<T> {
  readonly status: number;
  readonly headers: Headers;
  readonly body: T;
}

const RETRYABLE = new Set([429, 502, 503, 504]);
export const GRAPH_SCOPE = "https://graph.microsoft.com/.default";

/** Thin Microsoft Graph REST client: auth, JSON, retries with Retry-After, typed errors. */
export class GraphClient {
  private readonly fetch: FetchLike;
  private readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: GraphClientOptions) {
    this.fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.baseUrl = (options.baseUrl ?? "https://graph.microsoft.com").replace(/\/$/, "");
    this.maxRetries = options.maxRetries ?? 4;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  url(path: string, version: "v1.0" | "beta" = "v1.0"): string {
    return `${this.baseUrl}/${version}${path.startsWith("/") ? path : `/${path}`}`;
  }

  async request<T = Record<string, unknown>>(method: string, path: string, req: GraphRequest = {}): Promise<GraphResponse<T>> {
    const url = req.absolute ? path : this.url(path, req.version);
    const headers: Record<string, string> = { Accept: "application/json", ...(req.headers ?? {}) };
    let body: NonNullable<RequestInit["body"]> | undefined;
    if (req.bytes) {
      body = req.bytes as unknown as NonNullable<RequestInit["body"]>;
      headers["Content-Type"] ??= "application/octet-stream";
    } else if (req.body !== undefined) {
      body = JSON.stringify(req.body);
      headers["Content-Type"] = "application/json";
    }
    for (let attempt = 0; ; attempt++) {
      if (!req.anonymous) headers.Authorization = `Bearer ${await this.options.tokens.getToken(GRAPH_SCOPE)}`;
      const res = await this.fetch(url, { method, headers, ...(body !== undefined ? { body } : {}) });
      if (RETRYABLE.has(res.status) && attempt < this.maxRetries) {
        const retryAfter = Number(res.headers.get("retry-after"));
        await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt);
        continue;
      }
      const text = await res.text();
      let parsed: unknown = undefined;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }
      if (!res.ok) {
        const err = (parsed as { error?: { code?: string; message?: string } } | undefined)?.error;
        throw new GraphError(
          res.status,
          err?.code ?? `http_${res.status}`,
          `${method} ${url} failed with ${res.status}: ${err?.message ?? (typeof parsed === "string" ? parsed : "no detail")}`,
          res.headers.get("request-id") ?? undefined,
        );
      }
      return { status: res.status, headers: res.headers, body: parsed as T };
    }
  }

  /** GET that returns undefined on 404. */
  async find<T = Record<string, unknown>>(path: string, req: GraphRequest = {}): Promise<T | undefined> {
    try {
      return (await this.request<T>("GET", path, req)).body;
    } catch (e) {
      if (e instanceof GraphError && e.status === 404) return undefined;
      throw e;
    }
  }

  /** Follow @odata.nextLink and collect every "value" item. */
  async list<T>(path: string, req: GraphRequest = {}): Promise<T[]> {
    const out: T[] = [];
    let next: string | undefined = path;
    let absolute = req.absolute ?? false;
    while (next) {
      const page: { value?: T[]; "@odata.nextLink"?: string } = (
        await this.request<{ value?: T[]; "@odata.nextLink"?: string }>("GET", next, { ...req, absolute })
      ).body;
      out.push(...(page.value ?? []));
      next = page["@odata.nextLink"];
      absolute = true;
    }
    return out;
  }
}

/** Encode a slash-separated path for a Graph path segment ("root:/a/b:"). */
export function encodePath(path: string): string {
  return path
    .split("/")
    .filter((p) => p !== "")
    .map(encodeURIComponent)
    .join("/");
}
