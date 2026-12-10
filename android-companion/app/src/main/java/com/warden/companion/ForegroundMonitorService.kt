package com.warden.companion

import android.app.KeyguardManager
import android.app.Service
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.IBinder
import android.os.Looper

/**
 * Consent-based foreground transition monitor for an active Warden study session.
 * Emits minimal sanitized interruption events (no screen contents, URLs, or keystrokes).
 */
class ForegroundMonitorService : Service() {
    companion object {
        const val ACTION_START = "com.warden.companion.ACTION_START"
        const val ACTION_STOP = "com.warden.companion.ACTION_STOP"
        const val EXTRA_TOKEN = "session_token"
        const val BROADCAST_EVENT = "com.warden.companion.INTERRUPTION_EVENT"
        const val EXTRA_PAYLOAD = "payload_json"
    }

    private val handler = Handler(Looper.getMainLooper())
    private var activeToken: String? = null
    private var lastEventAt = 0L

    private val pollRunnable = object : Runnable {
        override fun run() {
            val token = activeToken ?: return
            val payload = pollForegroundChange(
                context = this@ForegroundMonitorService,
                allowedPackages = setOf(packageName),
                sessionToken = token
            )
            if (payload != null && System.currentTimeMillis() - lastEventAt >= 10_000L) {
                lastEventAt = payload.at
                val intent = Intent(BROADCAST_EVENT).apply {
                    setPackage(packageName)
                    putExtra(
                        EXTRA_PAYLOAD,
                        """{"token":"${payload.token}","eventType":"${payload.eventType}","appCategory":"${payload.appCategory}","at":${payload.at}}"""
                    )
                }
                sendBroadcast(intent)
            }
            handler.postDelayed(this, 3000L)
        }
    }

    data class InterruptionPayload(
        val token: String,
        val eventType: String,
        val appCategory: String,
        val at: Long
    )

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                activeToken = intent.getStringExtra(EXTRA_TOKEN)
                handler.removeCallbacks(pollRunnable)
                if (!activeToken.isNullOrBlank()) {
                    handler.postDelayed(pollRunnable, 3000L)
                }
            }
            ACTION_STOP -> {
                activeToken = null
                handler.removeCallbacks(pollRunnable)
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        activeToken = null
        handler.removeCallbacks(pollRunnable)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    fun pollForegroundChange(
        context: Context,
        allowedPackages: Set<String>,
        sessionToken: String,
        windowMs: Long = 5000L
    ): InterruptionPayload? {
        val status = UsageConsentManager.checkUsageAccess(context, wasPreviouslyGranted = true)
        if (!status.granted) {
            return InterruptionPayload(
                token = sessionToken,
                eventType = "usage-permission-revoked",
                appCategory = "system",
                at = System.currentTimeMillis()
            )
        }

        val km = context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        if (km.isKeyguardLocked) {
            return InterruptionPayload(
                token = sessionToken,
                eventType = "screen-locked",
                appCategory = "system",
                at = System.currentTimeMillis()
            )
        }

        val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val now = System.currentTimeMillis()
        val events = usm.queryEvents(now - windowMs, now)
        val ev = UsageEvents.Event()
        var latestPkg: String? = null

        while (events.hasNextEvent()) {
            events.getNextEvent(ev)
            if (ev.eventType == UsageEvents.Event.ACTIVITY_RESUMED) {
                latestPkg = ev.packageName
            }
        }

        if (latestPkg != null && !allowedPackages.contains(latestPkg)) {
            return InterruptionPayload(
                token = sessionToken,
                eventType = "foreground-app-switch",
                appCategory = "non-study-app",
                at = now
            )
        }
        return null
    }
}
