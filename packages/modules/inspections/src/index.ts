import { RecordFactory, type ConfigProvider, type ModuleDescriptor, type RecordId } from "@platform/core";

export const MODULE_KEY = "inspections";

export const descriptor: ModuleDescriptor = {
  key: MODULE_KEY,
  displayName: "Inspections",
  version: "0.0.0",
  configSections: ["types", "workflows", "checklists"],
};

/** Skeleton: record creation only. Persistence, queries and workflows land in later work. */
export function createInspectionsFactory(config: ConfigProvider, newId: () => RecordId): RecordFactory {
  return new RecordFactory(MODULE_KEY, config, newId);
}
