import { execFileSync } from "node:child_process";
import { createPublicKey, verify, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DocumentStructureDef } from "@platform/config-engine";
import { asId, syntheticContext } from "@platform/core";
import { describe, expect, it } from "vitest";
import {
  blueprintFromDocumentStructure,
  ClientCredentialsTokenProvider,
  FakeGraph,
  GraphClient,
  GraphError,
  GraphFileStore,
  GraphWorkspacePort,
  InMemoryProvisioningStore,
  ProvisioningService,
  SIMPLE_UPLOAD_LIMIT,
  StaticTokenProvider,
} from "../index.js";

const structure: DocumentStructureDef = {
  key: "workspace",
  label: "Workspace",
  site: { title: "{project.code} {project.name}", slug: "{project.code}", template: "publishing" },
  nodes: [
    {
      key: "records",
      label: "Records",
      type: "library",
      metadata: [
        { key: "revision", label: "Revision", dataType: "text" },
        { key: "kind", label: "Kind", dataType: "option", optionSet: [{ value: "a", label: "A" }] },
      ],
      children: [{ key: "incoming", label: "Incoming", type: "folder", children: [{ key: "batch", label: "Batch {project.code}", type: "folder" }] }],
    },
    { key: "log", label: "Log", type: "list" },
  ],
};
const ctx = syntheticContext();
const projectId = asId<"project">("p-1");
const request = { projectId, blueprint: blueprintFromDocumentStructure(structure), context: { project: { code: "X1", name: "Example" } } };

function setup(options: { siteCreation?: "create-beta" | "require-existing" } = {}) {
  const fake = new FakeGraph();
  const client = new GraphClient({ tokens: new StaticTokenProvider("t"), fetch: fake.fetch, sleep: async () => {} });
  const port = new GraphWorkspacePort({ client, hostname: fake.hostname, siteCreation: options.siteCreation ?? "create-beta", sleep: async () => {} });
  const store = new InMemoryProvisioningStore();
  const service = new ProvisioningService(port, store);
  return { fake, client, port, store, service, files: new GraphFileStore(client, service) };
}

describe("GraphWorkspacePort against FakeGraph", () => {
  it("creates the site, libraries, columns and folders, then finds them on re-run", async () => {
    const { fake, service, store } = setup();
    const first = await service.provision(ctx, request);
    expect(first.ok).toBe(true);
    expect(first.counts).toMatchObject({ created: 7, failed: 0 });
    const site = fake.site("x1")!;
    expect(site.template).toBe("sitepagepublishing");
    expect(site.lists.map((l) => [l.displayName, l.template])).toEqual([
      ["Records", "documentLibrary"],
      ["Log", "genericList"],
    ]);
    expect(site.lists[0]!.columns.map((c) => c.definition)).toEqual([
      expect.objectContaining({ name: "revision", text: expect.any(Object) }),
      expect.objectContaining({ name: "kind", choice: expect.objectContaining({ choices: ["a"] }) }),
    ]);
    expect(fake.item(site.lists[0]!.driveId!, "Incoming/Batch X1")?.folder).toBe(true);

    const rerun = await service.provision(ctx, request);
    expect(rerun.counts).toMatchObject({ created: 0, exists: 7 });
    expect((await store.list(ctx, projectId)).map((r) => r.kind).sort()).toEqual(["folder", "folder", "library", "list", "site"]);
  });

  it("refuses to create sites when creation is disabled, and uses pre-created ones", async () => {
    const { fake, service } = setup({ siteCreation: "require-existing" });
    const failed = await service.provision(ctx, request);
    expect(failed.ok).toBe(false);
    expect(failed.results[0]!.error).toMatch(/site creation is disabled/);
    fake.addSite("x1");
    expect((await service.provision(ctx, request)).ok).toBe(true);
  });

  it("retries throttled requests and surfaces other errors", async () => {
    const { fake, client } = setup();
    fake.addSite("y");
    fake.failNext(/GET .*sites\/y/, 429, 2);
    expect(await client.find(`/sites/${fake.hostname}:/sites/y`)).toBeDefined();
    fake.failNext(/GET .*sites\/y/, 403);
    await expect(client.find(`/sites/${fake.hostname}:/sites/y`)).rejects.toBeInstanceOf(GraphError);
  });
});

