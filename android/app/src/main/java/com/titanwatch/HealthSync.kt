package com.titanwatch

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.result.ActivityResultLauncher
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.metadata.Device
import androidx.health.connect.client.records.metadata.Metadata
import java.time.Instant
import java.time.ZoneId

/**
 * Copies the watch history into Android Health Connect, where Google Fit and
 * other health apps can read it. Write-only: nothing is read back.
 *
 * Every record carries a client id built from its watch time, so copying the
 * same history again updates rather than duplicates.
 */
object HealthSync {
    val PERMISSIONS = setOf(
        HealthPermission.getWritePermission(StepsRecord::class),
        HealthPermission.getWritePermission(HeartRateRecord::class),
        HealthPermission.getWritePermission(SleepSessionRecord::class),
    )

    /** Registered by MainActivity; the request needs an activity. */
    var launcher: ActivityResultLauncher<Set<String>>? = null
    var onPermissionResult: ((Set<String>) -> Unit)? = null

    val contract get() = PermissionController.createRequestPermissionResultContract()

    /** "available", "needs_install", "needs_update" or "unsupported". */
    fun status(ctx: Context): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return "unsupported"
        return when (HealthConnectClient.getSdkStatus(ctx)) {
            HealthConnectClient.SDK_AVAILABLE -> "available"
            HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> "needs_update"
            HealthConnectClient.SDK_UNAVAILABLE -> if (Build.VERSION.SDK_INT >= 34) "unsupported" else "needs_install"
            else -> "unsupported"
        }
    }

    fun installIntent(): Intent = Intent(Intent.ACTION_VIEW,
        Uri.parse("market://details?id=com.google.android.apps.healthdata"))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    suspend fun granted(ctx: Context): Boolean =
        HealthConnectClient.getOrCreate(ctx).permissionController
            .getGrantedPermissions().containsAll(PERMISSIONS)

    private val watch = Device(type = Device.TYPE_WATCH)
    private fun meta(id: String) = Metadata.autoRecorded(watch, id, 1)
    private fun zone(t: Instant) = ZoneId.systemDefault().rules.getOffset(t)

    /**
     * Times arrive as real epoch milliseconds (already converted from the
     * watch's own encoding on the JS side). Returns records written.
     */
    suspend fun write(
        ctx: Context,
        steps: List<Triple<Long, Long, Long>>, // start ms, end ms, count
        heart: List<Pair<Long, Long>>,         // time ms, bpm
        sleep: List<Pair<Long, Long>>,         // start ms, end ms
    ): Int {
        val client = HealthConnectClient.getOrCreate(ctx)
        val records = ArrayList<androidx.health.connect.client.records.Record>()
        for ((s, e, n) in steps) {
            if (n <= 0 || e <= s) continue
            val a = Instant.ofEpochMilli(s)
            val b = Instant.ofEpochMilli(e)
            records.add(StepsRecord(a, zone(a), b, zone(b), n, meta("titan-steps-$s")))
        }
        for ((t, bpm) in heart) {
            if (bpm !in 1..300) continue
            val a = Instant.ofEpochMilli(t)
            records.add(HeartRateRecord(a, zone(a), a.plusSeconds(1), zone(a),
                listOf(HeartRateRecord.Sample(a, bpm)), meta("titan-heart-$t")))
        }
        for ((s, e) in sleep) {
            if (e <= s) continue
            val a = Instant.ofEpochMilli(s)
            val b = Instant.ofEpochMilli(e)
            records.add(SleepSessionRecord(a, zone(a), b, zone(b), meta("titan-sleep-$s"),
                "Titan watch", null, emptyList()))
        }
        // Health Connect takes at most 1000 records per call.
        records.chunked(500).forEach { client.insertRecords(it) }
        return records.size
    }
}
