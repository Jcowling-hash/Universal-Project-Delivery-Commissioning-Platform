import { createPrivateKey, randomUUID, sign, X509Certificate } from "node:crypto";
import type { FetchLike, TokenProvider } from "./client.js";

/**
 * App-only credentials for one directory (one Microsoft 365 tenant). Each
 * platform tenant links its own directory, so tokens never cross tenants.
 * Certificates are preferred: SharePoint app-only access requires them.
 */
export type ClientCredential =
  | { readonly type: "certificate"; readonly certificatePem: string; readonly privateKeyPem: string }
  | { readonly type: "secret"; readonly secret: string };

export interface ClientCredentialsOptions {
  readonly directoryTenantId: string;
  readonly clientId: string;
  readonly credential: ClientCredential;
  readonly authority?: string;
  readonly fetch?: FetchLike;
  readonly now?: () => number;
}

const b64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");

/** OAuth 2.0 client credentials flow against the Microsoft identity platform, with token caching. */
export class ClientCredentialsTokenProvider implements TokenProvider {
  private readonly cache = new Map<string, { token: string; expiresAt: number }>();
  private readonly authority: string;
  private readonly fetch: FetchLike;
  private readonly now: () => number;

  constructor(private readonly options: ClientCredentialsOptions) {
    this.authority = (options.authority ?? "https://login.microsoftonline.com").replace(/\/$/, "");
    this.fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.now = options.now ?? Date.now;
  }

  get tokenEndpoint(): string {
    return `${this.authority}/${encodeURIComponent(this.options.directoryTenantId)}/oauth2/v2.0/token`;
  }

  /** Signed client assertion (RFC 7523) for certificate credentials. */
  clientAssertion(): string {
    const cred = this.options.credential;
    if (cred.type !== "certificate") throw new Error("clientAssertion needs a certificate credential");
    const cert = new X509Certificate(cred.certificatePem);
    const thumbprint = Buffer.from(cert.fingerprint.replace(/:/g, ""), "hex");
    const nowSec = Math.floor(this.now() / 1000);
    const header = { alg: "RS256", typ: "JWT", x5t: b64url(thumbprint) };
    const payload = {
      aud: this.tokenEndpoint,
      iss: this.options.clientId,
      sub: this.options.clientId,
      jti: randomUUID(),
      nbf: nowSec,
      iat: nowSec,
      exp: nowSec + 600,
    };
    const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
    const signature = sign("RSA-SHA256", Buffer.from(input), createPrivateKey(cred.privateKeyPem));
    return `${input}.${b64url(signature)}`;
  }

  async getToken(scope: string): Promise<string> {
    const cached = this.cache.get(scope);
    if (cached && cached.expiresAt > this.now()) return cached.token;
    const form = new URLSearchParams({ client_id: this.options.clientId, scope, grant_type: "client_credentials" });
    const cred = this.options.credential;
    if (cred.type === "certificate") {
      form.set("client_assertion_type", "urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
      form.set("client_assertion", this.clientAssertion());
    } else {
      form.set("client_secret", cred.secret);
    }
    const res = await this.fetch(this.tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const body = (await res.json()) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
    if (!res.ok || !body.access_token) {
      throw new Error(`Token request failed (${res.status}): ${body.error ?? "unknown"} ${body.error_description ?? ""}`.trim());
    }
    // Refresh five minutes early.
    this.cache.set(scope, { token: body.access_token, expiresAt: this.now() + Math.max(0, (body.expires_in ?? 3600) - 300) * 1000 });
    return body.access_token;
  }
}

/** Fixed token, for tests and local tools. */
export class StaticTokenProvider implements TokenProvider {
  constructor(private readonly token: string) {}
  async getToken(): Promise<string> {
    return this.token;
  }
}
