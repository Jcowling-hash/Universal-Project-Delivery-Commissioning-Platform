import { evaluateCondition } from '../conditions.js';
import { getPath } from '../paths.js';
import type { GuardDef, WorkflowDef, WorkflowStateDef, WorkflowTransitionDef } from '../types.js';

/**
 * Runtime context for guard evaluation. `actor.roles` is used by role guards,
 * `actor.id` by distinctActor guards, and `completeness` by complete guards
 * (build it with ConfigPack.completenessChecker). Condition guards may read
 * any path (for example "record.attributes.x").
 */
export interface WorkflowContext {
  actor?: { id?: string; roles?: readonly string[] };
  /** Messages for what the record is missing to enter the given state; empty when complete. */
  completeness?: (state: string) => readonly string[];
  [key: string]: unknown;
}

export interface GuardFailure {
  guard: GuardDef;
  message: string;
}

export interface TransitionOption {
  transition: WorkflowTransitionDef;
  allowed: boolean;
  failures: GuardFailure[];
}

export type TransitionResult =
  | { ok: true; from: string; to: string; transition: WorkflowTransitionDef; terminal: boolean }
  | { ok: false; from: string; transition?: string; reasons: string[] };

export class WorkflowMachine {
  readonly key: string;
  private readonly states: Map<string, WorkflowStateDef>;

  constructor(readonly definition: WorkflowDef) {
    this.key = definition.key;
    this.states = new Map(definition.states.map((s) => [s.key, s]));
  }

  get initialState(): WorkflowStateDef {
    return this.state(this.definition.initialState);
  }

  state(key: string): WorkflowStateDef {
    const s = this.states.get(key);
    if (!s) throw new Error(`Workflow "${this.key}" has no state "${key}"`);
    return s;
  }

  hasState(key: string): boolean {
    return this.states.has(key);
  }

  isTerminal(key: string): boolean {
    return this.state(key).terminal === true;
  }

  /** Transitions whose "from" includes the given state, ignoring guards. */
  transitionsFrom(stateKey: string): WorkflowTransitionDef[] {
    this.state(stateKey);
    return this.definition.transitions.filter(
      (t) => (t.from === '*' ? !this.isTerminal(stateKey) : t.from.includes(stateKey)) && t.to !== stateKey,
    );
  }

  /** Every transition out of a state with whether the context satisfies its guards. */
  options(stateKey: string, context: WorkflowContext = {}): TransitionOption[] {
    return this.transitionsFrom(stateKey).map((transition) => {
      const failures = evaluateGuards(transition.guards ?? [], context, transition.to);
      return { transition, allowed: failures.length === 0, failures };
    });
  }

  available(stateKey: string, context: WorkflowContext = {}): WorkflowTransitionDef[] {
    return this.options(stateKey, context)
      .filter((o) => o.allowed)
      .map((o) => o.transition);
  }

  /** Attempt a transition. Pure: returns the result and does not mutate anything. */
  apply(
    stateKey: string,
    transitionKey: string,
    context: WorkflowContext = {},
    input: { comment?: string } = {},
  ): TransitionResult {
    if (!this.hasState(stateKey)) return { ok: false, from: stateKey, reasons: [`Unknown state "${stateKey}"`] };
    const transition = this.definition.transitions.find((t) => t.key === transitionKey);
    if (!transition) {
      return { ok: false, from: stateKey, transition: transitionKey, reasons: [`Unknown transition "${transitionKey}"`] };
    }
    if (!this.transitionsFrom(stateKey).includes(transition)) {
      return {
        ok: false,
        from: stateKey,
        transition: transitionKey,
        reasons: [`Transition "${transitionKey}" is not available from state "${stateKey}"`],
      };
    }
    const reasons = evaluateGuards(transition.guards ?? [], context, transition.to).map((f) => f.message);
    if (transition.requiresComment && !(input.comment && input.comment.trim())) {
      reasons.push('A comment is required for this transition');
    }
    if (reasons.length > 0) return { ok: false, from: stateKey, transition: transitionKey, reasons };
    return { ok: true, from: stateKey, to: transition.to, transition, terminal: this.isTerminal(transition.to) };
  }
}

/**
 * Evaluate guards. `targetState` is the state being entered; complete guards
 * check the record against it. Guards fail closed when the context lacks what
 * they need (no completeness checker, no actor id).
 */
