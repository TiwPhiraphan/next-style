import fs from 'node:fs'
import path from 'node:path'
import { findProjectRoot, resolveCacheFile, scanProjectStyles } from '../postcss-plugin'
import { type RawSourceMap, transformSource } from '../transform'

export interface NextStyleLoaderOptions {
	/**
	 * When true, throws a build error if a `css()` or `global()` call uses dynamic values.
	 * Default: false (falls back to runtime).
	 */
	strict?: boolean
	/**
	 * Override the CSS cache file path notified in development mode.
	 */
	cacheFile?: string
	/**
	 * Disable updating the CSS cache file on transform (default: false).
	 */
	skipCacheUpdate?: boolean
}

export interface LoaderContext<TOptions = NextStyleLoaderOptions> {
	resourcePath?: string
	rootContext?: string
	sourceMap?: boolean
	getOptions?: () => TOptions
	callback: (err: Error | null, content?: string, sourceMap?: RawSourceMap | null) => void
}

function updateDevCssCache(
	resourcePath: string | undefined,
	rootContext: string | undefined,
	options: NextStyleLoaderOptions
): void {
	if (options.skipCacheUpdate || process.env.NODE_ENV === 'production') {
		return
	}
	try {
		const cacheFile = options.cacheFile ?? resolveCacheFile(resourcePath)
		const projectRoot = (resourcePath ? findProjectRoot(resourcePath) : null) ?? rootContext ?? process.cwd()
		const scanned = scanProjectStyles(projectRoot)
		if (!scanned.trim()) return

		let existing = ''
		try {
			existing = fs.readFileSync(cacheFile, 'utf-8')
		} catch {}

		if (existing !== scanned) {
			fs.mkdirSync(path.dirname(cacheFile), { recursive: true })
			fs.writeFileSync(cacheFile, scanned, 'utf-8')
		}
	} catch {
		// Never fail JS compilation if cache write is restricted
	}
}

/**
 * Webpack / Turbopack loader that replaces static `css({...})` calls with
 * `'next-{hash}'` string literals and strips static `global({...})` calls
 * along with unused `'next-style'` imports.
 */
export default function nextStyleLoader(
	this: LoaderContext<NextStyleLoaderOptions>,
	source: string,
	inputSourceMap?: RawSourceMap | null
): void {
	const options = typeof this.getOptions === 'function' ? (this.getOptions() ?? {}) : {}

	if (!source.includes('next-style')) {
		this.callback(null, source, inputSourceMap)
		return
	}

	const filePath = this.resourcePath || '<inline>'
	try {
		const result = transformSource(source, filePath, {
			strict: options.strict,
			sourceMap: this.sourceMap !== false
		})

		if (!result.transformed) {
			this.callback(null, source, inputSourceMap)
			return
		}

		updateDevCssCache(this.resourcePath, this.rootContext, options)
		this.callback(null, result.code, result.map ?? inputSourceMap)
	} catch (err) {
		this.callback(err instanceof Error ? err : new Error(String(err)))
	}
}
