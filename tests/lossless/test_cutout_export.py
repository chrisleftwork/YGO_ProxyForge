"""Native CutOut PNG bytes from synthetic artwork, independent of model availability."""

import hashlib
import io
import unittest
from zipfile import ZIP_STORED, ZipFile

from PIL import Image

from server.art_placement import ArtworkError
from server.cutout_export import CutoutExportError, encode_cutout_pngs


def _source(image, *, upright=None, **save_options):
    stream = io.BytesIO()
    image.save(stream, format="PNG", **save_options)
    data = stream.getvalue()
    width, height = upright or image.size
    return data, {
        "attachmentId": "sha256:" + hashlib.sha256(data).hexdigest(),
        "mime": "image/png",
        "byteLength": len(data),
        "width": width,
        "height": height,
    }


def _encode(source, masks, items, *, container="zip"):
    data, original = source
    return encode_cutout_pngs(data, [io.BytesIO(mask) for mask in masks], {
        "original": original,
        "items": [{"name": name, "roles": roles} for name, roles in items],
        "container": container,
    })


def _pixels(png, mode, size):
    with Image.open(io.BytesIO(png)) as image:
        if (image.mode, image.size) != (mode, size):
            raise AssertionError((image.mode, image.size))
        return image.tobytes()


class CutoutExportTest(unittest.TestCase):
    def test_all_alpha_and_mask_byte_pairs_preserve_rgb_and_coverage(self):
        size = (256, 256)
        rgba = bytes(channel for a in range(256) for m in range(256) for channel in (m, 255 - a, 37, a))
        matte = bytes(range(256)) * 256
        with Image.frombytes("RGBA", size, rgba) as image:
            source = _source(image)
        result = _encode(source, [matte], [("selection", ["foreground", "background", "mask"])])
        with ZipFile(io.BytesIO(result)) as archive:
            self.assertEqual(archive.namelist(), ["selection-foreground.png", "selection-background.png", "selection-mask.png"])
            self.assertTrue(all(info.compress_type == ZIP_STORED for info in archive.infolist()))
            fg = _pixels(archive.read("selection-foreground.png"), "RGBA", size)
            bg = _pixels(archive.read("selection-background.png"), "RGBA", size)
            self.assertEqual(_pixels(archive.read("selection-mask.png"), "L", size), matte)
        expected_fg = bytes((a * m + 127) // 255 for a in range(256) for m in range(256))
        self.assertEqual(fg[3::4], expected_fg)
        self.assertEqual(bg[3::4], bytes(a - f for a, f in zip(rgba[3::4], expected_fg)))
        for channel in range(3):
            self.assertEqual(fg[channel::4], rgba[channel::4])
            self.assertEqual(bg[channel::4], rgba[channel::4])

    def test_oriented_original_keeps_its_grid_and_zip_masks_follow_item_order(self):
        exif = Image.Exif()
        exif[274] = 6
        with Image.frombytes("RGBA", (2, 1), bytes((10, 20, 30, 129, 30, 40, 50, 0))) as image:
            source = _source(image, upright=(1, 2), exif=exif)
        fg = _encode(source, [b"\x80\xff"], [("selection", ["foreground"])], container="png")
        self.assertEqual(_pixels(fg, "RGBA", (1, 2)), bytes((10, 20, 30, 65, 30, 40, 50, 0)))
        result = _encode(source, [b"\x80\xff", b"\x03\x04"], [("01-lite", ["mask"]), ("02-toon", ["mask"])])
        with ZipFile(io.BytesIO(result)) as archive:
            self.assertEqual(archive.namelist(), ["01-lite-mask.png", "02-toon-mask.png"])
            self.assertEqual(_pixels(archive.read("01-lite-mask.png"), "L", (1, 2)), b"\x80\xff")
            self.assertEqual(_pixels(archive.read("02-toon-mask.png"), "L", (1, 2)), b"\x03\x04")

    def test_optional_cleaning_changes_only_supported_edge_rgb(self):
        size = (5, 1)
        fg_color, edge_color, bg_color = (210, 70, 20, 255), (96, 50, 130, 255), (10, 30, 240, 255)
        with Image.new("RGBA", size) as image:
            image.putdata([fg_color, fg_color, edge_color, bg_color, bg_color])
            source = _source(image)
        matte = bytes((255, 255, 128, 0, 0))
        result = _encode(source, [matte], [("selection", ["foreground", "cleaned-foreground"])])
        with ZipFile(io.BytesIO(result)) as archive:
            fg = _pixels(archive.read("selection-foreground.png"), "RGBA", size)
            cleaned = _pixels(archive.read("selection-cleaned-foreground.png"), "RGBA", size)
        self.assertEqual(cleaned, fg[:8] + bytes((196, 70, 20, 128)) + fg[12:])
        self.assertEqual(fg[8:12], bytes((96, 50, 130, 128)))

    def test_inconsistent_inputs_are_refused(self):
        with Image.new("RGBA", (1, 1)) as image:
            source = _source(image)
        with self.assertRaisesRegex(CutoutExportError, "one CutOut mask per export item"):
            _encode(source, [], [("selection", ["mask"])])
        with self.assertRaisesRegex(CutoutExportError, "mask does not match"):
            _encode(source, [b"\x01\x02"], [("selection", ["mask"])])
        with self.assertRaisesRegex(CutoutExportError, "unique filename stem"):
            _encode(source, [b"\xff"], [("../selection", ["mask"])])
        with self.assertRaisesRegex(CutoutExportError, "duplicate PNG filenames"):
            _encode(source, [b"\xff", b"\xff"], [
                ("selection", ["cleaned-foreground"]), ("selection-cleaned", ["foreground"]),
            ])
        with self.assertRaisesRegex(CutoutExportError, "one role for a single PNG"):
            _encode(source, [b"\xff"], [("selection", ["mask", "foreground"])], container="png")
        with self.assertRaisesRegex(ArtworkError, "digest"):
            data, original = source
            _encode((data, {**original, "attachmentId": "sha256:" + "0" * 64}), [b"\xff"], [("selection", ["mask"])])
