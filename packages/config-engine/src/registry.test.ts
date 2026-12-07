import type { OrganisationId, TenantContext, TenantId } from '@platform/core';
import { describe, expect, it } from 'vitest';
import { buildPackOrThrow, loadPackFromDirectory } from './loader.js';
import { EngineConfigProvider } from './provider.js';
import { PackRegistry, TenantConfigResolver } from './registry.js';
import { DEMO_PACK_DIR, FIXTURE_PACKS_DIR, bookRestorationPack } from './testing/fixtures.js';

const ctx = (tenantId: string, configVersions: Record<string, string> = {}): TenantContext => ({
  tenantId: tenantId as TenantId,
  organisationId: 'org-1' as OrganisationId,
  actorId: 'user-1',
  configVersions,
});

async function setup() {
  const registry = new PackRegistry();
  await registry.loadDirectory(FIXTURE_PACKS_DIR);
  registry.registerRaw(bookRestorationPack('1.0.0'));
  registry.registerRaw(bookRestorationPack('1.1.0'));
  const resolver = new TenantConfigResolver(registry);
  return { registry, resolver };
}

describe('pack registry', () => {
  it('loads a directory of packs and lists versions', async () => {
    const { registry } = await setup();
    expect(registry.ids()).toEqual(['demo.book-restoration', 'demo.fernhollow-orchards']);
    expect(registry.versions('demo.book-restoration')).toEqual(['1.0.0', '1.1.0']);
    expect(registry.resolve('demo.book-restoration', '^1.0.0').version).toBe('1.1.0');
    expect(registry.resolve('demo.book-restoration', '~1.0.0').version).toBe('1.0.0');
  });

  it('treats id@version as immutable', async () => {
    const { registry } = await setup();
    const same = (await loadPackFromDirectory(DEMO_PACK_DIR)).pack!;
    expect(registry.register(same)).toBe(registry.get(same.id, same.version));
    const raw = bookRestorationPack('1.0.0');
    (raw.documents['0-EntityType.json'] as { definitions: { label: string }[] }).definitions[0]!.label = 'Edited';
    expect(() => registry.register(buildPackOrThrow(raw))).toThrow('different content');
  });
});

describe('tenant resolution', () => {
  it('gives each tenant its own configuration, pinned at bind time', async () => {
    const { resolver } = await setup();
    const pinned = await resolver.bind({ tenantId: 't-orchard' }, { 'demo.fernhollow-orchards': '^1.0.0' });
    expect(pinned).toEqual({ 'demo.fernhollow-orchards': '1.0.0' });
    await resolver.bind({ tenantId: 't-books' }, { 'demo.book-restoration': '~1.0.0' });

    const a = await resolver.forScope({ tenantId: 't-orchard' });
    const b = await resolver.forScope({ tenantId: 't-books' });
    expect(a.find('EntityType', 'beehive')).toBeDefined();
    expect(b.find('EntityType', 'beehive')).toBeUndefined();
    expect(b.versions).toEqual({ 'demo.book-restoration': '1.0.0' });
  });

  it('falls back from a business binding to the tenant binding', async () => {
    const { resolver } = await setup();
    await resolver.bind({ tenantId: 't1' }, { 'demo.book-restoration': '1.0.0' });
    await resolver.bind({ tenantId: 't1', businessId: 'b2' }, { 'demo.fernhollow-orchards': '1.0.0' });
    expect((await resolver.forScope({ tenantId: 't1', businessId: 'b1' })).versions).toEqual({ 'demo.book-restoration': '1.0.0' });
    expect((await resolver.forScope({ tenantId: 't1', businessId: 'b2' })).versions).toEqual({ 'demo.fernhollow-orchards': '1.0.0' });
    await expect(resolver.forScope({ tenantId: 'unbound' })).rejects.toThrow('No configuration bound');
  });

  it('allows several packs per scope only when their keys do not overlap', async () => {
    const { resolver } = await setup();
    const both = await resolver.bind({ tenantId: 't2' }, { 'demo.fernhollow-orchards': '1.0.0', 'demo.book-restoration': '1.0.0' });
    expect(Object.keys(both)).toHaveLength(2);
    const copy = bookRestorationPack('1.0.0');
    (copy.manifest as { id: string }).id = 'demo.book-restoration-copy';
    resolver.registry.registerRaw(copy);
    await expect(resolver.bind({ tenantId: 't3' }, { 'demo.book-restoration': '1.0.0', 'demo.book-restoration-copy': '1.0.0' })).rejects.toThrow(
      'must not overlap',
    );
  });
});

describe('EngineConfigProvider (core ConfigProvider port)', () => {
  it('lists and gets types by entity class', async () => {
    const { resolver } = await setup();
    await resolver.bind({ tenantId: 't-orchard' }, { 'demo.fernhollow-orchards': '1.0.0' });
    const provider = new EngineConfigProvider(resolver);
    const assets = await provider.listTypes(ctx('t-orchard'), 'asset');
    expect(assets.map((t) => t.key).sort()).toEqual(['beehive', 'drip-zone', 'planted-item', 'tree-row']);
    const row = await provider.getType(ctx('t-orchard'), 'asset', 'tree-row');
    expect(row).toMatchObject({ key: 'tree-row', namingRule: 'item-tag', parentKey: 'planted-item', abstract: false });
    expect(row?.attributeSchema?.['required']).toEqual(['block', 'cultivar', 'tree_count']);
    expect(await provider.getType(ctx('t-orchard'), 'project', 'tree-row')).toBeUndefined();
  });

  it('formats references with per-tenant sequences', async () => {
    const { resolver } = await setup();
    const provider = new EngineConfigProvider(resolver);
    const values = { 'project.ref': 'FHO-OE001', 'area.code': 'POL', 'type.code': 'HIV' };
    const v = { 'demo.fernhollow-orchards': '1.0.0' };
    expect(await provider.formatReference(ctx('a', v), 'item-tag', values)).toBe('FHO-OE001-POL-HIV-0001');
    expect(await provider.formatReference(ctx('a', v), 'item-tag', values)).toBe('FHO-OE001-POL-HIV-0002');
    expect(await provider.formatReference(ctx('b', v), 'item-tag', values)).toBe('FHO-OE001-POL-HIV-0001');
    expect(await provider.formatReference(ctx('a', v), 'item-tag', { ...values, seq: '17' })).toBe('FHO-OE001-POL-HIV-0017');
  });

  it('uses ctx.configVersions over stored bindings', async () => {
    const { resolver } = await setup();
    await resolver.bind({ tenantId: 't' }, { 'demo.book-restoration': '1.0.0' });
    const provider = new EngineConfigProvider(resolver);
    const types = await provider.listTypes(ctx('t', { 'demo.fernhollow-orchards': '1.0.0' }), 'project');
    expect(types.map((t) => t.key).sort()).toEqual(['block-replant', 'orchard-establishment']);
  });
});
