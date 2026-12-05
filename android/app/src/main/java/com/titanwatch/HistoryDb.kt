package com.titanwatch

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject

/**
 * Everything the watch has ever handed over, kept on the phone.
 *
 * The watch keeps a limited number of records and loses them on a re-bind,
 * so a pull is only safe once it is stored here. Plain SQLite, built into
 * Android: no library, no account, nothing leaves the phone.
 *
 * Rows are keyed by the watch's own record time, never by its record index -
 * the watch renumbers from 1 after a wipe, so indices repeat while times do
 * not. Saving the same pull twice therefore changes nothing, and a record
 * that grew since the last pull (the current half hour of steps) is updated.
 */
class HistoryDb(context: Context, name: String = NAME) :
    SQLiteOpenHelper(context, name, null, 2) {

    companion object {
        const val NAME = "history.db"

        /** Used only by test builds, so sample data never reaches NAME. */
        const val TEST_NAME = "history-test.db"

        private val open = HashMap<String, HistoryDb>()

        /** One connection per database file, shared by the app and the walk service. */
        @Synchronized
        fun shared(context: Context, name: String = NAME): HistoryDb =
            open.getOrPut(name) { HistoryDb(context.applicationContext, name) }
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE steps (ts INTEGER PRIMARY KEY, steps INTEGER NOT NULL, " +
                "kcal REAL NOT NULL, distance_m INTEGER NOT NULL, " +
                "active_min INTEGER NOT NULL, saved_at INTEGER NOT NULL)",
        )
        db.execSQL(
            "CREATE TABLE heart (ts INTEGER PRIMARY KEY, bpm INTEGER NOT NULL, " +
                "saved_at INTEGER NOT NULL)",
        )
        db.execSQL(
            "CREATE TABLE sleep (ts INTEGER NOT NULL, type INTEGER NOT NULL, " +
                "saved_at INTEGER NOT NULL, PRIMARY KEY (ts, type))",
        )
        // The watch's own "today" totals, one row per phone date.
        db.execSQL(
            "CREATE TABLE daily (date TEXT PRIMARY KEY, steps INTEGER NOT NULL, " +
                "kcal REAL NOT NULL, distance_m INTEGER NOT NULL, " +
                "active_min INTEGER NOT NULL, saved_at INTEGER NOT NULL)",
        )
        createWalkTables(db)
    }

    /** Version 2: walks recorded with the phone's GPS. */
    private fun createWalkTables(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS walks (id INTEGER PRIMARY KEY AUTOINCREMENT, " +
                "start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, distance_m REAL NOT NULL)",
        )
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS walk_points (walk_id INTEGER NOT NULL, t INTEGER NOT NULL, " +
                "lat REAL NOT NULL, lon REAL NOT NULL)",
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) createWalkTables(db)
    }

    fun startWalk(startMs: Long): Long = writableDatabase.insert("walks", null,
        ContentValues().apply { put("start_ms", startMs); put("end_ms", startMs); put("distance_m", 0.0) })

    fun addWalkPoint(walkId: Long, t: Long, lat: Double, lon: Double) {
        writableDatabase.insert("walk_points", null, ContentValues().apply {
            put("walk_id", walkId); put("t", t); put("lat", lat); put("lon", lon)
        })
    }

    fun updateWalk(walkId: Long, endMs: Long, distanceM: Double) {
        writableDatabase.update("walks", ContentValues().apply {
            put("end_ms", endMs); put("distance_m", distanceM)
        }, "id = ?", arrayOf(walkId.toString()))
    }

    fun deleteWalk(walkId: Long) {
        writableDatabase.delete("walk_points", "walk_id = ?", arrayOf(walkId.toString()))
        writableDatabase.delete("walks", "id = ?", arrayOf(walkId.toString()))
    }

    /** Walks newest first, each with its route points. */
    fun walksJson(limit: Int): JSONArray {
        val out = JSONArray()
        readableDatabase.rawQuery(
            "SELECT id, start_ms, end_ms, distance_m FROM walks ORDER BY start_ms DESC LIMIT $limit", null,
        ).use { c ->
            while (c.moveToNext()) {
                val pts = JSONArray()
                readableDatabase.rawQuery(
                    "SELECT t, lat, lon FROM walk_points WHERE walk_id = ? ORDER BY t",
                    arrayOf(c.getLong(0).toString()),
                ).use { p ->
                    while (p.moveToNext()) {
                        pts.put(JSONArray().put(p.getLong(0)).put(p.getDouble(1)).put(p.getDouble(2)))
                    }
                }
                out.put(JSONObject().put("id", c.getLong(0)).put("start", c.getLong(1))
                    .put("end", c.getLong(2)).put("distanceM", c.getDouble(3)).put("points", pts))
            }
        }
        return out
    }

    private fun count(db: SQLiteDatabase, table: String): Long =
        android.database.DatabaseUtils.queryNumEntries(db, table)

    /** Insert or update rows; returns how many rows are new. */
    private fun upsert(table: String, rows: List<ContentValues>): Int {
        val db = writableDatabase
        val before = count(db, table)
        db.beginTransaction()
        try {
            for (v in rows) {
                db.insertWithOnConflict(table, null, v, SQLiteDatabase.CONFLICT_REPLACE)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return (count(db, table) - before).toInt()
    }

    fun saveSteps(rows: List<StepRow>): Int {
        val now = System.currentTimeMillis()
        return upsert("steps", rows.map {
            ContentValues().apply {
                put("ts", it.ts); put("steps", it.steps); put("kcal", it.kcal)
                put("distance_m", it.distanceM); put("active_min", it.activeMin)
                put("saved_at", now)
            }
        })
    }

    fun saveHeart(rows: List<Pair<Long, Int>>): Int {
        val now = System.currentTimeMillis()
        return upsert("heart", rows.map { (ts, bpm) ->
            ContentValues().apply { put("ts", ts); put("bpm", bpm); put("saved_at", now) }
        })
    }

    fun saveSleep(rows: List<Pair<Long, Int>>): Int {
        val now = System.currentTimeMillis()
        return upsert("sleep", rows.map { (ts, type) ->
            ContentValues().apply { put("ts", ts); put("type", type); put("saved_at", now) }
        })
    }

    fun saveDaily(date: String, steps: Int, kcal: Double, distanceM: Int, activeMin: Int) {
        upsert("daily", listOf(ContentValues().apply {
            put("date", date); put("steps", steps); put("kcal", kcal)
            put("distance_m", distanceM); put("active_min", activeMin)
            put("saved_at", System.currentTimeMillis())
        }))
    }

    /** Every table as JSON - what the app loads, and what a backup holds. */
    fun toJson(): JSONObject {
        val db = readableDatabase
        fun table(sql: String, row: (android.database.Cursor) -> JSONObject): JSONArray {
            val out = JSONArray()
            db.rawQuery(sql, null).use { c -> while (c.moveToNext()) out.put(row(c)) }
            return out
        }
        return JSONObject().apply {
            put("format", "titan-watch-history")
            put("version", 1)
            put("exportedAt", System.currentTimeMillis())
            put("steps", table("SELECT ts, steps, kcal, distance_m, active_min FROM steps ORDER BY ts") {
                JSONObject().put("ts", it.getLong(0)).put("steps", it.getInt(1))
                    .put("kcal", it.getDouble(2)).put("distanceM", it.getInt(3))
                    .put("activeMin", it.getInt(4))
            })
            put("heart", table("SELECT ts, bpm FROM heart ORDER BY ts") {
                JSONObject().put("ts", it.getLong(0)).put("bpm", it.getInt(1))
            })
            put("sleep", table("SELECT ts, type FROM sleep ORDER BY ts") {
                JSONObject().put("ts", it.getLong(0)).put("type", it.getInt(1))
            })
            put("daily", table("SELECT date, steps, kcal, distance_m, active_min FROM daily ORDER BY date") {
                JSONObject().put("date", it.getString(0)).put("steps", it.getInt(1))
                    .put("kcal", it.getDouble(2)).put("distanceM", it.getInt(3))
                    .put("activeMin", it.getInt(4))
            })
        }
    }

    /** Merge a backup in. Nothing already stored is removed. */
    fun restore(json: JSONObject): Int {
        require(json.optString("format") == "titan-watch-history") { "Not a Titan Watch backup" }
        var added = 0
        json.optJSONArray("steps")?.let { a ->
            added += saveSteps((0 until a.length()).map { i ->
                val o = a.getJSONObject(i)
                StepRow(o.getLong("ts"), o.getInt("steps"), o.getDouble("kcal"),
                    o.getInt("distanceM"), o.optInt("activeMin"))
            })
        }
        json.optJSONArray("heart")?.let { a ->
            added += saveHeart((0 until a.length()).map { i ->
                val o = a.getJSONObject(i); o.getLong("ts") to o.getInt("bpm")
            })
        }
        json.optJSONArray("sleep")?.let { a ->
            added += saveSleep((0 until a.length()).map { i ->
                val o = a.getJSONObject(i); o.getLong("ts") to o.getInt("type")
            })
        }
        json.optJSONArray("daily")?.let { a ->
            for (i in 0 until a.length()) {
                val o = a.getJSONObject(i)
                saveDaily(o.getString("date"), o.getInt("steps"), o.getDouble("kcal"),
                    o.getInt("distanceM"), o.optInt("activeMin"))
            }
        }
        return added
    }

    data class StepRow(val ts: Long, val steps: Int, val kcal: Double, val distanceM: Int, val activeMin: Int)
}
