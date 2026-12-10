// Build the self-contained Whisper runtime (Transformers.js and ONNX Runtime Web).
// No code is fetched from the network when the extension is used; only the
// Whisper model weights come from Hugging Face, once, into the browser cache.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { remoteCodeReferences, stripRemoteCodeDefaults } from './remote-code.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const WHISPER_FILES = [
  ['@huggingface/transformers/dist/transformers.min.js', 'transformers.min.js'],
  ['onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.mjs'],
  ['onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm', 'ort-wasm-simd-threaded.asyncify.wasm'],
  ['@huggingface/transformers/LICENSE', 'LICENSE-transformers.txt'],
];

export async function bundleExtensionWhisper(destination) {
  await mkdir(destination, { recursive: true });
  for (const [source, name] of WHISPER_FILES) {
    const target = join(destination, name);
    if (!/\.m?js$/.test(name)) { await copyFile(join(root, 'node_modules', source), target); continue; }
    // whisper-worker.js sets local wasm paths; the unused CDN default must not ship.
    const code = stripRemoteCodeDefaults(await readFile(join(root, 'node_modules', source), 'utf8'));
    const remaining = remoteCodeReferences(code);
    if (remaining.length) throw new Error(`Remote code reference left in ${name}: ${remaining.join(', ')}`);
    await writeFile(target, code);
  }
  // onnxruntime-web ships without a LICENSE file; its package.json declares MIT.
  await writeFile(join(destination, 'LICENSE-onnxruntime.txt'), ONNX_RUNTIME_LICENSE);
  const version = name => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version;
  await writeFile(join(destination, 'README.txt'), `Local speech recognition: Transformers.js ${version('@huggingface/transformers')} with ONNX Runtime Web ${version('onnxruntime-web')} (both Apache-2.0 / MIT, see the LICENSE files).\nWhisper model weights (MIT, OpenAI; ONNX exports by onnx-community) are downloaded from huggingface.co on first use and kept in the browser cache. Audio never leaves the computer.\n`);
  console.log(`Bundled Whisper runtime: ${WHISPER_FILES.length} local files`);
}
import { readFileSync } from 'node:fs';
const ONNX_RUNTIME_LICENSE = `MIT License

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await bundleExtensionWhisper(join(root, 'chrome-extension/vendor/whisper'));
}
