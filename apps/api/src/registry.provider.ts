import { ModuleRegistry } from "@platform/core";
import { descriptor as assets } from "@platform/module-assets";
import { descriptor as documents } from "@platform/module-documents";
import { descriptor as inspections } from "@platform/module-inspections";
import { descriptor as systems } from "@platform/module-systems";

export const MODULE_REGISTRY = Symbol("MODULE_REGISTRY");

export function buildRegistry(): ModuleRegistry {
  const registry = new ModuleRegistry();
  for (const d of [assets, systems, documents, inspections]) registry.register(d);
  return registry;
}
