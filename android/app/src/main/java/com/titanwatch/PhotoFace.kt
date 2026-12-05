package com.titanwatch

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import java.io.File

/**
 * Turns a gallery photo into the bytes the watch stores as a custom face.
 *
 * A port of the original app's `ImageUtil.rgb888ToRGB555(..., 5)` plus
 * `OtaUtil.crc16`. The packing and the checksum match the project's
 * `photo_face.py` exactly; the finished files do not, because Android's
 * `createScaledBitmap` and Pillow's Lanczos resize a photo differently. Either
 * output is valid - the checksum is computed over whatever pixels result - so
 * the two agree on format while differing in the last bit of every edge.
 *
 * This builds the image only. Sending it needs the Nordic/Apollo DFU service,
 * which the watch exposes only in its bootloader - see FINDINGS.md.
 */
object PhotoFace {

    /** The watch's main face image. */
    private const val BIG = 240

    /**
     * The thumbnail. The original app picks 200 instead of 180 for one
     * firmware combination (`apolloVersion == 0.1 && betaVersion > 1.1` with
     * the all-view UI) and 210 for the WBT21. Neither applies here, but the
     * branch is worth knowing about if a face is ever rejected for its size.
     */
    private const val SMALL = 180

    const val FACE_NAME = "photo_face.bin"
    const val PREVIEW_NAME = "photo_face_preview.png"

    class Result(
        val facePath: String,
        val previewPath: String,
        val bytes: Int,
        val crc: Int,
    )

    /**
     * CRC-16/CCITT, init 0xFFFF - the byte-at-a-time form `OtaUtil.crc16`
     * uses. Verified against the standard check value: "123456789" -> 0x29B1.
     */
    fun crc16(data: ByteArray): Int {
        var crc = 0xFFFF
        for (byte in data) {
            crc = ((crc shl 8) or ((crc shr 8) and 0xFF)) and 0xFFFF
            crc = crc xor (byte.toInt() and 0xFF)
            crc = crc xor ((crc and 0xFF) shr 4)
            crc = crc xor ((crc shl 12) and 0xFFFF)
            crc = crc xor (((crc and 0xFF) shl 5) and 0xFFFF)
        }
        return crc
    }

    /**
     * Pack a square bitmap the way the watch expects.
     *
     * Mode 5 keeps five bits of red, six of green and five of blue - sixteen
     * bits, like RGB565 - but orders them **blue, green, red** from the top,
     * then stores each pixel little-endian. Reading it back as RGB565 gives a
     * picture with red and blue swapped, which still looks like a photograph
     * and so is easy to miss.
     */
    fun toRgb555(bitmap: Bitmap): ByteArray {
        val width = bitmap.width
        val height = bitmap.height
        val pixels = IntArray(width * height)
        bitmap.getPixels(pixels, 0, width, 0, 0, width, height)
        val out = ByteArray(width * height * 2)
        for (i in pixels.indices) {
            val pixel = pixels[i]
            val r = (pixel shr 16) and 0xFF
            val g = (pixel shr 8) and 0xFF
            val b = pixel and 0xFF
            val value = ((b shr 3) shl 11) + ((g shr 2) shl 5) + (r shr 3)
            out[i * 2] = (value and 0xFF).toByte()
            out[i * 2 + 1] = ((value shr 8) and 0xFF).toByte()
        }
        return out
    }

    /** Decode the encoded bytes back, so the preview shows the real result. */
    private fun fromRgb555(data: ByteArray, size: Int): Bitmap {
        val pixels = IntArray(size * size)
        for (i in pixels.indices) {
            val value = (data[i * 2].toInt() and 0xFF) or
                ((data[i * 2 + 1].toInt() and 0xFF) shl 8)
            val b = (value shr 11) and 0x1F
            val g = (value shr 5) and 0x3F
            val r = value and 0x1F
            // Replicate the high bits downwards so a full channel returns as
            // 255 rather than 248.
            pixels[i] = (0xFF shl 24) or
                ((((r shl 3) or (r shr 2)) and 0xFF) shl 16) or
                ((((g shl 2) or (g shr 4)) and 0xFF) shl 8) or
                (((b shl 3) or (b shr 2)) and 0xFF)
        }
        return Bitmap.createBitmap(pixels, size, size, Bitmap.Config.ARGB_8888)
    }

    /** Centre-crop to a square, then scale. Cropping keeps the proportions. */
    private fun square(source: Bitmap, size: Int): Bitmap {
        val edge = minOf(source.width, source.height)
        val left = (source.width - edge) / 2
        val top = (source.height - edge) / 2
        val cropped = Bitmap.createBitmap(source, left, top, edge, edge)
        return Bitmap.createScaledBitmap(cropped, size, size, true)
    }

    /**
     * Read the picked image, encode it, and write both the face blob and a
     * preview into this app's own files directory - no storage permission
     * needed, and reachable with `adb pull`.
     */
    fun build(context: Context, uri: Uri): Result {
        val source = context.contentResolver.openInputStream(uri).use { stream ->
            BitmapFactory.decodeStream(stream)
        } ?: throw IllegalArgumentException("could not read that image")

        val big = square(source, BIG)
        // The thumbnail comes off the already-scaled big bitmap, as
        // `big2Small` does - resampling twice is not the same as once.
        val small = Bitmap.createScaledBitmap(big, SMALL, SMALL, true)

        val blob = toRgb555(big) + toRgb555(small)
        val crc = crc16(blob)

        val dir = context.getExternalFilesDir(null)
            ?: throw IllegalStateException("no external files directory")
        val face = File(dir, FACE_NAME)
        face.writeBytes(blob)

        // One preview file per image (named by its CRC), so the app can keep
        // showing each custom slot's picture after a new photo is chosen.
        val preview = File(dir, "photo_face_preview_%04x.png".format(crc))
        preview.outputStream().use { out ->
            fromRgb555(blob, BIG).compress(Bitmap.CompressFormat.PNG, 100, out)
        }

        if (source != big) source.recycle()
        small.recycle()
        big.recycle()

        return Result(face.absolutePath, preview.absolutePath, blob.size, crc)
    }
}
