import type { ConfigPack } from './pack.js';
import type { ValidationIssue } from './issues.js';
import { NamingError, compileNamingScheme } from './naming/scheme.js';
import { NamingSyntaxError } from './naming/grammar.js';
import { parseTemplate, tokensOf } from './naming/grammar.js';
import type { AttributeDefinition, DefinitionKind, DocumentNodeDef, TaxonomyTerm } from './types.js';
import { analyseWorkflow } from './workflow/machine.js';
import { analyseRule, ruleCallCycles } from './rules/rules.js';

/**
 * Semantic validation that JSON Schema cannot express: references between
 * definitions, inheritance, uniqueness inside lists, workflow structure and
 * naming template syntax.
 */
export function crossValidate(pack: ConfigPack): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const docOf = (kind: DefinitionKind, key: string) => pack.entries(kind).find((e) => e.definition.key === key)?.document;
  const push = (
    severity: ValidationIssue['severity'],
    code: string,
    message: string,
    kind: DefinitionKind,
    key: string,
    location?: string,
  ) => {
    const issue: ValidationIssue = { severity, code, message, definition: `${kind}:${key}` };
    const document = docOf(kind, key);
    if (document) issue.document = document;
    if (location) issue.location = location;
    issues.push(issue);
  };
  const ref = (kind: DefinitionKind, key: string, targetKind: DefinitionKind, target: string | undefined, location: string) => {
    if (target !== undefined && !pack.has(targetKind, target)) {
      push('error', 'ref.unknown', `References unknown ${targetKind} "${target}"`, kind, key, location);
    }
  };

  // ---- Taxonomy --------------------------------------------------------
  for (const tax of pack.list('Taxonomy')) {
    const seen = new Set<string>();
    const codes = new Map<string, string>();
    const aliases = new Map<string, string>();
    const walk = (terms: TaxonomyTerm[], loc: string) =>
      terms.forEach((t, i) => {
        if (seen.has(t.key)) push('error', 'taxonomy.duplicate_term', `Duplicate term key "${t.key}"`, 'Taxonomy', tax.key, `${loc}/${i}`);
        seen.add(t.key);
        for (const alias of t.aliases ?? []) {
          const norm = alias.trim().toLowerCase();
          const prior = aliases.get(norm);
          if (prior && prior !== t.key) push('error', 'taxonomy.duplicate_alias', `Alias "${alias}" used by "${prior}" and "${t.key}"`, 'Taxonomy', tax.key, `${loc}/${i}`);
          aliases.set(norm, t.key);
        }
        if (t.code) {
          const prior = codes.get(t.code);
          if (prior) push('error', 'taxonomy.duplicate_code', `Code "${t.code}" used by "${prior}" and "${t.key}"`, 'Taxonomy', tax.key, `${loc}/${i}`);
          codes.set(t.code, t.key);
        }
        walk(t.children ?? [], `${loc}/${i}/children`);
      });
    walk(tax.terms, '/terms');
  }

  // ---- Attributes (shared) ----------------------------------------------
  const checkAttributes = (attrs: AttributeDefinition[] | undefined, kind: DefinitionKind, key: string, loc: string) => {
    const seen = new Set<string>();
    (attrs ?? []).forEach((a, i) => {
      const at = `${loc}/${i}`;
      if (seen.has(a.key)) push('error', 'attribute.duplicate', `Duplicate attribute "${a.key}"`, kind, key, at);
      seen.add(a.key);
      const v = a.validation;
      if (v?.min !== undefined && v.max !== undefined && v.min > v.max) push('error', 'attribute.range', `min > max on "${a.key}"`, kind, key, at);
      if (v?.minLength !== undefined && v.maxLength !== undefined && v.minLength > v.maxLength) {
        push('error', 'attribute.range', `minLength > maxLength on "${a.key}"`, kind, key, at);
      }
      if (v?.pattern !== undefined) {
        try {
          new RegExp(v.pattern, 'u');
        } catch {
          push('error', 'attribute.pattern', `Invalid regular expression on "${a.key}"`, kind, key, at);
        }
      }
      if (a.optionSet) {
        const values = a.optionSet.map((o) => o.value);
        if (new Set(values).size !== values.length) push('error', 'attribute.duplicate_option', `Duplicate option values on "${a.key}"`, kind, key, at);
        if (a.dataType !== 'option') push('warning', 'attribute.unused_options', `optionSet ignored for dataType "${a.dataType}"`, kind, key, at);
      }
      if (a.default !== undefined && a.dataType === 'option' && !a.optionSet?.some((o) => o.value === a.default)) {
        push('error', 'attribute.default', `Default "${String(a.default)}" is not in the optionSet of "${a.key}"`, kind, key, at);
      }
      if (a.isRequired && a.requiredWhen) {
        push('warning', 'attribute.required_both', `"${a.key}" sets isRequired, so requiredWhen has no effect`, kind, key, at);
      }
      if (a.dimension !== undefined) {
        if (!pack.units.hasDimension(a.dimension)) {
          push('error', 'ref.unknown_dimension', `"${a.key}" references unknown dimension "${a.dimension}"`, kind, key, at);
        } else {
          const symbols = new Set(pack.units.symbols(a.dimension));
          for (const u of [...(a.units ?? []), ...(a.canonicalUnit ? [a.canonicalUnit] : [])]) {
            if (!symbols.has(u)) push('error', 'attribute.unit_dimension', `Unit "${u}" on "${a.key}" is not in dimension "${a.dimension}"`, kind, key, at);
          }
        }
      } else if (a.canonicalUnit !== undefined && a.units?.length && !a.units.includes(a.canonicalUnit)) {
        push('error', 'attribute.canonical_unit', `canonicalUnit "${a.canonicalUnit}" is not one of the units of "${a.key}"`, kind, key, at);
      }
    });
  };

  // ---- EntityType ----------------------------------------------------------
  for (const t of pack.list('EntityType')) {
    const K = 'EntityType' as const;
    ref(K, t.key, 'EntityType', t.parent, '/parent');
    ref(K, t.key, 'NamingScheme', t.naming, '/naming');
    ref(K, t.key, 'Workflow', t.workflow, '/workflow');
    ref(K, t.key, 'DocumentStructure', t.documentStructure, '/documentStructure');
    t.inspections?.forEach((k, i) => ref(K, t.key, 'InspectionTemplate', k, `/inspections/${i}`));
    t.registers?.forEach((k, i) => ref(K, t.key, 'Register', k, `/registers/${i}`));
    t.allowedChildren?.forEach((k, i) => ref(K, t.key, 'EntityType', k, `/allowedChildren/${i}`));
    for (const [tax, term] of Object.entries(t.classifications ?? {})) {
      if (!pack.has('Taxonomy', tax)) push('error', 'ref.unknown', `References unknown Taxonomy "${tax}"`, K, t.key, `/classifications/${tax}`);
      else if (!pack.terms(tax).has(term)) push('error', 'ref.unknown_term', `Taxonomy "${tax}" has no term "${term}"`, K, t.key, `/classifications/${tax}`);
      else if (pack.term(tax, term).selectable === false) {
        push('error', 'taxonomy.not_selectable', `Term "${term}" of "${tax}" is a grouping term and cannot classify records`, K, t.key, `/classifications/${tax}`);
      }
    }
    for (const [tax, terms] of Object.entries(t.taxonomies ?? {})) {
      if (!pack.has('Taxonomy', tax)) {
        push('error', 'ref.unknown', `References unknown Taxonomy "${tax}"`, K, t.key, `/taxonomies/${tax}`);
        continue;
      }
      if (terms === '*') continue;
      for (const term of terms) {
        if (!pack.terms(tax).has(term)) push('error', 'ref.unknown_term', `Taxonomy "${tax}" has no term "${term}"`, K, t.key, `/taxonomies/${tax}`);
      }
    }
    if (t.parent && pack.has('EntityType', t.parent)) {
      const parent = pack.get('EntityType', t.parent);
      if (parent.entityClass !== t.entityClass) {
        push('error', 'entity_type.class_mismatch', `Parent "${parent.key}" has entityClass "${parent.entityClass}", not "${t.entityClass}"`, K, t.key, '/parent');
      }
      // Cycle detection.
      const seen = new Set<string>([t.key]);
      let cursor: string | undefined = t.parent;
      while (cursor) {
        if (seen.has(cursor)) {
          push('error', 'entity_type.cycle', `Inheritance cycle through "${cursor}"`, K, t.key, '/parent');
          break;
        }
        seen.add(cursor);
        cursor = pack.find('EntityType', cursor)?.parent;
      }
    }
    checkAttributes(t.attributes, K, t.key, '/attributes');
    const ownGroups = t.attributeGroups?.map((g) => g.key) ?? [];
    if (new Set(ownGroups).size !== ownGroups.length) push('error', 'entity_type.duplicate_group', 'Duplicate attribute group keys', K, t.key, '/attributeGroups');
    const groups = new Set(pack.effectiveAttributeGroups(t.key).map((g) => g.key));
    t.attributes?.forEach((a, i) => {
      if (a.group !== undefined && !groups.has(a.group)) {
        push('error', 'attribute.unknown_group', `"${a.key}" is in undeclared attribute group "${a.group}"`, K, t.key, `/attributes/${i}`);
      }
    });
    const phases = t.phases?.map((p) => p.key) ?? [];
    if (new Set(phases).size !== phases.length) push('error', 'entity_type.duplicate_phase', 'Duplicate phase keys', K, t.key, '/phases');
  }
  // Codes must be unique among concrete types of one class.
  const codeIndex = new Map<string, string>();
  for (const t of pack.list('EntityType')) {
    if (!t.code) continue;
    const id = `${t.entityClass}:${t.code}`;
    const prior = codeIndex.get(id);
    if (prior) push('error', 'entity_type.duplicate_code', `Code "${t.code}" already used by "${prior}" in entityClass "${t.entityClass}"`, 'EntityType', t.key, '/code');
    codeIndex.set(id, t.key);
  }

  // Names (key, label, code, aliases) must resolve to one concrete type per class, for imports.
  const nameIndex = new Map<string, string>();
  for (const t of pack.list('EntityType')) {
    if (t.abstract) continue;
    const names = new Set([t.key, t.label, t.code, ...(t.aliases ?? [])].filter((n): n is string => !!n).map((n) => n.trim().toLowerCase()));
    for (const n of names) {
      const id = `${t.entityClass}:${n}`;
      const prior = nameIndex.get(id);
      if (prior && prior !== t.key) {
        const severity = t.aliases?.some((a) => a.trim().toLowerCase() === n) ? 'error' : 'warning';
        push(severity, 'entity_type.ambiguous_name', `"${n}" names both "${prior}" and "${t.key}" in entityClass "${t.entityClass}"`, 'EntityType', t.key, '/aliases');
      }
      nameIndex.set(id, t.key);
    }
  }

  // ---- NamingScheme --------------------------------------------------------
  for (const n of pack.list('NamingScheme')) {
    try {
      compileNamingScheme(n);
    } catch (e) {
      if (e instanceof NamingSyntaxError || e instanceof NamingError) {
        push('error', 'naming.invalid', e.message, 'NamingScheme', n.key, '/template');
      } else throw e;
    }
    if ((n.mode ?? 'generate') !== 'generate' && /\{seq[:|}]/.test(n.template)) {
      push('warning', 'naming.sequence_unused', `{seq} is never allocated in ${n.mode} mode`, 'NamingScheme', n.key, '/template');
    }
    for (const [path, constraint] of Object.entries(n.tokens ?? {})) {
      if (!constraint.pattern) continue;
      try {
        new RegExp(constraint.pattern, 'u');
      } catch {
        push('error', 'naming.token_pattern', `Invalid regular expression for token "${path}"`, 'NamingScheme', n.key, `/tokens/${path}`);
      }
    }
    try {
      const unconstrained = tokensOf(parseTemplate(n.template)).filter((t) => t.path !== 'seq' && !n.tokens?.[t.path]?.pattern);
      if (unconstrained.length > 1) {
        push('warning', 'naming.ambiguous', `Tokens ${unconstrained.map((t) => t.raw).join(', ')} have no pattern; parsing existing names may be ambiguous`, 'NamingScheme', n.key, '/tokens');
      }
    } catch {
      // Syntax errors already reported above.
    }
  }

  // ---- Workflow ------------------------------------------------------------
  const roleKeys = new Set(pack.list('Role').map((r) => r.key));
  for (const w of pack.list('Workflow')) {
    for (const r of analyseWorkflow(w)) push(r.severity, r.code, r.message, 'Workflow', w.key);
    if (roleKeys.size === 0) continue;
    w.transitions.forEach((t, ti) =>
      t.guards?.forEach((g, gi) => {
        if (g.type !== 'role') return;
        for (const role of g.anyOf) {
          if (!roleKeys.has(role)) push('warning', 'ref.unknown_role', `Guard names role "${role}", which this pack does not define`, 'Workflow', w.key, `/transitions/${ti}/guards/${gi}`);
        }
      }),
    );
  }

  // ---- InspectionTemplate --------------------------------------------------
  for (const t of pack.list('InspectionTemplate')) {
    ref('InspectionTemplate', t.key, 'Workflow', t.workflow, '/workflow');
    const sections = new Set<string>();
    const items = new Set<string>();
    t.sections.forEach((s, si) => {
      if (sections.has(s.key)) push('error', 'inspection.duplicate_section', `Duplicate section "${s.key}"`, 'InspectionTemplate', t.key, `/sections/${si}`);
      sections.add(s.key);
      s.items.forEach((item, ii) => {
        const loc = `/sections/${si}/items/${ii}`;
        if (items.has(item.key)) push('error', 'inspection.duplicate_item', `Duplicate item "${item.key}"`, 'InspectionTemplate', t.key, loc);
        items.add(item.key);
        const r = item.response;
        if (r.min !== undefined && r.max !== undefined && r.min > r.max) push('error', 'inspection.range', `min > max on "${item.key}"`, 'InspectionTemplate', t.key, loc);
        if (Array.isArray(r.expected)) {
          const values = new Set((r.optionSet ?? []).map((o) => o.value));
          for (const e of r.expected) {
            if (!values.has(e)) push('error', 'inspection.expected', `Expected value "${e}" is not an option of "${item.key}"`, 'InspectionTemplate', t.key, loc);
          }
        }
      });
    });
  }

  // ---- Register ------------------------------------------------------------
  for (const r of pack.list('Register')) {
    const cols = r.columns.map((c) => c.key);
    if (new Set(cols).size !== cols.length) push('error', 'register.duplicate_column', 'Duplicate column keys', 'Register', r.key, '/columns');
    r.sort?.forEach((s, i) => {
      if (!cols.includes(s.column)) push('error', 'register.unknown_column', `Sort column "${s.column}" is not defined`, 'Register', r.key, `/sort/${i}`);
    });
    if (r.groupBy && !cols.includes(r.groupBy)) push('error', 'register.unknown_column', `groupBy column "${r.groupBy}" is not defined`, 'Register', r.key, '/groupBy');
    r.entityTypes?.forEach((k, i) => {
      const t = pack.find('EntityType', k);
      if (!t) push('error', 'ref.unknown', `References unknown EntityType "${k}"`, 'Register', r.key, `/entityTypes/${i}`);
      else if (t.entityClass !== r.entityClass) {
        push('error', 'register.class_mismatch', `EntityType "${k}" is entityClass "${t.entityClass}", register is "${r.entityClass}"`, 'Register', r.key, `/entityTypes/${i}`);
      }
    });
  }

  // ---- DocumentStructure ---------------------------------------------------
  for (const d of pack.list('DocumentStructure')) {
    const walk = (nodes: DocumentNodeDef[], loc: string, parentType?: DocumentNodeDef['type']) => {
      const keys = new Set<string>();
      nodes.forEach((n, i) => {
        const at = `${loc}/${i}`;
        if (keys.has(n.key)) push('error', 'document_structure.duplicate_node', `Duplicate sibling key "${n.key}"`, 'DocumentStructure', d.key, at);
        keys.add(n.key);
        if (parentType === undefined && n.type === 'folder') {
          push('error', 'document_structure.root_folder', `Top-level node "${n.key}" must be a library or list`, 'DocumentStructure', d.key, at);
        }
        if (parentType !== undefined && n.type !== 'folder') {
          push('error', 'document_structure.nested_container', `Nested node "${n.key}" must be a folder`, 'DocumentStructure', d.key, at);
        }
        if (n.type === 'list' && n.children?.length) {
          push('error', 'document_structure.list_children', `List "${n.key}" cannot have children`, 'DocumentStructure', d.key, at);
        }
        if (parentType !== undefined && n.metadata?.length) {
          push('warning', 'document_structure.folder_metadata', `Metadata on folder "${n.key}" applies to its library`, 'DocumentStructure', d.key, at);
        }
        checkAttributes(n.metadata, 'DocumentStructure', d.key, `${at}/metadata`);
        try {
          parseTemplate(n.label);
        } catch (e) {
          push('error', 'document_structure.label', (e as Error).message, 'DocumentStructure', d.key, `${at}/label`);
        }
        walk(n.children ?? [], `${at}/children`, n.type);
      });
    };
    walk(d.nodes, '/nodes');
    if (d.site) {
      for (const field of ['title', 'slug', 'description'] as const) {
        const text = d.site[field];
        if (text === undefined) continue;
        try {
          parseTemplate(text);
        } catch (e) {
          push('error', 'document_structure.site_template', (e as Error).message, 'DocumentStructure', d.key, `/site/${field}`);
        }
      }
    }
  }

  // ---- RelationshipType ------------------------------------------------------
  for (const r of pack.list('RelationshipType')) {
    const K = 'RelationshipType' as const;
    checkAttributes(r.attributes, K, r.key, '/attributes');
    const pairs = new Set<string>();
    r.rules?.forEach((rule, i) => {
      const at = `/rules/${i}`;
      ref(K, r.key, 'EntityType', rule.source, `${at}/source`);
      ref(K, r.key, 'EntityType', rule.target, `${at}/target`);
      const pair = `${rule.source}>${rule.target}`;
      if (pairs.has(pair)) push('error', 'relationship.duplicate_rule', `Duplicate rule ${rule.source} -> ${rule.target}`, K, r.key, at);
      pairs.add(pair);
      if ((rule.minTargets ?? 0) > 1 && r.maxTargets === 'one') {
        push('error', 'relationship.min_exceeds_max', `minTargets ${rule.minTargets} but maxTargets is one`, K, r.key, at);
      }
      if (rule.requiredWhen && !rule.minTargets) push('warning', 'relationship.required_when_unused', 'requiredWhen has no effect without minTargets', K, r.key, at);
      if (r.acyclic && rule.source !== rule.target) {
        const src = pack.find('EntityType', rule.source);
        const tgt = pack.find('EntityType', rule.target);
        if (src && tgt && src.entityClass !== tgt.entityClass) {
          push('warning', 'relationship.acyclic_cross_class', 'Acyclic relationship joins different entity classes; cycles are only possible within one class', K, r.key, at);
        }
      }
    });
  }

  // ---- UnitSet ---------------------------------------------------------------
  const dimensionOwner = new Map<string, string>();
  const symbolOwner = new Map<string, string>();
  const aliasOwner = new Map<string, string>();
  for (const u of pack.list('UnitSet')) {
    const K = 'UnitSet' as const;
    u.dimensions.forEach((d, di) => {
      const at = `/dimensions/${di}`;
      const priorDim = dimensionOwner.get(d.key);
      if (priorDim) push('error', 'unit.duplicate_dimension', `Dimension "${d.key}" is also defined in UnitSet "${priorDim}"`, K, u.key, at);
      dimensionOwner.set(d.key, u.key);
      const base = d.units.find((x) => x.symbol === d.baseUnit);
      if (!base) push('error', 'unit.unknown_base', `Base unit "${d.baseUnit}" is not a unit of "${d.key}"`, K, u.key, `${at}/baseUnit`);
      else if (base.factor !== 1 || (base.offset ?? 0) !== 0) {
        push('error', 'unit.base_not_identity', `Base unit "${d.baseUnit}" must have factor 1 and offset 0`, K, u.key, `${at}/baseUnit`);
      }
      d.units.forEach((x, xi) => {
        const loc = `${at}/units/${xi}`;
        const priorSym = symbolOwner.get(x.symbol);
        if (priorSym) push('error', 'unit.duplicate_symbol', `Unit "${x.symbol}" is already defined in dimension "${priorSym}"`, K, u.key, loc);
        symbolOwner.set(x.symbol, d.key);
        for (const alias of [x.symbol, ...(x.aliases ?? [])]) {
          const norm = alias.trim().toLowerCase();
          const prior = aliasOwner.get(norm);
          if (prior && prior !== x.symbol) push('error', 'unit.ambiguous_alias', `"${alias}" names both "${prior}" and "${x.symbol}"`, K, u.key, loc);
          aliasOwner.set(norm, x.symbol);
        }
      });
    });
  }

  // ---- Rule ------------------------------------------------------------------
  const rules = new Map(pack.list('Rule').map((r) => [r.key, r]));
  for (const r of rules.values()) {
    for (const f of analyseRule(r, rules)) push(f.severity, f.code, f.message, 'Rule', r.key);
  }
  for (const key of ruleCallCycles(rules)) push('error', 'rule.cycle', 'Rule is part of a call cycle', 'Rule', key);

  return issues;
}
