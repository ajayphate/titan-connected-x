package com.titanwatch

import android.content.ContentValues
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.Uri
import android.graphics.drawable.GradientDrawable
import android.media.MediaActionSound
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.Toast
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The camera screen the watch's shutter button drives.
 *
 * The first press on the watch opens this screen and takes a photo as soon as
 * the camera is ready; every press while it stays open takes another. Photos
 * go to `Pictures/TitanWatch` through MediaStore, so they appear in the
 * gallery with no storage permission.
 *
 * This replaced a capture with no preview at all. That worked, but from the
 * wrist there was no way to tell it had - no framing, no flash, no sound. A
 * remote shutter is only useful if you can see what it is aimed at.
 */
class CameraActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_CAPTURE = "captureOnReady"

        /** The open camera screen, if any - so a watch press can reach it. */
        @Volatile
        var current: CameraActivity? = null
            private set

        /**
         * Callers waiting for the photo that opening the screen will take.
         * The bridge's promise lives here until that first capture lands.
         */
        private val pending = mutableListOf<(Boolean, String) -> Unit>()

        fun addPending(callback: (Boolean, String) -> Unit) {
            synchronized(pending) { pending.add(callback) }
        }

        fun drainPending(ok: Boolean, detail: String) {
            val waiting = synchronized(pending) {
                pending.toList().also { pending.clear() }
            }
            waiting.forEach { it(ok, detail) }
        }

        fun hasPending() = synchronized(pending) { pending.isNotEmpty() }
    }

    private lateinit var previewView: PreviewView
    private lateinit var status: TextView
    private lateinit var flash: View
    private lateinit var thumb: ImageView
    /** The last photo saved, so the thumbnail can open it in the gallery. */
    private var lastPhoto: Uri? = null
    private var imageCapture: ImageCapture? = null
    private var lens = CameraSelector.DEFAULT_BACK_CAMERA
    private var captureWhenReady = false
    private var busy = false
    private var taken = 0
    private val sound = MediaActionSound()
    private val main = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // Open over the lock screen too: the point is not having to touch the
        // phone, and that includes unlocking it.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }
        setContentView(buildLayout())
        sound.load(MediaActionSound.SHUTTER_CLICK)
        captureWhenReady = intent.getBooleanExtra(EXTRA_CAPTURE, false)
        bindCamera()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.getBooleanExtra(EXTRA_CAPTURE, false)) capture(null)
    }

    override fun onResume() {
        super.onResume()
        current = this
    }

    override fun onDestroy() {
        if (current === this) current = null
        main.removeCallbacksAndMessages(null)
        sound.release()
        // Nobody will take the photo they were promised now; say so rather
        // than leave a promise hanging in the JS side for ever.
        drainPending(false, "camera closed before the photo was taken")
        super.onDestroy()
    }

    private fun dp(value: Int) = TypedValue.applyDimension(
        TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics,
    ).toInt()

    private fun roundButton(label: String, size: Int, onClick: () -> Unit) =
        TextView(this).apply {
            text = label
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#66000000"))
                setStroke(dp(2), Color.WHITE)
            }
            layoutParams = LinearLayout.LayoutParams(dp(size), dp(size))
            setOnClickListener { onClick() }
        }

    private fun buildLayout(): View {
        val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }

        previewView = PreviewView(this).apply {
            scaleType = PreviewView.ScaleType.FILL_CENTER
        }
        root.addView(previewView, FrameLayout.LayoutParams(-1, -1))

        flash = View(this).apply {
            setBackgroundColor(Color.WHITE)
            alpha = 0f
        }
        root.addView(flash, FrameLayout.LayoutParams(-1, -1))

        status = TextView(this).apply {
            text = "Press the camera button on your watch"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            gravity = Gravity.CENTER
            setPadding(dp(16), dp(12), dp(16), dp(12))
            setBackgroundColor(Color.parseColor("#66000000"))
        }
        root.addView(status, FrameLayout.LayoutParams(-1, -2, Gravity.TOP).apply {
            topMargin = dp(36)
        })

        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(24), dp(16), dp(24), dp(40))
        }
        thumb = ImageView(this).apply {
            scaleType = ImageView.ScaleType.CENTER_CROP
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#66000000"))
                setStroke(dp(2), Color.WHITE)
            }
            outlineProvider = ViewOutlineProvider.BACKGROUND
            clipToOutline = true
            // Inset the photo so the white ring stays visible: a dark shot
            // would otherwise make the thumbnail vanish into the viewfinder.
            setPadding(dp(3), dp(3), dp(3), dp(3))
            layoutParams = LinearLayout.LayoutParams(dp(56), dp(56))
            contentDescription = "Open last photo in the gallery"
            setOnClickListener { openLastPhoto() }
        }
        val shutter = TextView(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.WHITE)
                setStroke(dp(5), Color.parseColor("#88FFFFFF"))
            }
            layoutParams = LinearLayout.LayoutParams(dp(78), dp(78))
            contentDescription = "Take photo"
            setOnClickListener { capture(null) }
        }
        val flip = roundButton("↻", 56) { switchLens() }.apply {
            contentDescription = "Switch camera"
        }
        val spacer = { View(this).apply {
            layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
        } }
        bar.addView(thumb)
        bar.addView(spacer())
        bar.addView(shutter)
        bar.addView(spacer())
        bar.addView(flip)
        root.addView(bar, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))

        val close = roundButton("\u2715", 44) { finish() }
        root.addView(close, FrameLayout.LayoutParams(dp(44), dp(44),
            Gravity.TOP or Gravity.START).apply {
            topMargin = dp(100)
            leftMargin = dp(16)
        })
        return root
    }

    /**
     * Confirm the save where the user can see it, and put the photo on the
     * thumbnail so one tap opens it in the gallery to check.
     */
    private fun showSaved(uri: Uri) {
        lastPhoto = uri
        Toast.makeText(
            this, "Photo saved to Gallery - tap the thumbnail to view",
            Toast.LENGTH_SHORT,
        ).show()
        Thread {
            val bitmap: Bitmap? = try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    contentResolver.loadThumbnail(uri, android.util.Size(200, 200), null)
                } else {
                    contentResolver.openInputStream(uri).use { input ->
                        BitmapFactory.decodeStream(input, null,
                            BitmapFactory.Options().apply { inSampleSize = 16 })
                    }
                }
            } catch (e: Exception) {
                null
            }
            if (bitmap != null) runOnUiThread { thumb.setImageBitmap(bitmap) }
        }.start()
    }

    /** Open the last photo in whichever gallery app the phone uses. */
    private fun openLastPhoto() {
        val uri = lastPhoto ?: run {
            Toast.makeText(this, "No photo yet - press the watch button",
                Toast.LENGTH_SHORT).show()
            return
        }
        val view = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "image/*")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        try {
            startActivity(view)
        } catch (e: ActivityNotFoundException) {
            Toast.makeText(this, "No gallery app to open it", Toast.LENGTH_SHORT).show()
        }
    }

    private fun bindCamera() {
        val future = ProcessCameraProvider.getInstance(this)
        future.addListener({
            try {
                val provider = future.get()
                val preview = Preview.Builder().build().also {
                    it.setSurfaceProvider(previewView.surfaceProvider)
                }
                val capture = ImageCapture.Builder()
                    .setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY)
                    .build()
                provider.unbindAll()
                provider.bindToLifecycle(this, lens, preview, capture)
                imageCapture = capture
                if (captureWhenReady) {
                    captureWhenReady = false
                    // Give auto-exposure a moment; the very first frames off
                    // a cold camera are often dark.
                    main.postDelayed({ capture(null) }, 700)
                }
            } catch (e: Exception) {
                status.text = "Camera unavailable: ${e.message}"
                drainPending(false, e.message ?: "camera unavailable")
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private fun switchLens() {
        lens = if (lens == CameraSelector.DEFAULT_BACK_CAMERA) {
            CameraSelector.DEFAULT_FRONT_CAMERA
        } else {
            CameraSelector.DEFAULT_BACK_CAMERA
        }
        imageCapture = null
        bindCamera()
    }

    /** Self-timer seconds and photos per press, set in the app's Watch tab. */
    private val settings by lazy { getSharedPreferences("titan_watch", MODE_PRIVATE) }
    private var counting = false

    /**
     * Take a photo - or, with the self-timer and burst set in the app, count
     * down and take several. Safe to call from any thread; runs on the main
     * thread. If the camera is still starting, it runs once it is ready.
     */
    fun capture(callback: ((Boolean, String) -> Unit)?) {
        runOnUiThread {
            callback?.let { addPending(it) }
            if (imageCapture == null) {
                captureWhenReady = true
                return@runOnUiThread
            }
            if (busy || counting) return@runOnUiThread // the pending callback rides along
            val delay = settings.getString("cameraTimer", null)?.toIntOrNull() ?: 0
            val burst = (settings.getString("cameraBurst", null)?.toIntOrNull() ?: 1).coerceIn(1, 10)
            if (delay > 0) countdown(delay) { series(burst) } else series(burst)
        }
    }

    private fun countdown(seconds: Int, then: () -> Unit) {
        counting = true
        status.text = "Photo in $seconds…"
        for (i in 1..seconds) {
            main.postDelayed({
                val left = seconds - i
                if (left > 0) {
                    status.text = "Photo in $left…"
                } else {
                    counting = false
                    then()
                }
            }, i * 1000L)
        }
    }

    /** `n` photos one after another, each as soon as the last is saved. */
    private fun series(n: Int) {
        shoot {
            if (n > 1) main.postDelayed({ series(n - 1) }, 350)
        }
    }

    private fun shoot(next: () -> Unit) {
        runOnUiThread {
            val ic = imageCapture ?: return@runOnUiThread
            if (busy) return@runOnUiThread
            busy = true

            val name = "TitanWatch_" + SimpleDateFormat(
                "yyyyMMdd_HHmmss", Locale.US,
            ).format(Date())
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, "image/jpeg")
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    put(MediaStore.MediaColumns.RELATIVE_PATH, "Pictures/TitanWatch")
                }
            }
            val output = ImageCapture.OutputFileOptions.Builder(
                contentResolver, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values,
            ).build()

            sound.play(MediaActionSound.SHUTTER_CLICK)
            flash.alpha = 0.85f
            flash.animate().alpha(0f).setDuration(250).start()

            ic.takePicture(output, ContextCompat.getMainExecutor(this),
                object : ImageCapture.OnImageSavedCallback {
                    override fun onImageSaved(results: ImageCapture.OutputFileResults) {
                        busy = false
                        taken++
                        results.savedUri?.let { showSaved(it) }
                        status.text = "Saved to Gallery • $taken photo" +
                            (if (taken == 1) "" else "s") + " • press the watch again"
                        drainPending(true, name)
                        next()
                    }

                    override fun onError(exception: ImageCaptureException) {
                        busy = false
                        status.text = "Could not save: ${exception.message}"
                        drainPending(false, exception.message ?: "capture failed")
                    }
                })
        }
    }
}
