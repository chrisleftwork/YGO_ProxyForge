export const DEFAULT_SETTINGS = Object.freeze({ offset: 0, blur: 0 });

// Apply a sliding minimum or maximum along one axis. Each source position
// enters and leaves the queue at most once, independent of the radius.
function offsetAxis(input, width, height, offset, vertical) {
  const length = vertical ? height : width;
  const lines = vertical ? width : height;
  const step = vertical ? width : 1;
  const lineStep = vertical ? 1 : width;
  const radius = Math.abs(offset);
  const direction = Math.sign(offset);
  const output = new Uint8Array(input.length);
  const queue = new Int32Array(length);

  for (let line = 0; line < lines; line++) {
    const start = line * lineStep;
    let first = 0;
    let end = 0;
    let next = 0;
    for (let position = 0; position < length; position++) {
      const left = position - radius;
      const right = Math.min(length - 1, position + radius);
      while (first < end && queue[first] < left) first++;
      while (next <= right) {
        const value = direction * input[start + next * step];
        while (first < end && direction * input[start + queue[end - 1] * step] <= value) end--;
        queue[end++] = next++;
      }
      output[start + position * step] = input[start + queue[first] * step];
    }
  }
  return output;
}

function gaussianWeights(sigma) {
  const radius = Math.ceil(3 * sigma);
  const weights = new Float64Array(radius + 1);
  weights[0] = 1;
  let sum = 1;
  for (let distance = 1; distance <= radius; distance++) {
    const scaled = distance / sigma;
    weights[distance] = Math.exp(-0.5 * scaled * scaled);
    sum += 2 * weights[distance];
  }
  for (let distance = 0; distance <= radius; distance++) weights[distance] /= sum;
  return weights;
}

// Extend the edge pixel outside the image. Keep the horizontal pass in
// floating point and round only the final result to the L8 opacity plane.
function blurAxis(input, output, width, height, weights, vertical) {
  const radius = weights.length - 1;
  const length = vertical ? height : width;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const index = row + x;
      const position = vertical ? y : x;
      let value = weights[0] * input[index];
      if (position >= radius && position + radius < length) {
        const stride = vertical ? width : 1;
        for (let distance = 1; distance <= radius; distance++) {
          const delta = distance * stride;
          value += weights[distance] * (input[index - delta] + input[index + delta]);
        }
      } else {
        for (let distance = 1; distance <= radius; distance++) {
          const low = Math.max(0, position - distance);
          const high = Math.min(length - 1, position + distance);
          const before = vertical ? low * width + x : row + low;
          const after = vertical ? high * width + x : row + high;
          value += weights[distance] * (input[before] + input[after]);
        }
      }
      output[index] = vertical ? Math.round(value) : value;
    }
  }
}

function constrain(mask, region) {
  for (let pixel = 0; pixel < mask.length; pixel++) {
    if (region[pixel] === 0) mask[pixel] = 0;
    else if (region[pixel] !== 255) throw new RangeError('Region must contain only 0 and 255.');
  }
}

/**
 * Refine the immutable prediction in source pixel coordinates. A regional
 * prediction starts and ends within its exact original hard selection.
 * Returns a new L8 plane, including at automatic defaults.
 */
export function adjustMask(raw, width, height, settings = DEFAULT_SETTINGS, region = null) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new RangeError('Mask dimensions must be positive integers.');
  }
  const size = width * height;
  if (!(raw instanceof Uint8Array) || raw.length !== size) {
    throw new RangeError('Prediction must contain one opacity byte per source pixel.');
  }
  if (region !== null && (!(region instanceof Uint8Array) || region.length !== size)) {
    throw new RangeError('Region must contain one coverage byte per source pixel.');
  }
  const { offset = DEFAULT_SETTINGS.offset, blur = DEFAULT_SETTINGS.blur } = settings;
  if (!Number.isInteger(offset) || offset < -8 || offset > 8) {
    throw new RangeError('Matte grow or shrink must be an integer between -8 and 8 source pixels.');
  }
  if (!Number.isFinite(blur) || blur < 0 || blur > 4) {
    throw new RangeError('Matte feather must be between 0 and 4 source pixels.');
  }

  let matte = new Uint8Array(raw);
  if (region !== null) constrain(matte, region);
  if (offset !== 0) {
    matte = offsetAxis(offsetAxis(matte, width, height, offset, false), width, height, offset, true);
  }
  if (blur > 0) {
    const weights = gaussianWeights(blur);
    const horizontal = new Float32Array(size);
    blurAxis(matte, horizontal, width, height, weights, false);
    blurAxis(horizontal, matte, width, height, weights, true);
  }
  if (region !== null && (offset !== 0 || blur !== 0)) constrain(matte, region);
  return matte;
}

/** One running adjustment and one replaceable request for the current view. */
export function createEdgePreview({ onResult, onError }) {
  let worker = null;
  let generation = 0;
  let running = null;
  let next = null;
  let disposed = false;
  let sentRegion = null;
  let sentPlanes = new Map();

  function reset() {
    worker?.terminate();
    worker = running = next = null;
    sentRegion = null;
    sentPlanes.clear();
  }

  function startNext() {
    if (!next || running) return;
    const request = next;
    next = null;
    running = request.generation;
    try {
      if (!worker) {
        const owner = new Worker(new URL('./edge-worker.js', import.meta.url), { type: 'module' });
        worker = owner;
        owner.onmessage = ({ data }) => {
          if (worker !== owner || data.generation !== running) return;
          running = null;
          if (data.generation === generation) {
            if (data.error) onError(new Error(data.error), data.generation);
            else onResult(data);
          }
          startNext();
        };
        owner.onerror = event => {
          if (worker !== owner) return;
          event.preventDefault();
          const error = new Error(event.message || 'The edge preview worker stopped.');
          reset();
          onError(error, generation);
        };
        owner.onmessageerror = () => {
          if (worker !== owner) return;
          reset();
          onError(new Error('The edge preview could not be read.'), generation);
        };
      }
      const { region, entries } = request;
      // Masks are immutable in the editor. Clone each input to the worker
      // once per comparison, then send only settings for a slider change.
      worker.postMessage({
        ...request,
        region: region === sentRegion ? undefined : region,
        entries: entries.map(({ id, raw }) => ({ id, raw: sentPlanes.get(id) === raw ? undefined : raw })),
      });
      sentRegion = region;
      sentPlanes = new Map(entries.map(({ id, raw }) => [id, raw]));
    } catch (error) {
      reset();
      onError(error, request.generation);
    }
  }

  return {
    request({ width, height, settings, region = null, entries }) {
      if (disposed) throw new Error('The edge preview is closed.');
      next = { generation: ++generation, width, height, settings: { ...settings }, region, entries };
      queueMicrotask(startNext);
      return generation;
    },
    invalidate() {
      generation++;
      reset();
    },
    dispose() {
      disposed = true;
      reset();
    },
  };
}
