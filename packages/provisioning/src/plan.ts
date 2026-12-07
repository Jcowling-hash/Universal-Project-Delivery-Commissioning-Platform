import type { ColumnBlueprint, WorkspaceBlueprint } from "./blueprint.js";

export type ProvisioningStep =
  | { readonly kind: "ensureSite"; readonly title: string; readonly slug: string }
  | { readonly kind: "ensureLibrary"; readonly library: string }
  | { readonly kind: "ensureFolder"; readonly library: string; readonly path: string }
  | { readonly kind: "ensureList"; readonly list: string }
  | { readonly kind: "ensureColumn"; readonly container: string; readonly column: ColumnBlueprint };

export interface ProvisioningPlan {
  readonly blueprintKey: string;
  readonly steps: readonly ProvisioningStep[];
}

export function renderTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (_m, token: string) => {
    const value = values[token];
    if (value === undefined) throw new Error(`Missing template value '${token}'`);
    return value;
  });
}

/** Lowercase, hyphenated, safe for a site URL. */
export function toSlug(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-");
}

/**
 * Turns a blueprint plus project values into an ordered, idempotent plan.
 * Every step is an "ensure", so re-running a plan is safe.
 */
export function buildPlan(blueprint: WorkspaceBlueprint, values: Readonly<Record<string, string>>): ProvisioningPlan {
  const steps: ProvisioningStep[] = [
    {
      kind: "ensureSite",
      title: renderTemplate(blueprint.titleTemplate, values),
      slug: toSlug(renderTemplate(blueprint.slugTemplate, values)),
    },
  ];
  for (const lib of blueprint.libraries) {
    steps.push({ kind: "ensureLibrary", library: lib.name });
    for (const column of lib.columns ?? []) steps.push({ kind: "ensureColumn", container: lib.name, column });
    const folders = [...new Set((lib.folders ?? []).map((f) => renderTemplate(f, values)))].sort();
    for (const path of folders) steps.push({ kind: "ensureFolder", library: lib.name, path });
  }
  for (const list of blueprint.lists ?? []) {
    steps.push({ kind: "ensureList", list: list.name });
    for (const column of list.columns) steps.push({ kind: "ensureColumn", container: list.name, column });
  }
  return { blueprintKey: blueprint.key, steps };
}
