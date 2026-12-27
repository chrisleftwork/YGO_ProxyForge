/** First-party C02 transitions allowed by project Open. Versions are opaque.
 * Keep the installed pins and prior choice IDs with each reviewed install. */
const lineage = [
  {
    version: '2026-12-14.b11a.1',
    asOf: '2026-12-14',
    manifest: '22d129bfb36e4326f798751a7c43cc7420872f12950b63ea32277e41603a686a',
    index: '7c9a05eaad906056eb4a54373c29b39649eb98466435fc47189af675b14f4a1a',
    formatId: [],
    banlistId: [],
  },
  {
    version: '2026-12-14.b11b.3',
    asOf: '2026-12-14',
    manifest: '823d0741d0251f279aef250b89c2243591495dd68cc9d684b53892fb7447393f',
    index: '862591748d6bd03ebf42d00050ef0bf22a23bc60259dc62d6b811b3aa9da5f18',
    formatId: ['ocg-goat', 'tcg-edison', 'tcg-goat'],
    banlistId: ['ocg-goat:2005-03-01', 'tcg-edison:2010-03-01', 'tcg-goat:2005-04-01'],
  },
  {
    version: '2026-12-14.b11c.4',
    asOf: '2026-12-14',
    manifest: 'fa3373e101c2b06675900a83c6493c3575c67f9900d00ca891d1a31f0ec45a3a',
    index: '63651b76f5b3a5c5c4a8fe2f87a478476e75fa3a307df134bb3f79325a7c9e0e',
  },
].map(({ version, asOf, manifest, index, formatId = [], banlistId = [] }) => Object.freeze({
  descriptor: Object.freeze({ contract: 'C02', version: 1, datasetId: 'pf-reference',
    datasetVersion: version, asOf, sha256: index }),
  manifest,
  index,
  formatId: Object.freeze(formatId),
  banlistId: Object.freeze(banlistId),
}));

const atVersion = (version) => lineage.findIndex(({ descriptor }) => descriptor.datasetVersion === version);

export function olderProjectReference(savedVersion, installed) {
  const from = atVersion(savedVersion);
  const to = atVersion(installed?.version);
  if (from < 0 || to <= from || installed.kind !== 'data' || installed.id !== 'pf-reference' ||
      installed.files.length !== 2) return null;
  const current = lineage[to];
  const matches = (name) => installed.files.some(({ path, sha256 }) =>
    path === `assets/reference/${name}.json` && sha256 === current[name]);
  return matches('manifest') && matches('index') ? lineage[from] : null;
}

/** Only IDs in an authenticated predecessor may be held after they disappear.
 * The current view supplies their unknown results and still owns every query. */
export function isRetiredReferenceChoice(view, field, id) {
  const descriptor = view?.descriptor;
  const at = atVersion(descriptor?.datasetVersion);
  if (at <= 0 || !Object.keys(lineage[at].descriptor).every((key) =>
    descriptor[key] === lineage[at].descriptor[key]) ||
    view.resources?.manifest?.sha256 !== lineage[at].manifest) return false;
  return lineage.slice(0, at).some((entry) => entry[field].includes(id));
}
