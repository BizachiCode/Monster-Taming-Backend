// Lint: typescript-eslint's recommended rules, with Prettier owning the layout (npm run format), plus the layer
// boundaries of the architecture (see README › Layout).
import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";

/** Relative imports that climb out of src/domain into an outer layer. */
const OUTER_LAYER_IMPORT = String.raw`^(\.\./)+(infrastructure|modules|app|config|shared|game-modules)(/|$)`;

const PERSISTENCE = "The database is reached through a *.repository.ts (or src/infrastructure).";

export default tseslint.config(
  { ignores: ["build/", "node_modules/", "localdb/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      // Names say what they hold. Allowed short names: loop indices, coordinates, time and the discard `_`.
      "id-length": ["error", { min: 2, exceptions: ["i", "j", "x", "y", "z", "t", "_"], properties: "never" }],
      // One declaration per statement, so Prettier gives each its own line.
      "one-var": ["error", "never"],
      // Prettier wraps code at 120 columns; this also holds comments, strings and test titles to it.
      "max-len": ["error", { code: 120, ignoreUrls: true, ignoreRegExpLiterals: true }],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-namespace": ["error", { allowDeclarations: true }],
    },
  },
  {
    // Configuration is read once, in src/config, and passed in.
    files: ["src/**/*.ts"],
    ignores: ["src/config/**"],
    rules: {
      "no-restricted-properties": [
        "error",
        { object: "process", property: "env", message: "Read configuration in src/config/env.ts." },
      ],
    },
  },
  {
    // TypeORM stays behind the repositories: services, routes, rooms and the simulation never build queries.
    files: ["src/**/*.ts"],
    ignores: ["src/infrastructure/**", "src/**/*.repository.ts", "src/index.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [{ name: "typeorm", message: PERSISTENCE }],
          patterns: [
            { group: ["**/infrastructure/database/data-source.js"], message: PERSISTENCE },
            {
              group: ["**/infrastructure/database/entities/*"],
              allowTypeImports: true,
              message: "Entities are rows: outside the repositories, import them as types only.",
            },
          ],
        },
      ],
    },
  },
  {
    // The world simulation runs on the room clock: persistence goes through services, transactions included.
    files: ["src/modules/world/**/*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [{ name: "typeorm", message: PERSISTENCE }],
          patterns: [
            {
              group: ["**/infrastructure/database/*.js"],
              message: "The simulation does not open transactions: call a service.",
            },
            {
              group: ["**/infrastructure/database/entities/*"],
              allowTypeImports: true,
              message: "Entities are rows: outside the repositories, import them as types only.",
            },
          ],
        },
      ],
    },
  },
  {
    // The operator panel's pages are HTML / CSS / browser JS kept in template strings (one self-contained document
    // per page, no build step): their markup lines are not wrapped.
    files: ["src/modules/admin/panel/ui/**/*.ts", "src/modules/admin/panel/pages/**/*.ts"],
    rules: { "max-len": "off" },
  },
  {
    // Tests read untyped JSON replies and reach into room internals through the Colyseus test server.
    files: ["test/**/*.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    // src/domain is the rules engine shared with Unity's offline mode: no I/O, no framework, no environment.
    files: ["src/domain/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "fs", message: "The domain does no I/O." },
            { name: "node:fs", message: "The domain does no I/O." },
            { name: "path", message: "The domain does no I/O." },
            { name: "node:path", message: "The domain does no I/O." },
          ],
          patterns: [
            { group: ["typeorm", "typeorm/*"], message: "Persistence belongs to src/infrastructure and src/modules." },
            { group: ["express", "express/*"], message: "HTTP belongs to src/modules and src/app." },
            { group: ["@colyseus/*"], message: "Rooms belong to src/modules and src/app." },
            {
              regex: OUTER_LAYER_IMPORT,
              message:
                "The domain never depends on src/infrastructure, src/modules, src/app, src/config or src/shared.",
            },
          ],
        },
      ],
    },
  },
);
