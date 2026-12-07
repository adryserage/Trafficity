// Construit le noyau d'affectation en WebAssembly (engine-wasm/) et le range en base64 dans src/engine/kernelWasm.ts,
// pour que le module se charge de façon synchrone dans les workers, le banc d'essai et les tests.
// Sans `cargo`, le fichier déjà versionné est gardé tel quel.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// fileURLToPath et non .pathname : sous Windows, .pathname donne /D:/… et chaque commande échoue sans message.
const root = fileURLToPath(new URL('..', import.meta.url))
const out = join(root, 'src/engine/kernelWasm.ts')
const cargoBin = join(homedir(), '.cargo', 'bin')
const env = { ...process.env, PATH: `${cargoBin}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}` }

const has = spawnSync('cargo', ['--version'], { env, stdio: 'ignore' })
if (has.error || has.status !== 0) {
  if (!existsSync(out)) {
    console.error('cargo est absent et src/engine/kernelWasm.ts n\'existe pas : installer Rust (rustup, cible wasm32-unknown-unknown).')
    process.exit(1)
  }
  console.log('cargo est absent : noyau WebAssembly versionné gardé.')
  process.exit(0)
}

const crate = join(root, 'engine-wasm')
// Dans engine-wasm/, rustup prend la version de rust-toolchain.toml.
const target = spawnSync('rustup', ['target', 'add', 'wasm32-unknown-unknown'], { cwd: crate, env, stdio: 'inherit' })
if (target.status !== 0 && !target.error) process.exit(target.status ?? 1)
// Les messages de panique gardent le chemin du fichier : sous Windows il s'écrit src\lib.rs, ramené ici à src/lib.rs
// pour que le module soit le même sur les trois systèmes. La même option partout garde la même compilation.
const rustflags = { CARGO_ENCODED_RUSTFLAGS: '--remap-path-prefix=src\\lib.rs=src/lib.rs' }
const build = spawnSync('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown', '--locked'], { cwd: crate, env: { ...env, ...rustflags }, stdio: 'inherit' })
if (build.error) {
  console.error(`cargo build n'a pas pu démarrer : ${build.error.message}`)
  process.exit(1)
}
if (build.status !== 0) process.exit(build.status ?? 1)

const wasm = readFileSync(join(crate, 'target/wasm32-unknown-unknown/release/trafficity_engine.wasm'))
const source = `// Généré par scripts/build-wasm.mjs depuis engine-wasm/ : ne pas modifier à la main.\nexport const KERNEL_WASM_BASE64 = '${wasm.toString('base64')}'\n`
if (!existsSync(out) || readFileSync(out, 'utf8') !== source) writeFileSync(out, source)
console.log(`Noyau WebAssembly : ${wasm.length} octets.`)
