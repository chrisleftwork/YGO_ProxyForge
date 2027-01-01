import { adjustMask } from './edges.js';

let region = null;
let planes = new Map();

globalThis.onmessage = ({ data }) => {
  const { generation, width, height, settings, entries } = data;
  if (data.region !== undefined) region = data.region;
  planes = new Map(entries.map(({ id, raw }) => [id, raw ?? planes.get(id)]));
  try {
    const adjusted = entries.map(({ id }) => ({
      id,
      mask: adjustMask(planes.get(id), width, height, settings, region),
    }));
    globalThis.postMessage({ generation, entries: adjusted }, adjusted.map(({ mask }) => mask.buffer));
  } catch (error) {
    globalThis.postMessage({ generation, error: error.message || 'Unable to adjust preview edges.' });
  }
};
