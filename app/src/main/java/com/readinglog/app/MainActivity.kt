package com.readinglog.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

/**
 * 독서 기록장 - 안드로이드 네이티브 래퍼.
 *
 * 앱 자산(app/src/main/assets)을 WebViewAssetLoader로
 * https://appassets.androidplatform.net/assets/ 에서 제공하므로
 * localStorage·IndexedDB, getUserMedia(후면 카메라), navigator.vibrate,
 * fetch(도서 검색 API)가 일반 HTTPS 웹페이지처럼 동작합니다.
 *
 * 이 파일에서 처리하는 웹뷰 ↔ 안드로이드 연결:
 *  1) 카메라 런타임 권한 (onPermissionRequest → RequestMultiplePermissions → grant)
 *  2) 파일 선택 (.json·.xlsx·.csv 백업 가져오기 / 사진)
 *  3) 자바스크립트 alert·confirm·prompt (앱이 확인창을 자주 씀)
 *  4) 백업·엑셀 파일 저장(다운로드/ReadingLog) 과 외부 링크 열기
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var assetLoader: WebViewAssetLoader
    private val httpExecutor = Executors.newFixedThreadPool(2)

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var cameraImageUri: Uri? = null
    private var pendingPermissionRequest: PermissionRequest? = null

    // 갤러리 선택 + 카메라 촬영 결과
    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val callback = filePathCallback
            filePathCallback = null
            if (callback == null) return@registerForActivityResult
            if (result.resultCode == RESULT_OK) {
                val data = result.data
                val uris = ArrayList<Uri>()
                val clip = data?.clipData
                if (clip != null) {
                    for (i in 0 until clip.itemCount) {
                        clip.getItemAt(i)?.uri?.let { uris.add(it) }
                    }
                }
                data?.data?.let { uris.add(it) }
                if (uris.isEmpty()) {
                    cameraImageUri?.let { uris.add(it) }
                }
                callback.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
            } else {
                callback.onReceiveValue(null)
            }
            cameraImageUri = null
        }

    // 카메라/마이크 런타임 권한 요청 결과
    private val permissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grants ->
            val request = pendingPermissionRequest
            pendingPermissionRequest = null
            if (request == null) return@registerForActivityResult
            val granted = request.resources.filter { resource ->
                when (resource) {
                    PermissionRequest.RESOURCE_VIDEO_CAPTURE ->
                        grants[Manifest.permission.CAMERA] == true
                    PermissionRequest.RESOURCE_AUDIO_CAPTURE ->
                        grants[Manifest.permission.RECORD_AUDIO] == true
                    else -> false
                }
            }
            try {
                if (granted.isNotEmpty()) {
                    request.grant(granted.toTypedArray())
                } else {
                    request.deny()
                }
            } catch (e: Exception) {
                Log.w(TAG, "permission grant failed", e)
            }
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", wasmAwareAssetHandler())
            .build()

        webView = WebView(this)
        webView.setBackgroundColor(CREAM_COLOR)
        setContentView(webView)

        val debugBuild = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (debugBuild) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            useWideViewPort = true
            loadWithOverviewMode = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            textZoom = 100
            cacheMode = WebSettings.LOAD_DEFAULT
            setGeolocationEnabled(false)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                setSafeBrowsingEnabled(true)
            }
        }

        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val url = request.url
                if (url.host == ASSETS_HOST) return false
                return openExternally(url.toString())
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val missing = request.resources.filter { resource ->
                        when (resource) {
                            PermissionRequest.RESOURCE_VIDEO_CAPTURE ->
                                checkSelfPermission(Manifest.permission.CAMERA) !=
                                    PackageManager.PERMISSION_GRANTED
                            PermissionRequest.RESOURCE_AUDIO_CAPTURE ->
                                checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
                                    PackageManager.PERMISSION_GRANTED
                            else -> false
                        }
                    }
                    if (missing.isEmpty()) {
                        try {
                            request.grant(request.resources)
                        } catch (e: Exception) {
                            Log.w(TAG, "permission grant failed", e)
                        }
                    } else {
                        // 이전 요청이 응답 없이 남아 있으면 먼저 정리합니다.
                        try {
                            pendingPermissionRequest?.deny()
                        } catch (e: Exception) {
                            Log.w(TAG, "previous permission request cleanup failed", e)
                        }
                        pendingPermissionRequest = request
                        val androidPermissions = missing.map { resource ->
                            if (resource == PermissionRequest.RESOURCE_AUDIO_CAPTURE) {
                                Manifest.permission.RECORD_AUDIO
                            } else {
                                Manifest.permission.CAMERA
                            }
                        }.distinct().toTypedArray()
                        permissionLauncher.launch(androidPermissions)
                    }
                }
            }

            /**
             * <input type="file"> 처리.
             *
             * 사진 입력(accept="image/*")은 지금처럼 갤러리 + 카메라 촬영을 함께 보여 주고,
             * 백업 가져오기(accept=".json")나 엑셀·CSV(accept=".xlsx,.xls,.csv")는
             * type="*/*" 로 연다. application/json 으로 좁히면 안드로이드 문서 선택기가
             * .json 파일을 회색으로 막거나 목록에서 아예 감추는 경우가 흔하고,
             * .json 을 application/octet-stream / text/plain 으로 보는 기기도 있다.
             *
             * 문서 파일은 ACTION_GET_CONTENT + createChooser 대신 ACTION_OPEN_DOCUMENT 로
             * 바로 연다. 삼성 One UI(안드로이드 13~15)에서는 GET_CONTENT 를 선택창으로
             * 감싸면 사진/미디어 위주 선택기로 연결되거나 다운로드 폴더의 .json 이
             * 목록에서 빠지는 일이 있어, 문서 선택기(문서 앱)를 직접 띄운다.
             * 문서 앱이 없어 열지 못하면 예전 방식으로 한 번 더 시도한다.
             */
            override fun onShowFileChooser(
                view: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?
            ): Boolean {
                if (callback == null) return false
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                cameraImageUri = null

                val acceptTypes = params?.acceptTypes
                    ?.map { it.trim().lowercase(Locale.US) }
                    ?.filter { it.isNotEmpty() }
                    .orEmpty()
                val imageOnly = acceptTypes.isEmpty() ||
                    acceptTypes.any { it == "image/*" || it.startsWith("image/") }
                val multiple = params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE

                val target: Intent = if (!imageOnly) {
                    Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        if (multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                } else {
                    val cameraIntent = buildCameraIntent()
                    if (cameraIntent != null && params?.isCaptureEnabled == true) {
                        // capture 속성이 있는 입력은 카메라를 바로 연다(실패하면 아래 선택창으로).
                        if (launchChooser(cameraIntent)) return true
                    }
                    val galleryIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "image/*"
                        if (multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    Intent.createChooser(galleryIntent, "사진 선택").apply {
                        if (cameraIntent != null) {
                            putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(cameraIntent))
                        }
                    }
                }
                if (launchChooser(target)) return true
                if (!imageOnly) {
                    // 문서 선택기(ACTION_OPEN_DOCUMENT)를 열 앱이 없을 때만 예전 방식으로.
                    val legacyIntent = Intent.createChooser(Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        if (multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }, "파일 선택")
                    if (launchChooser(legacyIntent)) return true
                }
                // 아무 앱도 열 수 없으면 웹뷰가 기다리지 않도록 취소를 돌려준다.
                filePathCallback = null
                cameraImageUri = null
                return false
            }

            /* 앱이 confirm/prompt 로 확인을 받는 곳이 많아 웹뷰 기본 동작에 맡기지 않습니다. */
            override fun onJsAlert(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
            ): Boolean {
                if (result == null) return false
                if (isFinishing || isDestroyed) {
                    result.cancel()
                    return true
                }
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message ?: "")
                    .setCancelable(false)
                    .setPositiveButton("확인") { _, _ -> result.confirm() }
                    .setOnCancelListener { result.cancel() }
                    .show()
                return true
            }

            override fun onJsConfirm(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
            ): Boolean {
                if (result == null) return false
                if (isFinishing || isDestroyed) {
                    result.cancel()
                    return true
                }
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message ?: "")
                    .setCancelable(false)
                    .setPositiveButton("확인") { _, _ -> result.confirm() }
                    .setNegativeButton("취소") { _, _ -> result.cancel() }
                    .setOnCancelListener { result.cancel() }
                    .show()
                return true
            }

            override fun onJsPrompt(
                view: WebView?,
                url: String?,
                message: String?,
                defaultValue: String?,
                result: JsPromptResult?
            ): Boolean {
                if (result == null) return false
                if (isFinishing || isDestroyed) {
                    result.cancel()
                    return true
                }
                val input = EditText(this@MainActivity).apply {
                    setText(defaultValue ?: "")
                    setSingleLine(false)
                    setSelection(text.length)
                }
                val container = FrameLayout(this@MainActivity).apply {
                    val pad = (16 * resources.displayMetrics.density).toInt()
                    setPadding(pad, pad / 2, pad, 0)
                    addView(
                        input,
                        FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        )
                    )
                }
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message ?: "")
                    .setView(container)
                    .setCancelable(false)
                    .setPositiveButton("확인") { _, _ -> result.confirm(input.text.toString()) }
                    .setNegativeButton("취소") { _, _ -> result.cancel() }
                    .setOnCancelListener { result.cancel() }
                    .show()
                return true
            }

            override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                Log.d(TAG, "[web] ${message.message()} (${message.sourceId()}:${message.lineNumber()})")
                return true
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript(BACK_SCRIPT) { value ->
                    val handled = value?.trim()?.trim('"') == "true"
                    if (!handled) {
                        moveTaskToBack(true)
                    }
                }
            }
        })

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            webView.loadUrl(START_URL)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::webView.isInitialized) {
            webView.saveState(outState)
        }
    }

    override fun onDestroy() {
        httpExecutor.shutdownNow()
        if (::webView.isInitialized) {
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun launchChooser(intent: Intent): Boolean {
        return try {
            fileChooserLauncher.launch(intent)
            true
        } catch (e: ActivityNotFoundException) {
            Log.w(TAG, "file chooser unavailable", e)
            Toast.makeText(this, "이 기기에서 파일을 선택할 앱을 찾지 못했습니다.", Toast.LENGTH_SHORT).show()
            false
        } catch (e: Exception) {
            Log.w(TAG, "file chooser failed", e)
            false
        }
    }

    private fun buildCameraIntent(): Intent? {
        return try {
            val photoFile = createImageFile()
            val photoUri = FileProvider.getUriForFile(
                this@MainActivity,
                "$packageName.fileprovider",
                photoFile
            )
            cameraImageUri = photoUri
            Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, photoUri)
                addFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or
                        Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
            }
        } catch (e: IOException) {
            Log.w(TAG, "camera intent unavailable", e)
            cameraImageUri = null
            null
        } catch (e: Exception) {
            Log.w(TAG, "camera app unavailable", e)
            cameraImageUri = null
            null
        }
    }

    private fun openExternally(url: String): Boolean {
        return try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            true
        } catch (e: ActivityNotFoundException) {
            false
        }
    }

    /**
     * assets 폴더를 그대로 제공하되, .wasm 파일은 application/wasm 으로 응답해
     * WebAssembly.instantiateStreaming 이 정상 동작하도록 합니다.
     */
    private fun wasmAwareAssetHandler(): WebViewAssetLoader.PathHandler {
        val assetsHandler = WebViewAssetLoader.AssetsPathHandler(this)
        return object : WebViewAssetLoader.PathHandler {
            override fun handle(path: String): WebResourceResponse? {
                val response = assetsHandler.handle(path) ?: return null
                if (path.endsWith(".wasm", ignoreCase = true)) {
                    return WebResourceResponse("application/wasm", "UTF-8", response.data)
                }
                return response
            }
        }
    }

    private fun createImageFile(): File {
        val timeStamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
        val dir = File(cacheDir, "images")
        if (!dir.exists() && !dir.mkdirs()) {
            Log.w(TAG, "cannot create cache image dir")
        }
        return File.createTempFile("camera_${timeStamp}_", ".jpg", dir)
    }

    // ------------------------------------------------------------------
    // 자바스크립트 브리지
    // ------------------------------------------------------------------
    inner class AndroidBridge {

        /** JSON/CSV 백업 파일을 다운로드 폴더에 저장합니다. */
        @JavascriptInterface
        fun saveFile(fileName: String, mimeType: String, content: String): String {
            return try {
                saveBytes(fileName, mimeType, content.toByteArray(Charsets.UTF_8))
            } catch (e: Exception) {
                Log.e(TAG, "saveFile failed", e)
                "ERR:" + (e.message ?: "unknown")
            }
        }

        /** 엑셀(.xlsx) 처럼 바이너리 파일을 base64 로 받아 저장합니다. */
        @JavascriptInterface
        fun saveBase64File(fileName: String, mimeType: String, base64: String): String {
            return try {
                val bytes = Base64.decode(base64, Base64.DEFAULT)
                saveBytes(fileName, mimeType, bytes)
            } catch (e: Exception) {
                Log.e(TAG, "saveBase64File failed", e)
                "ERR:" + (e.message ?: "unknown")
            }
        }

        /** 외부 링크(도서 검색 등)를 기본 브라우저로 엽니다. */
        @JavascriptInterface
        fun openUrl(url: String) {
            runOnUiThread {
                if (!openExternally(url)) {
                    Toast.makeText(this@MainActivity, "링크를 열 수 없습니다.", Toast.LENGTH_SHORT).show()
                }
            }
        }

        /** CORS 제한을 우회하기 위한 네이티브 HTTP GET. 결과는 window.__nativeHttpResult 로 전달됩니다. */
        @JavascriptInterface
        fun httpGet(id: String, url: String) {
            httpExecutor.execute {
                var connection: HttpURLConnection? = null
                var code = 0
                var body = ""
                try {
                    val opened = URL(url).openConnection() as HttpURLConnection
                    connection = opened
                    opened.requestMethod = "GET"
                    opened.connectTimeout = 10000
                    opened.readTimeout = 10000
                    opened.instanceFollowRedirects = true
                    opened.setRequestProperty(
                        "Accept",
                        "application/json, application/xml, text/xml, */*"
                    )
                    opened.setRequestProperty("User-Agent", "ReadingLogAndroid/1.0")
                    code = opened.responseCode
                    val stream = if (code in 200..299) opened.inputStream else opened.errorStream
                    body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                } catch (e: Exception) {
                    Log.w(TAG, "httpGet failed: $url", e)
                    code = 0
                    body = e.message ?: "network error"
                } finally {
                    connection?.disconnect()
                }
                deliverHttpResult(id, code, body)
            }
        }

        @JavascriptInterface
        fun toast(message: String) {
            runOnUiThread {
                Toast.makeText(this@MainActivity, message, Toast.LENGTH_SHORT).show()
            }
        }

        @JavascriptInterface
        fun platform(): String = "android"

        @JavascriptInterface
        fun appVersion(): String = VERSION_NAME
    }

    private fun saveBytes(fileName: String, mimeType: String, bytes: ByteArray): String {
        val safeName = fileName
            .replace(Regex("[\\\\/:*?\"<>|]"), "_")
            .ifBlank { "reading-log-backup.json" }
        val type = mimeType.ifBlank { "application/json" }
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            saveToDownloads(safeName, type, bytes)
        } else {
            saveToAppDownloads(safeName, bytes)
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun saveToDownloads(name: String, mimeType: String, bytes: ByteArray): String {
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.MIME_TYPE, mimeType)
            put(
                MediaStore.Downloads.RELATIVE_PATH,
                Environment.DIRECTORY_DOWNLOADS + "/" + DOWNLOAD_FOLDER
            )
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val resolver = contentResolver
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: return "ERR:insert"
        val stream = resolver.openOutputStream(uri) ?: return "ERR:stream"
        stream.use { it.write(bytes) }
        val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
        resolver.update(uri, done, null, null)
        return "OK:" + Environment.DIRECTORY_DOWNLOADS + "/" + DOWNLOAD_FOLDER + "/" + name
    }

    private fun saveToAppDownloads(name: String, bytes: ByteArray): String {
        val dir = File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), DOWNLOAD_FOLDER)
        if (!dir.exists()) {
            dir.mkdirs()
        }
        val file = File(dir, name)
        file.writeBytes(bytes)
        return "OK:" + file.absolutePath
    }

    private fun deliverHttpResult(id: String, code: Int, body: String) {
        val script = "window.__nativeHttpResult(" +
            JSONObject.quote(id) + "," + code + "," + JSONObject.quote(body) + ");"
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(script, null)
            }
        }
    }

    companion object {
        private const val TAG = "ReadingLog"
        private const val ASSETS_HOST = "appassets.androidplatform.net"
        private const val START_URL = "https://appassets.androidplatform.net/assets/index.html"
        private const val DOWNLOAD_FOLDER = "ReadingLog"
        private const val VERSION_NAME = "1.1.1"
        private val CREAM_COLOR = 0xFFFBFAF1.toInt()

        // 앱 내부 화면 이동/모달 닫기를 먼저 시도하고, 처리되지 않았으면 false를 반환합니다.
        private const val BACK_SCRIPT =
            "(function(){try{return (window.__androidBack && window.__androidBack()) ? 'true' : 'false';}catch(e){return 'false';}})()"
    }
}
