import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import genericTerms from "./tools/generic-terms/eslint-plugin.mjs";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/coverage/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // Core code, schemas, APIs and default templates must stay business-neutral.
    files: ["packages/**/*.{ts,tsx,js,mjs}", "apps/**/*.{ts,tsx,js,mjs}"],
    plugins: { "generic-terms": genericTerms },
    rules: { "generic-terms/no-business-terms": "error" },
  },
);
