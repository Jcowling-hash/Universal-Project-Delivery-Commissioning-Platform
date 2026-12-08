export type IssueSeverity = 'error' | 'warning';

export interface ValidationIssue {
  severity: IssueSeverity;
  /** Stable machine-readable code, e.g. "ref.unknown". */
  code: string;
  message: string;
  /** Source document (relative path) when known. */
  document?: string;
  /** "Kind:key" of the definition the issue belongs to, when known. */
  definition?: string;
  /** JSON pointer or dotted location inside the definition. */
  location?: string;
}

export class PackValidationError extends Error {
  readonly issues: ValidationIssue[];

  constructor(packLabel: string, issues: ValidationIssue[]) {
    const errors = issues.filter((i) => i.severity === 'error');
    super(
      `Configuration pack ${packLabel} failed validation with ${errors.length} error(s):\n` +
        errors.map((i) => `  - ${formatIssue(i)}`).join('\n'),
    );
    this.name = 'PackValidationError';
    this.issues = issues;
  }
}

export function formatIssue(issue: ValidationIssue): string {
  const where = [issue.document, issue.definition, issue.location].filter(Boolean).join(' ');
  return `[${issue.severity}] ${issue.code}: ${issue.message}${where ? ` (${where})` : ''}`;
}

export function hasErrors(issues: ValidationIssue[]): boolean {
  return issues.some((i) => i.severity === 'error');
}
