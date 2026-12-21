import {build} from 'esbuild';
import {rm} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const output = `${process.cwd()}/.tmp-douyin-reference-e2e.mjs`;
try {
    await build({
        entryPoints: ['scripts/check/douyin-reference-e2e-check.ts'],
        bundle: true,
        platform: 'node',
        format: 'esm',
        outfile: output,
        logLevel: 'warning',
    });
    await import(pathToFileURL(output).href);
} finally {
    await rm(output, {force: true});
}
