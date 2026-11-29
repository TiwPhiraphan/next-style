import ts from 'typescript'
import { evalLiteral, getScriptKind, isPlainObject, unwrapExpression } from '../ast'
import { type StyleCollector, computeStyleClassName } from '../compiler'

export interface RawSourceMap {
	version: 3
	file?: string
	sources: string[]
	sourcesContent?: string[]
	names: string[]
	mappings: string
}

export interface TransformOptions {
	/**
	 * When true, throws an error if a `css()` or `global()` call uses dynamic values.
	 * When false (default), logs a warning and leaves dynamic calls for runtime execution.
	 */
	strict?: boolean
	/**
	 * Optional StyleCollector instance to also record extracted styles into.
	 */
	collector?: StyleCollector
	/**
	 * Generate a v3 source map (default: true).
	 */
	sourceMap?: boolean
}

export interface TransformResult {
	code: string
	map: RawSourceMap | null
	transformed: boolean
	replacedCount: number
	warnings: string[]
}

interface TextEdit {
	start: number
	end: number
	replacement: string
}

const VLQ_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function encodeVlq(value: number): string {
	let vlq = value < 0 ? (-value << 1) + 1 : value << 1
	let encoded = ''
	do {
		let digit = vlq & 0x1f
		vlq >>>= 5
		if (vlq > 0) {
			digit |= 0x20
		}
		encoded += VLQ_CHARS[digit]
	} while (vlq > 0)
	return encoded
}

function countLinesAndCols(text: string): { lines: number; lastCol: number } {
	let lines = 0
	let lastNewline = -1
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) === 10) {
			lines++
			lastNewline = i
		}
	}
	return {
		lines,
		lastCol: lastNewline === -1 ? text.length : text.length - lastNewline - 1
	}
}

function advancePos(line: number, col: number, text: string): { line: number; col: number } {
	const { lines, lastCol } = countLinesAndCols(text)
	if (lines === 0) {
		return { line, col: col + lastCol }
	}
	return { line: line + lines, col: lastCol }
}

function applyEditsWithSourceMap(
	original: string,
	edits: TextEdit[],
	filePath: string,
	includeSourceMap: boolean
): { code: string; map: RawSourceMap | null } {
	const sorted = [...edits].sort((a, b) => a.start - b.start)
	let code = ''
	let cursor = 0

	// Source map state
	const lineMappings: string[][] = [[]]
	let outLine = 0
	let outCol = 0
	let origLine = 0
	let origCol = 0
	let prevOutCol = 0
	let prevOrigLine = 0
	let prevOrigCol = 0

	const pushMapping = (targetOutLine: number, targetOutCol: number, srcLine: number, srcCol: number) => {
		while (lineMappings.length <= targetOutLine) {
			lineMappings.push([])
			prevOutCol = 0
		}
		const seg =
			encodeVlq(targetOutCol - prevOutCol) +
			encodeVlq(0) + // source index 0
			encodeVlq(srcLine - prevOrigLine) +
			encodeVlq(srcCol - prevOrigCol)
		lineMappings[targetOutLine].push(seg)
		prevOutCol = targetOutCol
		prevOrigLine = srcLine
		prevOrigCol = srcCol
	}

	const emitUnchanged = (chunk: string) => {
		if (!chunk) return
		code += chunk
		if (!includeSourceMap) return

		let lineStart = 0
		for (let i = 0; i <= chunk.length; i++) {
			const isEnd = i === chunk.length
			const isNewline = !isEnd && chunk.charCodeAt(i) === 10
			if (isNewline || isEnd) {
				const slice = chunk.slice(lineStart, i)
				if (slice.length > 0) {
					pushMapping(outLine, outCol, origLine, origCol)
				}
				if (isNewline) {
					outLine++
					outCol = 0
					origLine++
					origCol = 0
					lineStart = i + 1
				} else {
					outCol += slice.length
					origCol += slice.length
				}
			}
		}
	}

	for (const edit of sorted) {
		if (edit.start < cursor) {
			continue
		}
		emitUnchanged(original.slice(cursor, edit.start))

		const replacedText = original.slice(edit.start, edit.end)
		if (includeSourceMap && edit.replacement.length > 0) {
			pushMapping(outLine, outCol, origLine, origCol)
		}

		code += edit.replacement
		if (includeSourceMap) {
			const nextOut = advancePos(outLine, outCol, edit.replacement)
			outLine = nextOut.line
			outCol = nextOut.col
			const nextOrig = advancePos(origLine, origCol, replacedText)
			origLine = nextOrig.line
			origCol = nextOrig.col
		}
		cursor = edit.end
	}

	emitUnchanged(original.slice(cursor))

	if (!includeSourceMap) {
		return { code, map: null }
	}

	return {
		code,
		map: {
			version: 3,
			file: filePath,
			sources: [filePath],
			sourcesContent: [original],
			names: [],
			mappings: lineMappings.map(segs => segs.join(',')).join(';')
		}
	}
}

