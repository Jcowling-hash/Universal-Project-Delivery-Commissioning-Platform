/**
 * Contract every functional module implements. The API discovers modules
 * through their descriptors; modules never import each other directly.
 */
export interface ModuleDescriptor {
  /** Stable machine key, used as PlatformRecord.module. */
  readonly key: string;
  readonly displayName: string;
  readonly version: string;
  /** Config sections this module reads, e.g. "types", "namingRules", "workflows". */
  readonly configSections: readonly string[];
}

export class ModuleRegistry {
  private readonly modules = new Map<string, ModuleDescriptor>();

  register(descriptor: ModuleDescriptor): void {
    if (this.modules.has(descriptor.key)) {
      throw new Error(`Module '${descriptor.key}' is already registered`);
    }
    this.modules.set(descriptor.key, descriptor);
  }

  get(key: string): ModuleDescriptor | undefined {
    return this.modules.get(key);
  }

  list(): readonly ModuleDescriptor[] {
    return [...this.modules.values()].sort((a, b) => a.key.localeCompare(b.key));
  }
}
