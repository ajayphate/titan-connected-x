package com.titanwatch

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.core.app.NotificationCompat

/**
 * Makes the phone ring loudly so it can be found from the watch.
 *
 * The watch sends class 0xD2 with content 0 to start and 1 to stop, the same
 * shape as the camera button's 0xD1. The original app answered by forcing
 * the media volume to maximum and looping a beep. This plays the phone's
 * alarm sound on the *alarm* stream instead, because that one still sounds
 * when the phone is set to silent or vibrate - which is exactly when a lost
 * phone is hardest to find. The alarm volume is put back afterwards.
 *
 * Stops when the watch says so, from the notification's Stop button, from
 * the app, or by itself after [AUTO_STOP_MS] so a phone that is never found
 * does not ring until its battery dies.
 */
object PhoneFinder {

    private const val CHANNEL = "find_phone"
    private const val NOTIFICATION_ID = 7103
    const val ACTION_STOP = "com.titanwatch.FIND_PHONE_STOP"
    private const val AUTO_STOP_MS = 120_000L

    private var player: MediaPlayer? = null
    private var ringing = false
    private var vibrator: Vibrator? = null
    private var savedAlarmVolume: Int? = null
    private val main = Handler(Looper.getMainLooper())
    private val autoStop = Runnable { appContext?.let { stop(it) } }
    private var appContext: Context? = null

    /** Called when ringing starts or stops, so the app can update its UI. */
    var onStateChanged: ((Boolean) -> Unit)? = null

    val isRinging: Boolean
        get() = ringing

    @Synchronized
    fun start(context: Context) {
        val ctx = context.applicationContext
        appContext = ctx
        if (ringing) return
        ringing = true

        val audio = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        savedAlarmVolume = audio.getStreamVolume(AudioManager.STREAM_ALARM)
        audio.setStreamVolume(
            AudioManager.STREAM_ALARM,
            audio.getStreamMaxVolume(AudioManager.STREAM_ALARM),
            0,
        )

        val sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
        player = try {
            MediaPlayer().apply {
                setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build(),
                )
                setDataSource(ctx, sound)
                isLooping = true
                prepare()
                start()
            }
        } catch (e: Exception) {
            null
        }

        vibrator = (ctx.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator)?.also {
            val pattern = longArrayOf(0, 800, 400)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                it.vibrate(VibrationEffect.createWaveform(pattern, 0))
            } else {
                @Suppress("DEPRECATION")
                it.vibrate(pattern, 0)
            }
        }

        // If the sound could not play, the vibration and the notification
        // still run - they are still how the phone gets found.
        showNotification(ctx)
        main.removeCallbacks(autoStop)
        main.postDelayed(autoStop, AUTO_STOP_MS)
        onStateChanged?.invoke(true)
    }

    @Synchronized
    fun stop(context: Context) {
        val ctx = context.applicationContext
        main.removeCallbacks(autoStop)
        val wasRinging = ringing
        ringing = false
        try {
            player?.stop()
        } catch (_: Exception) {
        }
        player?.release()
        player = null
        vibrator?.cancel()
        vibrator = null

        savedAlarmVolume?.let {
            val audio = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            audio.setStreamVolume(AudioManager.STREAM_ALARM, it, 0)
        }
        savedAlarmVolume = null

        (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
            .cancel(NOTIFICATION_ID)
        if (wasRinging) onStateChanged?.invoke(false)
    }

    private fun showNotification(ctx: Context) {
        val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, "Find my phone",
                    NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "Shown while the watch is making the phone ring"
                    setSound(null, null)   // the alarm itself is the sound
                },
            )
        }
        val stop = PendingIntent.getBroadcast(
            ctx, 0,
            Intent(ctx, PhoneFinderStopReceiver::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val open = PendingIntent.getActivity(
            ctx, 1,
            Intent(ctx, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle("Your watch is looking for this phone")
            .setContentText("Tap Stop when you have found it")
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setOngoing(true)
            // Tapping the body opens the app, which has its own Stop button.
            .setContentIntent(open)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stop)
            .build()
        try {
            manager.notify(NOTIFICATION_ID, notification)
        } catch (_: SecurityException) {
        }
    }
}

/** The notification's Stop button. */
class PhoneFinderStopReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        PhoneFinder.stop(context)
    }
}
