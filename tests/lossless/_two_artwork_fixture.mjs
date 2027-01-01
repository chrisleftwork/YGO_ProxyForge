// The installed C02 Reborn pair, served here as distinct solid 64 × 64 RGB PNGs.
export const artworkRows = (ids) => ids.map((id) => ({
  id: Number(id), image_url: `https://images.ygoprodeck.com/images/cards/${id}.jpg`, image_url_small: '',
  image_url_cropped: `https://images.ygoprodeck.com/images/cards_cropped/${id}.jpg`,
}));

export const DUPLICATE_CARD = {
  id: 83764719, name: 'Wiedergeburt', type: 'Spell Card', frameType: 'spell', race: 'Normal',
  desc: 'Test', card_images: artworkRows([83764719, 83764718]),
};
export const DUPLICATE_RED = [200, 30, 30];
export const DUPLICATE_BLUE = [30, 30, 200];
export const duplicateArtwork = {
  83764719: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAT0lEQVR42u3PQQkAAAgEsEty/aMYywi+hcEKLNO+FgEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQGBywLKp0DxvxLbjwAAAABJRU5ErkJggg==', 'base64'),
  83764718: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAT0lEQVR42u3PQQkAAAgEsEty/aMYywi+hcEKLO28FgEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQGBywKJbEDxSPiIxAAAAABJRU5ErkJggg==', 'base64'),
};
