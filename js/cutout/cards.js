import { artRect } from '../model.js';

export function sameCutoutOriginal(left, right) {
  return Boolean(left && right && left.attachmentId === right.attachmentId &&
    left.width === right.width && left.height === right.height && left.mime === right.mime &&
    left.byteLength === right.byteLength);
}

export function hasConflictingCutoutDraft(draft, maskId) {
  return Boolean(draft?.pending || (draft?.acceptedMaskId && draft.acceptedMaskId !== maskId));
}

function samePlacement(left, right) {
  if (!left || !right || left.isPendulum !== right.isPendulum || left.frameType !== right.frameType ||
      left.border !== right.border) return false;
  const destination = artRect(right);
  return artRect(left).every((value, index) => value === destination[index]);
}

/** A named edit group can receive one composition. Require every tile in its approved scope. */
export function planCutoutGroups(items, tiles, ownerOf) {
  const scopes = new Map();
  for (const tile of tiles) {
    if (!scopes.has(tile.editGroupId)) scopes.set(tile.editGroupId, []);
    scopes.get(tile.editGroupId).push(tile);
  }
  const requests = new Map();
  for (const [index, item] of items.entries()) {
    const owner = ownerOf(item.target, item, index);
    if (!owner || owner.opening || typeof item.maskId !== 'string') continue;
    const { editGroupId } = item.target;
    if (!requests.has(editGroupId)) requests.set(editGroupId, []);
    requests.get(editGroupId).push({ ...item, owner, index });
  }
  const eligible = new Map();
  const review = [];
  for (const [id, entries] of requests) {
    const scope = scopes.get(id);
    const [first] = entries;
    const selected = new Set(entries.map(({ target }) => target.tileId));
    const matchesFirst = ({ target, maskId, choices, owner }) =>
      sameCutoutOriginal(target.original, first.target.original) && maskId === first.maskId &&
      choices?.foreground === first.choices?.foreground && choices?.background === first.choices?.background &&
      samePlacement(owner.item.model, first.owner.item.model);
    if (scope && entries.length === scope.length && scope.every(({ tileId }) => selected.has(tileId)) &&
        entries.every(matchesFirst)) eligible.set(id, { entries, scope });
    else review.push(...entries);
  }
  return { eligible, review };
}
