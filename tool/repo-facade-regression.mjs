import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const expectedGroups = ["repo", "runtime", "browser"];
function verifyGroups(text) {
  const source = ts.createSourceFile("mcp-facades.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const groupDeclarations = source.statements.filter(ts.isVariableStatement)
    .filter(statement => statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword))
    .flatMap(statement => [...statement.declarationList.declarations])
    .filter(({ name }) => ts.isIdentifier(name) && name.text === "CHATGPT_FACADE_GROUPS");
  assert.equal(groupDeclarations.length, 1, "Expected one exported CHATGPT_FACADE_GROUPS declaration");
  const { initializer } = groupDeclarations[0];
  assert.ok(initializer && ts.isAsExpression(initializer) && initializer.type.getText(source) === "const",
    "Facade groups must have an as const initializer");
  assert.ok(ts.isArrayLiteralExpression(initializer.expression), "Facade groups must be a literal array");
  const groups = initializer.expression.elements.map(element => {
    assert.ok(ts.isStringLiteral(element) || ts.isNoSubstitutionTemplateLiteral(element),
      "Facade groups must contain only string literals");
    return element.text;
  });
  assert.deepEqual(groups, expectedGroups, "Canonical facade group order or membership changed");
}

// Equivalent formatting must not report a projection change.
verifyGroups(`
  const unrelated = ["decoy"];
  export const CHATGPT_FACADE_GROUPS = [
    'repo', /* "]" and "decoy" are not entries */
    "runtime", "browser",
  ] as const;
`);
assert.throws(() => verifyGroups(`export const CHATGPT_FACADE_GROUPS = ["repo", "browser"] as const;`), /membership changed/);
assert.throws(() => verifyGroups(`export const CHATGPT_FACADE_GROUPS = ["repo", ...more] as const;`), /only string literals/);

const source = fs.readFileSync(new URL("../src/engine/mcp-facades.ts", import.meta.url), "utf8");
verifyGroups(source);
assert.match(source, /registry\.forSecondToken\("chatgpt", group\)/);
assert.match(source, /const route = `\$\{base\}\/\$\{group\}`/);
console.log("repo/runtime/browser facade source contract: PASS");
