import { compileNamingScheme } from "@platform/config-engine";
import type { ColumnBlueprint, FolderBlueprint, SiteBlueprint } from "./blueprint.js";

export type ProvisioningStep =
  | {
      readonly kind: "ensureSite";
      readonly title: string;
      readonly slug: string;
      readonly template: SiteBlueprint["template"];
      readonly description?: string;
      readonly locale?: string;
    }
  | {
      readonly kind: "ensureContainer";
      readonly container: string;
      readonly name: string;
      readonly containerKind: "library" | "list";
      readonly description?: string;
    }
  | { readonly kind: "ensureColumn"; readonly container: string; readonly column: ColumnBlueprint }
  | { readonly kind: "ensureFolder"; readonly container: string; readonly node: string; readonly path: string };

/** Where a configured node ended up: its container and folder path inside it. */
export interface PlannedLocation {
  readonly container: string;
  readonly containerName: string;
  /** Folder path inside the container; empty for the container root. */
  readonly folderPath: string;
}

export interface ProvisioningPlan {
  readonly blueprintKey: string;
  readonly slug: string;
  readonly steps: readonly ProvisioningStep[];
  /** Node path ("container/folder/subfolder", by key) to location. */
  readonly locations: Readonly<Record<string, PlannedLocation>>;
}

const INVALID_NAME_CHARS = /["*:<>?/\\|#%~&{}]+/g;
const MAX_NAME = 128;
const MAX_FOLDER_PATH = 400;

/** Render a configuration template (naming grammar) against a context object. */
export function renderTemplate(template: string, context: Readonly<Record<string, unknown>>): string {
  const scheme = compileNamingScheme({ key: "template", label: "template", template });
  const missing = scheme.contextPaths.filter((p) => {
    let node: unknown = context;
    for (const part of p.split(".")) node = node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined;
    return node === undefined || node === null || node === "";
  });
  if (missing.length > 0) throw new Error(`Missing template value${missing.length > 1 ? "s" : ""} ${missing.join(", ")} for "${template}"`);
  return scheme.render(context as Record<string, unknown>);
}

/** Lowercase, hyphenated, safe for a site URL. */
export function toSlug(text: string): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!slug) throw new Error(`"${text}" does not produce a usable URL segment`);
  return slug.slice(0, 80);
}

/**
 * Make rendered text safe as a library, list or folder name: characters the
 * platform rejects become "-", whitespace is collapsed, and leading or
 * trailing dots and spaces are removed.
 */
export function toSafeName(text: string): string {
  const name = text
    .replace(INVALID_NAME_CHARS, "-")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+|[\s.]+$/g, "")
    .slice(0, MAX_NAME)
    .trim();
  if (!name || name === "-") throw new Error(`"${text}" does not produce a usable name`);
  return name;
}

/**
 * Turn a blueprint plus a record context into an ordered, idempotent plan.
 * Every step is an "ensure", so re-running a plan is safe.
 */
export function buildPlan(blueprint: SiteBlueprint, context: Readonly<Record<string, unknown>>): ProvisioningPlan {
  const slug = toSlug(renderTemplate(blueprint.slug, context));
  const steps: ProvisioningStep[] = [
    {
      kind: "ensureSite",
      title: renderTemplate(blueprint.title, context).trim(),
      slug,
      template: blueprint.template,
      ...(blueprint.description ? { description: renderTemplate(blueprint.description, context) } : {}),
      ...(blueprint.locale ? { locale: blueprint.locale } : {}),
    },
  ];
  const locations: Record<string, PlannedLocation> = {};
  const names = new Set<string>();
  for (const c of blueprint.containers) {
    const name = toSafeName(renderTemplate(c.label, context));
    if (names.has(name.toLowerCase())) throw new Error(`Two containers render to the same name "${name}"`);
    names.add(name.toLowerCase());
    steps.push({
      kind: "ensureContainer",
      container: c.key,
      name,
      containerKind: c.kind,
      ...(c.description ? { description: c.description } : {}),
    });
    for (const column of c.columns) steps.push({ kind: "ensureColumn", container: c.key, column });
    locations[c.key] = { container: c.key, containerName: name, folderPath: "" };
    const walk = (nodes: readonly FolderBlueprint[], nodePath: string, folderPath: string) => {
      const seen = new Set<string>();
      for (const f of nodes) {
        const folder = toSafeName(renderTemplate(f.label, context));
        if (seen.has(folder.toLowerCase())) throw new Error(`Two folders in "${nodePath}" render to the same name "${folder}"`);
        seen.add(folder.toLowerCase());
        const path = folderPath ? `${folderPath}/${folder}` : folder;
        if (path.length > MAX_FOLDER_PATH) throw new Error(`Folder path is longer than ${MAX_FOLDER_PATH} characters: ${path}`);
        const node = `${nodePath}/${f.key}`;
        steps.push({ kind: "ensureFolder", container: c.key, node, path });
        locations[node] = { container: c.key, containerName: name, folderPath: path };
        walk(f.children, node, path);
      }
    };
    walk(c.folders, c.key, "");
  }
  return { blueprintKey: blueprint.key, slug, steps, locations };
}
