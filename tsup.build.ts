import { build, type Options } from 'tsup'

const options: Options = {
	external: ['csstype', 'cssnano', 'postcss', 'typescript'],
	sourcemap: false,
	splitting: false,
	outDir: 'dist',
	bundle: true,
	minify: true,
	shims: true
}

await build({
	...options,
	dts: true,
	clean: true,
	format: 'esm',
	name: 'index.js',
	entry: { index: 'src/index.ts' }
})
await build({
	...options,
	dts: false,
	clean: false,
	format: 'cjs',
	name: 'index.cjs',
	entry: { index: 'src/index.ts' }
})

await build({
	...options,
	dts: true,
	clean: false,
	format: 'esm',
	name: 'index.js',
	entry: { 'postcss-plugin/index': 'src/postcss-plugin/index.ts' }
})
await build({
	...options,
	dts: false,
	clean: false,
	format: 'cjs',
	name: 'index.cjs',
	entry: { 'postcss-plugin/index': 'src/postcss-plugin/index.ts' }
})

await build({
	...options,
	dts: true,
	clean: false,
	format: 'esm',
	name: 'index.js',
	entry: { 'loader/index': 'src/loader/index.ts' }
})
await build({
	...options,
	dts: false,
	clean: false,
	format: 'cjs',
	name: 'index.cjs',
	entry: { 'loader/index': 'src/loader/index.ts' },
	footer: {
		js: 'if(typeof module!=="undefined"&&module.exports&&typeof module.exports.default==="function"){var _d=module.exports.default;_d.default=_d;module.exports=_d;}'
	}
})

await build({
	...options,
	dts: true,
	clean: false,
	format: 'esm',
	name: 'index.js',
	entry: { 'next/index': 'src/next/index.ts' }
})
await build({
	...options,
	dts: false,
	clean: false,
	format: 'cjs',
	name: 'index.cjs',
	entry: { 'next/index': 'src/next/index.ts' }
})