function collectBindingNames(name: ts.BindingName, out: Set<string>): void {
	if (ts.isIdentifier(name)) {
		out.add(name.text)
		return
	}
	for (const el of name.elements) {
		if (ts.isBindingElement(el)) {
			collectBindingNames(el.name, out)
		}
	}
}

function collectScopeDeclarations(node: ts.Node, scope: Set<string>): void {
	if (ts.isFunctionLike(node) && 'parameters' in node) {
		for (const param of node.parameters) {
			collectBindingNames(param.name, scope)
		}
	}
	if (ts.isCatchClause(node) && node.variableDeclaration) {
		collectBindingNames(node.variableDeclaration.name, scope)
	}
	if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
		scope.add(node.name.text)
	}
	if (ts.isBlock(node) || ts.isModuleBlock(node)) {
		for (const stmt of node.statements) {
			if (ts.isVariableStatement(stmt)) {
				for (const decl of stmt.declarationList.declarations) {
					collectBindingNames(decl.name, scope)
				}
			} else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name) {
				scope.add(stmt.name.text)
			}
		}
	}
	if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) {
		if (node.initializer && ts.isVariableDeclarationList(node.initializer)) {
			for (const decl of node.initializer.declarations) {
				collectBindingNames(decl.name, scope)
			}
		}
	}
}

function needsAsiSemicolon(code: string, start: number, end: number): boolean {
	let prev = ''
	for (let i = start - 1; i >= 0; i--) {
		const ch = code[i]
		if (!/\s/.test(ch)) {
			prev = ch
			break
		}
	}
	if (!prev || prev === ';' || prev === '{' || prev === '}') {
		return false
	}
	let next = ''
	for (let i = end; i < code.length; i++) {
		const ch = code[i]
		if (!/\s/.test(ch)) {
			next = ch
			break
		}
	}
	return next === '(' || next === '[' || next === '`' || next === '+' || next === '-' || next === '/'
}

function isTypePosition(node: ts.Identifier): boolean {
	let curr: ts.Node = node
	while (curr.parent) {
		const parent = curr.parent
		if (
			ts.isTypeNode(parent) ||
			ts.isTypeReferenceNode(parent) ||
			ts.isInterfaceDeclaration(parent) ||
			ts.isTypeAliasDeclaration(parent) ||
			ts.isTypeParameterDeclaration(parent)
		) {
			return true
		}
		if (ts.isImportSpecifier(parent) || ts.isImportClause(parent)) {
			return true
		}
		if ((ts.isExportDeclaration(parent) || ts.isExportSpecifier(parent)) && parent.isTypeOnly) {
			return true
		}
		curr = parent
	}
	return false
}