export function evaluateGuards(guards: readonly GuardDef[], context: WorkflowContext, targetState?: string): GuardFailure[] {
  const failures: GuardFailure[] = [];
  for (const guard of guards) {
    switch (guard.type) {
      case 'role': {
        const roles = context.actor?.roles ?? [];
        if (!guard.anyOf.some((r) => roles.includes(r))) {
          failures.push({ guard, message: guard.message ?? `Requires one of the roles: ${guard.anyOf.join(', ')}` });
        }
        break;
      }
      case 'condition':
        if (!evaluateCondition(guard.condition, context)) {
          const c = guard.condition;
          failures.push({
            guard,
            message: guard.message ?? `Condition failed: ${c.path} ${c.op}${c.value === undefined ? '' : ` ${JSON.stringify(c.value)}`}`,
          });
        }
        break;
      case 'complete': {
        if (!context.completeness || targetState === undefined) {
          failures.push({ guard, message: guard.message ?? 'Completeness could not be checked' });
          break;
        }
        const missing = context.completeness(targetState);
        if (missing.length > 0) {
          failures.push({ guard, message: guard.message ? `${guard.message}: ${missing.join('; ')}` : `Incomplete: ${missing.join('; ')}` });
        }
        break;
      }
      case 'distinctActor': {
        const actorId = context.actor?.id;
        const other = getPath(context, guard.path);
        const others = Array.isArray(other) ? other : other === undefined || other === null ? [] : [other];
        if (!actorId || others.includes(actorId)) {
          failures.push({ guard, message: guard.message ?? `Must be done by someone other than ${guard.path}` });
        }
        break;
      }
    }
  }
  return failures;
}

/** Structural checks used by pack validation. Returns [severity, code, message] tuples. */
export function analyseWorkflow(def: WorkflowDef): { severity: 'error' | 'warning'; code: string; message: string }[] {
  const out: { severity: 'error' | 'warning'; code: string; message: string }[] = [];
  const stateKeys = new Set<string>();
  for (const s of def.states) {
    if (stateKeys.has(s.key)) out.push({ severity: 'error', code: 'workflow.duplicate_state', message: `Duplicate state "${s.key}"` });
    stateKeys.add(s.key);
  }
  if (!stateKeys.has(def.initialState)) {
    out.push({ severity: 'error', code: 'workflow.unknown_initial', message: `Initial state "${def.initialState}" is not defined` });
  }
  const transitionKeys = new Set<string>();
  for (const t of def.transitions) {
    if (transitionKeys.has(t.key)) {
      out.push({ severity: 'error', code: 'workflow.duplicate_transition', message: `Duplicate transition "${t.key}"` });
    }
    transitionKeys.add(t.key);
    if (!stateKeys.has(t.to)) {
      out.push({ severity: 'error', code: 'workflow.unknown_state', message: `Transition "${t.key}" targets unknown state "${t.to}"` });
    }
    if (t.from !== '*') {
      for (const f of t.from) {
        if (!stateKeys.has(f)) {
          out.push({ severity: 'error', code: 'workflow.unknown_state', message: `Transition "${t.key}" starts from unknown state "${f}"` });
        }
      }
    }
  }
  if (out.some((i) => i.severity === 'error')) return out;

  const machine = new WorkflowMachine(def);
  const reachable = new Set<string>([def.initialState]);
  const queue = [def.initialState];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const t of machine.transitionsFrom(current)) {
      if (!reachable.has(t.to)) {
        reachable.add(t.to);
        queue.push(t.to);
      }
    }
  }
  for (const s of def.states) {
    if (!reachable.has(s.key)) {
      out.push({ severity: 'warning', code: 'workflow.unreachable_state', message: `State "${s.key}" is unreachable from "${def.initialState}"` });
    }
    const outgoing = machine.transitionsFrom(s.key);
    if (s.terminal && def.transitions.some((t) => t.from !== '*' && t.from.includes(s.key))) {
      out.push({ severity: 'error', code: 'workflow.terminal_has_exit', message: `Terminal state "${s.key}" has outgoing transitions` });
    }
    if (!s.terminal && outgoing.length === 0) {
      out.push({ severity: 'warning', code: 'workflow.dead_end', message: `Non-terminal state "${s.key}" has no outgoing transitions` });
    }
  }
  if (!def.states.some((s) => s.terminal)) {
    out.push({ severity: 'warning', code: 'workflow.no_terminal', message: 'Workflow has no terminal state' });
  }
  return out;
}
