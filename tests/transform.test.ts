import { describe, expect, it, spyOn } from 'bun:test'
import { StyleCollector, computeStyleClassName } from '../src/compiler'
import { scanFile } from '../src/postcss-plugin'
import { transformSource } from '../src/transform'

describe('transformSource', () => {
	it('should replace static css() calls with class name string literals and remove unused import', () => {
		const source = `import { css } from 'next-style'

const btn = css({
	padding: '8px 16px',
	color: 'white',
	':hover': { color: 'yellow' }
})

export function Button() {
	return <button className={btn}>Click</button>
}
`
		const expectedClass = computeStyleClassName({
			padding: '8px 16px',
			color: 'white',
			':hover': { color: 'yellow' }
		})

		const result = transformSource(source, 'Button.tsx')
		expect(result.transformed).toBe(true)
		expect(result.replacedCount).toBe(1)
		expect(result.code).toContain(`const btn = '${expectedClass}'`)
		expect(result.code).not.toContain("from 'next-style'")
		expect(result.code).not.toContain('padding')
		expect(result.code).toContain('return <button className={btn}>Click</button>')
	})

	it('should produce identical class names to scanFile / StyleCollector', () => {
		const source = `import { css } from 'next-style'
export const card = css({
	'@md': { padding: 24 },
	fontSize: 16,
	'--gap': 8
} as const)
`
		const collector = new StyleCollector()
		scanFile(source, collector, 'Card.tsx')
		const cssOutput = collector.getAllStyles()

		const result = transformSource(source, 'Card.tsx')
		expect(result.transformed).toBe(true)
		const match = result.code.match(/'(next-[a-z0-9]+)'/)
		expect(match).not.toBeNull()
		const replacedClass = match?.[1]
		expect(cssOutput).toContain(`.${replacedClass}`)
		expect(cssOutput).toContain('font-size: 16px;')
		expect(cssOutput).toContain('padding: 24px;')
	})

	it('should strip static global() calls and preserve ASI safety', () => {
		const source = `import { global } from 'next-style'

const x = 1
global({
	body: { margin: 0 }
})
;[1, 2].forEach(console.log)
`
		const result = transformSource(source, 'globals.ts')
		expect(result.transformed).toBe(true)
		expect(result.replacedCount).toBe(1)
		expect(result.code).not.toContain("from 'next-style'")
		expect(result.code).not.toContain('global(')
		expect(result.code).toContain('const x = 1')
		expect(result.code).toContain(';[1, 2].forEach(console.log)')
	})

	it('should insert ASI semicolon when stripping global(); before bracketed line when previous line lacks semicolon', () => {
		const source = `import { global } from 'next-style'
const x = 1
global({ body: { margin: 0 } });
[1, 2].forEach(console.log)
`
		const result = transformSource(source, 'asi.ts')
		expect(result.transformed).toBe(true)
		expect(result.code).toContain('const x = 1\n;\n[1, 2].forEach(console.log)')
	})

	it('should handle aliased imports and preserve type imports and other runtime imports', () => {
		const source = `import { css as makeCss, type CSSObject, StyleCollector } from 'next-style'

const style = makeCss({ color: 'red' })
const collector = new StyleCollector()
const typed: CSSObject = { margin: 4 }
`
		const expectedClass = computeStyleClassName({ color: 'red' })
		const result = transformSource(source, 'alias.ts')
		expect(result.transformed).toBe(true)
		expect(result.code).toContain(`const style = '${expectedClass}'`)
		expect(result.code).toContain("import { type CSSObject, StyleCollector } from 'next-style'")
		expect(result.code).not.toContain('makeCss')
	})

	it('should convert mixed import to import type when only type specifiers remain', () => {
		const source = `import { css, type CSSObject } from 'next-style'

const x = css({ color: 'blue' })
export type MyStyle = CSSObject
`
		const result = transformSource(source, 'types.ts')
		expect(result.transformed).toBe(true)
		expect(result.code).toContain("import type { CSSObject } from 'next-style'")
		expect(result.code).not.toContain('css(')
	})

	it('should support namespace imports (import * as ns from "next-style")', () => {
		const source = `import * as ns from 'next-style'

ns.global({ body: { margin: 0 } })
export const box = ns.css({ padding: 10 })
`
		const expectedClass = computeStyleClassName({ padding: 10 })
		const result = transformSource(source, 'ns.ts')
		expect(result.transformed).toBe(true)
		expect(result.replacedCount).toBe(2)
		expect(result.code).toContain(`export const box = '${expectedClass}'`)
		expect(result.code).not.toContain("from 'next-style'")
	})

	it('should NOT transform css() from unrelated packages or shadowed local variables', () => {
		const source = `import { css } from '@emotion/react'
const a = css({ color: 'red' })
`
		const res1 = transformSource(source, 'other.ts')
		expect(res1.transformed).toBe(false)
		expect(res1.code).toBe(source)

		const shadowed = `import { css } from 'next-style'

export const a = css({ color: 'red' })
export function custom(css: (v: any) => string) {
	return css({ color: 'blue' })
}
`
		const expectedA = computeStyleClassName({ color: 'red' })
		const res2 = transformSource(shadowed, 'shadow.ts')
		expect(res2.transformed).toBe(true)
		expect(res2.replacedCount).toBe(1)
		expect(res2.code).toContain(`export const a = '${expectedA}'`)
		expect(res2.code).toContain("return css({ color: 'blue' })")
		expect(res2.code).not.toContain("from 'next-style'")
	})

	it('should fall back to runtime for dynamic css() calls and keep import when needed', () => {
		const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
		try {
			const source = `import { css } from 'next-style'

export const staticCls = css({ color: 'red' })
export const dynamicCls = (c: string) => css({ color: c })
`
			const expectedStatic = computeStyleClassName({ color: 'red' })
			const result = transformSource(source, 'dynamic.ts')
			expect(result.transformed).toBe(true)
			expect(result.replacedCount).toBe(1)
			expect(result.warnings.length).toBe(1)
			expect(result.code).toContain(`export const staticCls = '${expectedStatic}'`)
			expect(result.code).toContain('css({ color: c })')
			expect(result.code).toContain("import { css } from 'next-style'")
		} finally {
			warnSpy.mockRestore()
		}
	})

	it('should throw on dynamic css() calls when strict is true', () => {
		const source = `import { css } from 'next-style'
export const fn = (c: string) => css({ color: c })
`
		expect(() => transformSource(source, 'strict.ts', { strict: true })).toThrow(/Skipping css\(\)/)
	})

	it('should keep import when css is referenced as a value (not just called)', () => {
		const source = `import { css } from 'next-style'
export const box = css({ color: 'red' })
export const ref = css
`
		const result = transformSource(source, 'ref.ts')
		expect(result.transformed).toBe(true)
		expect(result.code).toContain("import { css } from 'next-style'")
		expect(result.code).toContain('export const ref = css')
	})

	it('should replace css(null), css(undefined), and css() with next-0', () => {
		const source = `import { css } from 'next-style'
export const a = css()
export const b = css(null)
export const c = css(undefined)
`
		const result = transformSource(source, 'empty.ts')
		expect(result.transformed).toBe(true)
		expect(result.replacedCount).toBe(3)
		expect(result.code).toContain("export const a = 'next-0'")
		expect(result.code).toContain("export const b = 'next-0'")
		expect(result.code).toContain("export const c = 'next-0'")
		expect(result.code).not.toContain("from 'next-style'")
	})

	it('should emit a valid v3 source map when transforming multi-line calls', () => {
		const source = `import { css } from 'next-style'

const btn = css({
	color: 'red',
	padding: 12
})

export const label = 'ok'
`
		const result = transformSource(source, 'src/Button.tsx')
		expect(result.transformed).toBe(true)
		expect(result.map).not.toBeNull()
		expect(result.map?.version).toBe(3)
		expect(result.map?.sources).toEqual(['src/Button.tsx'])
		expect(result.map?.mappings.length).toBeGreaterThan(0)
	})
})
