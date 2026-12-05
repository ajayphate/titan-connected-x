package com.titanwatch

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat

/** Plain phone notifications for watch alerts (low battery, heart rate). */
object Notifier {
    const val CHANNEL_ALERTS = "watch_alerts"
    const val CHANNEL_SYNC = "background_sync"
    const val CHANNEL_WALK = "walk_tracking"

    fun channels(ctx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL_ALERTS, "Watch alerts",
            NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Low watch battery and unusual heart-rate readings"
        })
        nm.createNotificationChannel(NotificationChannel(CHANNEL_SYNC, "Background sync",
            NotificationManager.IMPORTANCE_MIN).apply {
            description = "Shown while the app keeps the watch connected"
        })
        nm.createNotificationChannel(NotificationChannel(CHANNEL_WALK, "Walk tracking",
            NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shown while a walk is being recorded"
        })
    }

    fun openApp(ctx: Context): PendingIntent = PendingIntent.getActivity(
        ctx, 0,
        Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    fun alert(ctx: Context, id: Int, title: String, text: String) {
        channels(ctx)
        val n = NotificationCompat.Builder(ctx, CHANNEL_ALERTS)
            .setSmallIcon(android.R.drawable.stat_sys_warning)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(openApp(ctx))
            .build()
        try {
            ctx.getSystemService(NotificationManager::class.java).notify(id, n)
        } catch (e: SecurityException) {
            // Notifications switched off for the app: nothing to show.
        }
    }
}
