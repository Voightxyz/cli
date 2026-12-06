#!/usr/bin/env node
// Builds the single-file voight launcher binary for the machine it runs on, with
// Node's Single Executable Applications: the launcher is bundled into one
// CommonJS file, turned into a blob and injected into a copy of the node
// binary. No signing: macOS gets an ad-hoc signature (required on Apple
// Silicon to run at all), Windows none.
//
//   npm run build && node scripts/build-binary.mjs   ->   bin/voight-<os>-<arch>[.exe]

import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync, rmSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

const os = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform]
if (!os) throw new Error(`unsupported platform ${process.platform}`)
const arch = process.arch
const exe = process.platform === 'win32' ? '.exe' : ''
const outDir = 'bin'
const work = join(outDir, '.sea')
const name = `voight-${os}-${arch}${exe}`
const target = join(outDir, name)

rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })

// 1. One CommonJS file (SEA runs a single script).
await build({
  entryPoints: ['dist/bin.js'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: join(work, 'voight.cjs'),
  legalComments: 'none',
  logLevel: 'warning',
})

// 2. The blob.
writeFileSync(join(work, 'sea-config.json'), JSON.stringify({ main: join(work, 'voight.cjs'), output: join(work, 'sea.blob'), disableExperimentalSEAWarning: true, useCodeCache: false }))
execFileSync(process.execPath, ['--experimental-sea-config', join(work, 'sea-config.json')], { stdio: 'inherit' })

// 3. Inject it into a copy of node. A universal macOS node (both CPU types in
// one file, e.g. from the nodejs.org installer) holds the fuse twice: use a
// single-architecture copy (`lipo -thin`), as setup-node provides in CI.
let base = process.execPath
if (process.platform === 'darwin') {
  const archs = execFileSync('lipo', ['-archs', base]).toString().trim().split(/\s+/)
  if (archs.length > 1) {
    base = join(work, 'node-thin')
    execFileSync('lipo', ['-thin', arch === 'arm64' ? 'arm64' : 'x86_64', process.execPath, '-output', base])
  }
}
copyFileSync(base, target)
if (process.platform === 'darwin') execFileSync('codesign', ['--remove-signature', target])
const postject = ['postject', target, 'NODE_SEA_BLOB', join(work, 'sea.blob'), '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2']
if (process.platform === 'darwin') postject.push('--macho-segment-name', 'NODE_SEA')
execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', postject, { stdio: 'inherit', shell: process.platform === 'win32' })
if (process.platform === 'darwin') execFileSync('codesign', ['--sign', '-', target])
if (exe === '') chmodSync(target, 0o755)
rmSync(work, { recursive: true, force: true })
console.log(`built ${target}`)