describe("GraphFileStore", () => {
  it("uploads into a provisioned folder, sets columns and never overwrites", async () => {
    const { fake, service, files } = setup();
    await service.provision(ctx, request);
    const stored = await files.put(ctx, {
      projectId,
      location: "records/incoming/batch",
      fileName: "a.txt",
      content: new TextEncoder().encode("hello"),
      mediaType: "text/plain",
      metadata: { revision: "B", kind: "a", ignored: null },
    });
    expect(stored).toMatchObject({ storageProvider: "microsoft-graph", sizeBytes: 5, fileName: "a.txt" });
    expect(stored.checksum).toMatch(/^sha256:/);
    const driveId = fake.site("x1")!.lists[0]!.driveId!;
    const item = fake.item(driveId, "Incoming/Batch X1/a.txt")!;
    expect(new TextDecoder().decode(item.content)).toBe("hello");
    expect(item.fields).toEqual({ revision: "B", kind: "a" });
    await expect(files.put(ctx, { projectId, location: "records/incoming/batch", fileName: "a.txt", content: new Uint8Array(1) })).rejects.toThrow(/409/);
    await expect(files.put(ctx, { projectId, location: "nowhere", fileName: "b", content: new Uint8Array(1) })).rejects.toThrow(/not provisioned/);
  });

  it("uses an upload session for large files without sending the token", async () => {
    const { fake, service, files } = setup();
    await service.provision(ctx, request);
    const big = new Uint8Array(SIMPLE_UPLOAD_LIMIT * 2 + 17).map((_, i) => i % 251);
    await files.put(ctx, { projectId, location: "records", fileName: "big.bin", content: big });
    const driveId = fake.site("x1")!.lists[0]!.driveId!;
    expect(fake.item(driveId, "big.bin")!.content).toEqual(big);
    expect(fake.requests.filter((r) => r.url.includes("/upload/")).length).toBeGreaterThan(1);
  });
});

describe("ClientCredentialsTokenProvider", () => {
  it("uses a client secret and caches the token", async () => {
    let calls = 0;
    let lastBody = "";
    const provider = new ClientCredentialsTokenProvider({
      directoryTenantId: "dir-1",
      clientId: "app-1",
      credential: { type: "secret", secret: "s3" },
      fetch: async (url, init) => {
        calls++;
        lastBody = String(init?.body);
        expect(url).toBe("https://login.microsoftonline.com/dir-1/oauth2/v2.0/token");
        return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
      },
    });
    expect(await provider.getToken("scope/.default")).toBe("tok");
    expect(await provider.getToken("scope/.default")).toBe("tok");
    expect(calls).toBe(1);
    expect(new URLSearchParams(lastBody).get("client_secret")).toBe("s3");
  });

  it("reports token errors", async () => {
    const provider = new ClientCredentialsTokenProvider({
      directoryTenantId: "d",
      clientId: "c",
      credential: { type: "secret", secret: "x" },
      fetch: async () => new Response(JSON.stringify({ error: "invalid_client", error_description: "bad" }), { status: 401 }),
    });
    await expect(provider.getToken("s")).rejects.toThrow(/invalid_client/);
  });

  let openssl = true;
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
  } catch {
    openssl = false;
  }
  it.skipIf(!openssl)("signs a verifiable client assertion with a certificate", () => {
    const dir = mkdtempSync(join(tmpdir(), "cert-"));
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=test", "-days", "1", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem")], { stdio: "ignore" });
    const certificatePem = readFileSync(join(dir, "c.pem"), "utf8");
    const provider = new ClientCredentialsTokenProvider({
      directoryTenantId: "d",
      clientId: "c",
      credential: { type: "certificate", certificatePem, privateKeyPem: readFileSync(join(dir, "k.pem"), "utf8") },
    });
    const [h, p, s] = provider.clientAssertion().split(".") as [string, string, string];
    const header = JSON.parse(Buffer.from(h, "base64url").toString());
    const payload = JSON.parse(Buffer.from(p, "base64url").toString());
    const cert = new X509Certificate(certificatePem);
    expect(header.x5t).toBe(Buffer.from(cert.fingerprint.replace(/:/g, ""), "hex").toString("base64url"));
    expect(payload).toMatchObject({ iss: "c", sub: "c", aud: provider.tokenEndpoint });
    expect(verify("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey(certificatePem), Buffer.from(s, "base64url"))).toBe(true);
  });
});
