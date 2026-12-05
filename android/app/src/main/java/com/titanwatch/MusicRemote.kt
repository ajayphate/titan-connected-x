package com.titanwatch

import android.content.ComponentName
import android.content.Context
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.os.SystemClock
import android.view.KeyEvent

/**
 * Controls whatever is playing music on the phone, on the watch's behalf.
 *
 * The watch sends class 0xD0, action 0x71, with 0 play, 1 pause, 2 previous,
 * 3 next, 4 set volume (percent), 5 volume up, 6 volume down; and action
 * 0x70 to ask what is playing.
 *
 * The original app drove the player with the "com.android.music.
 * musicservicecommand" broadcast, which only the old stock music app ever
 * listened to - Spotify, YouTube Music and the rest ignore it. Media-button
 * key events go to whichever app holds the active media session, so they
 * work with any player and need no permission.
 *
 * Reading the track name needs the active session list, which Android only
 * gives to an app with notification access. This app already has that for
 * the notification forwarder, so it is reused here; without it, controls
 * still work and the title is simply unknown.
 */
object MusicRemote {

    class NowPlaying(
        val playing: Boolean,
        val title: String?,
        val artist: String?,
        val app: String?,
        val volume: Int,
    )

    private fun audio(ctx: Context) =
        ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    /** Send one media key: a down and an up, as a headset button would. */
    private fun press(ctx: Context, code: Int) {
        val am = audio(ctx)
        val now = SystemClock.uptimeMillis()
        am.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, code, 0))
        am.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, code, 0))
    }

    /** Volume as a percentage, the scale the watch uses both ways. */
    fun volumePercent(ctx: Context): Int {
        val am = audio(ctx)
        val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        return am.getStreamVolume(AudioManager.STREAM_MUSIC) * 100 / max
    }

    /**
     * Carry out one watch command. Returns a short description for the log.
     */
    fun command(ctx: Context, code: Int, value: Int): String {
        val am = audio(ctx)
        return when (code) {
            0 -> { play(ctx); "play" }
            1 -> { pause(ctx); "pause" }
            2 -> {
                activeController(ctx)?.transportControls?.skipToPrevious()
                    ?: press(ctx, KeyEvent.KEYCODE_MEDIA_PREVIOUS)
                "previous track"
            }
            3 -> {
                activeController(ctx)?.transportControls?.skipToNext()
                    ?: press(ctx, KeyEvent.KEYCODE_MEDIA_NEXT)
                "next track"
            }
            4 -> {
                val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                val level = (max * value.coerceIn(0, 100)) / 100
                am.setStreamVolume(AudioManager.STREAM_MUSIC, level, 0)
                "volume $value%"
            }
            5 -> {
                am.adjustStreamVolume(AudioManager.STREAM_MUSIC,
                    AudioManager.ADJUST_RAISE, 0)
                "volume up"
            }
            6 -> {
                am.adjustStreamVolume(AudioManager.STREAM_MUSIC,
                    AudioManager.ADJUST_LOWER, 0)
                "volume down"
            }
            else -> "unknown music command $code"
        }
    }

    private fun play(ctx: Context) {
        activeController(ctx)?.transportControls?.play()
            ?: press(ctx, KeyEvent.KEYCODE_MEDIA_PLAY)
    }

    private fun pause(ctx: Context) {
        activeController(ctx)?.transportControls?.pause()
            ?: press(ctx, KeyEvent.KEYCODE_MEDIA_PAUSE)
    }

    /** Play/pause for the app's button, decided from the player's state. */
    fun togglePlayPause(ctx: Context) {
        val controller = activeController(ctx)
        if (controller == null) {
            press(ctx, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)
        } else if (controller.playbackState?.state == PlaybackState.STATE_PLAYING) {
            controller.transportControls.pause()
        } else {
            controller.transportControls.play()
        }
    }

    /**
     * The player to control: the one playing, else the most recent one that
     * is not in an error state.
     *
     * This replaced plain media-button key events. Android hands those to the
     * last app that played, and on this phone that was YouTube Music, stuck
     * in "Please upgrade your YouTube account" (free accounts cannot play in
     * the background) - so every press went to a player that refused it,
     * while the phone's own controls, aimed at a specific player, worked.
     * Talking to the chosen session directly means the buttons control the
     * same player the app shows.
     */
    private fun activeController(ctx: Context): MediaController? {
        return try {
            val manager = ctx.getSystemService(Context.MEDIA_SESSION_SERVICE)
                as MediaSessionManager
            val sessions = manager.getActiveSessions(
                ComponentName(ctx, NotificationListener::class.java),
            )
            sessions.firstOrNull {
                it.playbackState?.state == PlaybackState.STATE_PLAYING
            } ?: sessions.firstOrNull {
                it.playbackState?.state != PlaybackState.STATE_ERROR
            }
        } catch (e: SecurityException) {
            null   // no notification access: controls still work, no title
        }
    }

    fun nowPlaying(ctx: Context): NowPlaying {
        val controller = activeController(ctx)
        val meta = controller?.metadata
        val playing = controller?.playbackState?.state == PlaybackState.STATE_PLAYING ||
            (controller == null && audio(ctx).isMusicActive)
        // Android 11+ hides other apps' names unless the app declares it
        // needs them; show nothing rather than a raw package name.
        val app = controller?.packageName?.let { pkg ->
            try {
                val pm = ctx.packageManager
                pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
                    .takeIf { it != pkg }
            } catch (e: Exception) {
                null
            }
        }
        return NowPlaying(
            playing = playing,
            title = meta?.getString(MediaMetadata.METADATA_KEY_TITLE),
            artist = meta?.getString(MediaMetadata.METADATA_KEY_ARTIST),
            app = app,
            volume = volumePercent(ctx),
        )
    }
}
