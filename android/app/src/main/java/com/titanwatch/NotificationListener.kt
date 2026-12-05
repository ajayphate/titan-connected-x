package com.titanwatch

import android.app.Notification
import android.content.Intent
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Captures the phone's notifications so they can be pushed to the watch.
 *
 * Android only delivers these to a service the user has explicitly granted
 * notification access to, which is a separate screen from ordinary runtime
 * permissions - see WatchBridgeModule.openNotificationAccessSettings().
 */
class NotificationListener : NotificationListenerService() {

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val extras = sbn.notification?.extras ?: return

        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty()
        if (title.isEmpty() && text.isEmpty()) return

        // A ringing or active call is an ongoing notification in the call
        // category; it is passed on once, and its removal ends the alert.
        if (sbn.isOngoing && sbn.notification.category == Notification.CATEGORY_CALL) {
            if (activeCalls.add(sbn.key)) WatchBridgeModule.emitCall(true, title.ifEmpty { text })
            return
        }

        // Turn-by-turn navigation is an ongoing notification that updates
        // as you go - exactly what is wanted on the watch, so it gets its
        // own channel before the ongoing filter below drops it.
        if (sbn.packageName in NAV_PACKAGES && sbn.isOngoing) {
            val sub = extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString().orEmpty()
            WatchBridgeModule.emitNavigation(true, title, text, sub)
            return
        }

        // Ongoing notifications are things like music players and downloads:
        // they repeat constantly and would spam the watch.
        if (sbn.isOngoing) return

        // A notification the phone can answer (WhatsApp, Messages...) keeps
        // its reply action, so a quick reply picked on the watch can be sent.
        val replyAction = sbn.notification.actions?.firstOrNull { a ->
            a.remoteInputs?.any { it.allowFreeFormInput } == true
        }
        val replyId = if (replyAction != null) WatchBridgeModule.rememberReply(replyAction, title) else 0
        WatchBridgeModule.emitNotification(sbn.packageName.orEmpty(), title, text, replyId)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
        if (activeCalls.remove(sbn.key)) WatchBridgeModule.emitCall(false, "")
        if (sbn.packageName in NAV_PACKAGES && sbn.isOngoing) {
            WatchBridgeModule.emitNavigation(false, "", "", "")
        }
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        WatchBridgeModule.setListenerConnected(true)
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        WatchBridgeModule.setListenerConnected(false)
    }

    companion object {
        const val ACTION_BOUND = "com.titanwatch.NOTIFICATION_LISTENER_BOUND"

        /** Calls currently being shown, by notification key. */
        private val activeCalls = HashSet<String>()

        /** Apps whose navigation notification is shown on the watch. */
        val NAV_PACKAGES = setOf("com.google.android.apps.maps")
    }

    override fun onBind(intent: Intent?) = super.onBind(intent)
}
