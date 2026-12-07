import { RecordFactory, type ConfigProvider, type ModuleDescriptor, type RecordId } from "@platform/core";

export const MODULE_KEY = "assets";

export const descriptor: ModuleDescriptor = {
  key: MODULE_KEY,
  displayName: "Assets",
  version: "0.0.0",
  configSections: ["types", "namingRules"],
};

/** Skeleton: record creation only. Persistence, queries and workflows land in later work. */
export function createAssetsFactory(config: ConfigProvider, newId: () => RecordId): RecordFactory {
  return new RecordFactory(MODULE_KEY, config, newId);
}
