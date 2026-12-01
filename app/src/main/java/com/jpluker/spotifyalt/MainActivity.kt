package com.jpluker.spotifyalt

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import android.widget.FrameLayout
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.mozilla.geckoview.GeckoView

class MainActivity : AppCompatActivity() {
    companion object {
        const val ACTION_SETTINGS = "com.jpluker.spotifyalt.SETTINGS"

        /** The open activity, for the updater's install step (needs an activity to ask permission). */
        @Volatile var current: java.lang.ref.WeakReference<MainActivity>? = null
    }

    private lateinit var view: GeckoView

    private val notificationPermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (!granted) android.util.Log.i("SpotifyAlt", "Notifications off: no media card in the shade")
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        view = GeckoView(this)
        // Android 15+ draws apps under the status and navigation bars. Keep the page clear of
        // them (and of camera cutouts); the canvas color shows behind the bars.
        val frame = FrameLayout(this)
        frame.addView(view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        ViewCompat.setOnApplyWindowInsetsListener(frame) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
            )
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(frame)
        view.setSession(PlayerSession.session(this))
        PlayerSession.onSessionReplaced = { session ->
            view.releaseSession()
            view.setSession(session)
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // The page closes what's open or goes back a page; at Home the app goes to the
                // background instead of closing, so music keeps playing.
                PlayerSession.back()
            }
        })

        handleIntent(intent)

        if (Build.VERSION.SDK_INT >= 33) {
            notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    override fun onResume() {
        super.onResume()
        current = java.lang.ref.WeakReference(this)
        PlayerSession.cameBack()
        Updater.checkIfDue(this)
        Updater.refresh(this) // the "Spotify links" line, after Android's link settings
    }

    override fun onPause() {
        PlayerSession.wentAway()
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        when (intent?.action) {
            ACTION_SETTINGS -> PlayerSession.command("open-settings")
            DeepDive.ACTION_OPEN -> intent.getStringExtra(DeepDive.EXTRA_JOB)?.takeIf { it.isNotEmpty() }?.let {
                PlayerSession.command("deepdive-open:$it")
            }
            Updater.ACTION_INSTALL -> Updater.handle(this, org.json.JSONObject().put("action", "install"), this)
            Intent.ACTION_VIEW -> {
                // DeepDive's sign-in coming back from the browser, else a Spotify link.
                if (!DeepDive.onCallback(this, intent.dataString)) Links.open(this, intent.dataString)
            }
            // Share → Heartline from any app: the first link in the text.
            Intent.ACTION_SEND -> intent.getStringExtra(Intent.EXTRA_TEXT)?.let { text ->
                Links.open(this, UrlPolicy.firstUrl(text) ?: text.trim())
            }
        }
    }

    override fun onDestroy() {
        if (current?.get() === this) current = null
        PlayerSession.onSessionReplaced = null
        view.releaseSession()
        super.onDestroy()
    }
}
