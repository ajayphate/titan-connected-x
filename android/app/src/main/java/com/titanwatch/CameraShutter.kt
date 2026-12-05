package com.titanwatch

import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.provider.MediaStore
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Takes a photo when the watch presses its shutter button.
 *
 * There is no preview: the trigger comes from the wrist, so a viewfinder on the
 * phone would be pointless. CameraX still needs a LifecycleOwner to bind to, so
 * a minimal one is created per capture and torn down afterwards - leaving the
 * camera bound would hold the hardware open and block other apps.
 */
class CameraShutter(private val context: Context) {

    private class OneShotLifecycle : LifecycleOwner {
        private val registry = LifecycleRegistry(this)
        override val lifecycle: Lifecycle get() = registry

        fun start() {
            registry.currentState = Lifecycle.State.RESUMED
        }

        fun stop() {
            registry.currentState = Lifecycle.State.DESTROYED
        }
    }

    fun capture(onResult: (ok: Boolean, detail: String) -> Unit) {
        val main = ContextCompat.getMainExecutor(context)
        val future = ProcessCameraProvider.getInstance(context)

        future.addListener({
            val owner = OneShotLifecycle()
            try {
                val provider = future.get()
                val capture = ImageCapture.Builder()
                    .setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY)
                    .build()

                owner.start()
                provider.unbindAll()
                provider.bindToLifecycle(
                    owner, CameraSelector.DEFAULT_BACK_CAMERA, capture,
                )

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
                    context.contentResolver,
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                    values,
                ).build()

                capture.takePicture(
                    output, main,
                    object : ImageCapture.OnImageSavedCallback {
                        override fun onImageSaved(
                            results: ImageCapture.OutputFileResults,
                        ) {
                            provider.unbindAll()
                            owner.stop()
                            onResult(true, name)
                        }

                        override fun onError(exception: ImageCaptureException) {
                            provider.unbindAll()
                            owner.stop()
                            onResult(false, exception.message ?: "capture failed")
                        }
                    },
                )
            } catch (e: Exception) {
                owner.stop()
                onResult(false, e.message ?: "camera unavailable")
            }
        }, main)
    }
}
