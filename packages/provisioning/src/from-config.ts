import type { AttributeDefinition, DocumentNodeDef, DocumentStructureDef } from "@platform/config-engine";
import type { ColumnBlueprint, ContainerBlueprint, FolderBlueprint, SiteBlueprint } from "./blueprint.js";

/** Used when a DocumentStructure has no site section. */
export const DEFAULT_SITE_TEMPLATES = { title: "{project.code} {project.name}", slug: "{project.code}" } as const;

/** Internal column name for an attribute key: letters, digits, underscores. */
export function columnName(key: string): string {
  const name = key.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^[^A-Za-z]+/, "");
  if (!name) throw new Error(`Cannot derive a column name from "${key}"`);
  return name.slice(0, 64);
}

/** Map a configured attribute to a column. Values a column cannot hold natively are kept as text. */
export function columnFromAttribute(attr: AttributeDefinition): ColumnBlueprint {
  const base = {
    name: columnName(attr.key),
    displayName: attr.label,
    sourceKey: attr.key,
    ...(attr.isRequired ? { required: true } : {}),
  };
  if (attr.isMulti) return { ...base, kind: "note" };
  switch (attr.dataType) {
    case "integer":
    case "decimal":
    case "quantity":
      return { ...base, kind: "number" };
    case "boolean":
      return { ...base, kind: "boolean" };
    case "date":
      return { ...base, kind: "dateTime", dateOnly: true };
    case "datetime":
      return { ...base, kind: "dateTime" };
    case "option":
      return {
        ...base,
        kind: "choice",
        choices: (attr.optionSet ?? []).filter((o) => !o.deprecated).map((o) => o.value),
      };
    case "json":
      return { ...base, kind: "note" };
    case "text":
    case "reference":
      return { ...base, kind: "text" };
  }
}

function folders(nodes: readonly DocumentNodeDef[] | undefined): FolderBlueprint[] {
  return (nodes ?? [])
    .filter((n) => n.type === "folder")
    .map((n) => ({ key: n.key, label: n.label, children: folders(n.children) }));
}

/** Metadata on folders applies to the library that holds them. */
function collectMetadata(node: DocumentNodeDef): AttributeDefinition[] {
  return [...(node.metadata ?? []), ...(node.children ?? []).flatMap(collectMetadata)];
}

function container(node: DocumentNodeDef): ContainerBlueprint {
  if (node.type === "folder") throw new Error(`Top-level node "${node.key}" must be a library or list`);
  const columns = new Map<string, ColumnBlueprint>();
  for (const attr of collectMetadata(node)) {
    const column = columnFromAttribute(attr);
    if (!columns.has(column.name)) columns.set(column.name, column);
  }
  return {
    key: node.key,
    label: node.label,
    kind: node.type,
    ...(node.description ? { description: node.description } : {}),
    columns: [...columns.values()],
    folders: node.type === "library" ? folders(node.children) : [],
  };
}

/** Build a site blueprint from a configured DocumentStructure. */
export function blueprintFromDocumentStructure(def: DocumentStructureDef): SiteBlueprint {
  const site = def.site;
  return {
    key: def.key,
    title: site?.title ?? DEFAULT_SITE_TEMPLATES.title,
    slug: site?.slug ?? DEFAULT_SITE_TEMPLATES.slug,
    template: site?.template ?? "collaboration",
    ...(site?.description ? { description: site.description } : {}),
    ...(site?.locale ? { locale: site.locale } : {}),
    containers: def.nodes.map(container),
  };
}
