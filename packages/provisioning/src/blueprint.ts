/**
 * A workspace blueprint describes what to create in a tenant's collaboration
 * platform for one project. Blueprints come from configuration packs; nothing
 * here knows what a business calls its libraries, lists or columns.
 */
export interface WorkspaceBlueprint {
  readonly key: string;
  /** Template for the site title, e.g. "{projectCode} {projectName}". */
  readonly titleTemplate: string;
  /** Template for the site URL slug. */
  readonly slugTemplate: string;
  readonly libraries: readonly LibraryBlueprint[];
  readonly lists?: readonly ListBlueprint[];
}

export interface ColumnBlueprint {
  readonly name: string;
  readonly kind: "text" | "number" | "dateTime" | "boolean" | "choice" | "lookup";
  readonly choices?: readonly string[];
  readonly required?: boolean;
}

export interface LibraryBlueprint {
  readonly name: string;
  /** Folder paths relative to the library root, may contain template tokens. */
  readonly folders?: readonly string[];
  readonly columns?: readonly ColumnBlueprint[];
}

export interface ListBlueprint {
  readonly name: string;
  readonly columns: readonly ColumnBlueprint[];
}
