/**
 * 把 src/client 打包成 DSH 能加载的 client.js。
 *
 * DSH 的 Client 产物是一个调用 window.__ModuleLoader__.load 的脚本，
 * factory 收到宿主的 require。这里用 esbuild 产出 CJS，再包进 factory。
 */
import { build } from 'esbuild'
import { writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export async function buildClient({ outfile = join(root, 'client.js') } = {}) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [join(root, 'src/client/index.js')],
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: ['es2020'],
    minify: true,
    write: false,
    external: ['react', 'react/jsx-runtime'],
    loader: { '.css': 'text' },
    define: { 'process.env.NODE_ENV': '"production"' },
    charset: 'utf8',
    legalComments: 'none',
    logLevel: 'silent',
  })

  const code = result.outputFiles[0].text
  const wrapped = `/* built from src/client by scripts/build-client.mjs */
/* Includes xterm.js 6, MIT licensed. */
window.__ModuleLoader__.load({
  id: 'dsh-ssh-console',
  factory(require) {
    var module = { exports: {} }
    var exports = module.exports
${code}
    return module.exports
  },
})
`
  await writeFile(outfile, wrapped, 'utf8')
  return { outfile, bytes: Buffer.byteLength(wrapped) }
}

const isMain = Boolean(process.argv[1])
  && import.meta.url === pathToFileURL(process.argv[1]).href

if (isMain) {
  const args = process.argv.slice(2)
  const index = args.indexOf('--outfile')
  const outfile = index >= 0 && args[index + 1]
    ? resolve(process.cwd(), args[index + 1])
    : join(root, 'client.js')
  const result = await buildClient({ outfile })
  console.log(`Wrote ${result.outfile} (${result.bytes} bytes)`)
}
