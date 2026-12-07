// ESLint rule giving editor feedback for the same denylist the CI scanner enforces.
import { ALLOW_MARKER, createMatcher, loadConfig } from "./matcher.mjs";

const match = createMatcher(loadConfig().terms);

const noBusinessTerms = {
  meta: {
    type: "problem",
    docs: { description: "Disallow business, industry and equipment terms in core code" },
    schema: [],
    messages: { found: "Business-specific term '{{term}}' found. Move it into a configuration pack." },
  },
  create(context) {
    const source = context.sourceCode;
    const allowed = new Set(
      source.lines.flatMap((line, i) => (line.includes(ALLOW_MARKER) ? [i + 1] : [])),
    );
    const report = (node, text, loc = node.loc) => {
      if (typeof text !== "string" || allowed.has(loc.start.line)) return;
      for (const term of match(text)) context.report({ node, loc, messageId: "found", data: { term } });
    };
    return {
      Program() {
        for (const c of source.getAllComments()) report(c, c.value, c.loc);
      },
      Identifier: (node) => report(node, node.name),
      PrivateIdentifier: (node) => report(node, node.name),
      Literal: (node) => report(node, node.value),
      TemplateElement: (node) => report(node, node.value.cooked),
      JSXText: (node) => report(node, node.value),
    };
  },
};

export default { meta: { name: "generic-terms" }, rules: { "no-business-terms": noBusinessTerms } };
