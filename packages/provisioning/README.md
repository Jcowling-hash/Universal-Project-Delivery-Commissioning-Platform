# @platform/provisioning

Provisions a project's collaboration workspace from configuration and stores files in it. See ADR 0005.

```ts
const blueprint = blueprintFromDocumentStructure(pack.get('DocumentStructure', key));
const client = new GraphClient({ tokens: new ClientCredentialsTokenProvider({ directoryTenantId, clientId, credential }) });
const port = new GraphWorkspacePort({ client, hostname: 'tenant.sharepoint.com', siteCreation: 'require-existing' });
const provisioning = new ProvisioningService(port, store);
const report = await provisioning.provision(ctx, { projectId, blueprint, context: { project: { code, name } } });
const files = new GraphFileStore(client, provisioning); // implements FileStore from @platform/core
await files.put(ctx, { projectId, location: 'library-key/folder-key', fileName, content, metadata });
```

| Piece | Role |
|---|---|
| `blueprintFromDocumentStructure` | DocumentStructure definition to `SiteBlueprint`; attribute data types to column kinds; folder metadata goes on the library. |
| `buildPlan` | Renders templates, makes names safe, emits ordered idempotent `ensure*` steps and node locations. |
| `executePlan` / `ProvisioningService` | Runs a plan through a `WorkspacePort`, records resources, resolves locations. |
| `GraphWorkspacePort` | Microsoft Graph v1.0: sites, lists/libraries, columns, folders. Site creation only with `siteCreation: 'create-beta'`. |
| `GraphFileStore` | Uploads (simple or upload session), sets columns, never overwrites. |
| `ClientCredentialsTokenProvider` | Client credentials flow per directory, certificate or secret, cached tokens. |
| `FakeGraph` | In-memory model of the Graph endpoints used, for tests and demos. |
