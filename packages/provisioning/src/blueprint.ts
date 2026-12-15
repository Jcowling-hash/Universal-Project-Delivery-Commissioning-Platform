/**
 * A site blueprint describes what to create in a tenant's collaboration
 * platform for one record (usually a project). Blueprints are derived from
 * configuration (DocumentStructure definitions); nothing here knows what a
 * business calls its libraries, folders or columns.
 *
 * Text fields are templates in the configuration naming grammar, rendered
 * against the record context at plan time.
 */
export interface SiteBlueprint {
  readonly key: string;
  /** Site title template, e.g. "{project.code} {project.name}". */
  readonly title: string;
  /** Site URL segment template; the rendered text is slugified. */
  readonly slug: string;
  readonly description?: string;
  /** collaboration: team-style site. publishing: communication-style site. */
  readonly template: "collaboration" | "publishing";
  readonly locale?: string;
  readonly containers: readonly ContainerBlueprint[];
}

export type ColumnKind = "text" | "note" | "number" | "boolean" | "dateTime" | "choice";

export interface ColumnBlueprint {
  /** Internal column name. Letters, digits and underscores, starting with a letter. */
  readonly name: string;
  readonly displayName: string;
  readonly kind: ColumnKind;
  readonly choices?: readonly string[];
  readonly required?: boolean;
  /** dateTime only: date without time. */
  readonly dateOnly?: boolean;
  /** The configuration attribute the column came from. */
  readonly sourceKey?: string;
}

export interface FolderBlueprint {
  readonly key: string;
  /** Folder name template. */
  readonly label: string;
  readonly children: readonly FolderBlueprint[];
}

export interface ContainerBlueprint {
  readonly key: string;
  /** Display name template. */
  readonly label: string;
  /** library: holds files. list: holds items only. */
  readonly kind: "library" | "list";
  readonly description?: string;
  readonly columns: readonly ColumnBlueprint[];
  readonly folders: readonly FolderBlueprint[];
}
