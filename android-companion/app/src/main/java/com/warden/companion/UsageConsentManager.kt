package com.warden.companion

import android.app.AppOpsManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.provider.Settings

/**
 * Verifies explicit Usage Access permission and battery optimization state.
 * Never requests or stores device PINs or unrelated personal data.
 */
object UsageConsentManager {
    data class UsageAccessStatus(
        val granted: Boolean,
        val revoked: Boolean,
        val backgroundRestricted: Boolean
    )

    fun checkUsageAccess(context: Context, wasPreviouslyGranted: Boolean = false): UsageAccessStatus {
        val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            appOps.unsafeCheckOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                context.packageName
            )
        } else {
            @Suppress("DEPRECATION")
            appOps.checkOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                context.packageName
            )
        }
        val granted = mode == AppOpsManager.MODE_ALLOWED
        val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        val ignoringBattery = pm.isIgnoringBatteryOptimizations(context.packageName)

        return UsageAccessStatus(
            granted = granted,
            revoked = wasPreviouslyGranted && !granted,
            backgroundRestricted = !ignoringBattery
        )
    }

    fun buildUsageAccessSettingsIntent(): Intent {
        return Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }
}