function isNonValueIdentifier(node: ts.Identifier): boolean {
	const parent = node.parent
	if (!parent) return false
	if (ts.isPropertyAssignment(parent) && parent.name === node) return true
	if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true
	if (ts.isBindingElement(parent) && parent.propertyName === node) return true
	if (
		ts.isImportDeclaration(parent) ||
		ts.isImportClause(parent) ||
		ts.isImportSpecifier(parent) ||
		ts.isNamespaceImport(parent)
	) {
		return true
	}
	if (ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent) || ts.isJsxClosingElement(parent)) {
		if (parent.tagName === node) {
			return true
		}
	}
	if (ts.isJsxAttribute(parent) && parent.name === node) {
		return true
	}
	return isTypePosition(node)
}

interface ImportTracker {
	declaration: ts.ImportDeclaration
	namedSpecifiers: ts.ImportSpecifier[]
	namespaceBinding?: string
	hasDefaultImport: boolean
}

/**
 * Statically transforms `css({...})` and `global({...})` calls imported from `'next-style'`.
 *
 * - Replaces static `css({...})` calls with `'next-{hash}'` string literals
 * - Removes static `global({...})` calls
 * - Removes unused `'next-style'` imports (preserving `type` imports and other runtime bindings)
 * - Leaves dynamic calls intact for runtime fallback unless `strict: true` is set
 */
