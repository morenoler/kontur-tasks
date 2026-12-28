import ts from 'typescript'

// Read test declarations without importing or executing application code or fixtures.
// The source inventory complements a successful run. It cannot certify that a test ran.
export function declaredTests(file: string, source: string) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest)
  const names = new Set<string>()
  const constants = new Map<string, ts.Expression>()
  for (const statement of tree.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const))
      continue
    for (const item of statement.declarationList.declarations) {
      if (ts.isIdentifier(item.name) && item.initializer) constants.set(item.name.text, item.initializer)
    }
  }
  function title(expr: ts.Expression, visited: Set<string>) {
    if (ts.isStringLiteralLike(expr)) names.add(expr.text)
    else if (ts.isConditionalExpression(expr)) {
      title(expr.whenTrue, visited)
      title(expr.whenFalse, visited)
    } else if (ts.isParenthesizedExpression(expr)) title(expr.expression, visited)
    else if (ts.isIdentifier(expr) && !visited.has(expr.text)) {
      visited.add(expr.text)
      const value = constants.get(expr.text)
      if (value) title(value, visited)
    }
  }
  function disabled(argument: ts.Expression | undefined) {
    if (!argument || !ts.isObjectLiteralExpression(argument)) return false
    return argument.properties.some((field) => {
      if (!ts.isPropertyAssignment(field) || field.initializer.kind === ts.SyntaxKind.FalseKeyword)
        return false
      const key = field.name
      return (ts.isIdentifier(key) || ts.isStringLiteral(key)) && ['skip', 'todo'].includes(key.text)
    })
  }
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'test') {
      const [name, options] = node.arguments
      if (name && options && !disabled(options)) title(name, new Set())
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return names
}
