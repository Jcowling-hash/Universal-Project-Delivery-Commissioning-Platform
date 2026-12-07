/** Nominal string identifiers so ids of different kinds cannot be mixed up. */
export type Id<Kind extends string> = string & { readonly __kind: Kind };

export type TenantId = Id<"tenant">;
export type OrganisationId = Id<"organisation">;
export type ProjectId = Id<"project">;
export type RecordId = Id<"record">;
export type ConfigPackId = Id<"config-pack">;

export function asId<Kind extends string>(value: string): Id<Kind> {
  if (value.trim() === "") throw new Error("Id must be a non-empty string");
  return value as Id<Kind>;
}
