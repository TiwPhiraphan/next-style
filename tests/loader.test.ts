import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { computeStyleClassName } from '../src/compiler'
import nextStyleLoader, { type LoaderContext } from '../src/loader'
import { withNextStyle } from '../src/next'

function runLoader(
	source: string,
	ctxOverrides: Partial<LoaderContext> = {}
): Promise<{ err: Error | null; code?: string; map?: any }> {
	return new Promise(resolve => {
		const context: LoaderContext = {
			resourcePath: 'src/Button.tsx',
			sourceMap: true,
			getOptions: () => ({ skipCacheUpdate: true }),
			...ctxOverrides,
			callback(err, code, map) {
				resolve({ err, code, map })
			}
		}
		nextStyleLoader.call(context, source)
	})
}

describe('next-style/loader', () => {
	it('should pass through files without next-style untouched', async () => {
		const source = 'export const x = 42\n'
		const res = await runLoader(source)
		expect(res.err).toBeNull()
		expect(res.code).toBe(source)
	})

	it('should replace static css() calls and strip imports in loader', async () => {
		const source = `import { css } from 'next-style'
export const cls = css({ color: 'red', padding: 8 })
`
		const expected = computeStyleClassName({ color: 'red', padding: 8 })
		const res = await runLoader(source)
		expect(res.err).toBeNull()
		expect(res.code).toContain(`export const cls = '${expected}'`)
		expect(res.code).not.toContain("from 'next-style'")
		expect(res.map?.version).toBe(3)
	})

	it('should return an error in strict mode when dynamic css() is encountered', async () => {
		const source = `import { css } from 'next-style'
export const cls = (c: string) => css({ color: c })
`
		const res = await runLoader(source, {
			getOptions: () => ({ strict: true, skipCacheUpdate: true })
		})
		expect(res.err).toBeInstanceOf(Error)
	})

	it('should update dev CSS cache file when styles change in development', async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'next-style-loader-'))
		const prevEnv = process.env.NODE_ENV
		process.env.NODE_ENV = 'development'
		try {
			fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'app' }))
			const srcFile = path.join(tmpDir, 'Button.tsx')
			const source = `import { css } from 'next-style'
export const btn = css({ color: 'purple', fontSize: 18 })
`
			fs.writeFileSync(srcFile, source)
			const cacheFile = path.join(tmpDir, 'node_modules', '.cache', 'next-style', 'styles.css')

			const res = await runLoader(source, {
				resourcePath: srcFile,
				rootContext: tmpDir,
				getOptions: () => ({ cacheFile })
			})

			expect(res.err).toBeNull()
			expect(fs.existsSync(cacheFile)).toBe(true)
			const cachedCss = fs.readFileSync(cacheFile, 'utf-8')
			const expectedClass = computeStyleClassName({ color: 'purple', fontSize: 18 })
			expect(cachedCss).toContain(`.${expectedClass}`)
			expect(cachedCss).toContain('color: purple;')
			expect(cachedCss).toContain('font-size: 18px;')
		} finally {
			process.env.NODE_ENV = prevEnv
			fs.rmSync(tmpDir, { recursive: true, force: true })
		}
	})
})

