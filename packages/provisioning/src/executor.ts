import type { TenantContext } from "@platform/core";
import type { ProvisioningPlan, ProvisioningStep } from "./plan.js";

/**
 * Port for the collaboration platform. The Microsoft Graph adapter implements
 * it per tenant (app registration + certificate per M365 tenant); tests use a fake.
 */
export interface WorkspacePort {
  apply(ctx: TenantContext, siteSlug: string, step: ProvisioningStep): Promise<"created" | "exists">;
}

export interface StepResult {
  readonly step: ProvisioningStep;
  readonly outcome: "created" | "exists" | "failed";
  readonly error?: string;
}

/** Runs a plan in order and stops at the first failure. Safe to re-run. */
export async function executePlan(ctx: TenantContext, plan: ProvisioningPlan, port: WorkspacePort): Promise<StepResult[]> {
  const first = plan.steps[0];
  if (first?.kind !== "ensureSite") throw new Error("A plan must start with ensureSite");
  const results: StepResult[] = [];
  for (const step of plan.steps) {
    try {
      results.push({ step, outcome: await port.apply(ctx, first.slug, step) });
    } catch (err) {
      results.push({ step, outcome: "failed", error: err instanceof Error ? err.message : String(err) });
      break;
    }
  }
  return results;
}
