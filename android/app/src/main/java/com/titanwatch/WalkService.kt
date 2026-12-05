package com.titanwatch

import android.annotation.SuppressLint
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/**
 * Records a walk with the phone's GPS - the watch has none. Points go
 * straight into the history database, so a walk survives the app closing.
 * Runs as a foreground service so recording continues with the screen off.
 */
class WalkService : Service(), LocationListener {

    private val db by lazy { HistoryDb.shared(this) }
    private var last: Location? = null

    override fun onBind(intent: Intent?): IBinder? = null

    @SuppressLint("MissingPermission")
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (walkId == 0L) {
            walkId = db.startWalk(System.currentTimeMillis())
            distanceM = 0.0
            startedAt = System.currentTimeMillis()
        }
        Notifier.channels(this)
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
        } else 0
        ServiceCompat.startForeground(this, ID, notification(), type)
        val lm = getSystemService(LocationManager::class.java)
        try {
            lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 2000L, 3f, this, Looper.getMainLooper())
        } catch (e: Exception) {
            lastError = e.message
        }
        return START_STICKY
    }

    private fun notification() = NotificationCompat.Builder(this, Notifier.CHANNEL_WALK)
        .setSmallIcon(android.R.drawable.ic_menu_mylocation)
        .setContentTitle("Recording a walk")
        .setContentText(String.format("%.2f km", distanceM / 1000))
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setContentIntent(Notifier.openApp(this))
        .build()

    override fun onLocationChanged(loc: Location) {
        // Skip fixes too vague to draw a route with.
        if (loc.hasAccuracy() && loc.accuracy > 35f) return
        last?.let { distanceM += it.distanceTo(loc) }
        last = loc
        db.addWalkPoint(walkId, loc.time, loc.latitude, loc.longitude)
        db.updateWalk(walkId, System.currentTimeMillis(), distanceM)
        getSystemService(NotificationManager::class.java).notify(ID, notification())
    }

    override fun onDestroy() {
        getSystemService(LocationManager::class.java).removeUpdates(this)
        if (walkId != 0L) db.updateWalk(walkId, System.currentTimeMillis(), distanceM)
        walkId = 0L
        super.onDestroy()
    }

    companion object {
        private const val ID = 7202
        @Volatile var walkId = 0L
        @Volatile var distanceM = 0.0
        @Volatile var startedAt = 0L
        @Volatile var lastError: String? = null

        fun start(ctx: Context) {
            val i = Intent(ctx, WalkService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, WalkService::class.java))
        }
    }
}
