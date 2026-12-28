import assert from 'node:assert/strict';
import test from 'node:test';
import { openArtChooser } from '../../js/art_chooser.js';

class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.children = [];
  }

  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute() {}

  querySelectorAll(tag) {
    return this.children.flatMap((child) => [
      ...(child.tag === tag ? [child] : []),
      ...child.querySelectorAll(tag),
    ]);
  }

  querySelector(selector) {
    const name = /^input\[name="([^"]+)"\]:checked$/.exec(selector)?.[1];
    return this.querySelectorAll('input').find((input) => input.name === name && input.checked);
  }
}

test('the first artwork prompt works without startup wiring and can reopen', async (t) => {
  const modal = new Element('dialog');
  modal.showModal = () => { modal.open = true; };
  modal.close = () => {
    modal.open = false;
    modal.dispatchEvent(new Event('close'));
  };
  const list = new Element('div');
  const form = new Element('form');
  const elements = {
    'art-chooser-modal': modal,
    'art-chooser-list': list,
    'art-chooser-close-btn': new Element('button'),
    'art-chooser-form': form,
  };
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    getElementById: (id) => elements[id] ?? null,
  };
  t.after(() => { delete globalThis.document; });

  const item = {
    cardJson: {
      name: 'Blue-Eyes White Dragon',
      card_images: [89631139, 89631140].map((id) => ({
        image_url_cropped: `https://images.ygoprodeck.com/images/cards_cropped/${id}.jpg`,
      })),
    },
    artIndex: 0,
  };
  const first = openArtChooser([item]);
  assert.equal(modal.open, true);
  const [original, alternate] = list.querySelectorAll('input');
  assert.equal(original.checked, true);
  original.checked = false;
  alternate.checked = true;
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await first;
  assert.equal(item.artIndex, 1);
  assert.deepEqual(list.children, []);

  const reopened = openArtChooser([item]);
  assert.equal(list.querySelectorAll('input')[1].checked, true);
  modal.close(); // Same native close event as Escape.
  await reopened;
  assert.equal(item.artIndex, 1);
  assert.deepEqual(list.children, []);
});
