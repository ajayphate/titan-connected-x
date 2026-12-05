package com.titanwatch

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.widget.RemoteViews

/**
 * Home-screen widget: today's steps against the goal, plus the last heart
 * rate and sleep. The app writes the numbers (WatchBridge.updateWidget) and
 * the widget only draws them, so it costs nothing while the app is closed.
 */
class StepsWidget : AppWidgetProvider() {

    override fun onUpdate(ctx: Context, manager: AppWidgetManager, ids: IntArray) {
        for (id in ids) manager.updateAppWidget(id, views(ctx))
    }

    companion object {
        private const val PREFS = "titan_widget"

        fun save(ctx: Context, steps: Int, goal: Int, heart: String, sleep: String, updated: String) {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putInt("steps", steps).putInt("goal", goal)
                .putString("heart", heart).putString("sleep", sleep)
                .putString("updated", updated).apply()
            val manager = AppWidgetManager.getInstance(ctx)
            val ids = manager.getAppWidgetIds(ComponentName(ctx, StepsWidget::class.java))
            for (id in ids) manager.updateAppWidget(id, views(ctx))
        }

        fun views(ctx: Context): RemoteViews {
            val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val steps = p.getInt("steps", 0)
            val goal = p.getInt("goal", 8000).coerceAtLeast(1)
            return RemoteViews(ctx.packageName, R.layout.widget_steps).apply {
                setTextViewText(R.id.widget_steps, String.format("%,d", steps))
                setTextViewText(R.id.widget_goal, String.format("of %,d steps", goal))
                setProgressBar(R.id.widget_progress, 100, (steps * 100 / goal).coerceAtMost(100), false)
                setTextViewText(R.id.widget_heart, p.getString("heart", "—"))
                setTextViewText(R.id.widget_sleep, p.getString("sleep", "—"))
                setTextViewText(R.id.widget_updated, p.getString("updated", "Open the app to sync"))
                setOnClickPendingIntent(R.id.widget_root, Notifier.openApp(ctx))
            }
        }
    }
}
