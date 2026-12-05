package com.titanwatch

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.provider.Settings
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import kotlinx.coroutines.launch

/**
 * Bridges Android capabilities React Native does not provide:
 * notification access today, media control and the camera next.
 *
 * Notifications arrive on a system-owned service rather than through this
 * module, so the instance is held statically for the service to reach.
 */
class WatchBridgeModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName() = "WatchBridge"

    /** Held between launching the picker and its result arriving. */
    private var pendingPhotoFace: Promise? = null
    private var pendingExport: Promise? = null
    private var pendingRestore: Promise? = null
    private var pendingFolder: Promise? = null

    /** The on-phone history database. */
    private val history by lazy { HistoryDb.shared(reactContext, DB_NAME) }

    private val activityListener: ActivityEventListener =
        object : BaseActivityEventListener() {
            override fun onActivityResult(
                activity: Activity,
                requestCode: Int,
                resultCode: Int,
                data: Intent?,
            ) {
                if (requestCode == PICK_BACKUP_FOLDER) {
                    onBackupFolder(resultCode, data)
                    return
                }
                if (requestCode == EXPORT_HISTORY || requestCode == RESTORE_HISTORY) {
                    onHistoryFile(requestCode, resultCode, data)
                    return
                }
                if (requestCode != PICK_PHOTO_FACE) return
                val promise = pendingPhotoFace ?: return
                pendingPhotoFace = null
                val uri = data?.data
                if (resultCode != Activity.RESULT_OK || uri == null) {
                    // Backing out of the picker is an ordinary thing to do,
                    // not an error the UI should report as a failure.
                    promise.resolve(null)
                    return
                }
                try {
                    val result = PhotoFace.build(reactContext, uri)
                    val map = Arguments.createMap()
                    map.putString("facePath", result.facePath)
                    map.putString("previewPath", result.previewPath)
                    map.putInt("bytes", result.bytes)
                    map.putString("crc", String.format("%04x", result.crc))
                    promise.resolve(map)
                } catch (e: Exception) {
                    promise.reject("photo-face", e.message, e)
                }
            }
        }

    init {
        instance = this
        // A test build's sample database is never kept by a real build.
        if (DB_NAME == HistoryDb.NAME) reactContext.deleteDatabase(HistoryDb.TEST_NAME)
        // Started on the next loop turn: the heartbeat property is declared
        // further down and is only initialised after this init block.
        android.os.Handler(android.os.Looper.getMainLooper()).post { startHeartbeat() }
        reactContext.addActivityEventListener(activityListener)
        // Tell the JS side when ringing starts or stops - including when it
        // was stopped from the notification, where JS had no part in it.
        PhoneFinder.onStateChanged = { ringing ->
            val payload = Arguments.createMap()
            payload.putBoolean("ringing", ringing)
            emit("findPhoneState", payload)
        }
    }

    private fun nowPlayingMap(): com.facebook.react.bridge.WritableMap {
        val now = MusicRemote.nowPlaying(reactContext)
        return Arguments.createMap().apply {
            putBoolean("playing", now.playing)
            putString("title", now.title)
            putString("artist", now.artist)
            putString("app", now.app)
            putInt("volume", now.volume)
        }
    }

    /**
     * Carry out a watch music command (0 play, 1 pause, 2 previous, 3 next,
     * 4 volume %, 5 up, 6 down), then resolve with what is playing.
     * The short wait lets the player act before it is asked for its state.
     */
    @ReactMethod
    fun musicCommand(code: Int, value: Int, promise: Promise) {
        val what = MusicRemote.command(reactContext, code, value)
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
            val map = nowPlayingMap()
            map.putString("did", what)
            promise.resolve(map)
        }, 700)
    }

    // ------------------------------------------- replies and calls from the watch

    /**
     * Sends a quick reply chosen on the watch through the notification's own
     * reply action (as Android Wear does) - WhatsApp, Messages and so on.
     * Resolves "sent", or why not.
     */
    @ReactMethod
    fun replyToNotification(id: Int, name: String, text: String, promise: Promise) {
        val action = findReply(id, name)
        if (action == null) {
            promise.resolve("no notification to answer")
            return
        }
        try {
            val inputs = action.remoteInputs ?: emptyArray()
            val intent = Intent()
            val results = android.os.Bundle()
            for (r in inputs) results.putCharSequence(r.resultKey, text)
            android.app.RemoteInput.addResultsToIntent(inputs, intent, results)
            action.actionIntent.send(reactContext, 0, intent)
            promise.resolve("sent")
        } catch (e: Exception) {
            promise.resolve("failed: ${e.message}")
        }
    }

    /** Answers (true) or rejects (false) the ringing call. */
    @android.annotation.SuppressLint("MissingPermission")
    @ReactMethod
    fun answerCall(accept: Boolean, promise: Promise) {
        if (reactContext.checkSelfPermission(android.Manifest.permission.ANSWER_PHONE_CALLS) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED) {
            promise.resolve("needs the call permission (More -> Notifications)")
            return
        }
        try {
            val tm = reactContext.getSystemService(Context.TELECOM_SERVICE) as android.telecom.TelecomManager
            if (accept) {
                tm.acceptRingingCall()
            } else if (android.os.Build.VERSION.SDK_INT >= 28) {
                tm.endCall()
            } else {
                promise.resolve("rejecting needs Android 9")
                return
            }
            promise.resolve("ok")
        } catch (e: Exception) {
            promise.resolve("failed: ${e.message}")
        }
    }

    // ---------------------------------------------------------- heartbeat

    /**
     * React Native pauses JS timers while the app is in the background, so
     * periodic work (weather, calendar, background sync, auto face, removing
     * rung reminders) is driven by this native tick instead: an event every
     * 30 s, which JS receives in the background too.
     */
    private val heartbeatHandler by lazy { android.os.Handler(android.os.Looper.getMainLooper()) }

    private fun startHeartbeat() {
        heartbeatHandler.removeCallbacks(heartbeat)
        heartbeatHandler.postDelayed(heartbeat, 30000)
    }
    private val heartbeat = object : Runnable {
        override fun run() {
            emit("heartbeat", Arguments.createMap().apply { putDouble("at", System.currentTimeMillis().toDouble()) })
            heartbeatHandler.postDelayed(this, 30000)
        }
    }

    // ------------------------------------------------------ music watch

    /**
     * Android tells us the moment the song or play state changes - also while
     * the app is in the background, where React Native's JS timers are paused
     * (which is why the song name used to reach the watch only once the app
     * was opened again). Emits "musicChanged" with the same map as
     * musicNowPlaying, at most every 300 ms.
     */
    private val musicHandler by lazy { android.os.Handler(android.os.Looper.getMainLooper()) }
    private val musicCallbacks = HashMap<android.media.session.MediaSession.Token,
        Pair<android.media.session.MediaController, android.media.session.MediaController.Callback>>()
    private var sessionsListener: android.media.session.MediaSessionManager.OnActiveSessionsChangedListener? = null
    private val emitMusicSoon = Runnable { emit("musicChanged", nowPlayingMap()) }

    /**
     * The watch forgets the song when its music app is reopened and does not
     * ask again, so while something plays the song is re-sent every 5 s -
     * from here, because JS timers do not run in the background.
     */
    private val repeatMusic = object : Runnable {
        override fun run() {
            val now = nowPlayingMap()
            if (now.getBoolean("playing")) {
                now.putBoolean("repeat", true)
                emit("musicChanged", now)
            }
            musicHandler.postDelayed(this, 5000)
        }
    }

    private fun musicChanged() {
        musicHandler.removeCallbacks(emitMusicSoon)
        musicHandler.postDelayed(emitMusicSoon, 300)
    }

    private fun attachControllers(list: List<android.media.session.MediaController>?) {
        val live = list.orEmpty()
        val tokens = live.map { it.sessionToken }.toSet()
        // Forget sessions that went away.
        for (t in musicCallbacks.keys.toList()) {
            if (t !in tokens) {
                musicCallbacks.remove(t)?.let { (c, cb) -> c.unregisterCallback(cb) }
            }
        }
        for (c in live) {
            if (musicCallbacks.containsKey(c.sessionToken)) continue
            val cb = object : android.media.session.MediaController.Callback() {
                override fun onMetadataChanged(metadata: android.media.MediaMetadata?) = musicChanged()
                override fun onPlaybackStateChanged(state: android.media.session.PlaybackState?) = musicChanged()
                override fun onSessionDestroyed() = musicChanged()
            }
            c.registerCallback(cb, musicHandler)
            musicCallbacks[c.sessionToken] = c to cb
        }
        musicChanged()
    }

    @ReactMethod
    fun startMusicWatch() {
        musicHandler.post {
            try {
                if (sessionsListener != null) return@post
                val manager = reactContext.getSystemService(Context.MEDIA_SESSION_SERVICE)
                    as android.media.session.MediaSessionManager
                val component = ComponentName(reactContext, NotificationListener::class.java)
                val listener = android.media.session.MediaSessionManager.OnActiveSessionsChangedListener {
                    attachControllers(it)
                }
                manager.addOnActiveSessionsChangedListener(listener, component, musicHandler)
                sessionsListener = listener
                musicHandler.postDelayed(repeatMusic, 5000)
                attachControllers(manager.getActiveSessions(component))
            } catch (e: SecurityException) {
                // Needs notification access; the app asks for it elsewhere.
            }
        }
    }

    @ReactMethod
    fun musicNowPlaying(promise: Promise) {
        promise.resolve(nowPlayingMap())
    }

    @ReactMethod
    fun musicTogglePlayPause() {
        MusicRemote.togglePlayPause(reactContext)
    }

    /**
     * Small persisted settings (the weather city and unit), in the app's own
     * SharedPreferences - enough for a couple of strings, without a storage
     * library and its native build.
     */
    private val prefs by lazy {
        reactContext.getSharedPreferences("titan_watch", Context.MODE_PRIVATE)
    }

    @ReactMethod
    fun getPref(key: String, promise: Promise) {
        promise.resolve(prefs.getString(key, null))
    }

    @ReactMethod
    fun setPref(key: String, value: String?) {
        prefs.edit().apply {
            if (value == null) remove(key) else putString(key, value)
        }.apply()
    }

    /**
     * Upcoming events from every visible calendar on the phone, repeats
     * expanded (Instances does that), soonest first. Each: title, location,
     * begin (ms), allDay, and the first reminder's minutes or -1.
     */
    @ReactMethod
    fun calendarEvents(fromMs: Double, toMs: Double, limit: Int, promise: Promise) {
        try {
            val cr = reactContext.contentResolver
            val uri = android.provider.CalendarContract.Instances.CONTENT_URI.buildUpon().also {
                android.content.ContentUris.appendId(it, fromMs.toLong())
                android.content.ContentUris.appendId(it, toMs.toLong())
            }.build()
            val cols = arrayOf(
                android.provider.CalendarContract.Instances.EVENT_ID,
                android.provider.CalendarContract.Instances.TITLE,
                android.provider.CalendarContract.Instances.EVENT_LOCATION,
                android.provider.CalendarContract.Instances.BEGIN,
                android.provider.CalendarContract.Instances.ALL_DAY,
            )
            val out = Arguments.createArray()
            // Counted here: a WritableNativeArray's size() reports 0 while it is
            // being written, so it cannot be the limit check.
            var count = 0
            cr.query(uri, cols,
                "${android.provider.CalendarContract.Instances.VISIBLE} = 1 AND " +
                    "${android.provider.CalendarContract.Instances.BEGIN} >= ?",
                arrayOf(fromMs.toLong().toString()),
                "${android.provider.CalendarContract.Instances.BEGIN} ASC")?.use { c ->
                while (c.moveToNext() && count < limit) {
                    val eventId = c.getLong(0)
                    var reminder = -1
                    cr.query(android.provider.CalendarContract.Reminders.CONTENT_URI,
                        arrayOf(android.provider.CalendarContract.Reminders.MINUTES),
                        "${android.provider.CalendarContract.Reminders.EVENT_ID} = ?",
                        arrayOf(eventId.toString()),
                        "${android.provider.CalendarContract.Reminders.MINUTES} ASC")?.use { r ->
                        if (r.moveToFirst()) reminder = r.getInt(0)
                    }
                    out.pushMap(Arguments.createMap().apply {
                        putString("title", c.getString(1) ?: "")
                        putString("location", c.getString(2) ?: "")
                        putDouble("begin", c.getLong(3).toDouble())
                        putBoolean("allDay", c.getInt(4) == 1)
                        putInt("reminder", reminder)
                    })
                    count++
                }
            }
            promise.resolve(out)
        } catch (e: SecurityException) {
            promise.reject("no_permission", "Calendar permission not granted")
        } catch (e: Exception) {
            promise.reject("calendar_failed", e.message, e)
        }
    }

    // ------------------------------------------------------------ history

    private fun rows(a: com.facebook.react.bridge.ReadableArray): List<com.facebook.react.bridge.ReadableMap> =
        (0 until a.size()).mapNotNull { a.getMap(it) }

    @ReactMethod
    fun dbSaveSteps(a: com.facebook.react.bridge.ReadableArray, promise: Promise) {
        try {
            promise.resolve(history.saveSteps(rows(a).map {
                HistoryDb.StepRow(it.getDouble("ts").toLong(), it.getInt("steps"),
                    it.getDouble("kcal"), it.getInt("distanceM"), it.getInt("activeMin"))
            }))
        } catch (e: Exception) {
            promise.reject("db", e.message, e)
        }
    }

    @ReactMethod
    fun dbSaveHeart(a: com.facebook.react.bridge.ReadableArray, promise: Promise) {
        try {
            promise.resolve(history.saveHeart(rows(a).map {
                it.getDouble("ts").toLong() to it.getInt("bpm")
            }))
        } catch (e: Exception) {
            promise.reject("db", e.message, e)
        }
    }

    @ReactMethod
    fun dbSaveSleep(a: com.facebook.react.bridge.ReadableArray, promise: Promise) {
        try {
            promise.resolve(history.saveSleep(rows(a).map {
                it.getDouble("ts").toLong() to it.getInt("type")
            }))
        } catch (e: Exception) {
            promise.reject("db", e.message, e)
        }
    }

    @ReactMethod
    fun dbSaveDaily(m: com.facebook.react.bridge.ReadableMap, promise: Promise) {
        try {
            history.saveDaily(m.getString("date") ?: "", m.getInt("steps"), m.getDouble("kcal"),
                m.getInt("distanceM"), m.getInt("activeMin"))
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("db", e.message, e)
        }
    }

    /** All stored history, as a JSON string. */
    @ReactMethod
    fun dbLoad(promise: Promise) {
        try {
            promise.resolve(history.toJson().toString())
        } catch (e: Exception) {
            promise.reject("db", e.message, e)
        }
    }

    /** Save a backup file wherever the user picks (Drive, Downloads, ...). */
    @ReactMethod
    fun dbExport(fileName: String, promise: Promise) {
        val activity = reactContext.currentActivity
        if (activity == null) {
            promise.reject("db", "No activity")
            return
        }
        pendingExport = promise
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "application/json"
            putExtra(Intent.EXTRA_TITLE, fileName)
        }
        activity.startActivityForResult(intent, EXPORT_HISTORY)
    }

    /** Merge a backup file back in; resolves with how many rows were new. */
    @ReactMethod
    fun dbRestore(promise: Promise) {
        val activity = reactContext.currentActivity
        if (activity == null) {
            promise.reject("db", "No activity")
            return
        }
        pendingRestore = promise
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            // Drive and others often label .json files as plain binary.
            type = "*/*"
        }
        activity.startActivityForResult(intent, RESTORE_HISTORY)
    }

    private fun onHistoryFile(requestCode: Int, resultCode: Int, data: Intent?) {
        val promise = (if (requestCode == EXPORT_HISTORY) pendingExport else pendingRestore) ?: return
        if (requestCode == EXPORT_HISTORY) pendingExport = null else pendingRestore = null
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
            promise.resolve(null) // backed out of the picker
            return
        }
        try {
            val cr = reactContext.contentResolver
            if (requestCode == EXPORT_HISTORY) {
                cr.openOutputStream(uri, "wt")?.use {
                    it.write(history.toJson().toString(1).toByteArray(Charsets.UTF_8))
                } ?: throw IllegalStateException("Could not open the file")
                // The name the user saved it under, not the provider's document id.
                val name = cr.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME),
                    null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
                promise.resolve(name ?: "saved")
            } else {
                val text = cr.openInputStream(uri)?.use { it.readBytes().toString(Charsets.UTF_8) }
                    ?: throw IllegalStateException("Could not read the file")
                promise.resolve(history.restore(org.json.JSONObject(text)))
            }
        } catch (e: Exception) {
            promise.reject("db", e.message, e)
        }
    }

    // ---------------------------------------------------- widget & alerts

    @ReactMethod
    fun updateWidget(m: com.facebook.react.bridge.ReadableMap) {
        StepsWidget.save(reactContext, m.getInt("steps"), m.getInt("goal"),
            m.getString("heart") ?: "—", m.getString("sleep") ?: "—", m.getString("updated") ?: "")
    }

    @ReactMethod
    fun notifyAlert(id: Int, title: String, text: String) {
        Notifier.alert(reactContext, id, title, text)
    }

    // ------------------------------------------------------ background sync

    /** The app's activity log, mirrored to logcat (tag TitanWatch). */
    @ReactMethod
    fun log(line: String) {
        android.util.Log.i("TitanWatch", line)
    }

    /** Whether Android leaves this app out of battery optimisation. */
    @ReactMethod
    fun isBatteryUnrestricted(promise: Promise) {
        val pm = reactContext.getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
        promise.resolve(pm.isIgnoringBatteryOptimizations(reactContext.packageName))
    }

    /** Shows Android's own "let this app run in the background?" dialog. */
    @android.annotation.SuppressLint("BatteryLife")
    @ReactMethod
    fun requestBatteryUnrestricted() {
        val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            android.net.Uri.parse("package:" + reactContext.packageName))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            reactContext.startActivity(intent)
        } catch (e: Exception) {
            reactContext.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    @ReactMethod
    fun setBackgroundSync(on: Boolean) {
        if (on) SyncService.start(reactContext) else SyncService.stop(reactContext)
    }

    // ---------------------------------------------------------------- walks

    @ReactMethod
    fun walkStart(promise: Promise) {
        try {
            WalkService.start(reactContext)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("walk", e.message, e)
        }
    }

    @ReactMethod
    fun walkStop(promise: Promise) {
        WalkService.stop(reactContext)
        promise.resolve(true)
    }

    @ReactMethod
    fun walkStatus(promise: Promise) {
        promise.resolve(Arguments.createMap().apply {
            putBoolean("active", WalkService.walkId != 0L)
            putDouble("distanceM", WalkService.distanceM)
            putDouble("startedAt", WalkService.startedAt.toDouble())
            putString("error", WalkService.lastError)
        })
    }

    @ReactMethod
    fun walkList(limit: Int, promise: Promise) {
        try {
            promise.resolve(HistoryDb.shared(reactContext).walksJson(limit).toString())
        } catch (e: Exception) {
            promise.reject("walk", e.message, e)
        }
    }

    @ReactMethod
    fun walkDelete(id: Double, promise: Promise) {
        HistoryDb.shared(reactContext).deleteWalk(id.toLong())
        promise.resolve(true)
    }

    // -------------------------------------------------------- auto backup

    /** Pick the folder automatic backups go to (Drive, Downloads, ...). */
    @ReactMethod
    fun pickBackupFolder(promise: Promise) {
        val activity = reactContext.currentActivity
        if (activity == null) {
            promise.reject("db", "No activity")
            return
        }
        pendingFolder = promise
        activity.startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), PICK_BACKUP_FOLDER)
    }

    private fun onBackupFolder(resultCode: Int, data: Intent?) {
        val promise = pendingFolder ?: return
        pendingFolder = null
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
            promise.resolve(null)
            return
        }
        reactContext.contentResolver.takePersistableUriPermission(uri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        prefs.edit().putString("backupFolder", uri.toString()).apply()
        promise.resolve(folderName(uri))
    }

    private fun folderName(uri: android.net.Uri): String {
        val id = android.provider.DocumentsContract.getTreeDocumentId(uri)
        val name = id.substringAfterLast(':')
        return if (name.isEmpty()) "Phone storage" else name
    }

    @ReactMethod
    fun backupFolder(promise: Promise) {
        val s = prefs.getString("backupFolder", null)
        promise.resolve(s?.let { folderName(android.net.Uri.parse(it)) })
    }

    /** Write a backup into the chosen folder. Resolves with the file name, or null if no folder. */
    @ReactMethod
    fun writeBackup(fileName: String, promise: Promise) {
        try {
            val saved = prefs.getString("backupFolder", null)
            if (saved == null) {
                promise.resolve(null)
                return
            }
            val tree = android.net.Uri.parse(saved)
            val dir = android.provider.DocumentsContract.buildDocumentUriUsingTree(tree,
                android.provider.DocumentsContract.getTreeDocumentId(tree))
            val file = android.provider.DocumentsContract.createDocument(
                reactContext.contentResolver, dir, "application/json", fileName,
            ) ?: throw IllegalStateException("Could not create the file")
            reactContext.contentResolver.openOutputStream(file, "wt")?.use {
                it.write(history.toJson().toString(1).toByteArray(Charsets.UTF_8))
            }
            promise.resolve(fileName)
        } catch (e: Exception) {
            promise.reject("db", e.message, e)
        }
    }

    // ------------------------------------------------------- health connect

    @ReactMethod
    fun healthStatus(promise: Promise) {
        val status = HealthSync.status(reactContext)
        if (status != "available") {
            promise.resolve(Arguments.createMap().apply {
                putString("status", status)
                putBoolean("granted", false)
            })
            return
        }
        kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch {
            val ok = try { HealthSync.granted(reactContext) } catch (e: Exception) { false }
            promise.resolve(Arguments.createMap().apply {
                putString("status", status)
                putBoolean("granted", ok)
            })
        }
    }

    @ReactMethod
    fun healthInstall() {
        try {
            reactContext.startActivity(HealthSync.installIntent())
        } catch (e: Exception) {
            reactContext.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(
                "https://play.google.com/store/apps/details?id=com.google.android.apps.healthdata"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    @ReactMethod
    fun healthRequest(promise: Promise) {
        val launcher = HealthSync.launcher
        if (launcher == null) {
            promise.reject("health", "Not ready")
            return
        }
        HealthSync.onPermissionResult = { granted ->
            promise.resolve(granted.containsAll(HealthSync.PERMISSIONS))
        }
        reactContext.runOnUiQueueThread { launcher.launch(HealthSync.PERMISSIONS) }
    }

    /** JSON {steps:[[start,end,count]], heart:[[t,bpm]], sleep:[[start,end]]}, times in epoch ms. */
    @ReactMethod
    fun healthWrite(json: String, promise: Promise) {
        kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch {
            try {
                val o = org.json.JSONObject(json)
                fun arr(k: String) = o.optJSONArray(k) ?: org.json.JSONArray()
                val st = arr("steps")
                val hr = arr("heart")
                val sl = arr("sleep")
                val n = HealthSync.write(reactContext,
                    (0 until st.length()).map {
                        val a = st.getJSONArray(it)
                        Triple(a.getLong(0), a.getLong(1), a.getLong(2))
                    },
                    (0 until hr.length()).map {
                        val a = hr.getJSONArray(it)
                        a.getLong(0) to a.getLong(1)
                    },
                    (0 until sl.length()).map {
                        val a = sl.getJSONArray(it)
                        a.getLong(0) to a.getLong(1)
                    })
                promise.resolve(n)
            } catch (e: Exception) {
                promise.reject("health", e.message, e)
            }
        }
    }

    /** Ring the phone loudly, even on silent, until stopped. */
    @ReactMethod
    fun startFindPhone() {
        PhoneFinder.start(reactContext)
    }

    @ReactMethod
    fun stopFindPhone() {
        PhoneFinder.stop(reactContext)
    }

    @ReactMethod
    fun isFindPhoneRinging(promise: Promise) {
        promise.resolve(PhoneFinder.isRinging)
    }

    /**
     * Pick a photo and build a watch face from it.
     *
     * Uses the document picker rather than a media permission: the user grants
     * access to the one image they choose, which needs no manifest permission
     * and no runtime prompt, and behaves the same from Android 6 to 14.
     *
     * Resolves to null if the user backs out, a map of the result otherwise.
     */
    @ReactMethod
    fun pickPhotoFace(promise: Promise) {
        val activity = reactContext.currentActivity
        if (activity == null) {
            promise.reject("photo-face", "no activity")
            return
        }
        pendingPhotoFace?.resolve(null)
        pendingPhotoFace = promise
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "image/*"
        }
        try {
            activity.startActivityForResult(intent, PICK_PHOTO_FACE)
        } catch (e: Exception) {
            pendingPhotoFace = null
            promise.reject("photo-face", e.message, e)
        }
    }

    /**
     * Reads an archived history export so records the watch no longer holds
     * can still be shown.
     *
     * The file is read from this app's own external files directory, which
     * needs no storage permission and is reachable by `adb push`. Reading
     * from Downloads would mean either MediaStore or the document picker,
     * neither of which is worth a dependency for a file the user places once.
     *
     * Resolves to null rather than rejecting when there is no archive, since
     * not having one is the normal case, not a failure.
     */
    @ReactMethod
    fun readArchive(promise: Promise) {
        try {
            val dir = reactContext.getExternalFilesDir(null)
            if (dir == null) {
                promise.resolve(null)
                return
            }
            val file = java.io.File(dir, ARCHIVE_NAME)
            if (!file.isFile) {
                promise.resolve(null)
                return
            }
            promise.resolve(file.readText())
        } catch (e: Exception) {
            promise.reject("archive_read_failed", e.message, e)
        }
    }

    /** Where the archive must be placed, shown in the UI so it is findable. */
    @ReactMethod
    fun archivePath(promise: Promise) {
        val dir = reactContext.getExternalFilesDir(null)
        promise.resolve(if (dir == null) null else java.io.File(dir, ARCHIVE_NAME).absolutePath)
    }

    /** Whether the user has granted this app notification access. */
    @ReactMethod
    fun isNotificationAccessGranted(promise: Promise) {
        val enabled = Settings.Secure.getString(
            reactContext.contentResolver, "enabled_notification_listeners",
        ).orEmpty()
        val component = ComponentName(reactContext, NotificationListener::class.java)
        promise.resolve(
            enabled.contains(component.flattenToString()) ||
                enabled.contains(component.flattenToShortString()),
        )
    }

    /**
     * Opens the system screen where notification access is granted. There is
     * no runtime-permission dialog for this; the user must toggle it manually.
     */
    @ReactMethod
    fun openNotificationAccessSettings() {
        val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        reactContext.startActivity(intent)
    }

    /**
     * Take a photo. Called when the watch sends its shutter command, so there
     * is no preview - the user is looking at the watch, not the phone.
     */
    @ReactMethod
    fun takePhoto(promise: Promise) {
        val granted = reactContext.checkSelfPermission(
            android.Manifest.permission.CAMERA,
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        if (!granted) {
            promise.resolve("no-permission")
            return
        }
        // Resolve exactly once, whichever of capture, failure or timeout
        // happens first.
        val settled = java.util.concurrent.atomic.AtomicBoolean(false)
        val finish: (Boolean, String) -> Unit = { ok, detail ->
            if (settled.compareAndSet(false, true)) {
                promise.resolve(if (ok) "saved:$detail" else "error:$detail")
            }
        }

        // Camera already open: just take the next photo.
        val open = CameraActivity.current
        if (open != null) {
            open.capture(finish)
            return
        }

        // Otherwise open the camera screen, which takes the photo once ready.
        CameraActivity.addPending(finish)
        if (!launchCamera(capture = true)) {
            CameraActivity.drainPending(false, "could not open the camera")
            return
        }
        // Android silently refuses to start an activity while the app is in
        // the background - no exception, nothing. Without this the watch
        // press would just vanish; with it, the log says why.
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
            if (CameraActivity.current == null && CameraActivity.hasPending()) {
                CameraActivity.drainPending(
                    false,
                    "camera did not open - the app was not on screen; " +
                        "tap the notification to open it",
                )
                notifyShutterPressed()
            }
        }, 4000)
    }

    /**
     * The watch was pressed while the app was in the background, so Android
     * would not let the camera screen open. Say so where the user will see
     * it - a notification - and make tapping it open the camera, since a tap
     * on a notification is allowed to start an activity when the app is not.
     */
    private fun notifyShutterPressed() {
        val channelId = "watch_shutter"
        val manager = reactContext.getSystemService(Context.NOTIFICATION_SERVICE)
            as android.app.NotificationManager
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            manager.createNotificationChannel(
                android.app.NotificationChannel(
                    channelId, "Watch shutter",
                    android.app.NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = "When the watch's camera button is pressed " +
                        "and the camera cannot open by itself"
                },
            )
        }
        val open = Intent(reactContext, CameraActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val pending = android.app.PendingIntent.getActivity(
            reactContext, 7102, open,
            android.app.PendingIntent.FLAG_IMMUTABLE or
                android.app.PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification = androidx.core.app.NotificationCompat.Builder(
            reactContext, channelId,
        )
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentTitle("Watch shutter pressed")
            .setContentText("Tap to open the camera, then press the watch again")
            .setPriority(androidx.core.app.NotificationCompat.PRIORITY_HIGH)
            .setCategory(androidx.core.app.NotificationCompat.CATEGORY_STATUS)
            .setAutoCancel(true)
            .setContentIntent(pending)
            .build()
        try {
            manager.notify(7102, notification)
        } catch (e: SecurityException) {
            // Android 13+ without the notification permission; nothing to do.
        }
    }

    /** Open the camera screen without taking a photo. */
    @ReactMethod
    fun openCamera(promise: Promise) {
        promise.resolve(launchCamera(capture = false))
    }

    private fun launchCamera(capture: Boolean): Boolean {
        val intent = Intent(reactContext, CameraActivity::class.java)
            .putExtra(CameraActivity.EXTRA_CAPTURE, capture)
        return try {
            val activity = reactContext.currentActivity
            if (activity != null) {
                activity.startActivity(intent)
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                reactContext.startActivity(intent)
            }
            true
        } catch (e: Exception) {
            false
        }
    }

    /**
     * Stream a built face to the watch's bootloader.
     *
     * The dangerous one. The caller must already have armed the transfer over
     * the ordinary command channel and disconnected, so by the time this runs
     * the watch should have rebooted into DFU. Everything is checked again
     * here anyway - it stops rather than guessing if the device on the other
     * end is not exposing the DFU service.
     *
     * Runs on its own thread: the transfer is hundreds of round trips and
     * would otherwise block the bridge for minutes.
     */
    @ReactMethod
    fun uploadFace(
        address: String,
        facePath: String,
        flashAddress: Double,
        slot: Int,
        promise: Promise,
    ) {
        Thread {
            try {
                val error = FaceUpload(reactContext).send(
                    address,
                    facePath,
                    flashAddress.toLong().toInt(),
                    slot,
                ) { sent, total ->
                    val payload = Arguments.createMap()
                    payload.putInt("sent", sent)
                    payload.putInt("total", total)
                    emit("faceUploadProgress", payload)
                }
                promise.resolve(error)   // null means it worked
            } catch (e: Exception) {
                promise.resolve(e.message ?: e.toString())
            }
        }.start()
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required by NativeEventEmitter; the work happens in the service.
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required by NativeEventEmitter.
    }

    private fun emit(event: String, payload: com.facebook.react.bridge.WritableMap) {
        if (!reactContext.hasActiveReactInstance()) return
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(event, payload)
    }

    companion object {
        const val ARCHIVE_NAME = "sport_backup.csv"
        private const val PICK_PHOTO_FACE = 7101
        private const val EXPORT_HISTORY = 7102

        /** The real history database (test builds point this at TEST_NAME). */
        private const val DB_NAME = HistoryDb.NAME
        private const val RESTORE_HISTORY = 7103
        private const val PICK_BACKUP_FOLDER = 7104

        private var instance: WatchBridgeModule? = null

        /** Reply actions of recent notifications, by the id sent to the watch (1-250). */
        private val replies = LinkedHashMap<Int, Pair<android.app.Notification.Action, String>>()
        private var lastReplyId = 0

        fun rememberReply(action: android.app.Notification.Action, title: String): Int {
            synchronized(replies) {
                lastReplyId = lastReplyId % 250 + 1
                replies.remove(lastReplyId)
                replies[lastReplyId] = action to title
                while (replies.size > 60) replies.remove(replies.keys.first())
                return lastReplyId
            }
        }

        fun findReply(id: Int, name: String): android.app.Notification.Action? = synchronized(replies) {
            replies[id]?.first
                ?: replies.values.lastOrNull { name.isNotEmpty() && it.second == name }?.first
        }

        fun emitNotification(packageName: String, title: String, text: String, replyId: Int = 0) {
            val module = instance ?: return
            val payload = Arguments.createMap().apply {
                putString("package", packageName)
                putString("title", title)
                putString("text", text)
                putInt("replyId", replyId)
            }
            module.emit("watchNotification", payload)
        }

        /** A call started ringing (active) or ended. */
        fun emitCall(active: Boolean, caller: String) {
            val module = instance ?: return
            module.emit("watchCall", Arguments.createMap().apply {
                putBoolean("active", active)
                putString("caller", caller)
            })
        }

        /** Google Maps' turn-by-turn notification: posted, updated, or gone. */
        fun emitNavigation(active: Boolean, title: String, text: String, sub: String) {
            val module = instance ?: return
            module.emit("watchNavigation", Arguments.createMap().apply {
                putBoolean("active", active)
                putString("title", title)
                putString("text", text)
                putString("sub", sub)
            })
        }

        fun setListenerConnected(connected: Boolean) {
            val module = instance ?: return
            val payload = Arguments.createMap().apply {
                putBoolean("connected", connected)
            }
            module.emit("watchListenerState", payload)
        }
    }
}
