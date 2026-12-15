import type { TenantContext } from "@platform/core";
import type { ProvisioningPlan, ProvisioningStep } from "./plan.js";

/** What a port reports for one step. */
export interface StepOutcome {
  readonly outcome: "created" | "exists";
  /** Id of the resource in the external platform. */
  readonly externalId?: string;
  readonly url?: string;
  /** Provider ids a later step or a file store needs (e.g. a library's drive id). */
  readonly details?: Readonly<Record<string, string>>;
}

/**
 * Port for the collaboration platform. The Microsoft Graph adapter implements
 * it per tenant; tests use a fake. Every call must be idempotent.
 */
export interface WorkspacePort {
  readonly provider: string;
  apply(ctx: TenantContext, siteSlug: string, step: ProvisioningStep): Promise<StepOutcome>;
}

export interface StepResult {
  readonly step: ProvisioningStep;
  readonly outcome: "created" | "exists" | "failed" | "skipped";
  readonly externalId?: string;
  readonly url?: string;
  readonly details?: Readonly<Record<string, string>>;
  readonly error?: string;
}

/**
 * Runs a plan in order. On a failure the remaining steps are reported as
 * skipped. Every step is an "ensure", so a failed run can simply be re-run.
 */
export async function executePlan(ctx: TenantContext, plan: ProvisioningPlan, port: WorkspacePort): Promise<StepResult[]> {
  const first = plan.steps[0];
  if (first?.kind !== "ensureSite") throw new Error("A plan must start with ensureSite");
  const results: StepResult[] = [];
  let failed = false;
  for (const step of plan.steps) {
    if (failed) {
      results.push({ step, outcome: "skipped" });
      continue;
    }
    try {
      const r = await port.apply(ctx, plan.slug, step);
      results.push({ step, ...r });
    } catch (err) {
      failed = true;
      results.push({ step, outcome: "failed", error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}
