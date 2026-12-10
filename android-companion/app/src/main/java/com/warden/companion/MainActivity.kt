package com.warden.companion

import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

/**
 * Hosts the bundled Warden PWA offline via WebViewAssetLoader and exposes
 * the consent-based WardenAndroidNative JS bridge.
 */
class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private var wasUsageGranted = false
    private var activeSessionId: String? = null
    private var activeSessionToken: String? = null

    private val eventReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val payload = intent?.getStringExtra(ForegroundMonitorService.EXTRA_PAYLOAD) ?: return
            webView.post {
                val safeJson = JSONObject.quote(payload)
                webView.evaluateJavascript(
                    "window.WardenApp && window.dispatchEvent(new CustomEvent('warden-native-event',{detail:JSON.parse($safeJson)}))",
                    null
                )
            }
        }
    }

    inner class WardenBridge {
        @JavascriptInterface
        fun getUsageAccessState(): String {
            val status = UsageConsentManager.checkUsageAccess(this@MainActivity, wasUsageGranted)
            if (status.granted) wasUsageGranted = true
            return JSONObject()
                .put("granted", status.granted)
                .put("revoked", status.revoked)
                .put("backgroundRestricted", status.backgroundRestricted)
                .toString()
        }

        @JavascriptInterface
        fun openUsageAccessSettings() {
            startActivity(UsageConsentManager.buildUsageAccessSettingsIntent())
        }

        @JavascriptInterface
        fun startSessionMonitoring(sessionId: String, token: String) {
            activeSessionId = sessionId
            activeSessionToken = token
            val svc = Intent(this@MainActivity, ForegroundMonitorService::class.java).apply {
                action = ForegroundMonitorService.ACTION_START
                putExtra(ForegroundMonitorService.EXTRA_TOKEN, token)
            }
            startService(svc)
        }

        @JavascriptInterface
        fun stopSessionMonitoring(sessionId: String) {
            if (activeSessionId == sessionId) {
                activeSessionId = null
                activeSessionToken = null
                val svc = Intent(this@MainActivity, ForegroundMonitorService::class.java).apply {
                    action = ForegroundMonitorService.ACTION_STOP
                }
                startService(svc)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        setContentView(webView)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        webView.addJavascriptInterface(WardenBridge(), "WardenAndroidNative")
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val url = request?.url ?: return null
                return assetLoader.shouldInterceptRequest(url)
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val scheme = request?.url?.scheme ?: return true
                return scheme != "https" && scheme != "http"
            }
        }

        val filter = IntentFilter(ForegroundMonitorService.BROADCAST_EVENT)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(eventReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(eventReceiver, filter)
        }

        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html")
    }

    override fun onDestroy() {
        try { unregisterReceiver(eventReceiver) } catch (_err: Exception) {}
        super.onDestroy()
    }
}
