import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["dist/**", "node_modules/**", "data/**", "coverage/**", ".next/**", "next-env.d.ts"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
      "no-console": "off",
    },
  },
  {
    // Architectural boundary (engineering rule 6): RailIQ orchestration code in lib/
    // must never import simulator internals, hidden world parameters or
    // evaluator-only outcomes. Composition happens only in scripts/ and tests/.
    files: ["lib/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/simulator/**", "../simulator/*", "../../simulator/*"],
              message:
                "lib/ (RailIQ orchestration) must not import simulator internals. See docs/ARCHITECTURE.md#boundaries.",
            },
            {
              group: [
                "**/server/**",
                "**/app/**",
                "../server/*",
                "../app/*",
                "../../server/*",
                "../../app/*",
              ],
              message: "lib/ must stay framework-agnostic: no imports from server/ or app/.",
            },
          ],
        },
      ],
    },
  },
);
