# @platform/records

Configuration-driven record runtime shared by the functional modules. See ADR 0006.

```ts
const records = new RecordService(engineConfigProvider, store, { factProviders: [openItemsFact(), inspectionOutcomeFact()] });
const project = await records.create(ctx, { entityClass: 'project', type, reference, attributes });
const item = await records.create(ctx, { entityClass: 'asset', type, projectId: project.id, attributes, naming: { 'area.code': 'X' } });
await records.link(ctx, relationshipType, item.id, otherId);
await records.transition(ctx, item.id, transitionKey, { comment });
const view = await records.register(ctx, project.id, registerKey);
```

`testRuntime()` and `exhibitionPack()` give module tests a bound tenant over a small synthetic pack.