describe('withNextStyle', () => {
	it('should configure turbopack.rules and webpack loader while preserving user config', () => {
		let userWebpackCalled = false
		const config = withNextStyle(
			{
				reactStrictMode: true,
				turbopack: {
					rules: {
						'*.svg': { loaders: ['@svgr/webpack'], as: '*.js' }
					}
				},
				webpack(cfg) {
					userWebpackCalled = true
					return cfg
				}
			},
			{ strict: true }
		)

		expect(config.reactStrictMode).toBe(true)
		expect(config.turbopack?.rules?.['*.svg']).toEqual({ loaders: ['@svgr/webpack'], as: '*.js' })
		expect(config.turbopack?.rules?.['*.tsx']).toEqual({
			condition: { not: 'foreign' },
			loaders: [{ loader: 'next-style/loader', options: { strict: true } }],
			as: '*.tsx'
		})

		const wp = config.webpack?.({ module: { rules: [] } }, {})
		expect(userWebpackCalled).toBe(true)
		expect(wp.module.rules.length).toBe(1)
		expect(wp.module.rules[0].enforce).toBe('pre')
		expect(wp.module.rules[0].use[0]).toEqual({
			loader: 'next-style/loader',
			options: { strict: true }
		})
	})

	it('should support legacyTurbo option for Next.js < 15.3', () => {
		const config = withNextStyle({}, { legacyTurbo: true })
		expect(config.turbopack).toBeUndefined()
		expect(config.experimental?.turbo?.rules?.['*.tsx']).toEqual({
			condition: { not: 'foreign' },
			loaders: ['next-style/loader'],
			as: '*.tsx'
		})
	})

	it('should handle null webpack, turbopack, and experimental values at runtime', () => {
		const config = withNextStyle({
			webpack: null,
			turbopack: null
		})
		const wp = config.webpack?.({ module: { rules: [] } }, {})
		expect(wp.module.rules.length).toBe(1)
		expect(config.turbopack?.rules?.['*.tsx']).toBeDefined()

		const legacyConfig = withNextStyle(
			{
				experimental: null,
				webpack: null
			},
			{ legacyTurbo: true }
		)
		expect(legacyConfig.experimental?.turbo?.rules?.['*.tsx']).toBeDefined()
	})

	it('should accept Next.js NextConfig type (with nullable webpack) in TypeScript strict mode', () => {
		const nextEntryPath = path.resolve(import.meta.dir, '../src/next/index').replace(/\\/g, '/')
		const virtualFilePath = path.resolve(import.meta.dir, '__virtual_next_config_check__.ts').replace(/\\/g, '/')
		const sourceCode = `
import { withNextStyle } from '${nextEntryPath}'

interface WebpackConfigContext {
	dev: boolean
	isServer: boolean
}
type NextJsWebpackConfig = (config: any, context: WebpackConfigContext) => any
interface TurbopackOptions {
	rules?: Record<string, { loaders: string[]; as?: string }>
	resolveAlias?: Record<string, string>
}
interface ExperimentalConfig {
	turbo?: {
		rules?: Record<string, any>
	}
}
interface NextConfig {
	webpack?: NextJsWebpackConfig | null
	turbopack?: TurbopackOptions
	experimental?: ExperimentalConfig
	[key: string]: any
}

const nextConfig: NextConfig = {}
export const wrapped: NextConfig = withNextStyle(nextConfig)
export const withInlineWebpack = withNextStyle({
	webpack(cfg) {
		return cfg
	}
})
`
		const compilerOptions: ts.CompilerOptions = {
			strict: true,
			exactOptionalPropertyTypes: true,
			target: ts.ScriptTarget.ES2020,
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			skipLibCheck: true,
			noEmit: true
		}
		const host = ts.createCompilerHost(compilerOptions)
		const origGetSourceFile = host.getSourceFile.bind(host)
		const origFileExists = host.fileExists.bind(host)
		host.fileExists = f => f.replace(/\\/g, '/') === virtualFilePath || origFileExists(f)
		host.getSourceFile = (fileName, languageVersion, onError, shouldCreateNew) => {
			if (fileName.replace(/\\/g, '/') === virtualFilePath) {
				return ts.createSourceFile(fileName, sourceCode, languageVersion)
			}
			return origGetSourceFile(fileName, languageVersion, onError, shouldCreateNew)
		}

		const program = ts.createProgram([virtualFilePath], compilerOptions, host)
		const sf = program.getSourceFile(virtualFilePath)
		expect(sf).toBeDefined()
		const diagnostics = program.getSemanticDiagnostics(sf)
		expect(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([])
	})
})
