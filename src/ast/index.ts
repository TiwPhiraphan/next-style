import path from 'node:path'
import ts from 'typescript'

export function isPlainObject(v: unknown): v is Record<string, any> {
	return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

export function getScriptKind(filePath: string): ts.ScriptKind {
	const ext = path.extname(filePath).toLowerCase()
	switch (ext) {
		case '.tsx':
			return ts.ScriptKind.TSX
		case '.jsx':
			return ts.ScriptKind.JSX
		case '.js':
		case '.mjs':
			return ts.ScriptKind.JS
		default:
			return ts.ScriptKind.TS
	}
}

export function unwrapExpression(node: ts.Expression): ts.Expression {
	let current = node
	while (true) {
		if (ts.isParenthesizedExpression(current)) {
			current = current.expression
		} else if (
			ts.isAsExpression(current) ||
			ts.isSatisfiesExpression(current) ||
			ts.isTypeAssertionExpression(current)
		) {
			current = current.expression
		} else {
			return current
		}
	}
}

export function evalLiteral(node: ts.Expression): any {
	const expr = unwrapExpression(node)

	if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
		return expr.text
	}

	if (ts.isNumericLiteral(expr)) {
		return Number(expr.text)
	}

	if (ts.isPrefixUnaryExpression(expr)) {
		const operand = unwrapExpression(expr.operand)
		if (ts.isNumericLiteral(operand)) {
			if (expr.operator === ts.SyntaxKind.MinusToken) return -Number(operand.text)
			if (expr.operator === ts.SyntaxKind.PlusToken) return Number(operand.text)
		}
		throw new Error(`Unsupported unary expression: ${expr.getText()}`)
	}

	if (ts.isObjectLiteralExpression(expr)) {
		const out: Record<string, any> = {}
		for (const prop of expr.properties) {
			if (ts.isSpreadAssignment(prop)) {
				throw new Error('Spread properties are not supported in static style extraction')
			}
			if (ts.isShorthandPropertyAssignment(prop)) {
				throw new Error(`Shorthand property "${prop.name.text}" is not supported in static style extraction`)
			}
			if (ts.isComputedPropertyName(prop.name)) {
				throw new Error('Computed property keys are not supported in static style extraction')
			}
			if (!ts.isPropertyAssignment(prop)) {
				throw new Error('Unsupported property in style object')
			}
			let key: string
			if (
				ts.isIdentifier(prop.name) ||
				ts.isStringLiteral(prop.name) ||
				ts.isNoSubstitutionTemplateLiteral(prop.name) ||
				ts.isNumericLiteral(prop.name)
			) {
				key = prop.name.text
			} else {
				throw new Error('Unsupported property key in style object')
			}
			out[key] = evalLiteral(prop.initializer)
		}
		return out
	}

	throw new Error(`Dynamic or unsupported expression: ${expr.getText()}`)
}
