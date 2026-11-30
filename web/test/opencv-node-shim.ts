/**
 * Node-only loader for OpenCV.js, aliased in place of '@techstark/opencv-js'
 * by the vitest config.
 *
 * The Emscripten module exports a `then` method that resolves with the module
 * itself; anything that awaits it (vitest's module interop does) falls into
 * infinite thenable assimilation and hangs the worker. Loading via require()
 * sidesteps the promise machinery, and stripping `then` makes the object safe
 * to re-export through ESM. cvReady() never relied on `then` — it polls
 * cv.Mat / onRuntimeInitialized — so behavior is unchanged.
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cv: any = require('@techstark/opencv-js');
if (cv && typeof cv.then === 'function') delete cv.then;

export default cv;
