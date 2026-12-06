// Next 16: eslint-config-next ships flat configs directly (no FlatCompat).
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = [
  ...nextVitals,
  ...nextTs,
  // New React Compiler advisory rules in Next 16 (not checked before the upgrade): warn, don't fail.
  { rules: { "react-hooks/set-state-in-effect": "warn", "react-hooks/refs": "warn", "react-hooks/immutability": "warn" } },
  { ignores: ["node_modules/**", ".next/**", "out/**", "build/**", "next-env.d.ts", "public/**"] },
];

export default eslintConfig;
