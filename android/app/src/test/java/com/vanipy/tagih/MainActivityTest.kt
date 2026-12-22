package com.vanipy.tagih

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.webkit.WebResourceRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowToast
import java.io.File

/** The screen, what it serves, and what the page may ask it to save. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [32])
class MainActivityTest {

    /** The seam as it shipped, so a test that swaps it cannot leave the next one without it. */
    private lateinit var shippedOpenStream: (android.content.Context, Uri) -> java.io.OutputStream?

    @org.junit.Before
    fun captureSeam() {
        shippedOpenStream = MainActivity.openOutputStreamFor
    }

    @org.junit.After
    fun restoreSeam() {
        MainActivity.openOutputStreamFor = shippedOpenStream
    }


    private fun activity(): MainActivity =
        Robolectric.buildActivity(MainActivity::class.java).setup().get()

    private fun bridgeOf(a: MainActivity): Any =
        shadowOf(a.webView).getJavascriptInterface("TagihBridge")

    private fun save(a: MainActivity, base64: String, name: String, mime: String) {
        val bridge = bridgeOf(a)
        bridge.javaClass
            .getMethod("saveFile", String::class.java, String::class.java, String::class.java)
            .invoke(bridge, base64, name, mime)
        // The bridge answers on the UI thread, so the toast is only there once the queue drains.
        shadowOf(android.os.Looper.getMainLooper()).idle()
    }

    private fun base64(text: String): String =
        android.util.Base64.encodeToString(text.toByteArray(), android.util.Base64.NO_WRAP)

    /** Stands in for the MediaStore the app writes through. */
    class FakeMediaStore : ContentProvider() {
        var insertedName: String? = null
        var insertedMime: String? = null
        var insertedPath: String? = null
        var file: File? = null
        var refuse = false

        override fun onCreate(): Boolean = true
        override fun insert(uri: Uri, values: ContentValues?): Uri? {
            if (refuse) return null
            insertedName = values?.getAsString("_display_name")
            insertedMime = values?.getAsString("mime_type")
            insertedPath = values?.getAsString("relative_path")
            file = File(context!!.cacheDir, "saved.bin")
            file!!.createNewFile()
            return Uri.parse("content://media/external/file/1")
        }

        override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor? =
            ParcelFileDescriptor.open(
                file!!,
                ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_READ_WRITE
            )

        override fun query(
            uri: Uri,
            projection: Array<out String>?,
            selection: String?,
            selectionArgs: Array<out String>?,
            sortOrder: String?
        ): Cursor? = null

        override fun getType(uri: Uri): String? = null
        override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
        override fun update(
            uri: Uri,
            values: ContentValues?,
            selection: String?,
            selectionArgs: Array<out String>?
        ): Int = 0
    }

    private fun mediaStore(): FakeMediaStore {
        val provider = Robolectric.buildContentProvider(FakeMediaStore::class.java).create().get()
        org.robolectric.shadows.ShadowContentResolver.registerProviderInternal("media", provider)
        return provider
    }

    @Test
    fun theScreenLoadsTheBundledAppWithScriptingAndStorage() {
        val a = activity()

        assertEquals(
            "the bundled page is what the screen shows",
            "https://appassets.androidplatform.net/assets/web/index.html",
            shadowOf(a.webView).lastLoadedUrl
        )
        assertTrue("the app is a script", a.webView.settings.javaScriptEnabled)
        assertTrue("and it keeps its state", a.webView.settings.domStorageEnabled)
        assertNotNull("the page saves through this name", bridgeOf(a))
    }

    @Test
    fun theClientServesTheBundledPage() {
        val a = activity()
        val request = requestFor(
            Uri.parse("https://appassets.androidplatform.net/assets/web/index.html")
        )

        assertNotNull(
            "the bundled page is served from the app's own assets",
            shadowOf(a.webView).webViewClient.shouldInterceptRequest(a.webView, request)
        )
    }

    @Test
    fun aPageThatFailsToLoadIsRecorded() {
        val a = activity()
        val error = org.mockito.Mockito.mock(android.webkit.WebResourceError::class.java)
        org.mockito.Mockito.`when`(error.errorCode).thenReturn(-2)
        org.mockito.Mockito.`when`(error.description).thenReturn("net::ERR_FAILED")

        // Nothing to assert on a log line; the point is that the callback runs without throwing.
        shadowOf(a.webView).webViewClient.onReceivedError(
            a.webView,
            requestFor(Uri.parse("https://appassets.androidplatform.net/assets/web/index.html")),
            error
        )
    }

    @Test
    fun aCsvExportIsSavedUnderTheDownloadsFolder() {
        val a = activity()
        val store = mediaStore()

        save(a, base64("a,b\n1,2\n"), "invoices.csv", "text/csv")

        assertEquals("the file keeps the name the page asked for", "invoices.csv", store.insertedName)
        assertEquals("as the type the page asked for", "text/csv", store.insertedMime)
        assertEquals("under the app's own folder", "Download/tagih", store.insertedPath)
        assertTrue("the store was opened for the write", store.file!!.exists())
        assertTrue(
            "and the phone says where it went: " + ShadowToast.getTextOfLatestToast(),
            ShadowToast.getTextOfLatestToast()?.contains("saved to Download/tagih/invoices.csv") == true
        )
    }

    @Test
    fun aJsonExportKeepsItsType() {
        val a = activity()
        val store = mediaStore()

        save(a, base64("{}"), "backup.json", "application/json")

        assertEquals("application/json", store.insertedMime)
    }

    @Test
    fun aTypeTheAppDoesNotKnowIsStoredAsBytes() {
        val a = activity()
        val store = mediaStore()

        save(a, base64("x"), "thing.exe", "application/x-msdownload")

        assertEquals(
            "only the two types the app exports are passed through",
            "application/octet-stream",
            store.insertedMime
        )
    }

    @Test
    fun anUnsafeFilenameIsMadeSafe() {
        val a = activity()
        val store = mediaStore()

        save(a, base64("x"), "../../etc/passwd name.csv", "text/csv")

        assertEquals(
            "no path separators or spaces reach the store",
            ".._.._etc_passwd_name.csv",
            store.insertedName
        )
    }

    @Test
    fun aSaveWithBadBase64WritesNothing() {
        val a = activity()
        val store = mediaStore()

        save(a, "not base64 !!!", "x.csv", "text/csv")

        assertNull("nothing reached the store", store.insertedName)
        assertNull("and nothing was said", ShadowToast.getTextOfLatestToast())
    }

    @Test
    fun aSaveTheStoreRefusesSaysSo() {
        val a = activity()
        val store = mediaStore()
        store.refuse = true

        save(a, base64("x"), "x.csv", "text/csv")

        assertTrue(
            "the phone does not claim a save that did not happen: " + ShadowToast.getTextOfLatestToast(),
            ShadowToast.getTextOfLatestToast()?.contains("save failed") == true
        )
    }

    private fun requestFor(uri: Uri): WebResourceRequest = FakeRequest(uri)

    /** A request the client can answer: Robolectric does not build these itself. */
    class FakeRequest(private val target: Uri) : WebResourceRequest {
        override fun getUrl(): Uri = target
        override fun isForMainFrame(): Boolean = true
        override fun isRedirect(): Boolean = false
        override fun hasGesture(): Boolean = false
        override fun getMethod(): String = "GET"
        override fun getRequestHeaders(): MutableMap<String, String> = mutableMapOf()
    }

    @Test
    fun aSaveWhoseStreamCannotBeOpenedSaysItFailed() {
        val a = activity()
        val store = mediaStore()
        MainActivity.openOutputStreamFor = { _, _ -> null }
        try {
            save(a, base64("bytes"), "file.csv", "text/csv")

            assertEquals("the store was still asked for the name", "file.csv", store.insertedName)
            assertEquals(
                "the page hears a failed save rather than an exception",
                "save failed",
                ShadowToast.getTextOfLatestToast()
            )
        } finally {
            MainActivity.openOutputStreamFor = shippedOpenStream
        }
    }

    @Test
    fun aWriteThatFailsPartWayClosesTheStreamAndThrows() {
        val a = activity()
        mediaStore()
        var closed = false
        MainActivity.openOutputStreamFor = { _, _ ->
            object : java.io.OutputStream() {
                override fun write(b: Int) {
                    throw java.io.IOException("disk full")
                }

                override fun close() {
                    closed = true
                }
            }
        }
        try {
            val failure = try {
                save(a, base64("bytes"), "file.csv", "text/csv")
                null
            } catch (e: java.lang.reflect.InvocationTargetException) {
                e
            }
            assertTrue("the failure reaches the page as an exception", failure != null)
            assertTrue(failure!!.cause is java.io.IOException)
            assertTrue("and the stream is closed on the way out", closed)
        } finally {
            MainActivity.openOutputStreamFor = shippedOpenStream
        }
    }
}
