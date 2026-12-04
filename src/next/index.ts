export interface WithNextStyleOptions {
	/**
	 * When true, throws a build error if a `css()` or `global()` call uses dynamic values.
	 * Default: false (falls back to runtime).
	 */
	strict?: boolean
	/**
	 * Override the CSS cache file path.
	 */
	cacheFile?: string
	/**
	 * Set to true for Next.js < 15.3 where Turbopack rules live under `experimental.turbo.rules`.
	 * Default: false (uses top-level `turbopack.rules`).
	 */
	legacyTurbo?: boolean
}

export interface NextConfigLike {
	turbopack?:
		| {
				rules?: Record<string, any> | undefined
				[key: string]: any
		  }
		| null
		| undefined
	experimental?:
		| {
				turbo?:
					| {
							rules?: Record<string, any> | undefined
							[key: string]: any
					  }
					| null
					| undefined
				[key: string]: any
		  }
		| null
		| undefined
	webpack?: ((config: any, context: any) => any) | null | undefined
	[key: string]: any
}

const TURBO_EXTENSIONS = ['*.tsx', '*.ts', '*.jsx', '*.js', '*.mts', '*.mjs'] as const

function buildLoaderEntry(loaderOptions: Record<string, any>) {
	return Object.keys(loaderOptions).length > 0
		? { loader: 'next-style/loader', options: loaderOptions }
		: 'next-style/loader'
}

function mergeTurboRules(existingRules: Record<string, any> | undefined, loaderEntry: any): Record<string, any> {
	const rules: Record<string, any> = { ...(existingRules ?? {}) }
	for (const ext of TURBO_EXTENSIONS) {
		const prev = rules[ext]
		if (prev && typeof prev === 'object' && Array.isArray(prev.loaders)) {
			rules[ext] = {
				...prev,
				loaders: [...prev.loaders, loaderEntry],
				as: prev.as ?? ext
			}
		} else {
			rules[ext] = {
				condition: { not: 'foreign' },
				loaders: [loaderEntry],
				as: ext
			}
		}
	}
	return rules
}

/**
 * Wraps a Next.js configuration to enable build-time replacement of static
 * `css({...})` calls with `'next-{hash}'` strings and removal of `global({...})`
 * across both Turbopack and Webpack.
 *
 * @example
 * // next.config.ts
 * import type { NextConfig } from 'next'
 * import { withNextStyle } from 'next-style/next'
 *
 * const nextConfig: NextConfig = {}
 *
 * export default withNextStyle(nextConfig)
 */
export function withNextStyle<T extends NextConfigLike>(
	nextConfig: T = {} as T,
	options: WithNextStyleOptions = {}
): T {
	const loaderOptions: Record<string, any> = {}
	if (options.strict !== undefined) loaderOptions.strict = options.strict
	if (options.cacheFile !== undefined) loaderOptions.cacheFile = options.cacheFile

	const loaderEntry = buildLoaderEntry(loaderOptions)
	const existingWebpack = nextConfig.webpack

	const updated: NextConfigLike = {
		...nextConfig,
		webpack(config: any, context: any) {
			const resolved = existingWebpack ? existingWebpack(config, context) : config
			resolved.module = resolved.module || {}
			resolved.module.rules = resolved.module.rules || []
			resolved.module.rules.push({
				test: /\.(tsx?|jsx?|mts|mjs)$/,
				exclude: /node_modules/,
				enforce: 'pre',
				use: [
					Object.keys(loaderOptions).length > 0
						? { loader: 'next-style/loader', options: loaderOptions }
						: { loader: 'next-style/loader' }
				]
			})
			return resolved
		}
	}

	if (options.legacyTurbo) {
		updated.experimental = {
			...(nextConfig.experimental ?? {}),
			turbo: {
				...(nextConfig.experimental?.turbo ?? {}),
				rules: mergeTurboRules(nextConfig.experimental?.turbo?.rules, loaderEntry)
			}
		}
	} else {
		updated.turbopack = {
			...(nextConfig.turbopack ?? {}),
			rules: mergeTurboRules(nextConfig.turbopack?.rules, loaderEntry)
		}
	}

	return updated as T
}

export default withNextStyle