export function transformSource(code: string, filePath = '<inline>', options: TransformOptions = {}): TransformResult {
	if (!code.includes('next-style')) {
		return { code, map: null, transformed: false, replacedCount: 0, warnings: [] }
	}

	const sourceFile = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, getScriptKind(filePath))

	const cssBindings = new Set<string>()
	const globalBindings = new Set<string>()
	const namespaceBindings = new Set<string>()
	const trackedImports: ImportTracker[] = []

	for (const stmt of sourceFile.statements) {
		if (!ts.isImportDeclaration(stmt)) continue
		if (!ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== 'next-style') continue
		const clause = stmt.importClause
		if (!clause || clause.isTypeOnly) continue

		const tracker: ImportTracker = {
			declaration: stmt,
			namedSpecifiers: [],
			hasDefaultImport: Boolean(clause.name)
		}

		if (clause.namedBindings) {
			if (ts.isNamedImports(clause.namedBindings)) {
				for (const spec of clause.namedBindings.elements) {
					tracker.namedSpecifiers.push(spec)
					if (spec.isTypeOnly) continue
					const imported = (spec.propertyName ?? spec.name).text
					const local = spec.name.text
					if (imported === 'css') {
						cssBindings.add(local)
					} else if (imported === 'global') {
						globalBindings.add(local)
					}
				}
			} else if (ts.isNamespaceImport(clause.namedBindings)) {
				const nsName = clause.namedBindings.name.text
				namespaceBindings.add(nsName)
				tracker.namespaceBinding = nsName
			}
		}

		trackedImports.push(tracker)
	}

	if (cssBindings.size === 0 && globalBindings.size === 0 && namespaceBindings.size === 0) {
		return { code, map: null, transformed: false, replacedCount: 0, warnings: [] }
	}

	const edits: TextEdit[] = []
	const warnings: string[] = []
	const remainingBindings = new Set<string>()
	const scopeStack: Array<Set<string>> = []
	let replacedCount = 0

	const isShadowed = (name: string): boolean => {
		for (let i = scopeStack.length - 1; i >= 0; i--) {
			if (scopeStack[i].has(name)) return true
		}
		return false
	}

	const recordWarning = (fnName: string, node: ts.Node, err: unknown) => {
		const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
		const message = err instanceof Error ? err.message : String(err)
		const formatted = `[next-style] Skipping ${fnName}() at ${filePath}:${line + 1}: ${message}`
		if (options.strict) {
			throw new Error(formatted)
		}
		warnings.push(formatted)
		console.warn(formatted)
	}

	const stripStatementOrExpr = (callNode: ts.CallExpression) => {
		if (ts.isExpressionStatement(callNode.parent)) {
			const stmtStart = callNode.parent.getStart(sourceFile)
			let stmtEnd = callNode.parent.getEnd()
			const asiNeeded = needsAsiSemicolon(code, stmtStart, stmtEnd)
			// Consume trailing horizontal whitespace + single newline when the statement ends the line
			const rest = code.slice(stmtEnd)
			const lineEndMatch = rest.match(/^[ \t]*(\r?\n)?/)
			if (!asiNeeded && lineEndMatch && lineEndMatch[1]) {
				// Also consume leading indentation if statement is at line start
				let lineStart = stmtStart
				while (lineStart > 0 && (code[lineStart - 1] === ' ' || code[lineStart - 1] === '\t')) {
					lineStart--
				}
				const atLineStart = lineStart === 0 || code[lineStart - 1] === '\n'
				if (atLineStart) {
					stmtEnd += lineEndMatch[0].length
					edits.push({ start: lineStart, end: stmtEnd, replacement: '' })
					return
				}
			}
			edits.push({ start: stmtStart, end: stmtEnd, replacement: asiNeeded ? ';' : '' })
		} else {
			edits.push({ start: callNode.getStart(sourceFile), end: callNode.getEnd(), replacement: 'undefined' })
		}
	}

	const visit = (node: ts.Node): void => {
		const createsScope =
			ts.isBlock(node) ||
			ts.isFunctionLike(node) ||
			ts.isCatchClause(node) ||
			ts.isForStatement(node) ||
			ts.isForInStatement(node) ||
			ts.isForOfStatement(node)

		if (createsScope) {
			const scope = new Set<string>()
			collectScopeDeclarations(node, scope)
			scopeStack.push(scope)
		}

		try {
			if (ts.isCallExpression(node)) {
				const callee = unwrapExpression(node.expression)
				let kind: 'css' | 'global' | null = null
				let bindingKey: string | null = null

				if (ts.isIdentifier(callee)) {
					if (!isShadowed(callee.text)) {
						if (cssBindings.has(callee.text)) {
							kind = 'css'
							bindingKey = callee.text
						} else if (globalBindings.has(callee.text)) {
							kind = 'global'
							bindingKey = callee.text
						}
					}
				} else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
					const nsName = callee.expression.text
					if (!isShadowed(nsName) && namespaceBindings.has(nsName)) {
						if (callee.name.text === 'css') {
							kind = 'css'
							bindingKey = nsName
						} else if (callee.name.text === 'global') {
							kind = 'global'
							bindingKey = nsName
						}
					}
				}

				if (kind && bindingKey) {
					if (kind === 'css') {
						if (node.arguments.length === 0) {
							edits.push({
								start: node.getStart(sourceFile),
								end: node.getEnd(),
								replacement: "'next-0'"
							})
							replacedCount++
							return
						}
						const arg = unwrapExpression(node.arguments[0])
						if (
							arg.kind === ts.SyntaxKind.NullKeyword ||
							(ts.isIdentifier(arg) && arg.text === 'undefined')
						) {
							edits.push({
								start: node.getStart(sourceFile),
								end: node.getEnd(),
								replacement: "'next-0'"
							})
							replacedCount++
							return
						}
						try {
							const evaluated = evalLiteral(arg)
							const className = isPlainObject(evaluated) ? computeStyleClassName(evaluated) : 'next-0'
							if (options.collector && isPlainObject(evaluated)) {
								options.collector.addStyle(evaluated)
							}
							edits.push({
								start: node.getStart(sourceFile),
								end: node.getEnd(),
								replacement: `'${className}'`
							})
							replacedCount++
							return
						} catch (err) {
							recordWarning('css', node, err)
							remainingBindings.add(bindingKey)
						}
					} else {
						if (node.arguments.length === 0) {
							stripStatementOrExpr(node)
							replacedCount++
							return
						}
						const arg = unwrapExpression(node.arguments[0])
						if (
							arg.kind === ts.SyntaxKind.NullKeyword ||
							(ts.isIdentifier(arg) && arg.text === 'undefined')
						) {
							stripStatementOrExpr(node)
							replacedCount++
							return
						}
						try {
							const evaluated = evalLiteral(arg)
							if (options.collector && isPlainObject(evaluated)) {
								for (const [selector, styles] of Object.entries(evaluated)) {
									if (isPlainObject(styles)) {
										options.collector.addGlobalStyle(selector, styles)
									}
								}
							}
							stripStatementOrExpr(node)
							replacedCount++
							return
						} catch (err) {
							recordWarning('global', node, err)
							remainingBindings.add(bindingKey)
						}
					}
				}
			}

			if (ts.isIdentifier(node)) {
				const name = node.text
				if (
					(cssBindings.has(name) || globalBindings.has(name) || namespaceBindings.has(name)) &&
					!isShadowed(name) &&
					!isNonValueIdentifier(node)
				) {
					remainingBindings.add(name)
				}
			}

			ts.forEachChild(node, visit)
		} finally {
			if (createsScope) {
				scopeStack.pop()
			}
		}
	}

	visit(sourceFile)

	if (replacedCount === 0) {
		return { code, map: null, transformed: false, replacedCount: 0, warnings }
	}

	// Clean up unused imports from 'next-style'
	for (const tracker of trackedImports) {
		const stmt = tracker.declaration
		const clause = stmt.importClause
		if (!clause) continue

		const removeWholeImport = () => {
			let start = stmt.getStart(sourceFile)
			let end = stmt.getEnd()
			while (start > 0 && (code[start - 1] === ' ' || code[start - 1] === '\t')) {
				start--
			}
			const atLineStart = start === 0 || code[start - 1] === '\n'
			const rest = code.slice(end)
			const lineEndMatch = rest.match(/^[ \t]*(\r?\n)?/)
			if (atLineStart && lineEndMatch?.[1]) {
				end += lineEndMatch[0].length
			}
			edits.push({ start, end, replacement: '' })
		}

		if (tracker.namespaceBinding) {
			if (!remainingBindings.has(tracker.namespaceBinding) && !tracker.hasDefaultImport) {
				removeWholeImport()
			}
			continue
		}

		if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
			const keptSpecs: ts.ImportSpecifier[] = []
			let removedAny = false

			for (const spec of tracker.namedSpecifiers) {
				if (spec.isTypeOnly) {
					keptSpecs.push(spec)
					continue
				}
				const imported = (spec.propertyName ?? spec.name).text
				const local = spec.name.text
				const isTracked = imported === 'css' || imported === 'global'
				if (isTracked && !remainingBindings.has(local)) {
					removedAny = true
				} else {
					keptSpecs.push(spec)
				}
			}

			if (!removedAny) continue

			if (keptSpecs.length === 0 && !tracker.hasDefaultImport) {
				removeWholeImport()
			} else if (keptSpecs.length === 0 && tracker.hasDefaultImport && clause.name) {
				edits.push({
					start: clause.getStart(sourceFile),
					end: clause.getEnd(),
					replacement: clause.name.text
				})
			} else {
				const allTypeOnly = keptSpecs.every(s => s.isTypeOnly)
				const renderedSpecs = keptSpecs.map(spec => {
					const raw = spec.getText(sourceFile)
					if (allTypeOnly && spec.isTypeOnly) {
						return raw.replace(/^type\s+/, '')
					}
					return raw
				})
				if (allTypeOnly && !tracker.hasDefaultImport) {
					edits.push({
						start: clause.getStart(sourceFile),
						end: clause.getEnd(),
						replacement: `type { ${renderedSpecs.join(', ')} }`
					})
				} else {
					edits.push({
						start: clause.namedBindings.getStart(sourceFile),
						end: clause.namedBindings.getEnd(),
						replacement: `{ ${renderedSpecs.join(', ')} }`
					})
				}
			}
		}
	}

	const { code: nextCode, map } = applyEditsWithSourceMap(code, edits, filePath, options.sourceMap !== false)

	return {
		code: nextCode,
		map,
		transformed: true,
		replacedCount,
		warnings
	}
}
